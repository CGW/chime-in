// Groups picked for you (8 Dec 2026, Christopher: "What's the point of scanning all the communities if it doesn't
// narrow it down. Skool and FB for sure need a scan, no approval necessary. Literally the AI unchecks group boxes it
// doesn't find relevant." Also: recheck daily for newly joined groups).
//
// 1. Score: every Skool and Facebook group they've joined gets a 0-10 fit score against their SOT (business, themes,
//    offers), once per group, up to 80 groups per Haiku call (about 1 credit each). New groups are scored when they
//    first show up (the extension re-reads both group lists once a day, about an hour before the run).
// 2. Decide: the Targets ticks for Skool and Facebook are set by the AI, no approval: groups scoring FIT_MIN or more
//    are ticked (Facebook: the best FB_AUTO, since every ticked Facebook group is read every run), the rest unticked.
//    Their own word wins: a group they untick stays off (settings.unwatch), one they tick stays on (keep_watch).
// 3. Learn: a pick read DEAD_READS times without one card is dropped and the next-best group takes its place.
// Groups they run are home spaces, never picked. Typed ids (hashtags, accounts) are left alone.

const s = (x) => (x == null ? "" : String(x));
export const FB_AUTO = 15;
export const FIT_MIN = 6;
// Facebook judges from the group name only, so it fills up to FB_AUTO with the best groups scoring FB_MIN or more.
export const FB_MIN = 4;
const MIN = { facebook: FB_MIN, skool: 5 };
export const DEAD_READS = 3;
const AUTO_CHANNELS = ["facebook", "skool"];
const CAP = { facebook: FB_AUTO, skool: 80 };

// Columns: see WORK_MIGRATIONS in src/work.js (member_groups.fit, member_sweeps.reads/found, devices.groups_req).

async function sot(env, memberId) {
  const r = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(memberId).first().catch(() => null);
  return s(r && r.content);
}

// Score the groups that have no score yet. Returns how many were scored.
export async function scoreGroups(env, m) {
  if (!env.ANTHROPIC_API_KEY) return 0;
  const db = env.DB;
  const rows = (await db.prepare(`SELECT channel, group_id, name, about FROM member_groups WHERE member_id=? AND channel IN (${AUTO_CHANNELS.map(() => "?").join(",")}) AND (fit IS NULL OR fit<0) AND COALESCE(admin,0)=0 LIMIT 800`).bind(m.id, ...AUTO_CHANNELS).all().catch(() => ({ results: [] }))).results || [];
  if (!rows.length) return 0;
  const notes = (await sot(env, m.id)).slice(0, 3500);
  if (!notes.trim()) return 0; // no themes yet (setup not done): score later
  const { call } = await import("./compare.js");
  let done = 0;
  for (let i = 0; i < rows.length; i += 80) {
    const part = rows.slice(i, i + 80);
    const list = part.map((g, n) => `${n + 1}. ${s(g.name).slice(0, 120)}${g.about ? " — " + s(g.about).slice(0, 160) : ""}`).join("\n");
    const sys = "You decide which online groups a business owner should spend time in, answering people's questions and occasionally mentioning their offer. First work out from their notes WHO their customers are (e.g. a coach for pet photographers: the customers are photographers, beginners included). Score each group 0-10 for how likely its members are those customers AND post questions this person can genuinely help with. 8-10: open, active discussion groups full of their customers asking for help (big general groups of their customers count, even when the name doesn't match their niche word for word). 5-7: related audience or a narrower slice. 0-3: groups that are closed, archived or paused; one-off events, conferences, summits, challenges or socials (especially with a past year in the name); course, program or premium-member alumni groups; vendor, product, award or contest groups; local buy/sell, family, school, hobby, fan or meme groups; groups run by direct competitors to promote themselves. Judge from the name (and description if given). Answer one line per group, exactly '<number>|<score>', nothing else.";
    let text = "";
    try { text = (await call(env, "haiku", sys, `THE PERSON (their notes):\n${notes}\n\nGROUPS:\n${list}`)).text; } catch (e) { console.warn("scoreGroups", e && e.message); break; }
    const scores = new Map();
    for (const line of text.split("\n")) { const mm = line.match(/^\s*(\d+)\s*\|\s*(\d+)/); if (mm) scores.set(+mm[1], Math.min(10, Math.max(0, +mm[2]))); }
    const stmts = part.map((g, n) => db.prepare("UPDATE member_groups SET fit=? WHERE member_id=? AND channel=? AND group_id=?").bind(scores.has(n + 1) ? scores.get(n + 1) : 0, m.id, g.channel, g.group_id));
    await db.batch(stmts);
    done += part.length;
  }
  return done;
}

