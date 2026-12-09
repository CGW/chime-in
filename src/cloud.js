// Skool in the cloud (8 Dec 2026, Christopher: "could we share a login with Skoolgrades?" … "the Skool channel
// is just there"). Skool jobs (reading group feeds, comments, messages; approved likes, DMs and replies) run on the
// server through Skoolgrades, which makes the call with the owner's stored Skool session. The session never leaves
// Skoolgrades (CGW/skoolgrades app/api/partner/chimein/skool: allowlist, daily caps, write gate and health).
//
// Who: members whose Skoolgrades account (same email) has a connected Skool session, with the Skool cloud switch on
// (settings.skool_cloud: owners on by default, others opt in on Channels). No session → their Skool jobs go back
// to the Chrome extension, as before.
// When: queueJobs marks their Skool jobs via:"cloud"; the extension never gets those; cloudTick (cron, every
// minute, and right after an approval) runs them and stores results exactly like the extension's.
//
// The same limits the extension keeps, whatever is queued (the promises in setup's account note):
// - A slow, human pace: one call at a time, 5-10 seconds apart (BATCH, PAUSE_MS), slower than the extension.
// - It stops at the first warning: a "too many requests" or a firewall block from Skool stops every cloud call for
//   that member for 30 minutes (HOLD_MS). Their jobs wait; they are not handed to the extension, so Skool isn't
//   asked again from another place.

const s = (x) => (x == null ? "" : String(x));
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const PARTNER_URL = "https://www.skoolgrades.com/api/partner/chimein/skool";
export const REPLY_URL = "https://api2.skool.com/posts?follow=false";
const HEX = /^[0-9a-f]{32}$/;
// What Skoolgrades accepts (keep in step with its allowlist).
const CLOUD_RE = [
  /^https:\/\/www\.skool\.com\/[a-z0-9-]{2,80}(\?p=\d{1,3})?$/,
  /^https:\/\/api2\.skool\.com\/posts\/[0-9a-f]{32}\/comments\?group-id=[0-9a-f]{32}&limit=\d{1,2}&pinned=(true|false)$/,
  /^https:\/\/api2\.skool\.com\/self\/chat-channels\?offset=\d{1,3}&limit=\d{1,2}&last=true&unread-only=(true|false)$/,
  /^https:\/\/api2\.skool\.com\/channels\/[0-9a-f]{32}\/messages\?after=1$/,
  /^https:\/\/api2\.skool\.com\/posts\/[0-9a-f]{32}\/vote$/,
  /^https:\/\/api2\.skool\.com\/channels\/[0-9a-f]{32}\/messages(\?ct=wdm)?$/,
  /^https:\/\/api2\.skool\.com\/posts\?follow=false$/, // an approved reply (9 Dec: replies moved to the cloud)
];
export const cloudable = (job) => job && job.kind === "fetch" && CLOUD_RE.some((re) => re.test(s(job.url)));

export const BATCH = 1;                    // Skool calls per request to Skoolgrades (9 Dec, Christopher: go slower)
export const PAUSE_MS = [5000, 10000];     // pause between requests (random): about 6-8 Skool calls a minute (9 Dec: split the difference)
export const HOLD_MS = 30 * 60 * 1000;     // after a warning from Skool: no cloud calls for this member
export const DOWN_MS = 10 * 60 * 1000;     // Skoolgrades not answering, or the shared key is wrong: everyone uses the extension meanwhile
const NO_SESSION_MS = 6 * 3600e3;          // no connected Skool session in Skoolgrades: look again in 6 hours
const STUCK_MS = 5 * 60 * 1000;            // a request that never came back: its jobs are looked at again after this
const BUSY_MS = 2 * 60 * 1000;             // another tick is working for this member: don't start a second one beside it
// A reply to someone's comment is posted under that comment (true), or as a new comment at the bottom of the post,
// the way the extension types it (false). Either way the text is exactly what was approved.
export const THREAD_REPLIES = true;
// Start a reply under someone's comment with a real Skool mention of them, as Skool's own reply box does. Off: it
// adds words the member didn't see on the card ("You see the exact text first"), so switch it on only together
// with showing the mention on the card.
export const MENTION_REPLIES = true; // 9 Dec (Christopher): always tag the person (Skool's real @mention, they get notified)
let pause = () => sleep(PAUSE_MS[0] + Math.floor(Math.random() * (PAUSE_MS[1] - PAUSE_MS[0])));
export function setPauseForTests(fn) { pause = fn; }

