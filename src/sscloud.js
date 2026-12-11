// Substack in the cloud (S757): Substack's public JSON, read by our server, so Substack needs no Chrome.
//
// What: a member's own publication (comments waiting on their recent posts) and the Substack writers on their
// Targets (recent posts and their comments). The Notes feed is personal (needs their sign-in), so it stays on the
// extension.
// How: sweepJobs (src/sweep.js) queues these reads with via:"ss"; the extension never takes them; ssTick (cron,
// every minute) fetches them one at a time at a calm pace and hands each answer to saveResult like any other
// result. Calls: a writer's profile (substack.com/api/v1/user/<handle>/public_profile) → their publication's
// archive (<pub>/api/v1/archive) → each fresh post's comments (<pub>/api/v1/post/<id>/comments).
// If Substack refuses our server (403/429, or not JSON), the read goes to the extension instead (job.fallback),
// as before; publications on their own domain have no fallback (the extension only reads substack.com).

const s = (v) => (v == null ? "" : String(v));
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const SS_UA = "Mozilla/5.0 (compatible; ChimeIn/1.0; reads public Substack pages for a subscriber)";
export const SS_PAUSE_MS = [1500, 3000]; // between calls: a calm pace, never a burst
const STUCK_MS = 5 * 60 * 1000;
let pause = () => sleep(SS_PAUSE_MS[0] + Math.random() * (SS_PAUSE_MS[1] - SS_PAUSE_MS[0]));
export function setSsPauseForTests(fn) { pause = fn; }

// "https://jane.substack.com/..." or "https://janedoe.com/..." → "https://jane.substack.com"; substack.com itself → "".
export function ssBase(u) {
  try {
    const x = new URL(s(u));
    if (x.protocol !== "https:" || /^(www\.)?substack\.com$/i.test(x.hostname) || !/\./.test(x.hostname)) return "";
    return "https://" + x.hostname.toLowerCase();
  } catch { return ""; }
}
// "https://substack.com/@jane" (or "@jane") → "jane"
export function ssHandle(u) {
  const m = /^(?:https:\/\/(?:www\.)?substack\.com\/)?@([A-Za-z0-9_.-]{1,60})\/?$/.exec(s(u).trim());
  return m ? m[1] : "";
}
// The first cloud read for a publication or writer; fallback = the extension's page job (or null).
export function ssStart(url, meta, fallback) {
  const base = ssBase(url), h = ssHandle(url);
  const fb = fallback && /^https:\/\/([a-z0-9-]+\.)?substack\.com\//i.test(s(fallback.url)) ? fallback : undefined;
  if (base) return { kind: "fetch", via: "ss", url: base + "/api/v1/archive?sort=new&limit=12", fallback: fb, meta: { ...meta, step: "ss_archive", base } };
  if (h) return { kind: "fetch", via: "ss", url: "https://substack.com/api/v1/user/" + h + "/public_profile", fallback: fb, meta: { ...meta, step: "ss_profile" } };
  return fb || null;
}
// A writer's profile → their publication's address.
export function ssPubOf(profile) {
  const p = profile && (profile.primaryPublication || (profile.publicationUsers || []).map((x) => x && x.publication).find(Boolean));
  if (!p) return "";
  if (p.custom_domain && !p.custom_domain_optional) return "https://" + s(p.custom_domain).replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return p.subdomain ? "https://" + s(p.subdomain) + ".substack.com" : "";
}

async function claim(env, id) {
  const r = await env.DB.prepare("UPDATE ext_jobs SET status='sent', sent_at=?, tries=tries+1 WHERE id=? AND status='pending'").bind(now(), id).run();
  return !!(r && r.meta && r.meta.changes);
}
// To the extension (Substack refused us), or failed when there is no extension version of this read.
async function giveUp(env, m, row, job, why, saveResult) {
  if (job.fallback) {
    const j = { ...job.fallback, meta: job.fallback.meta || job.meta, cloud_failed: s(why).slice(0, 120) };
    await env.DB.prepare("UPDATE ext_jobs SET status='pending', job=?, tries=0 WHERE id=?").bind(JSON.stringify(j), row.id).run();
    return;
  }
  await saveResult(env, m, { id: row.id, ok: false, status: 0, error: why });
}

