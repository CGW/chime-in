// Skool in the cloud (8 Dec 2026, Christopher: "could we share a login with Skoolgrades?" … "the Skool channel
// is just there"). Skool jobs (reading group feeds, comments, messages; approved likes and DMs) run on the server
// through Skoolgrades, which makes the call with the owner's stored Skool session. The session never leaves
// Skoolgrades (CGW/skoolgrades app/api/partner/chimein/skool: allowlist, daily caps, write gate and health).
//
// Who: members whose Skoolgrades account (same email) has a connected Skool session, with the Skool cloud switch on
// (settings.skool_cloud: owners on by default, others opt in on Channels). No session → their Skool jobs go back
// to the Chrome extension, as before.
// When: queueJobs marks their Skool jobs via:"cloud"; the extension never gets those; cloudTick (cron, every
// minute, and right after a run starts) runs them in batches of 6 and stores results exactly like the extension's.

const s = (x) => (x == null ? "" : String(x));
const now = () => new Date().toISOString();
export const PARTNER_URL = "https://www.skoolgrades.com/api/partner/chimein/skool";
// What Skoolgrades accepts (keep in step with its allowlist). Typing a comment into Skool's box stays on the extension.
const CLOUD_RE = [
  /^https:\/\/www\.skool\.com\/[a-z0-9-]{2,80}(\?p=\d{1,3})?$/,
  /^https:\/\/api2\.skool\.com\/posts\/[0-9a-f]{32}\/comments\?group-id=[0-9a-f]{32}&limit=\d{1,2}&pinned=(true|false)$/,
  /^https:\/\/api2\.skool\.com\/self\/chat-channels\?offset=\d{1,3}&limit=\d{1,2}&last=true&unread-only=(true|false)$/,
  /^https:\/\/api2\.skool\.com\/channels\/[0-9a-f]{32}\/messages\?after=1$/,
  /^https:\/\/api2\.skool\.com\/posts\/[0-9a-f]{32}\/vote$/,
  /^https:\/\/api2\.skool\.com\/channels\/[0-9a-f]{32}\/messages(\?ct=wdm)?$/,
];
export const cloudable = (job) => job && job.kind === "fetch" && CLOUD_RE.some((re) => re.test(s(job.url)));

// Is Skool in the cloud on for this member? (settings.skool_cloud true/false; unset = on for owners.)
export async function skoolCloudOn(env, memberId) {
  if (!env.CHIMEIN_PARTNER_KEY) return false;
  const r = await env.DB.prepare("SELECT m.access, ms.json FROM members m LEFT JOIN member_settings ms ON ms.member_id=m.id WHERE m.id=?").bind(memberId).first().catch(() => null);
  if (!r) return false;
  let st = {};
  try { st = JSON.parse(r.json || "{}"); } catch {}
  if (st.skool_cloud_state === "none" && st.skool_cloud_state_at && Date.now() - Date.parse(st.skool_cloud_state_at) < 6 * 3600e3) return false; // no Skoolgrades session: retry in 6 h
  if (st.skool_cloud === true) return true;
  if (st.skool_cloud === false) return false;
  return r.access === "owner";
}

async function setState(env, memberId, state) {
  const r = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(memberId).first().catch(() => null);
  let st = {};
  try { st = JSON.parse((r && r.json) || "{}"); } catch {}
  if (st.skool_cloud_state === state && state !== "none") return;
  st.skool_cloud_state = state; st.skool_cloud_state_at = now();
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(memberId, JSON.stringify(st), now()).run().catch(() => {});
}

// Run pending cloud jobs, oldest first, until the time budget is spent. Returns how many ran.
export async function cloudTick(env, budgetMs = 50_000, memberId = null) {
  if (!env.CHIMEIN_PARTNER_KEY) return 0;
  const t0 = Date.now();
  const { saveResult } = await import("./work.js");
  let ran = 0;
  while (Date.now() - t0 < budgetMs) {
    const q = memberId
      ? env.DB.prepare(`SELECT id, member_id, batch, job FROM ext_jobs WHERE status='pending' AND member_id=? AND job LIKE '%"via":"cloud"%' ORDER BY created LIMIT 6`).bind(memberId)
      : env.DB.prepare(`SELECT id, member_id, batch, job FROM ext_jobs WHERE status='pending' AND job LIKE '%"via":"cloud"%' ORDER BY created LIMIT 30`);
    const rows = (await q.all().catch(() => ({ results: [] }))).results || [];
    if (!rows.length) break;
    const mid = rows[0].member_id;
    const mine = rows.filter((r) => r.member_id === mid).slice(0, 6);
    const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(mid).first();
    if (!m) { await env.DB.batch(mine.map((r) => env.DB.prepare("UPDATE ext_jobs SET status='failed', done_at=? WHERE id=?").bind(now(), r.id))); continue; }
    await env.DB.batch(mine.map((r) => env.DB.prepare("UPDATE ext_jobs SET status='sent', sent_at=?, tries=tries+1 WHERE id=? AND status='pending'").bind(now(), r.id)));
    const jobs = mine.map((r) => { try { return JSON.parse(r.job); } catch { return {}; } });
    const ops = jobs.map((j) => { let body = j.body; if (typeof body === "string") { try { body = JSON.parse(body); } catch {} } return { method: j.method || "GET", url: j.url, ...(body !== undefined && body !== "" ? { body } : {}) }; });
    let res = null;
    try {
      const r = await fetch(PARTNER_URL, { method: "POST", headers: { authorization: "Bearer " + env.CHIMEIN_PARTNER_KEY, "content-type": "application/json" }, body: JSON.stringify({ email: m.email, ops }) });
      res = await r.json().catch(() => null);
      if (!r.ok && !(res && res.reason)) res = { ok: false, reason: "http " + r.status };
    } catch (e) { res = { ok: false, reason: "network: " + s(e && e.message).slice(0, 120) }; }
    if (!res || res.ok === false) {
      // No Skoolgrades session (or not set up): hand these back to the extension and stop trying for a while.
      const reason = s(res && res.reason);
      if (reason === "no_session" || reason === "not_configured" || reason === "unauthorized") await setState(env, mid, "none");
      await env.DB.batch(mine.map((r, i) => env.DB.prepare("UPDATE ext_jobs SET status='pending', job=?, tries=0 WHERE id=?").bind(JSON.stringify({ ...jobs[i], via: undefined, cloud_failed: reason || "cloud unavailable" }), r.id)));
      if (memberId) break; else continue;
    }
    await setState(env, mid, "ok");
    const { meterEnv, flushMeter } = await import("./compare.js");
    const menv = meterEnv(env, mid); // AI cost of reading these results counts toward the member's credits
    for (let i = 0; i < mine.length; i++) {
      const out = (res.results || [])[i] || { ok: false, error: "no answer" };
      // Over the daily cloud cap, or a write Skoolgrades won't make right now: the extension does it instead.
      if (!out.ok && /^(daily_cap|write_refused|skipped)/.test(s(out.error))) {
        await env.DB.prepare("UPDATE ext_jobs SET status='pending', job=?, tries=0 WHERE id=?").bind(JSON.stringify({ ...jobs[i], via: undefined, cloud_failed: s(out.error).slice(0, 120) }), mine[i].id).run();
        continue;
      }
      const r = out.ok ? { id: mine[i].id, ok: true, status: out.status, body: s(out.body) } : { id: mine[i].id, ok: false, status: out.status || 0, error: s(out.error) || "failed" };
      try { await saveResult(menv, m, r); } catch (e) { console.warn("cloud save", e && e.message); }
      ran++;
    }
    await flushMeter(menv).catch(() => {});
  }
  return ran;
}
