// Slow-downs (20 Dec, Christopher: "detect if any social media platform is throttling or rate limiting, let the
// user know that we need to slow down and tell them the new numbers they've slowed down to").
//
// A warning from a site (HTTP 429, a "you're temporarily blocked" / "try again later" page, a rate-limit error from
// the site's own data) moves that member's channel one level slower:
//   level 1: paused 12 hours, then half the reading and posting
//   level 2: paused 24 hours, then a quarter
// After 7 days with no new warning it steps back up one level. The member gets one email per warning with the new
// numbers, and the run notes say why a channel was skipped.
const s = (x) => (x == null ? "" : String(x));
const H = 36e5;
export const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
export const LEVELS = [
  { factor: 1, hold_h: 0 },
  { factor: 0.5, hold_h: 12 },
  { factor: 0.25, hold_h: 24 },
];
export const RECOVER_DAYS = 7;
// The same numbers as src/account.js POST_PER_DAY and src/sweep.js FB_DATA (kept here to avoid an import loop).
export const BASE_POSTS = { instagram: 5, facebook: 10 };
export const BASE_PAUSE_S = 3.5; // average pause between Facebook data batches (FB_DATA.pause 2.5–4.5 s)

// What a site says when it wants you to slow down. Distinctive wording only: page text is checked only when the page
// is short (a block page, not a feed where someone happens to write "try again later").
const SIGNS = {
  facebook: [/you'?re temporarily blocked/i, /misusing this feature by going too fast/i, /we limit how often you can/i, /you can'?t use this feature right now/i, /rate limit(ed)? exceeded/i, /please reduce the amount of data you'?re asking for/i],
  instagram: [/we limit how often you can do certain things/i, /we restrict certain activity to protect our community/i, /action blocked/i, /please wait a few minutes before you try again/i, /try again later/i],
  linkedin: [/you'?ve reached the commercial use limit/i, /we'?ve restricted your account/i, /too many requests/i, /request limit/i],
  youtube: [/unusual traffic from your computer network/i, /too many requests/i],
  skool: [/too many requests/i, /rate limit/i],
  substack: [/too many requests/i, /rate limit/i],
};
const ANY = [/\b429\b.*too many/i, /rate.?limit/i, /too many requests/i, /paused after a warning from/i];

// r: one result from the extension ({status, error, body}). Returns the warning in a few words, or "".
export function throttleSign(ch, r) {
  if (!r) return "";
  if (+r.status === 429 || +r.status === 999) return `${LABEL[ch] || ch} answered "too many requests" (${r.status})`;
  const signs = (SIGNS[ch] || []).concat(ANY);
  const hit = (t) => { const x = s(t); for (const re of signs) { const m = re.exec(x); if (m) return m[0]; } return ""; };
  let h = hit(r.error);
  if (h) return `${LABEL[ch] || ch} said "${h}"`;
  let pg = null; try { pg = JSON.parse(s(r.body)); } catch { pg = null; }
  if (pg && typeof pg === "object") {
    for (const k of ["fbdata", "igdata", "ytdata"]) if (pg[k] && pg[k].error && (h = hit(pg[k].error))) return `${LABEL[ch] || ch} said "${h}"`;
    const text = s(pg.text);
    if (text && text.length < 2500 && (h = hit(text))) return `${LABEL[ch] || ch} showed "${h}"`;
  }
  return "";
}

// The member's current level for a channel (stepping back up after RECOVER_DAYS quiet days).
export function levelOf(st, ch, nowMs = Date.now()) {
  const t = (st && st.throttle && st.throttle[ch]) || null;
  if (!t || !t.level) return { level: 0, factor: 1, held_until: 0 };
  const quietDays = (nowMs - Date.parse(t.at || 0)) / (24 * H);
  const level = Math.max(0, t.level - Math.floor(quietDays / RECOVER_DAYS));
  const until = Date.parse(t.until || 0) || 0;
  return { level, factor: LEVELS[level].factor, held_until: until > nowMs ? until : 0, why: s(t.why) };
}
// The numbers at a level: base n → n × factor, at least 1.
export const scaled = (n, factor) => Math.max(1, Math.floor(n * factor));
export function postsPerDay(st, ch, nowMs = Date.now()) {
  const base = BASE_POSTS[ch];
  if (!base) return base;
  const L = levelOf(st, ch, nowMs);
  return L.held_until ? 0 : scaled(base, L.factor);
}

// Called when a warning comes in: one level slower (at most level 2), held for that level's hours. Returns the new
// throttle entry, or null when this warning is part of a slow-down already under way (same hold).
export function bump(st, ch, why, nowMs = Date.now()) {
  st.throttle = st.throttle || {};
  const cur = levelOf(st, ch, nowMs);
  if (cur.held_until) return null; // already paused for this: one email per slow-down, not per page
  const level = Math.min(LEVELS.length - 1, cur.level + 1);
  const entry = { level, at: new Date(nowMs).toISOString(), until: new Date(nowMs + LEVELS[level].hold_h * H).toISOString(), why: s(why).slice(0, 200) };
  st.throttle[ch] = entry;
  return entry;
}

// Apply the member's slow-downs to a run's jobs: paused channels read nothing; slowed channels read fewer places
// (their own pages, posts and messages always first), scroll less and pause longer between Facebook batches.
// Returns {jobs, held: {ch: untilISO}, cut: {ch: {from, to}}}.
export function slowJobs(jobs, st, nowMs = Date.now()) {
  const held = {}, cut = {}, out = [], seen = {};
  const total = {};
  for (const j of jobs) { const ch = j.meta && j.meta.ch; if (ch && !(j.meta && j.meta.home)) total[ch] = (total[ch] || 0) + 1; }
  for (const j of jobs) {
    const ch = s(j.meta && j.meta.ch);
    const L = levelOf(st, ch, nowMs);
    if (!ch || (!L.level && !L.held_until) || j.via === "cloud" || j.via === "ss") { out.push(j); continue; }
    if (L.held_until) { held[ch] = new Date(L.held_until).toISOString(); continue; }
    if (!(j.meta && j.meta.home)) {
      const max = scaled(total[ch], L.factor);
      seen[ch] = (seen[ch] || 0) + 1;
      cut[ch] = { from: total[ch], to: max };
      if (seen[ch] > max) continue;
    }
    const k = { ...j };
    if (k.scrolls) k.scrolls = Math.max(1, Math.round(k.scrolls * L.factor));
    if (k.fbdata) k.fbdata = { ...k.fbdata, pause: (k.fbdata.pause || [2500, 4500]).map((x) => Math.round(x / L.factor)), max: Math.max(10, Math.round((k.fbdata.max || 40) * L.factor)) };
    out.push(k);
  }
  return { jobs: out, held, cut };
}

const when = (iso, tz) => { try { return new Date(iso).toLocaleString("en-US", { timeZone: tz || "Europe/Rome", weekday: "short", hour: "numeric", minute: "2-digit" }); } catch { return iso; } };
// The email: what the site said, the pause, and the new numbers next to the old ones.
export function slowEmail(ch, entry, { reads = 0, tz = "" } = {}) {
  const site = LABEL[ch] || ch;
  const f = LEVELS[entry.level].factor;
  const rows = [];
  if (reads) rows.push([`${site} places read each run`, reads, scaled(reads, f)]);
  if (BASE_POSTS[ch]) rows.push([`${site} replies posted for you each day`, BASE_POSTS[ch], scaled(BASE_POSTS[ch], f)]);
  if (ch === "facebook") rows.push(["Pause between Facebook pages", `about ${BASE_PAUSE_S} seconds`, `about ${Math.round(BASE_PAUSE_S / f)} seconds`]);
  rows.push([`Page scrolling on ${site}`, "normal", f === 0.5 ? "half" : "a quarter"]);
  const subject = `Chime In slowed down on ${site}`;
  const lead = `${site} asked us to slow down, so Chime In did.`;
  const said = entry.why ? `${entry.why}.` : "";
  const pause = `Chime In won't read or post on ${site} until ${when(entry.until, tz)} (${LEVELS[entry.level].hold_h} hours). After that it carries on at the new, slower pace:`;
  const after = `Your other channels carry on as normal. If ${site} stays quiet for ${RECOVER_DAYS} days, Chime In steps back up by itself. Nothing for you to do. If you see a warning when you open ${site} yourself, follow what it asks.`;
  const text = `${lead} ${said}\n\n${pause}\n\n${rows.map(([a, b, c]) => `- ${a}: ${c} (was ${b})`).join("\n")}\n\n${after}`;
  const esc = (x) => s(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<p style="font-size:17px"><b>${esc(lead)}</b> ${esc(said)}</p><p>${esc(pause)}</p><table style="border-collapse:collapse;font-size:15px"><tr><th style="text-align:left;padding:4px 12px 4px 0"></th><th style="text-align:left;padding:4px 12px">Now</th><th style="text-align:left;padding:4px 12px;color:#888">Before</th></tr>${rows.map(([a, b, c]) => `<tr><td style="padding:4px 12px 4px 0">${esc(a)}</td><td style="padding:4px 12px"><b>${esc(c)}</b></td><td style="padding:4px 12px;color:#888">${esc(b)}</td></tr>`).join("")}</table><p>${esc(after)}</p>`;
  return { subject, text, html };
}

// A result came back: if it's a warning, slow that channel down, hold its waiting jobs and email the member once.
export async function noteThrottle(env, m, row, r, chOf) {
  let job = {}; try { job = JSON.parse(s(row && row.job)); } catch {}
  const ch = s(job.meta && job.meta.ch) || chOf(job.url);
  if (!ch) return null;
  const why = throttleSign(ch, r);
  if (!why) return null;
  const db = env.DB;
  const ms = await db.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first().catch(() => null);
  let st; try { st = JSON.parse((ms && ms.json) || "{}"); } catch { st = {}; }
  const entry = bump(st, ch, why);
  if (!entry) return null;
  await db.prepare("UPDATE member_settings SET json=?, updated=? WHERE member_id=?").bind(JSON.stringify(st), new Date().toISOString(), m.id).run();
  // How many places this run planned on that site (the "before" number for reads).
  let reads = 0;
  if (/^sweep:/.test(s(row.batch))) {
    const all = (await db.prepare("SELECT job FROM ext_jobs WHERE member_id=? AND batch=?").bind(m.id, row.batch).all().catch(() => ({ results: [] }))).results || [];
    reads = all.filter((x) => { try { const j = JSON.parse(x.job); return (s(j.meta && j.meta.ch) || chOf(j.url)) === ch && !(j.meta && j.meta.home); } catch { return false; } }).length;
  }
  // This site's waiting reads in this run stop here (posts the member approved wait for the pause to end).
  if (/^sweep:/.test(s(row.batch))) {
    const left = (await db.prepare("SELECT id, job FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(m.id, row.batch).all().catch(() => ({ results: [] }))).results || [];
    const ids = left.filter((x) => { try { const j = JSON.parse(x.job); return (s(j.meta && j.meta.ch) || chOf(j.url)) === ch; } catch { return false; } }).map((x) => x.id);
    // The run notes and email say why (not "was your computer asleep?").
    const runId = s(row.batch).slice(6);
    const run = await db.prepare("SELECT stats FROM sweep_runs WHERE id=?").bind(runId).first().catch(() => null);
    if (run) { let rs; try { rs = JSON.parse(run.stats || "{}"); } catch { rs = {}; } rs.ch = rs.ch || {}; const c = rs.ch[ch] || (rs.ch[ch] = { read: 0, failed: 0, found: 0, kept: 0, dropped: {} }); c.dropped = c.dropped || {}; c.dropped[`paused: ${LABEL[ch] || ch} asked us to slow down`] = 1; await db.prepare("UPDATE sweep_runs SET stats=? WHERE id=?").bind(JSON.stringify(rs), runId).run().catch(() => {}); }
    if (ids.length) await db.batch(ids.map((id) => db.prepare("UPDATE ext_jobs SET status='failed', result=?, done_at=? WHERE id=? AND member_id=?").bind(JSON.stringify({ ok: false, error: "skipped: " + (LABEL[ch] || ch) + " asked us to slow down" }), new Date().toISOString(), id, m.id))).catch(() => {});
  }
  const u = await db.prepare("SELECT email FROM members WHERE id=?").bind(m.id).first().catch(() => null);
  if (u && u.email && env.RESEND_API_KEY) {
    const e = slowEmail(ch, entry, { reads, tz: st.timezone });
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>", to: [u.email], subject: e.subject, text: `${e.text}\n\nChime In by Dreamtech`, html: `${e.html}<p style="color:#888">Chime In by Dreamtech</p>` }),
    }).catch(() => {});
  }
  return { ch, ...entry, reads };
}