async function settingsOf(env, memberId) {
  const r = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(memberId).first().catch(() => null);
  try { return JSON.parse((r && r.json) || "{}"); } catch { return {}; }
}
// The partner connection as a whole (not one member's): a wrong or missing key, or Skoolgrades not answering.
async function downUntil(env) {
  const r = await env.DB.prepare("SELECT value FROM app_flags WHERE key='skool_cloud_down_until'").first().catch(() => null);
  const t = Date.parse(s(r && r.value));
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}
async function setDown(env, why) {
  console.warn("skool cloud unavailable:", why);
  await env.DB.prepare("INSERT OR REPLACE INTO app_flags (key,value) VALUES ('skool_cloud_down_until',?)").bind(new Date(Date.now() + DOWN_MS).toISOString()).run().catch(() => {});
}

// Is Skool in the cloud on for this member right now? (settings.skool_cloud true/false; unset = on for owners.)
export async function skoolCloudOn(env, memberId) {
  if (!env.CHIMEIN_PARTNER_KEY) return false;
  const r = await env.DB.prepare("SELECT m.access, ms.json FROM members m LEFT JOIN member_settings ms ON ms.member_id=m.id WHERE m.id=?").bind(memberId).first().catch(() => null);
  if (!r) return false;
  let st = {};
  try { st = JSON.parse(r.json || "{}"); } catch {}
  if (!(st.skool_cloud === true || (st.skool_cloud !== false && r.access === "owner"))) return false;
  if (st.skool_cloud_state === "none" && st.skool_cloud_state_at && Date.now() - Date.parse(st.skool_cloud_state_at) < NO_SESSION_MS) return false; // no Skoolgrades session: retry in 6 h
  if (await downUntil(env)) return false;
  return true;
}
// Paused after a warning from Skool? Returns when it resumes (ms), else 0.
export async function cloudHold(env, memberId) {
  const t = Date.parse(s((await settingsOf(env, memberId)).skool_cloud_hold));
  return Number.isFinite(t) && t > Date.now() ? t : 0;
}

async function patchSettings(env, memberId, patch) {
  const st = { ...(await settingsOf(env, memberId)), ...patch };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(memberId, JSON.stringify(st), now()).run().catch(() => {});
}
async function setState(env, memberId, state) {
  const st = await settingsOf(env, memberId);
  if (st.skool_cloud_state === state && state !== "none") return;
  await patchSettings(env, memberId, { skool_cloud_state: state, skool_cloud_state_at: now() });
}