// Names that say the group is over: never auto-picked (10 Dec, Ina's picks included "Pet Photographers Mastermind
// (closed)" and "2023 Pet Photographers Conference"). Their own ticks still win.
export function deadName(name) {
  const n = s(name).toLowerCase();
  if (/\b(closed|archived|inactive|paused|no longer active|old group|moved to)\b/.test(n)) return true;
  const yr = (n.match(/\b20\d\d\b/g) || []).map(Number);
  const event = /(conference|summit|challenge|bootcamp|boot camp|event|workshop|masterclass|social|launch|cohort|round|intake|live)\b/.test(n);
  return event && yr.length > 0 && Math.max(...yr) < new Date().getFullYear();
}

// Set the Skool and Facebook ticks from the scores. Saves and returns the settings.
export async function autoPick(env, m, st) {
  const db = env.DB;
  const next = JSON.parse(JSON.stringify(st || {}));
  for (const k of ["watch", "auto_watch", "unwatch", "auto_dropped", "keep_watch"]) next[k] = next[k] || {};
  for (const p of AUTO_CHANNELS) {
    // S759: Facebook's last-visit time is only a tie-breaker: among groups that fit equally well, the ones they
    // open come first. Nothing is skipped for not being visited (Christopher: they may have joined a group exactly
    // because their customers are there, and never open it themselves: that's the group Chime In should cover).
    const groups = ((await db.prepare("SELECT group_id, name, fit, COALESCE(last_visit,0) AS last_visit FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0 ORDER BY fit DESC, last_visit DESC, members DESC, name").bind(m.id, p).all().catch(() => db.prepare("SELECT group_id, name, fit FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0 ORDER BY fit DESC, members DESC, name").bind(m.id, p).all()).catch(() => ({ results: [] }))).results || []);
    // 0.8.5 Your groups: a confirmed group gone from their joined list is unconfirmed, and named once in the next run
    // email (confirmed_lost). Only when we hold a list for this site (a partial re-read never deletes rows: src/ext.js).
    if (groups.length && next.confirmed && (next.confirmed[p] || []).length) {
      const have = new Set(groups.map((g) => String(g.group_id)));
      const gone = next.confirmed[p].map(String).filter((id) => !have.has(id));
      if (gone.length) {
        next.confirmed_lost = (next.confirmed_lost || []).concat(gone.map((id) => ({ platform: p, id, name: String(((next.confirmed_names || {})[p] || {})[id] || id) }))).slice(-20);
        next.confirmed[p] = next.confirmed[p].map(String).filter((id) => have.has(id));
        next.keep_watch[p] = (next.keep_watch[p] || []).map(String).filter((id) => !gone.includes(id));
        next.watch[p] = (next.watch[p] || []).map(String).filter((id) => !gone.includes(id));
      }
    }
    if (!groups.some((g) => g.fit != null && g.fit >= 0)) continue; // nothing scored yet: leave their ticks as they are
    const known = new Set(groups.map((g) => String(g.group_id)));
    // Confirmed groups (their own pick) always stay watched and fill the site's room first; picks fill what's left.
    const keep = [...new Set(((next.confirmed || {})[p] || []).map(String).concat((next.keep_watch[p] || []).map(String)))];
    const no = new Set((next.unwatch[p] || []).map(String).concat((next.home || {})[p] || []).map(String));
    const oldAuto = new Set((next.auto_watch[p] || []).map(String));
    // Learn: picks that keep giving nothing make room (never their own ticks).
    const dead = new Set(((await db.prepare("SELECT group_id FROM member_sweeps WHERE member_id=? AND platform=? AND COALESCE(reads,0)>=? AND COALESCE(found,0)=0").bind(m.id, p, DEAD_READS).all().catch(() => ({ results: [] }))).results || []).map((r) => String(r.group_id)));
    const dropped = new Set((next.auto_dropped[p] || []).map(String));
    for (const id of oldAuto) if (dead.has(id) && !keep.includes(id)) dropped.add(id);
    next.auto_dropped[p] = [...dropped].slice(-300);
    const room = Math.max(0, CAP[p] - keep.filter((id) => known.has(id)).length);
    const picks = groups.filter((g) => g.fit >= MIN[p] && !deadName(g.name)).map((g) => String(g.group_id)).filter((id) => !no.has(id) && !dropped.has(id) && !keep.includes(id)).slice(0, room);
    const typed = (next.watch[p] || []).map(String).filter((id) => !known.has(id) && !no.has(id));
    next.watch[p] = [...new Set(keep.filter((id) => !no.has(id)).concat(picks, typed))];
    next.auto_watch[p] = picks;
  }
  if (JSON.stringify(next) !== JSON.stringify(st || {})) {
    await db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
    return next;
  }
  return st;
}

