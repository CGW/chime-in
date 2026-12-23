import { sweepResult } from "./sweep.js";
import { findResult } from "./findme.js";
// Jobs for the extension (0.6.0): "fetch this page", "open this page and send its text", "post this approved
// reply on Skool". The server decides what to read and reads the results; the extension only does the job.
// Owner tool chimein_admin_work queues test jobs and shows what came back.

export const WORK_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS ext_jobs (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, batch TEXT DEFAULT '', job TEXT NOT NULL, status TEXT DEFAULT 'pending', tries INTEGER DEFAULT 0, result TEXT DEFAULT '', created TEXT, sent_at TEXT, done_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS ext_jobs_member ON ext_jobs(member_id, status)`,
  // "Clear and re-run" on Today's List: one row per use (limit 1 a day, RERUN_PER_MONTH a month).
  `CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS member_usage (member_id TEXT, month TEXT, items INTEGER DEFAULT 0, PRIMARY KEY (member_id, month))`,
  `CREATE TABLE IF NOT EXISTS member_credits (member_id TEXT, month TEXT, cost REAL DEFAULT 0, PRIMARY KEY (member_id, month))`,
  `CREATE TABLE IF NOT EXISTS member_cost_day (member_id TEXT, day TEXT, cost REAL DEFAULT 0, PRIMARY KEY (member_id, day))`,
  `CREATE TABLE IF NOT EXISTS member_reruns (member_id TEXT NOT NULL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS member_reruns_member ON member_reruns(member_id, at)`,
  `CREATE TABLE IF NOT EXISTS sweep_runs (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, started TEXT, finished TEXT, status TEXT DEFAULT 'running', total INTEGER DEFAULT 0, stats TEXT DEFAULT '{}')`,
  `CREATE INDEX IF NOT EXISTS sweep_runs_member ON sweep_runs(member_id, started)`,
  `ALTER TABLE sweep_runs ADD COLUMN kind TEXT DEFAULT 'rerun'`,
  `CREATE TABLE IF NOT EXISTS member_find (member_id TEXT PRIMARY KEY, run TEXT, json TEXT DEFAULT '{}', updated TEXT)`,
  // "Chime In couldn't run today" emails (src/sweep.js offlineAlerts): one per member per day.
  `CREATE TABLE IF NOT EXISTS offline_alerts (member_id TEXT NOT NULL, day TEXT NOT NULL, sent TEXT, PRIMARY KEY (member_id, day))`,
  // Groups they run (Skool marks their role) and each group's description, from the extension's channel check.
  `ALTER TABLE member_groups ADD COLUMN admin INTEGER DEFAULT 0`,
  `ALTER TABLE member_groups ADD COLUMN about TEXT DEFAULT ''`,
  // Groups picked for you (src/groupfit.js): fit score per group, reads and cards per place, daily group-list re-read.
  `ALTER TABLE member_groups ADD COLUMN fit INTEGER DEFAULT -1`,
  `ALTER TABLE member_sweeps ADD COLUMN reads INTEGER DEFAULT 0`,
  `ALTER TABLE member_sweeps ADD COLUMN found INTEGER DEFAULT 0`,
  `ALTER TABLE devices ADD COLUMN groups_req TEXT DEFAULT ''`,
  // 0.8.3+ Facebook groups list: when they last visited each group (Facebook's viewer_last_visited_time, Unix
  // seconds; 0 = not known). For group picks (backlog #18, S759).
  `ALTER TABLE member_groups ADD COLUMN last_visit INTEGER DEFAULT 0`,
];

const s = (x) => (x == null ? "" : String(x));
const now = () => new Date().toISOString();
const rid = () => "j_" + Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => x.toString(36).padStart(2, "0")).join("");
const RESEND_MS = 10 * 60 * 1000;

export async function workCount(env, memberId) {
  const stale = new Date(Date.now() - RESEND_MS).toISOString();
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM ext_jobs WHERE member_id=? AND (status='pending' OR (status='sent' AND sent_at<? AND tries<3 AND batch NOT LIKE 'post:%'))").bind(memberId, stale).first();
  return (r && r.n) || 0;
}

// GET /ext/work: hand out up to 25 jobs. POST /ext/work {results}: store what came back.
export async function handleWork(env0, request, m, b, dev) {
  const { meterEnv, flushMeter } = await import("./compare.js");
  const env = meterEnv(env0, m.id);
  try { return await handleWork2(env, request, m, b, dev); } finally { await flushMeter(env); }
}
async function handleWork2(env, request, m, b, dev) {
  const db = env.DB;
  if (request.method === "POST") {
    const results = Array.isArray(b.results) ? b.results.slice(0, 25) : [];
    for (const r of results) await saveResult(env, m, r);
    return { ok: true, saved: results.length };
  }
  const stale = new Date(Date.now() - RESEND_MS).toISOString();
  let rows = (await db.prepare("SELECT id, job FROM ext_jobs WHERE member_id=? AND (status='pending' OR (status='sent' AND sent_at<? AND tries<3 AND batch NOT LIKE 'post:%')) ORDER BY created LIMIT 25").bind(m.id, stale).all()).results;
  // Version check: a job that needs a newer extension than this browser has waits (it isn't sent to fail);
  // a paused channel's jobs wait too.
  const ver = s(request && request.headers && request.headers.get ? request.headers.get("x-ci-version") : "") || "0.6.0";
  const paused = await pausedChannels(env);
  // Several Chime In extensions on one account (e.g. a store copy and a test copy, or two computers): each only
  // gets jobs for the channels it has switched on, so a copy with a channel off never takes (and fails) them.
  let mine = null;
  if (dev && dev.id) { try { mine = new Set((await db.prepare("SELECT channel FROM device_channels WHERE device_id=? AND enabled=1").bind(dev.id).all()).results.map((x) => x.channel)); } catch { mine = null; } }
  // A channel this member's site asked us to slow down on waits out its pause (src/throttle.js).
  let held = new Set();
  try { const ms = await db.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first(); const st = JSON.parse((ms && ms.json) || "{}"); const { levelOf } = await import("./throttle.js"); held = new Set(Object.keys(st.throttle || {}).filter((c) => levelOf(st, c).held_until)); } catch { held = new Set(); }
  rows = rows.filter((r) => { let j = {}; try { j = JSON.parse(r.job); } catch {} const c = chOf(j.url); return j.via !== "cloud" && j.via !== "ss" && !(j.min_version && versionLess(ver, j.min_version)) && !(paused.size && paused.has(c)) && !(held.size && held.has(c)) && !(mine && c && !mine.has(c)); });
  if (rows.length) await db.batch(rows.map((r) => db.prepare("UPDATE ext_jobs SET status='sent', sent_at=?, tries=tries+1 WHERE id=?").bind(now(), r.id)));
  return { jobs: rows.map((r) => ({ id: r.id, ...JSON.parse(r.job) })) };
}


// One result back (from the extension, or from Skoolgrades for cloud Skool jobs: src/cloud.js): store it, then read it.
export async function saveResult(env, m, r) {
  if (!r || !s(r.id)) return;
  const db = env.DB;
      const ok = r.ok !== false && !r.error;
      // A posting job: mark the item in today's list posted (or say why it wasn't).
      const row = await db.prepare("SELECT batch, job FROM ext_jobs WHERE id=? AND member_id=?").bind(s(r.id), m.id).first();
      // Sweep pages are read right here, so only a short trace is stored (they can be over 1 MB).
      // S755: for pages, keep a readable summary (address, title, start of the text, counts) instead of the first 2,000
      // raw characters, which on Instagram were all embedded page data.
      const trace = (b) => { try { const pg = JSON.parse(s(b)); if (pg && typeof pg === "object" && !Array.isArray(pg) && ("text" in pg || "links" in pg || "ytdata" in pg)) return JSON.stringify({ url: s(pg.url).slice(0, 300), title: s(pg.title).slice(0, 200), text_len: s(pg.text).length, text: s(pg.text).slice(0, 1500), links: (pg.links || []).length, posts: Array.isArray(pg.posts) ? pg.posts.length : undefined, data_blocks: (pg.data || []).length, hidden: pg.hidden === true ? true : undefined, hidden_try: pg.hidden_try || undefined, fbdata: pg.fbdata ? { ok: !!pg.fbdata.ok, pages: pg.fbdata.pages, error: pg.fbdata.error } : undefined, igdata: pg.igdata ? { ok: !!pg.igdata.ok, posts: Array.isArray(pg.igdata.posts) ? pg.igdata.posts.length : undefined, comments: pg.igdata.comments, error: pg.igdata.error } : undefined, ytdata: pg.ytdata ? { ok: !!pg.ytdata.ok, comments: Array.isArray(pg.ytdata.comments) ? pg.ytdata.comments.length : undefined, error: pg.ytdata.error } : undefined }); } catch (e) { /* not page JSON */ } return s(b).slice(0, 2000); };
      const keep = row && /^(sweep|find):/.test(s(row.batch)) ? JSON.stringify({ ...r, body: trace(r.body) }) : JSON.stringify(r).slice(0, 1_800_000);
      await db.prepare("UPDATE ext_jobs SET status=?, result=?, done_at=? WHERE id=? AND member_id=?").bind(ok ? "done" : "failed", keep, now(), s(r.id), m.id).run();
      // A site asked us to slow down (20 Dec): slow that channel, stop this run's other reads there, email once.
      if (row) { try { const { noteThrottle } = await import("./throttle.js"); await noteThrottle(env, m, row, r, chOf); } catch (e) { console.warn("throttle", e && e.message); } }
      // A reading job of an app sweep: Chime In reads it, picks and drafts (src/sweep.js).
      if (row && s(row.batch).startsWith("sweep:")) { try { await sweepResult(env, m, row, r); } catch (e) { console.warn("sweep", e && e.message); } return; }
      // Setup's "find my accounts" (src/findme.js).
      if (row && s(row.batch).startsWith("find:")) { try { await findResult(env, m, row, r); } catch (e) { console.warn("find", e && e.message); } return; }
      const pm = row && /^post:(.+)$/.exec(s(row.batch));
      // Likes and Skool DMs are plain calls (no "posted" flag): a 2xx answer means done.
      const sent = ok && (r.posted || (row && JSON.parse(row.job || "{}").kind === "fetch" && r.status >= 200 && r.status < 300));
      if (pm) await markItem(env, m.id, pm[1], sent ? "posted" : "failed", sent ? (r.already ? "was already there" : s(r.note).slice(0, 200)) : s(r.error || (r.status ? "Skool answered " + r.status : "not posted")).slice(0, 200)).catch(() => {});
    }

// ---------- safety nets (0.7.0) ----------
// Kill switch, no deploy needed: pause one channel's reading for every member at once, e.g.
//   npx wrangler d1 execute chime-in --remote --command "INSERT OR REPLACE INTO app_flags (key,value) VALUES ('paused_channels','[\"facebook\"]')"
// and set it back to '[]' to resume.
export async function pausedChannels(env) {
  try {
    const r = await env.DB.prepare("SELECT value FROM app_flags WHERE key='paused_channels'").first();
    const a = JSON.parse((r && r.value) || "[]");
    return new Set(Array.isArray(a) ? a : []);
  } catch (e) { return new Set(); }
}
const CH_HOSTS = { "www.skool.com": "skool", "skool.com": "skool", "api2.skool.com": "skool", "www.facebook.com": "facebook", "www.instagram.com": "instagram", "www.linkedin.com": "linkedin", "www.youtube.com": "youtube", "substack.com": "substack" };
export function chOf(u) { try { const h = new URL(u).hostname; return CH_HOSTS[h] || (h.endsWith(".substack.com") ? "substack" : ""); } catch { return ""; } }
// "0.6.16" < "0.7.0"
export function versionLess(a, b) {
  const x = s(a).split(".").map(Number), y = s(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); }
  return false;
}

export async function queueJobs(env, memberId, jobs, batch) {
  const db = env.DB;
  const paused = await pausedChannels(env);
  const ids = [];
  const stmts = [];
  // Skool in the cloud (src/cloud.js): runs' and approved posts' Skool calls go through Skoolgrades, not the extension.
  const { cloudable, skoolCloudOn } = await import("./cloud.js");
  const cloud = /^(sweep|post):/.test(s(batch)) && (jobs || []).some((j) => cloudable({ kind: j.kind || "fetch", url: j.url })) && await skoolCloudOn(env, memberId).catch(() => false);
  for (const j of (jobs || []).slice(0, 200)) {
    const kind = j.kind === "page" ? "page" : j.kind === "skool_comment" ? "skool_comment" : j.kind === "comment" ? "comment" : "fetch";
    const job = { kind, wide: j.wide ? true : undefined, fast: j.fast ? true : undefined, text: kind === "skool_comment" || kind === "comment" ? s(j.text).slice(0, 5000) : undefined, url: s(j.url), method: s(j.method || "GET").toUpperCase(), headers: j.headers || {}, body: j.body, scrolls: j.scrolls || 0, wait: j.wait || 0, html: !!j.html, data: !!j.data, links: !!j.links, reply_to: j.reply_to && typeof j.reply_to === "object" && j.reply_to.name ? { name: s(j.reply_to.name).slice(0, 80), text: s(j.reply_to.text).slice(0, 200) } : undefined, visible: !!j.visible, max_ms: j.max_ms || 0, timeout_ms: j.timeout_ms ? Math.max(1, Math.min(+j.timeout_ms || 0, 120000)) : undefined, approved_item: s(j.approved_item), meta: j.meta && typeof j.meta === "object" ? j.meta : undefined , pick: j.pick && typeof j.pick === "object" ? j.pick : undefined, posts: j.posts && typeof j.posts === "object" ? j.posts : undefined, fbdata: j.fbdata && typeof j.fbdata === "object" ? j.fbdata : undefined, igdata: j.igdata && typeof j.igdata === "object" ? { mode: s(j.igdata.mode).slice(0, 20), username: s(j.igdata.username).slice(0, 60) } : undefined, ytdata: j.ytdata && typeof j.ytdata === "object" && /^\/youtubei\/v1\//.test(s(j.ytdata.path)) ? { mode: s(j.ytdata.mode).slice(0, 30), max: Math.max(1, Math.min(+j.ytdata.max || 50, 100)), path: s(j.ytdata.path).slice(0, 80), fields: j.ytdata.fields && typeof j.ytdata.fields === "object" ? j.ytdata.fields : {} } : undefined, root: j.root ? s(j.root).slice(0, 80) : undefined, no_window: j.no_window ? true : undefined, try_hidden: j.try_hidden ? (typeof j.try_hidden === "string" ? s(j.try_hidden).slice(0, 40) : true) : undefined, editor: j.editor ? s(j.editor).slice(0, 200) : undefined, button: j.button ? s(j.button).slice(0, 40) : undefined, min_version: j.min_version ? s(j.min_version) : undefined , editors: Array.isArray(j.editors) ? j.editors.slice(0, 8).map(s) : undefined, open: Array.isArray(j.open) ? j.open.slice(0, 4).map(s) : undefined, submit: j.submit ? s(j.submit) : undefined, submit_text: Array.isArray(j.submit_text) ? j.submit_text.slice(0, 10).map(s) : undefined, via: j.via === "ss" ? "ss" : undefined, fallback: j.via === "ss" && j.fallback && typeof j.fallback === "object" && /^https:\/\//.test(s(j.fallback.url)) ? { kind: "page", url: s(j.fallback.url), scrolls: j.fallback.scrolls || 0, links: !!j.fallback.links, meta: j.fallback.meta && typeof j.fallback.meta === "object" ? j.fallback.meta : undefined } : undefined };
    if (!/^https:\/\//.test(job.url)) continue;
    // 23 Dec: last guard. Nothing that still holds a [CHECK …] blank is ever sent, whichever route queued it.
    if (/\[\s*check\b/i.test(s(job.text) + " " + (job.body == null ? "" : typeof job.body === "string" ? job.body : JSON.stringify(job.body)))) { console.log("blocked: [CHECK] blank in a send job", memberId, job.url); continue; }
    if (cloud && cloudable(job)) job.via = "cloud";
    // Kill switch: a channel paused for everyone (app_flags paused_channels) gets no new jobs.
    if (paused.size && paused.has(job.via === "ss" ? "substack" : chOf(job.url))) continue;
    const id = rid();
    ids.push(id);
    stmts.push(db.prepare("INSERT INTO ext_jobs (id,member_id,batch,job,status,created) VALUES (?,?,?,?, 'pending', ?)").bind(id, memberId, s(batch).slice(0, 60), JSON.stringify(job), now()));
  }
  if (stmts.length) await db.batch(stmts);
  return ids;
}

// Today's list: set one item's status after the extension posted it (or couldn't).
// key: "YYYY-MM-DD#n" (or a bare number, for jobs queued before keys existed).
export async function markItem(env, memberId, key, status, note) {
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(memberId).first();
  const text = s(row && row.content);
  const lines = text.split("\n");
  const [kd, kn] = String(key).includes("#") ? String(key).split("#") : ["", String(key)];
  // the day of each line: its own "found", else the last dated header above it
  const days = []; let sec = "";
  for (const l of lines) { if (/^#/.test(l)) { const d = l.match(/(\d{4}-\d{2}-\d{2})/); if (d) sec = d[1]; } days.push(sec); }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("ITEM ")) continue;
    let o; try { o = JSON.parse(lines[i].slice(5)); } catch { continue; }
    if (String(o.n) !== kn || (kd && (s(o.found).slice(0, 10) || days[i]) !== kd)) continue;
    o.status = status; o.posted_at = status === "posted" ? now() : o.posted_at; o.post_note = note || "";
    lines[i] = "ITEM " + JSON.stringify(o);
    await env.DB.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(lines.join("\n"), now(), memberId).run();
    return true;
  }
  return false;
}

// Approve in the app: a reply on a Skool post goes to the extension right away.
export function skoolPostUrl(link) {
  try { const u = new URL(s(link)); if (!/^(www\.)?skool\.com$/.test(u.hostname)) return ""; const p = u.pathname.split("/").filter(Boolean); if (p.length !== 2 || /^(classroom|calendar|members|map|leaderboards|about|settings|-)$/.test(p[1])) return ""; return "https://www.skool.com/" + p[0] + "/" + p[1]; } catch { return ""; }
}

export const WORK_TOOLS = [{
  name: "chimein_admin_work",
  description: "Dreamtech only. Test the 0.6 extension's reading. action 'queue': jobs [{kind: fetch|page, url, method, headers, body, scrolls, wait, html, links, approved_item}] for you (or email), picked up by your extension within a minute. action 'results': what came back for a batch (status, size, start of the body). action 'clear': delete your test jobs.",
  inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["queue", "results", "clear"] }, email: { type: "string" }, batch: { type: "string" }, jobs: { type: "array", items: { type: "object" } }, show: { type: "integer", description: "results: characters of each body to show (default 600)" } } },
}];

export async function callWorkAdmin(env, m, a) {
  const db = env.DB;
  const target = a.email ? await db.prepare("SELECT * FROM members WHERE email=? LIMIT 1").bind(s(a.email).toLowerCase()).first() : m;
  if (!target) throw new Error("No member with that email.");
  if (typeof a.jobs === "string") { try { a = { ...a, jobs: JSON.parse(a.jobs) }; } catch { a = { ...a, jobs: [] }; } }
  if (a.action === "queue") {
    const batch = s(a.batch) || "test-" + Date.now();
    const ids = await queueJobs(env, target.id, a.jobs, batch);
    return { ok: true, batch, queued: ids.length, note: "The extension picks these up within a minute (poll), one every 2-5 seconds." };
  }
  if (a.action === "clear") {
    const r = await db.prepare("DELETE FROM ext_jobs WHERE member_id=?" + (a.batch ? " AND batch=?" : "")).bind(...[target.id].concat(a.batch ? [s(a.batch)] : [])).run();
    return { ok: true, deleted: r.meta.changes };
  }
  const rows = (await db.prepare("SELECT id, batch, job, status, tries, result, created, done_at FROM ext_jobs WHERE member_id=?" + (a.batch ? " AND batch=?" : "") + " ORDER BY created DESC LIMIT 40").bind(...[target.id].concat(a.batch ? [s(a.batch)] : [])).all()).results;
  const show = Math.min(Math.max(parseInt(a.show, 10) || 600, 100), 20000);
  return { jobs: rows.map((r) => {
    let res = {}; try { res = JSON.parse(r.result || "{}"); } catch {}
    const job = JSON.parse(r.job);
    return { id: r.id, batch: r.batch, url: job.url, kind: job.kind, status: r.status, tries: r.tries, http: res.status, error: res.error, bytes: res.body ? res.body.length : 0, cut: res.cut, body_start: res.body ? String(res.body).slice(0, show) : "", done_at: r.done_at };
  }) };
}