// A job the cloud can't do right now goes to the Chrome extension instead. An approved reply goes back as the
// extension's own kind of job (typing into Skool's comment box), which is what it has always done.
function forExtension(job, why) {
  const fb = job.meta && job.meta.fallback;
  const j = fb ? { ...job, kind: fb.kind, url: fb.url, text: fb.text, method: "GET", headers: {}, body: undefined, meta: undefined } : { ...job };
  return JSON.stringify({ ...j, via: undefined, cloud_failed: s(why).slice(0, 120) || "cloud unavailable" });
}
// Hand every Skool job still waiting for the cloud (one member's, or everyone's) to the extension. They were never
// sent, so nothing can go out twice.
async function handBack(env, why, memberId = null) {
  const q = memberId
    ? env.DB.prepare(`SELECT id, job FROM ext_jobs WHERE status='pending' AND member_id=? AND job LIKE '%"via":"cloud"%' LIMIT 300`).bind(memberId)
    : env.DB.prepare(`SELECT id, job FROM ext_jobs WHERE status='pending' AND job LIKE '%"via":"cloud"%' LIMIT 300`);
  const rows = ((await q.all().catch(() => ({ results: [] }))).results) || [];
  for (let i = 0; i < rows.length; i += 40) {
    await env.DB.batch(rows.slice(i, i + 40).map((r) => { let j = {}; try { j = JSON.parse(r.job); } catch {} return env.DB.prepare("UPDATE ext_jobs SET job=?, tries=0 WHERE id=? AND status='pending'").bind(forExtension(j, why), r.id); }));
  }
  return rows.length;
}
const WARNING = /^(throttled|blocked by Skool's firewall|http 429)/;
const isWrite = (j) => s(j && j.method || "GET").toUpperCase() !== "GET";
const isLike = (j) => /\/vote$/.test(s(j && j.url));
const UNSURE = "couldn't confirm it went out: check on Skool before sending it again";

// A request that never came back (a crash or a timeout mid-batch) leaves its jobs marked "sent", and nothing else
// picks them up, so the run would never finish. After 5 minutes reads and likes are tried again (3 tries in all);
// a message or reply that may already have gone out is never sent a second time: it's marked for the member to check.
async function recover(env, saveResult) {
  const cut = new Date(Date.now() - STUCK_MS).toISOString();
  const rows = ((await env.DB.prepare(`SELECT id, member_id, job, tries FROM ext_jobs WHERE status='sent' AND sent_at<? AND job LIKE '%"via":"cloud"%' LIMIT 50`).bind(cut).all().catch(() => ({ results: [] }))).results) || [];
  for (const r of rows) {
    let j = {}; try { j = JSON.parse(r.job); } catch {}
    if ((!isWrite(j) || isLike(j)) && (r.tries || 0) < 3) { await env.DB.prepare("UPDATE ext_jobs SET status='pending' WHERE id=? AND status='sent'").bind(r.id).run(); continue; }
    const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(r.member_id).first();
    if (m) await saveResult(env, m, { id: r.id, ok: false, status: 0, error: isWrite(j) && !isLike(j) ? UNSURE : "no answer from Skool" }).catch(() => {});
    else await env.DB.prepare("UPDATE ext_jobs SET status='failed', done_at=? WHERE id=?").bind(now(), r.id).run();
  }
}

// Run pending cloud jobs, oldest first, until the time budget is spent. Returns how many ran.
// opts.only "post": only approved items (used right after an Approve, so "Posted" shows in seconds; reading waits
// for the every-minute timer, because drafting from what was read can take longer than a page request may run).
export async function cloudTick(env, budgetMs = 50_000, memberId = null, opts = {}) {
  if (!env.CHIMEIN_PARTNER_KEY) return 0;
  const t0 = Date.now();
  const tr = (x) => { const line = `${Date.now() - t0}ms ${x}`; console.log("cloudTick", line); if (opts.trace) opts.trace.push(line); };
  const { saveResult } = await import("./work.js");
  if (!opts.only) await recover(env, saveResult).catch((e) => console.warn("cloud recover", e && e.message));
  // Skoolgrades isn't answering (or the shared key is wrong): whatever was waiting for the cloud goes to the extension.
  if (await downUntil(env)) { await handBack(env, "cloud unavailable").catch(() => {}); return 0; }
  const skip = new Set(); // members paused after a warning, busy in another tick, or already handled this tick
  let ran = 0, first = true;
  while (Date.now() - t0 < budgetMs) {
    const q = memberId
      ? env.DB.prepare(`SELECT id, member_id, batch, job, tries FROM ext_jobs WHERE status='pending' AND member_id=? AND job LIKE '%"via":"cloud"%' ORDER BY created LIMIT 30`).bind(memberId)
      : env.DB.prepare(`SELECT id, member_id, batch, job, tries FROM ext_jobs WHERE status='pending' AND job LIKE '%"via":"cloud"%' ORDER BY created LIMIT 60`);
    const rows = ((await q.all().catch((e) => { tr("queue query failed: " + s(e && e.message).slice(0, 160)); return { results: [] }; })).results || []).filter((r) => !skip.has(r.member_id) && (opts.only !== "post" || s(r.batch).startsWith("post:")));
    tr(`rows ${rows.length} skip ${[...skip].join(",")}`);
    if (!rows.length) break;
    const mid = rows[0].member_id;
    tr(`member ${mid}`);
    if (await cloudHold(env, mid)) { tr("hold"); skip.add(mid); continue; }
    // One at a time per member: if another tick sent calls for them in the last two minutes and hasn't finished, leave it to that one.
    const busy = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ext_jobs WHERE member_id=? AND status='sent' AND sent_at>? AND job LIKE '%"via":"cloud"%'`).bind(mid, new Date(Date.now() - BUSY_MS).toISOString()).first().catch(() => null);
    if (busy && busy.n) { tr("busy " + busy.n); skip.add(mid); continue; }
    // Approved items first (someone is waiting for "Posted"), then reading.
    const all = rows.filter((r) => r.member_id === mid);
    let mine = all.filter((r) => s(r.batch).startsWith("post:")).sort((a, b) => (/\/vote"/.test(s(a.job)) ? 1 : 0) - (/\/vote"/.test(s(b.job)) ? 1 : 0)).concat(all.filter((r) => !s(r.batch).startsWith("post:"))).slice(0, BATCH);
    const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(mid).first();
    if (!m) { await env.DB.batch(mine.map((r) => env.DB.prepare("UPDATE ext_jobs SET status='failed', done_at=? WHERE id=?").bind(now(), r.id))); continue; }
    // Switched off since these were queued (or no Skoolgrades session found meanwhile): the extension does them.
    if (!(await skoolCloudOn(env, mid).catch(() => false))) { tr("cloud off: hand back"); await handBack(env, "cloud switched off", mid); skip.add(mid); continue; }
    if (!first) await pause(); // a human pace between requests
    first = false;
    // Claim them: only the jobs this tick really took are sent, so two ticks at the same moment (the timer and an
    // Approve) can never send the same message or reply twice.
    const took = await env.DB.batch(mine.map((r) => env.DB.prepare("UPDATE ext_jobs SET status='sent', sent_at=?, tries=tries+1 WHERE id=? AND status='pending'").bind(now(), r.id)));
    mine = mine.filter((_, i) => took[i] && took[i].meta && took[i].meta.changes > 0);
    tr(`claimed ${mine.length}`);
    if (!mine.length) { skip.add(mid); continue; }
    const jobs = mine.map((r) => { try { return JSON.parse(r.job); } catch { return {}; } });
    const ops = jobs.map((j) => { let body = j.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch {} } return { method: j.method || "GET", url: j.url, ...(body !== undefined && body !== "" ? { body } : {}) }; });
    let res = null;
    try {
      const r = await fetch(PARTNER_URL, { method: "POST", headers: { authorization: "Bearer " + env.CHIMEIN_PARTNER_KEY, "content-type": "application/json" }, body: JSON.stringify({ email: m.email, ops }), signal: AbortSignal.timeout(25_000) }); // never wait forever on Skoolgrades
      res = await r.json().catch(() => null);
      if (!r.ok && !(res && res.reason)) res = { ok: false, reason: "http " + r.status };
    } catch (e) { res = { ok: false, reason: "network: " + s(e && e.message).slice(0, 120) }; }
    if (!res || res.ok === false) {
      const reason = s(res && res.reason) || "cloud unavailable";
      // This member has no connected Skool session in Skoolgrades: the extension does their Skool, and we look again later.
      if (reason === "no_session") await setState(env, mid, "none");
      // Anything else is on our side (the shared key, or Skoolgrades not answering): nobody's fault but ours, so
      // no "connect Skool" message for members; everyone's Skool goes through the extension for a few minutes.
      else await setDown(env, reason);
      // The request may have reached Skoolgrades before it failed (a timeout, a 5xx): a message or reply that may
      // have gone out is not handed on to be sent again (the member is asked to check). Likes are safe to repeat.
      const unsure = /^(network|http 5)/.test(reason);
      for (let i = 0; i < mine.length; i++) {
        if (unsure && isWrite(jobs[i]) && !isLike(jobs[i])) { try { await saveResult(env, m, { id: mine[i].id, ok: false, status: 0, error: UNSURE }); } catch (e) {} continue; }
        await env.DB.prepare("UPDATE ext_jobs SET status='pending', job=?, tries=0 WHERE id=?").bind(forExtension(jobs[i], reason), mine[i].id).run();
      }
      // Everything else that was waiting for the cloud goes to the extension too (this member's, or everyone's).
      await handBack(env, reason, reason === "no_session" ? mid : null).catch(() => {});
      if (reason !== "no_session") break;
      skip.add(mid);
      if (memberId) break; else continue;
    }
    await setState(env, mid, "ok");
    const outs = mine.map((_, i) => (res.results || [])[i] || { ok: false, error: "no answer" });
    // Skool is pushing back: stop for this member, and try what wasn't done again after the pause.
    const warned = outs.some((o) => !o.ok && WARNING.test(s(o.error)));
    if (warned) { await patchSettings(env, mid, { skool_cloud_hold: new Date(Date.now() + HOLD_MS).toISOString() }); skip.add(mid); }
    const { meterEnv, flushMeter } = await import("./compare.js");
    const menv = meterEnv(env, mid); // AI cost of reading these results counts toward the member's credits
    for (let i = 0; i < mine.length; i++) {
      const out = outs[i];
      const err = s(out.error);
      // Stopped by a warning (this call, or the ones after it that Skoolgrades skipped): it waits for the pause to
      // end and is tried again, up to 3 times. Nothing was sent to Skool for a skipped call, and a refused one wasn't done.
      if (!out.ok && warned && (WARNING.test(err) || err === "skipped") && (mine[i].tries || 0) + 1 < 3) {
        await env.DB.prepare("UPDATE ext_jobs SET status='pending' WHERE id=?").bind(mine[i].id).run();
        continue;
      }
      // Over the daily cloud cap, or a write Skoolgrades won't make right now: the extension does it instead.
      if (!out.ok && /^(daily_cap|write_refused|skipped)/.test(err)) {
        await env.DB.prepare("UPDATE ext_jobs SET status='pending', job=?, tries=0 WHERE id=?").bind(forExtension(jobs[i], err), mine[i].id).run();
        continue;
      }
      const r = out.ok ? { id: mine[i].id, ok: true, status: out.status, body: s(out.body) } : { id: mine[i].id, ok: false, status: out.status || 0, error: err || "failed" };
      const ts = Date.now();
      try { await saveResult(menv, m, r); } catch (e) { console.warn("cloud save", e && e.message); tr("save error " + s(e && e.message).slice(0, 120)); }
      tr(`saved ${s(jobs[i] && jobs[i].meta && jobs[i].meta.step)} ok=${!!out.ok} in ${Date.now() - ts}ms`);
      ran++;
    }
    await flushMeter(menv).catch(() => {});
    if (warned && memberId) break;
  }
  tr(`end ran ${ran}`);
  return ran;
}

// ---------- an approved Skool reply, as Skool's own comment call ----------
// Skool's reply box sends POST /posts?follow=false {post_type:"comment", group_id, root_id, parent_id, metadata}
// (captured from Skool's own UI by Skoolgrades, S651, and what its server sends for "Reply to new members").
// root_id is the post; parent_id is the post for a comment on it, or the top-level comment for a reply under one
// (Skool nests one level). Skool's reply box starts such a reply with a real mention of the person,
// "[@First Last](obj://user/<id>) " (a typed "@Name" notifies nobody); see MENTION_REPLIES for why that is off.
export function mentionOf(name, userId) {
  const clean = s(name).replace(/[\[\]()]/g, "").trim() || "Member";
  return `[@${clean}](obj://user/${userId})`;
}
// The text to post: the approved text, exactly. With a mention (o.threaded): their name at the start of the reply
// ("Ana, …", "@Ana …") becomes the mention, otherwise the mention goes in front; nothing else changes.
export function replyContent(text, o) {
  const t = s(text).replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!(o && o.threaded && HEX.test(s(o.person_id)) && s(o.person).trim())) return t;
  const [first, ...rest] = s(o.person).trim().split(/\s+/);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lead = new RegExp("^@?" + esc(first) + "(?:\\s+" + esc(rest.join(" ") || "\u0000") + ")?(?=[\\s,.:;!?-]|$)", "i");
  const mention = mentionOf(o.person, o.person_id);
  return lead.test(t) ? t.replace(lead, mention) : mention + " " + t;
}
// The job for an approved reply on a card that knows where it goes (cards made since 9 Dec carry the ids). Null
// when the card doesn't have them: then the extension types it into Skool's comment box, as before.
export function replyJob(o, reply, fallbackUrl, opts = {}) {
  const gid = s(o.gid), root = s(o.root_id);
  if (!HEX.test(gid) || !HEX.test(root) || !s(reply).trim()) return null;
  const thread = opts.thread != null ? opts.thread : THREAD_REPLIES, mention = opts.mention != null ? opts.mention : MENTION_REPLIES;
  const under = thread && HEX.test(s(o.parent_id)) && s(o.parent_id) !== root; // a reply under someone's comment
  const content = replyContent(reply, { threaded: mention, person: o.person, person_id: o.person_id }); // the reply's person, or the post's author for a comment on the post
  return {
    kind: "fetch", method: "POST", url: REPLY_URL, headers: { "content-type": "application/json" },
    body: { post_type: "comment", group_id: gid, root_id: root, parent_id: under ? s(o.parent_id) : root, metadata: { title: "", content: content + "\n", attachments: "", action: 0, video_ids: "" } },
    approved_item: s(o.n),
    meta: { step: "skool_reply", fallback: { kind: "skool_comment", url: fallbackUrl, text: s(reply) } },
  };
}