// Run waiting Substack reads, oldest first, until the time budget is spent. Returns how many ran.
export async function ssTick(env, budgetMs = 40_000, memberId = null, opts = {}) {
  const t0 = Date.now();
  const { saveResult } = await import("./work.js");
  // A read that never came back (a crash mid-tick): try it again after 5 minutes, 3 tries in all.
  await env.DB.prepare(`UPDATE ext_jobs SET status='pending' WHERE status='sent' AND sent_at<? AND tries<3 AND job LIKE '%"via":"ss"%'`).bind(new Date(Date.now() - STUCK_MS).toISOString()).run().catch(() => {});
  let ran = 0, first = true;
  const blocked = new Set(); // hosts that refused us this tick
  while (Date.now() - t0 < budgetMs) {
    const q = memberId
      ? env.DB.prepare(`SELECT id, member_id, batch, job, tries FROM ext_jobs WHERE status='pending' AND member_id=? AND job LIKE '%"via":"ss"%' ORDER BY created LIMIT 20`).bind(memberId)
      : env.DB.prepare(`SELECT id, member_id, batch, job, tries FROM ext_jobs WHERE status='pending' AND job LIKE '%"via":"ss"%' ORDER BY created LIMIT 20`);
    const rows = ((await q.all().catch(() => ({ results: [] }))).results) || [];
    if (!rows.length) break;
    let did = 0;
    for (const row of rows) {
      if (Date.now() - t0 >= budgetMs) break;
      let job = {}; try { job = JSON.parse(row.job); } catch {}
      const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(row.member_id).first();
      if (!m) { await env.DB.prepare("UPDATE ext_jobs SET status='failed', done_at=? WHERE id=?").bind(now(), row.id).run(); continue; }
      let host = ""; try { host = new URL(s(job.url)).hostname; } catch {}
      if (blocked.has(host)) continue; // refused us this tick: the next tick tries again
      if (!(await claim(env, row.id))) continue; // another tick took it
      if (!first) await pause();
      first = false;
      let r;
      try {
        const res = await fetch(job.url, { headers: { accept: "application/json", "user-agent": SS_UA }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
        const body = await res.text();
        const json = /^\s*[[{]/.test(body);
        if (res.status === 403 || res.status === 429 || res.status === 503 || (res.ok && !json)) {
          blocked.add(host);
          if (opts.trace) opts.trace.push(`${res.status} ${host} (refused)`);
          // "Too many requests" from Substack is usually brief (11 Dec: two 429s, the same reads fine a minute
          // later): try again at the next tick, 3 tries in all, then the extension (or fail).
          if ((res.status === 429 || res.status === 503) && (row.tries || 0) + 1 < 3) await env.DB.prepare("UPDATE ext_jobs SET status='pending' WHERE id=?").bind(row.id).run();
          else await giveUp(env, m, row, job, `Substack answered ${res.status}${res.ok ? " (not data)" : ""}`, saveResult);
          did++; continue;
        }
        r = res.ok ? { id: row.id, ok: true, status: res.status, body: body.slice(0, 1_500_000) } : { id: row.id, ok: false, status: res.status, error: `couldn't read (Substack answered ${res.status})` };
      } catch (e) {
        r = { id: row.id, ok: false, status: 0, error: "no answer from Substack: " + s(e && e.message).slice(0, 80) };
      }
      if (opts.trace) opts.trace.push(`${r.ok ? "ok" : "fail"} ${s(job.meta && job.meta.step)} ${host}`);
      const { meterEnv, flushMeter } = await import("./compare.js");
      const menv = meterEnv(env, m.id); // AI cost of reading these results counts toward the member's credits
      try { await saveResult(menv, m, r); } catch (e) { console.warn("ss save", e && e.message); }
      await flushMeter(menv).catch(() => {});
      ran++; did++;
    }
    if (!did) break;
  }
  return ran;
}