// Targets page saved: what they untick stays off, what they tick stays on (the AI won't undo either).
export function rememberUnticks(cur, next) {
  for (const p of AUTO_CHANNELS) {
    if (!next.watch || !Array.isArray(next.watch[p])) continue;
    const before = new Set(((cur.watch || {})[p] || []).map(String));
    const now = new Set(next.watch[p].map(String));
    const gone = [...before].filter((id) => !now.has(id));
    const added = [...now].filter((id) => !before.has(id));
    const un = new Set(((cur.unwatch || {})[p] || []).map(String));
    const kw = new Set(((cur.keep_watch || {})[p] || []).map(String));
    for (const id of gone) { un.add(id); kw.delete(id); }
    for (const id of added) { kw.add(id); un.delete(id); }
    next.unwatch = { ...(cur.unwatch || {}), ...(next.unwatch || {}), [p]: [...un].slice(-500) };
    next.keep_watch = { ...(cur.keep_watch || {}), ...(next.keep_watch || {}), [p]: [...kw].slice(-500) };
    next.auto_watch = { ...(cur.auto_watch || {}), ...(next.auto_watch || {}), [p]: ((cur.auto_watch || {})[p] || []).filter((id) => !gone.includes(String(id))) };
  }
  return next;
}

// Once a day, about an hour before their run: ask the extension to re-read their Skool and Facebook group lists,
// so groups joined since yesterday are known (and scored) by run time. Facebook opens a small window for a minute.
export async function dailyGroupRecheck(env, memberId, st, day, nowMin, runMin) {
  if (nowMin < runMin - 60) return false;
  const db = env.DB;
  const devs = (await db.prepare("SELECT d.id, d.groups_req, d.recheck FROM devices d WHERE d.member_id=? ORDER BY d.last_seen DESC LIMIT 1").bind(memberId).all().catch(() => ({ results: [] }))).results || [];
  const d = devs[0];
  if (!d || s(d.groups_req) === day || s(d.recheck)) return false;
  const on = ((await db.prepare("SELECT channel FROM device_channels WHERE device_id=? AND enabled=1 AND state='ready' AND channel IN ('skool','facebook')").bind(d.id).all().catch(() => ({ results: [] }))).results || []).map((r) => r.channel);
  await db.prepare("UPDATE devices SET groups_req=?, recheck=? WHERE id=?").bind(day, on.length ? JSON.stringify({ channels: on, groups: true, disable: [], at: new Date().toISOString() }) : "", d.id).run();
  return on.length > 0;
}

// Targets page opened: anything left to score or pick? (then the page asks for a pick right away)
export async function needsPick(env, m, st) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM member_groups WHERE member_id=? AND channel IN ('skool','facebook') AND (fit IS NULL OR fit<0) AND COALESCE(admin,0)=0`).bind(m.id).first().catch(() => null);
  if (r && r.n > 0) return true;
  const any = await env.DB.prepare(`SELECT channel FROM member_groups WHERE member_id=? AND channel IN ('skool','facebook') GROUP BY channel`).bind(m.id).all().catch(() => ({ results: [] }));
  return (any.results || []).some((x) => !((st.auto_watch || {})[x.channel]));
}
