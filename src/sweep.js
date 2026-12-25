// Chime In app sweep (7 Dec 2026): a daily run with no Claude chat at all.
//
//   1. startSweep: builds today's plan (same plan the Claude run used) and queues reading jobs for the member's
//      Chrome extension, one batch per run ("sweep:<runId>").
//   2. The extension reads each page in their own browser with their own sign-ins and sends it back (/ext/work).
//   3. sweepResult: Chime In reads what came back. Skool comes as structured data (posts, comments, who answered);
//      Facebook, Instagram, LinkedIn, YouTube and Substack come as page text, and Haiku picks the posts out of it.
//      Haiku (Dreamtech's API key) picks what's worth answering and drafts in the member's voice; the blind
//      detector scores each draft and anything at 6+ is rewritten once.
//   4. Items are saved as ITEM lines in the Drafts note (the app shows them as cards). When the last job is in,
//      a summary per channel is saved: what was read, kept and dropped, and why nothing was found.
// Nothing is ever posted here. Posting only happens when the member clicks Approve in the app.

import { queueJobs, versionLess } from "./work.js";
import { ssStart, ssPubOf } from "./sscloud.js";
import { FRESH_DAYS, FRESH_MS, tooOld, OLD, NO_DATE } from "./fresh.js";
import { call, judge, system, REWRITE_AT, WARN_AT, humanize } from "./compare.js";
import { voiceFor, repeatOf } from "./memory.js";

export const SWEEP_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS sweep_runs (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, started TEXT, finished TEXT, status TEXT DEFAULT 'running', total INTEGER DEFAULT 0, stats TEXT DEFAULT '{}')`,
  `CREATE INDEX IF NOT EXISTS sweep_runs_member ON sweep_runs(member_id, started)`,
  `ALTER TABLE sweep_runs ADD COLUMN kind TEXT DEFAULT 'rerun'`,
];

const s = (x) => (x == null ? "" : String(x));
const now = () => new Date().toISOString();
const rid = () => "r_" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(36).padStart(2, "0")).join("");
const DAY = 864e5;
const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };

// ---------- 1. start ----------
// plan: the object chimein_today action "plan" returns (home, check_today, feeds, channels, threads_per_group, ...).
// What the 0.8.0 extension collects from a Facebook group while it scrolls (selectors live here, so a Facebook
// change is fixed on the server): each top post of the feed, its permalink and that link's text (the post's age).
// 0.8.3 (12 Dec): Facebook groups read from Facebook's own data in a background tab: no window, no scrolling, exact
// times and permalinks. On for the owner's account first, then for every member on 0.8.3+ (Christopher's yes, 15 Dec, S759).
export const FB_DATA_ALL = true;
export const FB_DATA = { max: 40, stop_days: FRESH_DAYS + 1, pause: [2500, 4500] };
// 0.8.3: an Instagram account name from a profile address or id ("@name", "name", "https://www.instagram.com/name/").
export function igUser(url, id) { const m = /instagram\.com\/([^/?#]+)/.exec(s(url)); return (m ? m[1] : s(id)).replace(/^@/, ""); }
export const FB_POSTS = { feed: '[role="feed"]', item: '[role="article"]', link: 'a[href*="/posts/"], a[href*="/permalink/"]', max: 40, steps: 30, pause: 1300, stop_days: FRESH_DAYS + 1 };
// "0.8.0" >= "0.7.1"
export const verAtLeast = (v, want) => !!s(v) && !versionLess(v, want);
// Which extension version a run plans for (S759, Ina: two browsers on, 0.8.3 and 0.8.2; the run went by the one that
// checked in last, 0.8.2, so her Facebook groups were read the old way in windows). The newest version among the
// browsers seen within an hour of the latest one; jobs that need it carry min_version, so only that browser takes them.
export function runVersion(browsers) {
  const b = (browsers || []).filter((x) => x && x.version);
  if (!b.length) return "";
  const top = Math.max(...b.map((x) => Date.parse(x.last_seen) || 0));
  return b.filter((x) => (Date.parse(x.last_seen) || 0) >= top - 3600e3).map((x) => s(x.version)).reduce((a, v) => (versionLess(a, v) ? v : a));
}
// YouTube Studio's comments inbox for the signed-in channel ("channel/UC" is Studio's own shortcut for it):
// Unresponded, newest first, videos + Shorts + posts. Checked in Christopher's Studio, 15 Dec 2026.
// Studio is its own site (studio.youtube.com): extensions from this version may open it (S759 test: 0.8.3 refused it
// as "not a Chime In site"). Older ones keep opening the newest videos.
export const YT_STUDIO_EXT = "0.8.5"; // S759 test on 0.8.4: Studio opens hidden but its comments list only draws in a visible tab → needs a Studio data reader (0.8.5)
export const YT_STUDIO_COMMENTS = "https://studio.youtube.com/channel/UC/comments/inbox?filter=" + encodeURIComponent(JSON.stringify([
  { name: "SORT_BY", value: "SORT_BY_NEWEST" },
  { name: "ENGAGED_STATUS", value: ["COMMENT_CATEGORY_NOT_ENGAGED"] },
  { name: "PARENT_ENTITY_CONTENT_TYPE", value: ["PARENT_ENTITY_CONTENT_TYPE_WATCH", "PARENT_ENTITY_CONTENT_TYPE_SHORT", "PARENT_ENTITY_CONTENT_TYPE_CREATOR_POST"] },
]));
// What the extension asks Studio for (0.8.5): Studio's own address and filter, sent as plain data with each job, so a
// change on YouTube's side is fixed here. Checked against Studio's own request, 21 Dec 2026 (Christopher's channel).
export const YT_STUDIO_API = "/youtubei/v1/comment/get_comments";
// Opened in the background tab: Studio's home (the channel/UC shortcut showed Studio's "Oops" page there, 21 Dec test).
export const YT_STUDIO_HOME = "https://studio.youtube.com/";
export function ytStudioJob(max = 50) {
  return { mode: "studio_comments", max, path: YT_STUDIO_API, fields: { sortOrder: "NEWEST", searchQuery: "", maxReplies: 10, moderationState: "PUBLISHED", commentsFilter: { sortBy: "SORT_BY_NEWEST", commentCategoryIn: { values: ["COMMENT_CATEGORY_NOT_ENGAGED"] }, parentEntityContentTypeIn: { values: ["PARENT_ENTITY_CONTENT_TYPE_WATCH", "PARENT_ENTITY_CONTENT_TYPE_SHORT", "PARENT_ENTITY_CONTENT_TYPE_CREATOR_POST"] } } } };
}
export const FB_NOTIF_URL = "https://www.facebook.com/notifications";
export const FB_NOTIF_MAX = 5;
// Which notifications are about the member's own posts and comments (0.8.5). Likes, birthdays, friend requests,
// "X commented on a post in <group>" (someone else's post) and "also commented" are left out.
const NOTIF_KEEP = /(replied to (your|you)\b|mentioned you in a (comment|post|reply)|commented on your (post|photo|video|reel|status)|replied to a comment you|responded to your comment|answered your (question|post))/i;
const NOTIF_SKIP = /\b(also commented|likes?|reacted|birthday|friend request|invited you|is live|shared a (memory|post)|posted in)\b/i;
// One notification link → the post opened at the comment: /groups/<g>/?post_id=<p>&comment_id=<c> → /groups/<g>/posts/<p>/?comment_id=<c>.
export function notifLink(u) {
  try {
    const x = new URL(s(u));
    if (!/(^|\.)facebook\.com$/.test(x.hostname)) return "";
    const q = x.searchParams, cid = q.get("comment_id"), rid = q.get("reply_comment_id");
    let path = x.pathname;
    const g = /^\/groups\/([^/]+)\/?$/.exec(path);
    if (g && q.get("post_id")) path = "/groups/" + g[1] + "/posts/" + q.get("post_id") + "/";
    else if (g && q.get("multi_permalinks")) path = "/groups/" + g[1] + "/posts/" + q.get("multi_permalinks").split(",")[0] + "/";
    if (!/\/(posts|permalink)\/|story_fbid=|\/photo/.test(path + x.search)) return "";
    const keep = [cid ? "comment_id=" + encodeURIComponent(cid) : "", rid ? "reply_comment_id=" + encodeURIComponent(rid) : ""].filter(Boolean);
    return "https://www.facebook.com" + path + (keep.length ? "?" + keep.join("&") : "");
  } catch { return ""; }
}
// Notifications page links ([url, text]) → the ones worth a card, newest first, at most FB_NOTIF_MAX.
export function notifPicks(links, max = FB_NOTIF_MAX) {
  const out = [], seen = new Set();
  let skipped = 0, old = 0;
  for (const l of links || []) {
    const text = s(l && l[1]).replace(/\s+/g, " ").replace(/^unread\s+/i, "").trim();
    if (!text) continue;
    if (!NOTIF_KEEP.test(text) || NOTIF_SKIP.test(text.replace(NOTIF_KEEP, ""))) { skipped++; continue; }
    const ageTok = (text.match(/(\d+\s?(m|h|d|w|y|min|mins|hr|hrs|days?|weeks?))\s*$/i) || [])[1] || "";
    const d = ageDays(ageTok.replace(/^(\d+)\s?/, "$1 ").replace(/ (m|h|d|w|y)$/i, (z, u) => u.toLowerCase()).replace(/ /, ""));
    if (d != null && d > FRESH_DAYS) { old++; continue; }
    const url = notifLink(l[0]);
    if (!url) { skipped++; continue; }
    const k = url;
    if (seen.has(k)) continue;
    seen.add(k);
    const who = (text.match(/^(.{2,80}?) (replied|mentioned|commented|responded|answered)\b/i) || [])[1] || "";
    const where = (text.match(/(?:comment|post|reply|photo|video|question) in ([^.]{2,120}?)[.:]?(\s+\d+\s?[a-z]+)?$/i) || [])[1] || "";
    out.push({ url, text: text.slice(0, 300), person: who, group: where.trim(), days: d });
    if (out.length >= max) break;
  }
  return { picks: out, skipped, old };
}
export function sweepJobs(plan, st) {
  const jobs = [];
  const chans = new Set(plan.channels || []);
  const add = (j) => jobs.push(j);
  for (const h of plan.home || []) {
    if (!chans.has(h.platform)) continue;
    const meta = { ch: h.platform, home: true, name: h.name || h.id, id: h.id };
    if (h.platform === "skool") add({ kind: "fetch", url: "https://www.skool.com/" + h.id, meta: { ...meta, step: "skool_feed" } });
    else if (h.platform === "instagram") add({ kind: "page", url: h.url || "https://www.instagram.com/" + String(h.id).replace(/^@/, "") + "/", links: true, visible: true, wait: 2500, igdata: { mode: "profile", username: igUser(h.url, h.id) }, meta: { ...meta, step: "ig_profile" } });
    else if (h.platform === "linkedin") add({ kind: "page", url: "https://www.linkedin.com/notifications/", visible: true, scrolls: 3, wait: 2000, links: true, meta: { ...meta, step: "text", what: "notifications: comments, replies and mentions on their own LinkedIn posts" } });
    // YouTube (S759, Christopher: "it should check all of my comments on all of my videos… and the Shorts too…
    // some people have dozens of pages of videos, we should have a max limit"): YouTube Studio's comments list,
    // unanswered only, newest first, across videos, Shorts and posts. One page, no scrolling: the same cost for 10
    // videos or 2,000. Replaces opening the 2 newest videos, whose comments don't load in a background tab.
    else if (h.platform === "youtube" && !plan.yt_studio) add({ kind: "page", url: (h.url || "https://www.youtube.com/" + h.id).replace(/\/$/, "") + "/videos", links: true, wait: 2000, meta: { ...meta, step: "yt_videos" } });
    // 0.8.5: from Studio's own data (Studio only draws the list in a visible tab). One request, newest 50.
    else if (h.platform === "youtube") add({ kind: "page", url: YT_STUDIO_HOME, links: false, ytdata: ytStudioJob(), min_version: YT_STUDIO_EXT, meta: { ...meta, step: "yt_studio" } });
    else if (h.platform === "facebook") add({ kind: "page", url: h.url, scrolls: 3, links: true, meta: { ...meta, step: "text", what: "their own page: comments waiting on their recent posts" } });
    // Substack in the cloud (src/sscloud.js, S757): their publication's recent posts and comments, no Chrome needed.
    else if (h.platform === "substack") { const u = h.url || (h.id ? "https://substack.com/@" + String(h.id).replace(/^@/, "") : ""); const fb = { kind: "page", url: u, scrolls: 3, links: true, meta: { ...meta, step: "text", what: "their own page: comments waiting on their recent posts" } }; const j = ssStart(u, meta, fb); if (j) add(j); }
  }
  // 0.8.5: Facebook's own notifications, once a run, before the groups: replies and mentions on their own posts and
  // comments, wherever they are (a group not on their list included). Read as text + links in a background tab.
  if (chans.has("facebook") && plan.fb_notif) add({ kind: "page", url: FB_NOTIF_URL, links: true, wait: 3000, scrolls: 1, min_version: "0.8.3", meta: { ch: "facebook", home: true, name: "Facebook notifications", step: "fb_notif" } });
  for (const g of plan.check_today || []) {
    if (!chans.has(g.platform)) continue;
    const meta = { ch: g.platform, home: false, name: g.name || g.id, id: g.id, rules: g.rules || "unknown", promo_today: !!g.promo_today };
    if (g.platform === "skool") add({ kind: "fetch", url: "https://www.skool.com/" + g.id, meta: { ...meta, step: "skool_feed" } });
    // Extension 0.8.0+ collects posts while scrolling, so the group is read newest first (EXT-BACKLOG #8);
    // older extensions keep the "Most relevant" view, which still gives them ~5 posts a group.
    else if (g.platform === "facebook" && plan.fb_data) add({ kind: "page", url: fbNewest(g.url), max_ms: 110000, posts: FB_POSTS, fbdata: { ...FB_DATA, group_id: /^\d+$/.test(s(g.id)) ? s(g.id) : "" }, min_version: "0.8.3", meta: { ...meta, step: "text", what: "a Facebook group feed, newest first: posts up to " + FRESH_DAYS + " days old (read from Facebook's own data: exact times)" } });
    else if (g.platform === "facebook" && plan.fb_posts) add({ kind: "page", url: fbNewest(g.url), visible: true, max_ms: 110000, wait: 2500, links: true, posts: FB_POSTS, min_version: "0.8.0", meta: { ...meta, step: "text", what: "a Facebook group feed, newest first: posts up to " + FRESH_DAYS + " days old" } });
    else if (g.platform === "facebook") add({ kind: "page", url: g.url, scrolls: 4, links: true, wait: 1500, meta: { ...meta, step: "text", what: "a Facebook group feed: posts up to " + FRESH_DAYS + " days old" } });
    else if (g.platform === "instagram") add({ kind: "page", url: g.url || "https://www.instagram.com/" + String(g.id).replace(/^@/, "") + "/", links: true, visible: true, wait: 2500, igdata: { mode: "profile", username: igUser(g.url, g.id) }, meta: { ...meta, step: "ig_profile" } });
    // Substack in the cloud (S757), including newsletters on their own domain; the extension is the fallback.
    else if (g.platform === "substack") { const u = s(g.url) || (g.id ? (/\./.test(s(g.id)) ? "https://" + s(g.id).replace(/^https?:\/\//, "") : "https://substack.com/@" + s(g.id).replace(/^@/, "")) : ""); const j = ssStart(u, meta, { kind: "page", url: u, scrolls: 3, links: true, meta: { ...meta, step: "text", what: "recent posts from an account they follow: up to " + FRESH_DAYS + " days old" } }); if (j) add(j); }
    else add({ kind: "page", url: g.url, scrolls: 3, links: true, meta: { ...meta, step: "text", what: "recent posts from an account they follow: up to " + FRESH_DAYS + " days old" } });
  }
  // DMs: people waiting on them. Skool through its own data (no window); the others from the inbox page.
  const dmOn = (p) => chans.has(p) && !(st && st.dms && st.dms[p] === false);
  if (dmOn("skool")) add({ kind: "fetch", url: "https://api2.skool.com/self/chat-channels?offset=0&limit=30&last=true&unread-only=false", meta: { ch: "skool", home: true, name: "Skool messages", step: "skool_dms" } });
  const INBOX = { instagram: "https://www.instagram.com/direct/inbox/", linkedin: "https://www.linkedin.com/messaging/", facebook: "https://www.facebook.com/messages/t/" };
  for (const [p, u] of Object.entries(INBOX)) if (dmOn(p)) add({ kind: "page", url: u, visible: true, root: "body", ...(p === "facebook" ? { try_hidden: "/t/" } : {}), wait: p === "facebook" ? 7000 : 2500, scrolls: 1, links: true, meta: { ch: p, home: true, name: LABEL[p] + " messages", step: "dm_inbox" } });
  const feed = { instagram: "https://www.instagram.com/", linkedin: "https://www.linkedin.com/feed/", substack: "https://substack.com/notes" };
  for (const f of plan.feeds || []) {
    if (!chans.has(f) || !feed[f]) continue;
    // 14 Dec: Instagram's home feed only builds in a window on screen and found ~nothing worth answering; their own
    // posts, the accounts they follow and their messages are read from Instagram's data instead.
    if (f === "instagram") continue;
    // 21 Dec (Christopher): LinkedIn's feed comes back empty in a background tab every run (since 0.8.3 reads never
    // open a window), so it isn't read; LinkedIn = notifications (replies on their posts) and messages.
    if (f === "linkedin") continue;
    add({ kind: "page", url: feed[f], visible: f === "linkedin" || f === "instagram", scrolls: plan.deep ? 12 : 5, wait: 1500, links: true, meta: { ch: f, home: false, name: LABEL[f] + " feed", step: "text", what: "their " + LABEL[f] + " feed: posts up to " + FRESH_DAYS + " days old" } });
  }
  // 0.8.3 (14 Dec, Christopher: "it's worthless if other pages open"): every read that used the small window tries a
  // background tab first; the window opens only if the page came back empty there. Older extensions ignore this.
  // Facebook pages always used the window (the extension opens one for any Facebook read), so they count too.
  // 0.8.3: no window at all for reads (14 Dec, Christopher): a page that can't be read in a background tab is skipped.
  if (plan.no_window) for (const j of jobs) if (j.kind === "page") { j.no_window = true; if (j.fbdata) delete j.posts; }
  for (const j of jobs) if (j.kind === "page" && (j.visible || /^https:\/\/(www\.)?facebook\.com\//.test(String(j.url || ""))) && !j.fbdata && !j.posts && !j.try_hidden) j.try_hidden = true;
  return jobs;
}

export async function startSweep(env, m, plan, st, kind = "rerun", opts = {}) {
  const db = env.DB;
  const id = rid();
  // Only read channels switched on in the member's Chrome extension (its newest browser); say which are off.
  const { extStatus } = await import("./beta.js");
  const ext = await extStatus(env, m).catch(() => ({ connected: false, channels: {} }));
  const wanted = plan.channels || [];
  // Skool in the cloud (src/cloud.js) doesn't need the extension's Skool switch.
  const skoolCloud = wanted.includes("skool") && await (await import("./cloud.js")).skoolCloudOn(env, m.id).catch(() => false);
  const on = wanted.filter((c) => (c === "skool" && skoolCloud) || (ext.channels && ext.channels[c] && ext.channels[c].enabled));
  const off = wanted.filter((c) => !on.includes(c));
  // A switched-on Facebook or Skool with no groups known (10 Dec, Kate: Facebook on, its joined-groups list never
  // came back from the extension, so there was nothing to auto-pick, the run read nothing and the note blamed the
  // sign-in): say so in the run notes, and ask the extension to read the list again now.
  const noGroups = await groupless(env, m.id, on);
  const extVer = runVersion(ext.browsers);
  const fbData = verAtLeast(extVer, "0.8.3") && (FB_DATA_ALL || await isOwner(env, m.id));
  const jobs = sweepJobs({ ...plan, channels: on, fb_posts: verAtLeast(extVer, "0.8.0"), fb_data: fbData, no_window: verAtLeast(extVer, "0.8.3"), yt_studio: verAtLeast(extVer, YT_STUDIO_EXT), fb_notif: verAtLeast(extVer, "0.8.3") && st.fb_notifications !== false }, st);
  // S759: planned for 0.8.3+ (no windows) → every read goes to a browser that has it, never an older one on the same account.
  if (verAtLeast(extVer, "0.8.3")) for (const j of jobs) if (!j.via && !(j.min_version && verAtLeast(j.min_version, "0.8.3"))) j.min_version = "0.8.3";
  // Sites that asked us to slow down (src/throttle.js): paused ones read nothing, slowed ones read less.
  const { slowJobs } = await import("./throttle.js");
  const slow = slowJobs(jobs, st);
  jobs.length = 0; jobs.push(...slow.jobs);
  const ids = await queueJobs(env, m.id, jobs, "sweep:" + id);
  const stats = { ch: {}, likes: [], ...(skoolCloud && on.includes("skool") ? { skool_cloud: true } : {}), ...(opts.quiet ? { quiet: true } : {}) };
  for (const c of plan.channels || []) stats.ch[c] = { read: 0, failed: 0, found: 0, kept: 0, dropped: {} };
  for (const [c, until] of Object.entries(slow.held)) if (stats.ch[c]) stats.ch[c].dropped[`paused: ${LABEL[c] || c} asked us to slow down (until ${(() => { try { return new Date(until).toLocaleString("en-US", { timeZone: st.timezone || "Europe/Rome", weekday: "short", hour: "numeric", minute: "2-digit" }); } catch { return until; } })()})`] = 1;
  for (const [c, n] of Object.entries(slow.cut)) if (stats.ch[c] && n.to < n.from) stats.ch[c].dropped[`slowed down: ${n.to} of ${n.from} places read after a warning from ${LABEL[c] || c}`] = n.from - n.to;
  for (const c of noGroups) if (stats.ch[c]) { stats.ch[c].nogroups = 1; const ge = ext.channels && ext.channels[c] && ext.channels[c].groups_error; if (ge) stats.ch[c].groups_error = s(ge).slice(0, 300); }
  if (noGroups.length) await askGroupList(env, m.id, noGroups).catch(() => {});
  // Promos: groups whose rules allow a promo today (at most 3 a run), drafted when the reading is done.
  stats.promos = (plan.check_today || []).filter((g) => g.promo_today && on.includes(g.platform)).slice(0, 3).map((g) => ({ platform: g.platform, id: g.id, name: g.name, url: g.url || "", rules: typeof g.rules === "string" ? g.rules : JSON.stringify(g.rules || {}), quote: s(g.rule_quote).slice(0, 600) }));
  await db.prepare("INSERT INTO sweep_runs (id, member_id, started, status, total, stats, kind) VALUES (?,?,?,?,?,?,?)").bind(id, m.id, now(), "running", ids.length, JSON.stringify(stats), kind).run();
  await appendDrafts(env, m.id, `\n## Sweep ${today(st)} (Chime In app ${kind === "daily" ? "daily run" : kind === "test" ? "test run" : "re-run"}, run ${id}, started ${now().slice(11, 16)} UTC)`);
  const notes = [];
  if (!ext.connected && !skoolCloud) notes.push({ status: "info", platform: "", kind: "notice", action: "channels", original: "Your Chime In extension isn't connected in Chrome, so nothing could be read. Open the Channels page and connect this browser, then start the run again.", draft: "" });
  else if (off.length) notes.push({ status: "info", platform: "", kind: "notice", action: "channels", off, original: `Not read: ${off.map((c) => LABEL[c] || c).join(", ")}. ${off.length === 1 ? "It's" : "They're"} switched off in your Chime In extension in this browser. Go to Channels and click "Switch on and recheck all", then start the run again.`, draft: "" });
  if (notes.length) await saveItems(env, m.id, st, notes, id);
  if (!ids.length) await db.prepare("UPDATE sweep_runs SET status='done', finished=? WHERE id=?").bind(now(), id).run();
  return { id, jobs: ids.length, off };
}

// Channels whose joined-groups list we don't have (groups come from the extension reading the member's own list).
export const GROUP_CHANNELS = ["facebook", "skool"];
export async function groupless(env, memberId, on) {
  const out = [];
  for (const c of on) {
    if (!GROUP_CHANNELS.includes(c)) continue;
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM member_groups WHERE member_id=? AND channel=?").bind(memberId, c).first().catch(() => null);
    if (r && !r.n) out.push(c);
  }
  return out;
}
// Ask the member's newest browser to re-read these group lists at its next check-in (once a minute). Never replaces
// a recheck already waiting.
export async function askGroupList(env, memberId, channels) {
  const d = await env.DB.prepare("SELECT id, recheck FROM devices WHERE member_id=? ORDER BY last_seen DESC LIMIT 1").bind(memberId).first();
  if (!d || s(d.recheck)) return false;
  await env.DB.prepare("UPDATE devices SET recheck=? WHERE id=? AND COALESCE(recheck,'')=''").bind(JSON.stringify({ channels, groups: true, disable: [], at: now() }), d.id).run();
  return true;
}
// err (extension 0.8.0+): what the extension said when it last failed to read the list (EXT-BACKLOG #7).
export const NO_GROUPS = (ch, err) => `Chime In doesn't have the list of ${LABEL[ch] || ch} groups you've joined yet, so it had no groups to pick or read.${err ? ` Your extension's last try said: "${s(err).replace(/\s+/g, " ").slice(0, 200)}".` : ""} It has asked your extension to read the list again. If this note is back tomorrow: open Channels, click Recheck next to ${LABEL[ch] || ch}, and leave the small ${LABEL[ch] || ch} window open until it closes by itself.`;

// ---------- 2-3. a result came back ----------
export async function sweepResult(env, m, jobRow, r) {
  const runId = s(jobRow.batch).slice(6);
  const job = JSON.parse(jobRow.job || "{}");
  const meta = job.meta || {};
  const ch = meta.ch || "";
  // A run they cleared (Clear and re-run) adds nothing more, even from pages still coming back.
  const runRow = await env.DB.prepare("SELECT status FROM sweep_runs WHERE id=?").bind(runId).first().catch(() => null);
  if (runRow && runRow.status === "cleared") return;
  if (await overAllowance(env, m.id)) { await bump(env, runId, meta.ch || "", { read: 0, failed: 0, found: 0, kept: 0, dropped: { "monthly credits used up (runs start again on the 1st)": 1 } }).catch(() => {}); await maybeFinish(env, m, runId, await getSt(env, m.id)).catch(() => {}); return; }
  const st = await getSt(env, m.id);
  const add = { read: 0, failed: 0, found: 0, kept: 0, dropped: {} };
  const items = [];
  try {
    if (!r || r.ok === false || r.error) { add.failed = 1; const why = s(r && r.error) || (r && r.status ? `couldn't read (${LABEL[ch] || "site"} answered ${r.status})` : "couldn't read"); add.dropped[why] = 1; }
    else if (meta.step === "skool_feed") await skoolFeed(env, m, runId, meta, r, add);
    else if (meta.step === "skool_comments") items.push(...await skoolThread(env, m, st, meta, r, add));
    else if (meta.step === "ig_profile") await igProfile(env, m, runId, meta, r, add);
    else if (meta.step === "yt_videos") await ytVideos(env, m, runId, meta, r, add);
    else if (meta.step === "fb_notif") await fbNotif(env, m, runId, meta, r, add);
    else if (meta.step === "yt_studio") items.push(...await ytStudio(env, m, st, meta, job, r, add));
    else if (meta.step === "text") items.push(...await fromText(env, m, st, meta, job, r, add));
    else if (meta.step === "skool_dms") await skoolDms(env, m, runId, meta, r, add);
    else if (meta.step === "skool_dm_thread") items.push(...await skoolDmThread(env, m, st, meta, r, add));
    else if (meta.step === "dm_inbox") items.push(...await dmInbox(env, m, st, meta, job, r, add));
    else if (meta.step === "ss_profile") await ssProfile(env, m, runId, meta, job, r, add);
    else if (meta.step === "ss_archive") await ssArchive(env, m, runId, meta, job, r, add);
    else if (meta.step === "ss_post") items.push(...await ssPost(env, m, st, meta, r, add));
  } catch (e) { add.failed = 1; add.dropped["error: " + s(e && e.message).slice(0, 80)] = 1; }
  // "kept" = cards that really went on the list: the daily limit and duplicates are applied when saving.
  const sv = items.length ? await saveItems(env, m.id, st, items, runId) : { saved: 0, full: 0, dup: 0 };
  add.kept = sv.saved;
  if (sv.full) add.dropped[FULL] = (add.dropped[FULL] || 0) + sv.full;
  if (sv.dup) add.dropped[DUP] = (add.dropped[DUP] || 0) + sv.dup;
  // Per place: when it was last read, how many reads and how much worth answering it gave (picked groups that give
  // nothing in 3 reads make room for the next-best one: src/groupfit.js). A place counts what was worth answering
  // there (add.worth), even when today's list had no room left for it; a page skipped because the list was
  // already full (add.skipped) isn't held against the place and stays first in line for the next run.
  const worth = add.worth != null ? add.worth : add.kept;
  const isRead = !add.skipped && add.read && meta.id && !meta.home && (meta.step === "skool_feed" || (meta.step === "text" && meta.ch !== "instagram" && !/feed/i.test(s(meta.name))) || meta.step === "ig_profile");
  // Reads count once per day, so a few re-runs on one day don't mark a group quiet (10 Dec, Ina: Booked Solid
  // Photographers was dropped after 3 reads in an hour).
  if (isRead)
    await env.DB.prepare("INSERT INTO member_sweeps (member_id,platform,group_id,last_swept,reads,found) VALUES (?,?,?,?,1,?) ON CONFLICT(member_id,platform,group_id) DO UPDATE SET last_swept=excluded.last_swept, reads=COALESCE(member_sweeps.reads,0)+(CASE WHEN substr(COALESCE(member_sweeps.last_swept,''),1,10)=substr(excluded.last_swept,1,10) THEN 0 ELSE 1 END), found=COALESCE(member_sweeps.found,0)+excluded.found").bind(m.id, ch, s(meta.id), now(), worth).run().catch(() => {});
  if (isRead && add.stale) // dead now: src/groupfit.js autoPick drops it at the next plan and picks the next-best group
    await env.DB.prepare("UPDATE member_sweeps SET reads=MAX(COALESCE(reads,0),?), found=0 WHERE member_id=? AND platform=? AND group_id=?").bind(99, m.id, ch, s(meta.id)).run().catch(() => {});
  else if (worth && meta.id && !meta.home)
    await env.DB.prepare("UPDATE member_sweeps SET found=COALESCE(found,0)+? WHERE member_id=? AND platform=? AND group_id=?").bind(worth, m.id, ch, s(meta.id)).run().catch(() => {});
  if (add.group) add.name = meta.name;
  await bump(env, runId, ch, add);
  await maybeFinish(env, m, runId, st);
}

// Skool group page: posts from the page's own data. Fresh threads get a comments read next.
async function skoolFeed(env, m, runId, meta, r, add) {
  const html = s(r.body);
  const mm = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!mm) { add.failed = 1; add.dropped[/sign ?in|log ?in/i.test(html.slice(0, 5000)) ? "not signed in to Skool" : "page had no post data"] = 1; return; }
  const pp = JSON.parse(mm[1]).props.pageProps || {};
  const gid = pp.currentGroup && pp.currentGroup.id;
  const me = pp.self && pp.self.id;
  add.read = 1;
  const POST_MAX = FRESH_MS, ITEM_MAX = FRESH_MS; // 8 Dec (Christopher): only ever posts 14 days old or newer
  const posts = (pp.postTrees || []).map((t) => t.post).filter(Boolean);
  const fresh = [];
  for (const p of posts) {
    const md = p.metadata || {};
    const age = Date.now() - Date.parse(p.createdAt);
    const last = md.lastComment ? Math.floor(md.lastComment / 1e6) : 0; // nanoseconds
    const active = Math.max(Date.parse(p.createdAt), last);
    if (age > POST_MAX) { add.dropped["post older than " + FRESH_DAYS + " days"] = (add.dropped["post older than " + FRESH_DAYS + " days"] || 0) + 1; continue; }
    if (Date.now() - active > ITEM_MAX) { add.dropped["nothing new in " + FRESH_DAYS + " days"] = (add.dropped["nothing new in " + FRESH_DAYS + " days"] || 0) + 1; continue; }
    if (!meta.home && age > ITEM_MAX) { add.dropped["post older than " + FRESH_DAYS + " days"] = (add.dropped["post older than " + FRESH_DAYS + " days"] || 0) + 1; continue; }
    if (!meta.home && (md.comments || 0) >= 15) { add.dropped["15+ replies already"] = (add.dropped["15+ replies already"] || 0) + 1; continue; }
    if (!meta.home && p.userId === me) continue;
    fresh.push(p);
  }
  add.found = fresh.length;
  const pick = fresh.slice(0, meta.home ? 10 : 4);
  if (!pick.length) { add.dropped[meta.home ? "nothing new in " + FRESH_DAYS + " days" : "no fresh posts"] = (add.dropped[meta.home ? "nothing new in " + FRESH_DAYS + " days" : "no fresh posts"] || 0) + 1; return; }
  const jobs = pick.map((p) => ({
    kind: "fetch",
    url: `https://api2.skool.com/posts/${p.id}/comments?group-id=${gid}&limit=25&pinned=true`,
    meta: {
      ch: "skool", step: "skool_comments", home: !!meta.home, name: meta.name, id: meta.id, rules: meta.rules, me, gid,
      post: { id: p.id, slug: p.name, title: s(p.metadata && p.metadata.title), content: s(p.metadata && p.metadata.content).slice(0, 4000), author: p.user ? [p.user.firstName, p.user.lastName].filter(Boolean).join(" ") : "", author_id: p.userId, author_admin: isAdmin(p), created: p.createdAt, comments: (p.metadata && p.metadata.comments) || 0, voted: s(p.metadata && p.metadata.myVote) === "up" },
    },
  }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}

// Skool writes an @mention as "[@First Last](obj://user/<id>)". Cards and drafts show "@First Last".
const MENTION = /\[@([^\]]{1,80})\]\(obj:\/\/user\/([0-9a-f]{32})\)/g;
export const plainMentions = (t) => s(t).replace(MENTION, "@$1");
const mentionIds = (t) => [...s(t).matchAll(MENTION)].map((x) => x[2]);

// Skool marks a community's admins and owner in a comment's user data (sp_data.role 2; 4 = member). In their own
// community the member's team (e.g. a co-owner) counts as "us": what the team says isn't waiting on them, and a team
// answer means the comment is answered (8 Dec, Christopher: cards for Tosca's comments).
export function isAdmin(p) {
  let sp = (p && p.user && p.user.metadata && p.user.metadata.sp_data) || (p && p.metadata && p.metadata.sp_data);
  if (typeof sp === "string") { try { sp = JSON.parse(sp); } catch { sp = null; } }
  return !!(sp && sp.role === 2) || (p && (p.role === "group-admin" || (p.user && p.user.role === "group-admin")));
}

// In their own community, which comments are waiting on THEM (8 Dec, Christopher: "ones where someone is
// obviously just talking to someone else don't include the user"). A comment is theirs to answer when:
//   - it @mentions them, or
//   - it sits on their own post (a top-level comment answers the post's author), or
//   - it is a reply under their own comment.
// Not theirs: a comment that @mentions only other people, a comment on someone else's post (it's for that
// author: a welcome on Tosca's post is for Tosca), a reply inside someone else's exchange. Their own comments,
// comments over FRESH_DAYS days old and comments they already answered are skipped as before.
export function waitingOn(flat, P, me, nowMs = Date.now()) {
  const keep = [];
  const dropped = {};
  const drop = (k) => { dropped[k] = (dropped[k] || 0) + 1; };
  const us = (c) => c.uid === me || !!c.admin;
  const mine = flat.filter(us);
  const byId = new Map(flat.map((c) => [c.id, c]));
  for (const c of flat) {
    if (c.uid === me || nowMs - Date.parse(c.at) > FRESH_MS) continue;
    if (c.admin) { drop("your team's own comment"); continue; }
    const first = c.who.split(" ")[0];
    const answered = mine.some((x) => Date.parse(x.at) > Date.parse(c.at) && (x.parent === c.id || (first && x.text.includes("@" + first)) || (first && plainMentions(x.text).toLowerCase().startsWith(first.toLowerCase()))));
    if (answered) { drop("already answered"); continue; }
    const ids = mentionIds(c.text);
    if (ids.includes(me)) { keep.push(c); continue; }
    if (ids.length) { drop("talking to someone else"); continue; }
    const top = c.depth ? byId.get(c.top) : null;
    const toThem = c.depth ? !!(top && top.uid === me) : P.author_id === me;
    if (!toThem) { drop("talking to someone else"); continue; }
    keep.push(c);
  }
  return { keep, dropped };
}

// Every comment in their own community that nobody on their side has answered yet (last FRESH_DAYS days). Which of these
// are really waiting on THEM is decided by Sonnet reading the whole thread (judgeThread), like the old daily task.
export function openComments(flat, me, nowMs = Date.now()) {
  const keep = [], dropped = {};
  const drop = (k) => { dropped[k] = (dropped[k] || 0) + 1; };
  const us = flat.filter((c) => c.uid === me || c.admin);
  for (const c of flat) {
    if (c.uid === me || nowMs - Date.parse(c.at) > FRESH_MS) continue;
    if (c.admin) { drop("your team's own comment"); continue; }
    const first = c.who.split(" ")[0];
    const later = us.filter((x) => Date.parse(x.at) > Date.parse(c.at));
    const answered = later.some((x) => x.parent === c.id || (c.depth && x.top === c.top) || mentionIds(x.text).includes(c.uid) || (first && plainMentions(x.text).toLowerCase().startsWith(("@" + first).toLowerCase())) || (first && plainMentions(x.text).toLowerCase().startsWith(first.toLowerCase())));
    if (answered) { drop("already answered"); continue; }
    keep.push(c);
  }
  return { keep, dropped };
}

// Judgment (8 Dec, Christopher: "bring Sonnet judgement back"): Sonnet reads the whole thread, decides which of the
// options really deserve an answer from them (if any), where it goes, and writes it. Then the usual detector check.
async function judgeThread(env, m, cands, threadText, meta, add) {
  const sot = await note(env, m.id, "SOT");
  const opts = cands.map((c, i) => `${i + 1}. ${c.kind === "reply" ? `Reply to ${c.person}'s comment [${s(c.cid).slice(0, 8)}]` : c.kind === "top comment" ? `A comment on the post itself (to ${c.person})` : `A comment on this post (to ${c.person})`}`).join("\n");
  const pk = (h) => { const i = sot.indexOf(h); if (i < 0) return ""; const j = sot.indexOf("\n## ", i + 3); return sot.slice(i, j < 0 ? undefined : j).slice(0, 2500); };
  const themes = pk("## §2") || pk("## 2.");
  const sys = system(sot) + `

You are also the judge.
- ON THEME ONLY: everything they answer must fit their themes below (their business and what they help people with). Skip anything off-theme, however friendly: cooking, recipes, family, travel, health, hobbies, holidays, general life chat. In their own community the same: a member's post about cooking is not theirs to answer unless it asks them something.
${themes || "(No themes written yet: use their business and offers above.)"} Decide like the member would, reading the whole thread before anything else:
- Answer only what is really waiting on THEM. Skip people talking to someone else (a thank-you or welcome meant for another person, two members chatting, someone answering someone else's question).
- Skip anything their team (marked THEIR TEAM) or they themselves (THEM) already handled, unless the person asked them something new since.
- ${meta.home ? "This is their own community: they run it with their team. Never ask how it works or where things go in it, and never write as if you were new here or the person being welcomed." : "This is someone else's community: only comment if they can add something real and specific; skip ads, classifieds, announcements and promo posts."}
- A reply goes to the person who wrote that comment, written TO them, never about them in the third person.
- Fewer is better: usually 0 or 1 per thread, at most 3. Saying nothing is a good answer.

Answer with JSON only: {"replies":[{"option":<number>,"why":"<one short line: why this needs them>","draft":"<the reply>"}],"skipped":"<one short line on what you skipped and why>"}`;
  const msg = `Community: ${meta.name}${meta.home ? " (THEIR OWN)" : ""}\nRules: ${cands[0].rule}\nToday: ${now().slice(0, 16)} UTC\n\n${threadText.slice(0, 16000)}\n\nOPTIONS:\n${opts}`;
  const voice = await voiceFor(env, m.id, { platform: "skool", community: meta.name, text: threadText.slice(0, 4000) }); // reply memory (src/memory.js)
  let parsed = {};
  try { parsed = parseJson((await call(env, "sonnet", sys + voice.text, msg)).text); } catch (e) { add.dropped["error: " + s(e && e.message).slice(0, 60)] = 1; return []; }
  const items = [];
  for (const x of (parsed.replies || []).slice(0, 3)) {
    const c = cands[(+x.option || 0) - 1];
    if (!c || !s(x.draft).trim() || items.some((i) => i === c)) continue;
    items.push({ ...c, draft: s(x.draft).replace(/^["“]|["”]$/g, "").trim(), why: s(x.why).slice(0, 200), tag: c.kind === "reply" ? "[adds: an answer to someone waiting on you]" : "[adds: a comment on a post]", ai_risk: "low", ...(voice.n ? { mem: voice.n } : {}), context: `${meta.home ? "In your own community." : "Outside group."} ${P(meta).comments} comments on the post.${x.why ? " Why this one: " + s(x.why).slice(0, 200) : ""}` });
  }
  const skipped = cands.length - items.length;
  if (skipped > 0) add.dropped["not for you (judged on the whole thread)"] = (add.dropped["not for you (judged on the whole thread)"] || 0) + skipped;
  return await checkDrafts(env, items);
}

// One Skool thread: who's waiting for an answer, then Sonnet judges and drafts.
async function skoolThread(env, m, st, meta, r, add) {
  let j; try { j = JSON.parse(s(r.body)); } catch { add.failed = 1; return []; }
  const P = meta.post || {};
  const me = meta.me;
  const flat = [];
  // top: the top-level comment a reply sits under (Skool nests one level), so an answer to it goes in the same place.
  const walk = (nodes, depth, top) => { for (const n of nodes || []) { const p = n.post || {}; const t0 = depth ? top : p.id; flat.push({ admin: isAdmin(p), id: p.id, who: p.user ? [p.user.first_name, p.user.last_name].filter(Boolean).join(" ") : "", uid: p.user_id, text: s(p.metadata && p.metadata.content), at: p.created_at, parent: p.parent_id, depth, top: t0 }); walk(n.children, depth + 1, t0); } };
  walk(j.post_tree && j.post_tree.children, 0, "");
  add.read = 1;
  const link = `https://www.skool.com/${meta.id}/${P.slug}`;
  const mine = flat.filter((c) => c.uid === me);
  // Where an approved reply goes on Skool (src/cloud.js replyJob): the group, the post, and what it sits under.
  const base = { platform: "skool", community: meta.name, post_title: P.title, post_author: P.author, link, post_date: s(P.created).slice(0, 10), bucket: meta.home ? "home" : "outreach", rule: meta.home ? "home" : (typeof meta.rules === "string" ? meta.rules : JSON.stringify(meta.rules || {})).slice(0, 300), gid: s(meta.gid), root_id: s(P.id) };
  const threadText = `POST by ${P.author}${P.author_id === me ? " (THEM)" : P.author_admin ? " (THEIR TEAM, not them)" : " (someone else, NOT them)"}: ${P.title}\n${plainMentions(P.content)}\n\nCOMMENTS:\n` + flat.slice(0, 50).map((c) => `${"  ".repeat(c.depth)}- [${s(c.id).slice(0, 8)}] ${c.who}${c.uid === me ? " (THEM)" : c.admin ? " (THEIR TEAM)" : ""}${c.depth ? " (reply under the comment above)" : ""} · ${s(c.at).slice(0, 16)}: ${plainMentions(c.text).slice(0, 500)}`).join("\n");
  const cands = [];
  if (meta.home) {
    // Comments waiting on them (waitingOn): only what is said TO them, not every comment in their community.
    const w = openComments(flat, me);
    for (const [k, v] of Object.entries(w.dropped)) add.dropped[k] = (add.dropped[k] || 0) + v;
    for (const c of w.keep) cands.push({ ...base, kind: "reply", cid: s(c.id), person: c.who, event_at: s(c.at), original: plainMentions(c.text), parent_id: s(c.top || c.id), person_id: s(c.uid) });
    if (P.author_id !== me && !P.author_admin && !flat.some((c) => c.uid === me || c.admin) && Date.now() - Date.parse(P.created) < FRESH_MS) cands.unshift({ ...base, kind: "top comment", person: P.author, event_at: s(P.created), original: plainMentions(P.content) || P.title, parent_id: s(P.id), person_id: s(P.author_id) });
    // Likes for their own communities: the post (if they haven't liked it) and others' comments from the last 7 days.
    add.likes = [];
    if (P.author_id !== me && !P.voted && Date.now() - Date.parse(P.created) < 7 * DAY) add.likes.push({ id: P.id, what: "post", who: P.author, text: s(P.title || P.content).slice(0, 160), link });
    for (const c of flat) if (c.uid !== me && Date.now() - Date.parse(c.at) < 7 * DAY) add.likes.push({ id: c.id, what: "comment", who: c.who, text: c.text.slice(0, 160), link });
  } else {
    if (mine.length) { add.dropped["already answered"] = (add.dropped["already answered"] || 0) + 1; return []; }
    cands.push({ ...base, kind: "comment", person: P.author, event_at: s(P.created), original: (P.title ? P.title + "\n" : "") + P.content, parent_id: s(P.id), person_id: s(P.author_id) });
  }
  if (!cands.length) return [];
  add.worth = Math.min(3, cands.length);
  const todo = (await roomFor(env, m.id, st, cands, add)).slice(0, 12);
  if (!todo.length) return [];
  return await judgeThread(env, m, todo, threadText, meta, add);
}

// Instagram profile: open its latest posts (the grid has no captions).
async function igProfile(env, m, runId, meta, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { add.failed = 1; return; }
  add.read = 1;
  const seen = new Set();
  // 0.8.3: Instagram's own data (newest first by real time, with comment counts): their own posts with comments from
  // the last FRESH_DAYS days, up to 6; someone else's newest 2 fresh posts.
  if (pg.igdata && pg.igdata.ok && Array.isArray(pg.igdata.posts)) {
    const fresh = pg.igdata.posts.filter((p) => isFinite(+p.time) && (Date.now() / 1000 - +p.time) / 86400 <= FRESH_DAYS);
    const pick2 = (meta.home ? fresh.filter((p) => +p.cc > 0).slice(0, 6) : fresh.slice(0, 2)).map((p) => s(p.url)).filter((u) => /^https:\/\/www\.instagram\.com\//.test(u));
    if (pg.igdata.posts.length && !fresh.length) add.dropped[OLD] = (add.dropped[OLD] || 0) + 1;
    else if (meta.home && fresh.length && !pick2.length) add.dropped["no new comments on their recent posts"] = 1;
    if (!pick2.length) return;
    const jobs2 = pick2.map((u) => ({ kind: "page", url: u, visible: true, no_window: true, try_hidden: true, wide: true, wait: 3000, scrolls: 1, links: true, igdata: { mode: "post" }, meta: { ...meta, step: "text", what: meta.home ? "one of their own Instagram posts: comments waiting for their answer" : "a recent Instagram post from an account they follow: questions in the caption or comments" } }));
    await queueJobs(env, m.id, jobs2, "sweep:" + runId);
    await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs2.length, runId).run();
    return;
  }
  const posts = (pg.links || []).map((l) => l[0]).filter((u) => /instagram\.com\/(?:[^/]+\/)?(p|reel)\/[A-Za-z0-9_-]+/.test(u)).map((u) => u.replace(/\?.*$/, "")).filter((u) => (seen.has(u) ? false : seen.add(u)));
  // Their own profile: 6, not 3 (11 Dec: pinned posts sit first on a profile, so the 3 "newest" were 2 pinned old
  // posts and missed a comment on the real newest one). Old posts cost one read each and are dropped as old.
  const pick = posts.slice(0, meta.home ? 6 : 2);
  if (!pick.length) { add.dropped["no posts visible on the profile"] = 1; return; }
  // Instagram builds its page only in a visible window: a background tab gave the reader raw page code (S755, in
  // Chrome and Brave alike, EXT-BACKLOG #10).
  // wide (extension 0.8.0+): a 1280-wide window gets Instagram's desktop layout, which shows the comments and the
  // whole caption; the 560-wide window got the phone layout ("... more", "View all 4 comments") and no comment
  // text (S757, Christopher's reel DgqB4c4AOZp: 4 comments, none read).
  const jobs = pick.map((u) => ({ kind: "page", url: u, visible: true, try_hidden: true, wide: true, igdata: { mode: "post" }, wait: 3000, scrolls: 1, links: true, meta: { ...meta, step: "text", what: meta.home ? "one of their own Instagram posts: comments waiting for their answer. Under a comment, \"View all N replies\" means it already has replies (on their own post, usually theirs): skip those comments unless the replies are shown and none is theirs" : "one Instagram post from an account they follow: only if posted in the last " + FRESH_DAYS + " days" } }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}

// ---------- Substack in the cloud (src/sscloud.js, S757) ----------
// A writer's profile → their publication's recent posts.
async function ssProfile(env, m, runId, meta, job, r, add) {
  let j; try { j = JSON.parse(s(r.body)); } catch { add.failed = 1; add.dropped["couldn't read the Substack profile"] = 1; return; }
  const base = ssPubOf(j);
  if (!base) { add.read = 1; add.dropped["no Substack publication on this profile"] = 1; return; }
  const pub = j.primaryPublication || ((j.publicationUsers || []).map((x) => x && x.publication).find(Boolean)) || {};
  const nj = ssStart(base, { ...meta, step: undefined, ...(pub.name ? { name: s(pub.name).slice(0, 80) } : {}) }, job.fallback);
  if (!nj) return;
  await queueJobs(env, m.id, [nj], "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+1 WHERE id=?").bind(runId).run();
}
// A publication's archive → the comments of its posts from the last FRESH_DAYS days (their own: only posts with comments).
export function ssPubName(posts) {
  for (const p of Array.isArray(posts) ? posts : []) for (const b of (p && p.publishedBylines) || []) for (const u of (b && b.publicationUsers) || []) {
    const pub = u && u.publication;
    if (pub && pub.name && (!p.publication_id || pub.id === p.publication_id)) return s(pub.name).slice(0, 80);
  }
  return "";
}
export function ssPick(posts, home, nowMs = Date.now()) {
  const fresh = (Array.isArray(posts) ? posts : []).filter((p) => p && p.id && nowMs - Date.parse(p.post_date) <= FRESH_MS);
  return { fresh, pick: (home ? fresh.filter((p) => (p.comment_count || 0) > 0) : fresh).slice(0, home ? 4 : 3) };
}
async function ssArchive(env, m, runId, meta, job, r, add) {
  let posts; try { posts = JSON.parse(s(r.body)); } catch { add.failed = 1; add.dropped["couldn't read the Substack posts"] = 1; return; }
  if (!Array.isArray(posts)) posts = (posts && posts.posts) || [];
  add.read = 1;
  const { fresh, pick } = ssPick(posts, meta.home);
  add.found = fresh.length;
  if (!fresh.length) { add.dropped[posts.length ? "no posts from the last " + FRESH_DAYS + " days" : "no posts"] = 1; return; }
  // The newsletter's own name for the card (11 Dec, Christopher: cards said "aiandcapital.substack.com", not "AI and Capital").
  const pubName = ssPubName(posts) || (/\./.test(s(meta.name)) ? "" : s(meta.name));
  if (pubName) meta = { ...meta, name: pubName };
  if (!pick.length) { add.dropped["no comments on your recent posts"] = 1; return; }
  const jobs = pick.map((p) => ({ kind: "fetch", via: "ss", url: `${meta.base}/api/v1/post/${p.id}/comments?all_comments=true&sort=newest_first`, meta: { ...meta, step: "ss_post", post: { title: s(p.title).slice(0, 200), link: s(p.canonical_url) || `${meta.base}/p/${s(p.slug)}`, date: s(p.post_date), author: s((p.publishedBylines || [])[0] && p.publishedBylines[0].name) || s(meta.name), text: s(p.truncated_body_text || p.description || p.subtitle).slice(0, 1500), comments: +p.comment_count || 0 } } }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}
const ssAgo = (d, nowMs = Date.now()) => { const x = (nowMs - Date.parse(d)) / 86400000; return !isFinite(x) ? "" : x < 1 / 24 ? Math.max(1, Math.round(x * 1440)) + "m" : x < 1 ? Math.round(x * 24) + "h" : Math.floor(x) + "d"; };
// One post and its comments → the same post-by-post page the Facebook reader makes, then picked and drafted.
export function ssPage(post, comments, nowMs = Date.now()) {
  const P = post || {};
  const out = [{ text: `${s(P.title)}\nby ${s(P.author)}${P.comments ? ` · ${P.comments} comments` : ""}\n\n${s(P.text)}`, link: s(P.link), age: ssAgo(P.date, nowMs) }];
  const walk = (cs, parent, depth) => {
    for (const c of cs || []) {
      if (!c || c.deleted || out.length > 60) continue;
      const kids = (c.children || []).filter((k) => k && !k.deleted);
      const writer = s(c.name) && s(c.name) === s(P.author);
      out.push({ text: `COMMENT by ${s(c.name)}${writer ? " (the post's writer)" : ""}${parent ? ` (replying to ${parent})` : ""} on "${s(P.title)}"${kids.length ? ` · ${kids.length} repl${kids.length === 1 ? "y" : "ies"} below` : ""}\n${s(c.body).slice(0, 1500)}`, link: `${s(P.link).replace(/\/$/, "")}/comment/${c.id}`, age: ssAgo(c.date, nowMs) });
      if (depth < 2) walk(c.children, s(c.name), depth + 1);
    }
  };
  walk(comments, "", 0);
  return out;
}
async function ssPost(env, m, st, meta, r, add) {
  let j; try { j = JSON.parse(s(r.body)); } catch { j = {}; }
  const P = meta.post || {};
  const what = meta.home ? "one of their own Substack posts with its comments: comments and questions waiting for their answer (a comment with replies below may already be answered)" : "one Substack post by a writer they follow, with its comments. Best: a live conversation they can join (commenters talking to each other, or a question or struggle anyone could answer) where their expertise helps; then a comment on the post itself that adds to it. A question addressed only to the writer (by name, or about the writer's own plans or choices) is the weakest: pick it only if nothing better is here, and the draft must add their own experience rather than answer for the writer";
  return await fromText(env, m, st, { ...meta, what }, { url: s(P.link) }, { body: JSON.stringify({ posts: ssPage(P, j.comments || []) }) }, add);
}

// YouTube channel: open the 2 newest videos to read their comments.
async function ytVideos(env, m, runId, meta, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { add.failed = 1; return; }
  add.read = 1;
  const seen = new Set();
  const vids = (pg.links || []).map((l) => l[0]).filter((u) => /youtube\.com\/(watch\?v=|shorts\/)/.test(u)).map((u) => u.replace(/&.*$/, "")).filter((u) => (seen.has(u) ? false : seen.add(u)));
  const pick = vids.slice(0, 2);
  if (!pick.length) { add.dropped["no videos found"] = 1; return; }
  const jobs = pick.map((u) => ({ kind: "page", url: u, wait: 2500, scrolls: 4, links: true, meta: { ...meta, step: "text", what: "one of their own YouTube videos: viewer comments waiting for their answer" } }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}

// Any other page: Haiku reads the page text, picks what's worth answering and drafts.
// Extension 0.8.0 sends Facebook group posts one by one ({text, link, age}), collected while it scrolled.
// Posts whose own link says they're older than FRESH_DAYS are left out before any AI call (counted as old);
// the rest become the page text, each headed by its L number and age, and lead the LINKS list.
// The link a card opens (11 Dec, Christopher: "If we're going to do that it needs to be one click"): straight to
// the post or comment. LinkedIn's notification links are "/feed/?highlightedUpdateUrn=<urn>", so cutting the query
// left the bare feed; they become the post's own address. The parts that open a post at one comment are kept
// (LinkedIn commentUrn/replyUrn, Facebook comment_id/reply_comment_id); everything else (tracking) is dropped.
export { keyOf };
export function cardUrl(u) {
  try {
    const x = new URL(s(u));
    const keep = (ks) => { const q = ks.filter((k) => x.searchParams.get(k)).map((k) => k + "=" + encodeURIComponent(x.searchParams.get(k))); return x.origin + x.pathname + (q.length ? "?" + q.join("&") : ""); };
    if (/(^|\.)linkedin\.com$/.test(x.hostname)) {
      const h = x.searchParams.get("highlightedUpdateUrn");
      if (/^\/feed\/?$/.test(x.pathname) && /^urn:li:[a-zA-Z]+:/.test(s(h))) return "https://www.linkedin.com/feed/update/" + h + "/";
      return keep(["commentUrn", "replyUrn"]);
    }
    if (/(^|\.)facebook\.com$/.test(x.hostname)) return keep(["comment_id", "reply_comment_id"]);
    return x.origin + x.pathname;
  } catch { return s(u).replace(/\?.*$/, ""); }
}
const bare = (u) => s(u).replace(/\?.*$/, "");
// A card's own address as a key: YouTube's watch?v=…&lc=… (one comment) keeps its v and lc; others lose the query.
export function linkKey(u) {
  const x = s(u).replace(/#.*$/, "");
  const m = /^https:\/\/(?:www\.)?youtube\.com\/watch\?(.*)$/.exec(x);
  if (m) { const q = new URLSearchParams(m[1]); const v = q.get("v"), lc = q.get("lc"); return "https://www.youtube.com/watch?v=" + encodeURIComponent(v || "") + (lc ? "&lc=" + encodeURIComponent(lc) : ""); }
  return x.replace(/\?.*$/, "");
}
export function fromPosts(pg, add) {
  const posts = Array.isArray(pg && pg.posts) ? pg.posts.filter((p) => p && s(p.text).trim()) : [];
  if (!posts.length) return null;
  const links = [], parts = [], linkAge = new Map(), seen = new Set();
  let old = 0;
  // Newest first: a post with no age between two dated posts is no older than the dated post after it (S755,
  // Christopher's test: 5 of 18 posts had no date link). Pinned posts on top aren't between two, so left alone.
  // Extension 0.8.0 also sends p.date, the full date from Facebook's tooltip when the age link was scrambled.
  // 0.8.3: Facebook's own data gives each post's exact time (seconds), author and comment count.
  for (const p of posts) if (isFinite(+p.time) && +p.time > 0) { const d = Math.max(0, (Date.now() / 1000 - +p.time) / 86400); p.age = d < 1 / 24 ? Math.max(1, Math.round(d * 1440)) + "m" : d < 1 ? Math.round(d * 24) + "h" : Math.floor(d) + "d"; }
  for (const p of posts) if (ageDays(p.age) == null && p.date) { const d = dateDays(p.date); if (d != null) p.age = d < 1 / 24 ? Math.max(1, Math.round(d * 1440)) + "m" : d < 1 ? Math.round(d * 24) + "h" : Math.floor(d) + "d"; }
  const dated = posts.map((p) => ageDays(p.age));
  const bound = posts.map((p, i) => {
    if (dated[i] != null || !i) return null;
    const before = dated.slice(0, i).some((x) => x != null);
    const after = dated.slice(i + 1).find((x) => x != null);
    return before && after != null ? after : null;
  });
  for (const [i, p] of posts.entries()) {
    if (bound[i] != null) p.age = "≤" + (bound[i] < 1 ? Math.max(1, Math.round(bound[i] * 24)) + "h" : Math.ceil(bound[i]) + "d");
    const u = linkKey(p.link);
    const d = bound[i] != null ? bound[i] : ageDays(p.age);
    if (d != null && d > FRESH_DAYS) { old++; continue; }
    let tag = "";
    if (/^https:\/\//.test(u) && !seen.has(u)) { seen.add(u); tag = "L" + links.length; links.push(`[${tag}] ${u} ${s(p.age).replace(/\s+/g, " ").slice(0, 30)}`); if (d != null) linkAge.set(u, d); }
    parts.push(`=== POST${tag ? " [" + tag + "]" : " (no link)"} · age: ${s(p.age) || "not shown"}${p.author ? " · by " + s(p.author).slice(0, 80) : ""}${isFinite(+p.cc) && p.cc !== undefined ? " · " + (+p.cc) + " comment" + (+p.cc === 1 ? "" : "s") : ""} ===\n${s(p.text).slice(0, 4000)}`);
  }
  if (old && add) add.dropped[OLD] = (add.dropped[OLD] || 0) + old;
  const undated = dated.filter((x) => x == null).length, inferred = bound.filter((x) => x != null).length;
  if (add) add.group = { total: posts.length, old, undated: undated - inferred, inferred };
  return { text: parts.join("\n\n"), links, linkAge, total: posts.length, old };
}

// YouTube Studio (0.8.5): unanswered comments from Studio's own data (pg.ytdata), no page text. Comments over
// FRESH_DAYS are dropped here (Studio only gives "3 days ago"-style times); the rest are judged and drafted like any
// other page's comments, each card opening the video at that comment (Studio's own "view comment" link).
export function ytPosts(yd, nowMs = Date.now()) {
  const list = Array.isArray(yd && yd.comments) ? yd.comments : [];
  const out = [], old = [];
  for (const c of list) {
    if (!c || !s(c.text).trim() || c.owner) continue;
    const d = ageDays(c.published);
    if (d == null || d > FRESH_DAYS) { old.push(c); continue; }
    const link = /^https:\/\/(www\.)?youtube\.com\//.test(s(c.url)) ? s(c.url) : c.video_id ? "https://www.youtube.com/watch?v=" + encodeURIComponent(c.video_id) + "&lc=" + encodeURIComponent(s(c.id)) : "";
    const on = c.kind === "short" ? "Short" : c.kind === "post" ? "post" : "video";
    out.push({ text: s(c.text) + "\n(comment on their " + on + (c.video_title ? ": \"" + s(c.video_title) + "\"" : "") + ")", author: s(c.author), age: s(c.published).replace(/\s+ago$/, ""), link });
  }
  return { posts: out, old: old.length, total: list.length };
}
// Facebook notifications (0.8.5): keep replies and mentions on their own posts and comments, then open each post at
// that comment (one read each, background tab) to make the card, even in a group that isn't on their list.
async function fbNotif(env, m, runId, meta, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { pg = { text: s(r.body) }; }
  const links = Array.isArray(pg.links) ? pg.links : [];
  if (!links.length && s(pg.text).length < 200) { add.failed = 1; add.dropped[/log ?in|sign ?in/i.test(s(pg.text)) ? "not signed in to Facebook" : "notifications page didn't load"] = 1; return; }
  add.read = 1;
  const { picks, old } = notifPicks(links);
  add.found = picks.length;
  if (old) add.dropped[OLD] = (add.dropped[OLD] || 0) + old;
  if (!picks.length) { add.dropped["no new replies or mentions in your notifications"] = 1; return; }
  const jobs = picks.map((p) => ({ kind: "page", url: p.url, links: true, wait: 2500, scrolls: 0, try_hidden: true, no_window: true, min_version: "0.8.3", meta: { ch: "facebook", home: true, name: p.group || "Facebook notifications", step: "text", notif: true, what: "a Facebook post opened at one comment, from their notifications: \"" + p.text + "\". Make at most ONE card: the comment where " + (p.person || "someone") + " replied to them or mentioned them (kind \"reply\", person = " + (p.person || "the commenter") + ", original = that comment). Draft their reply to that comment. Leave out everything else on the page." } }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}
async function ytStudio(env, m, st, meta, job, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { pg = {}; }
  const yd = pg && pg.ytdata;
  if (!yd || !yd.ok) { add.failed = 1; add.dropped["YouTube Studio couldn't be read" + (yd && yd.error ? " (" + s(yd.error).slice(0, 160) + ")" : "") + "; the next run tries again"] = 1; return []; }
  const { posts, old, total } = ytPosts(yd);
  add.read = 1; add.found = total;
  if (old) add.dropped[OLD] = (add.dropped[OLD] || 0) + old;
  if (!posts.length) { add.dropped[total ? "no unanswered comments from the last " + FRESH_DAYS + " days" : "no unanswered comments"] = (add.dropped[total ? "no unanswered comments from the last " + FRESH_DAYS + " days" : "no unanswered comments"] || 0) + 1; return []; }
  const meta2 = { ...meta, step: "text", what: "comments on their own YouTube videos, Shorts and posts that they haven't answered yet (from YouTube Studio), newest first. Each POST block is ONE viewer's comment: the person is the commenter, kind is \"comment\", original is the comment, post_title is the video's title shown in brackets, and their own channel is the post_author. Draft their reply to that commenter." };
  return await fromText(env, m, st, meta2, job, { ok: true, body: JSON.stringify({ url: job.url, text: "", posts, hidden: true }) }, add);
}
async function fromText(env, m, st, meta, job, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { pg = { text: s(r.body) }; }
  // 0.8.3: the Facebook data reader couldn't run and the extension read the screen instead: say why in the run notes.
  if (pg && pg.fbdata && pg.fbdata.fell_back) { const k = "read the old way (Facebook data: " + s(pg.fbdata.error).slice(0, 400) + ")"; add.dropped[k] = (add.dropped[k] || 0) + 1; }
  const fp = fromPosts(pg, add);
  if (fp && fp.total && !fp.links.length && !fp.text) {
    // Every post collected was older than FRESH_DAYS: the group was read, nothing fresh in it.
    add.read = 1; add.found = fp.total;
    if (meta.ch === "facebook" && meta.id && !meta.home) { add.stale = true; add.dropped["group quiet: nothing from the last " + FRESH_DAYS + " days, replaced next run"] = 1; }
    return [];
  }
  const text = (fp ? fp.text : s(pg.text)).slice(0, 24000);
  if (!fp && text.length < 200) { add.failed = 1; add.dropped[/log ?in|sign ?in/i.test(text) ? "not signed in" : "page didn't load"] = 1; return []; }
  add.read = 1;
  // Nothing more fits on today's list for this site: don't pay to pick and draft from this page.
  if (!fits(await listState(env, m.id, st), { platform: meta.ch })) { add.dropped[FULL] = (add.dropped[FULL] || 0) + 1; add.skipped = true; return []; }
  const host = (() => { try { return new URL(job.url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
  const perma = /\/(posts|permalink|p|reel|feed\/update|watch|shorts|note|c-|p-)\b|\/groups\/[^/]+\/(posts|permalink)\//;
  const links = fp ? fp.links.slice() : (pg.links || []).map((l) => [cardUrl(l[0]), l[1]]).filter((l) => s(l[0]).includes(host.split(".").slice(-2).join(".")) && perma.test(bare(l[0]))).slice(0, 120).map((l, i) => `[L${i}] ${l[0]} ${s(l[1]).replace(/\s+/g, " ").slice(0, 60)}`);
  // Facebook scrambles the date in the post text, but each post's own link shows its age ("3d", "48m"); comment
  // links on the same post show newer ages, so a post's age is the oldest label on its links (10 Dec, Ina).
  const linkAge = new Map();
  for (const l of pg.links || []) { const u = bare(cardUrl(l[0])); const d = ageDays(l[1]); if (d != null && perma.test(u)) linkAge.set(u, Math.max(linkAge.get(u) ?? 0, d)); }
  if (fp) for (const [u, d] of fp.linkAge) linkAge.set(u, d);
  const sot = await note(env, m.id, "SOT");
  const sys = pickSystem(sot, st);
  const how = fp ? `\nHow this page was read: post by post while scrolling, newest first. Each post starts with a line "=== POST [Ln] · age: <age> ===": that L number is its "link", and that age is the post's age (use it for post_days).` : "";
  const msg = `Page: ${job.url}\nWhat this page is: ${meta.what || ""}${how}\nCommunity or account: ${meta.name}${meta.home ? " (THEIR OWN space)" : ""}\nCommunity rules: ${typeof meta.rules === "string" ? meta.rules : JSON.stringify(meta.rules || {})}\nToday: ${now().slice(0, 16)} UTC\n\nLINKS ON THE PAGE (use these for "link"):\n${links.join("\n") || "(none)"}\n\nPAGE TEXT:\n"""${text}"""`;
  const voice = await voiceFor(env, m.id, { platform: meta.ch, community: meta.name, text: text.slice(0, 4000) }); // reply memory (src/memory.js)
  const out = await call(env, "haiku", sys + voice.text, msg);
  const parsed = parseJson(out.text);
  add.found = (parsed.posts_read || 0);
  // A Facebook group with nothing from the last FRESH_DAYS days is dead for us (9 Dec, Christopher): it makes room for the next group.
  if (meta.ch === "facebook" && meta.id && !meta.home && (parsed.posts_read || 0) > 0 && +parsed.fresh_posts === 0 && +parsed.newest_days > FRESH_DAYS) { add.stale = true; add.dropped["group quiet: newest post " + Math.round(+parsed.newest_days) + " days old, replaced next run"] = 1; }
  for (const [k, v] of Object.entries(parsed.dropped || {})) add.dropped[k] = (add.dropped[k] || 0) + (+v || 1);
  const items = [];
  for (const x of (parsed.items || []).slice(0, 3)) {
    // A single post or video page: the card links to that page itself (the links on it point at OTHER posts).
    const onePost = /instagram\.com\/(?:[^/]+\/)?(p|reel)\/|youtube\.com\/(watch|shorts)|\/posts\/|\/permalink\//.test(s(job.url));
    const li = /^\[?L(\d+)\]?$/.exec(s(x.link).trim()); const link = onePost ? s(job.url) : li && links[+li[1]] ? links[+li[1]].split(" ")[1] : s(x.link);
    // The post's own link age from Facebook is exact; the AI's ages can be rounded to whole days (S755: a 15-hour-old
    // comment came back as 0 days, so the card said it happened when it was found). For the post itself, its age is
    // the item's age too.
    { const la = linkAge.get(linkKey(link));
      if (la != null) {
        const self = /^post$/i.test(s(x.kind)) || (s(x.person) && s(x.person).trim().toLowerCase() === s(x.post_author).trim().toLowerCase());
        // Never younger than what the AI read: a wrong L number must not make an old post look fresh.
        const ai = parseFloat(x.post_days);
        x.post_days = isFinite(ai) ? Math.max(ai, la) : la;
        if (self || !isFinite(parseFloat(x.item_days)) || parseFloat(x.item_days) > x.post_days) x.item_days = x.post_days;
      } }
    if (!isFinite(parseFloat(x.post_days)) && !/^\d{4}-\d{2}-\d{2}/.test(s(x.post_date)) && linkAge.has(linkKey(link))) { x.post_days = linkAge.get(linkKey(link)); if (!isFinite(parseFloat(x.item_days))) x.item_days = x.post_days; }
    // One click to the post (11 Dec, Christopher): a Facebook group card whose post link couldn't be read would open
    // the whole group feed instead, so it isn't made.
    if (meta.ch === "facebook" && !/\/(posts|permalink)\/|story_fbid=|\/photo/.test(s(link))) { add.dropped["couldn't get the post's own link"] = (add.dropped["couldn't get the post's own link"] || 0) + 1; continue; }
    items.push({ platform: meta.ch, community: meta.name, post_title: s(x.post_title).slice(0, 140), post_author: s(x.post_author), kind: s(x.kind) || "comment", person: s(x.person), link: /^https:\/\//.test(link) ? link : job.url, post_date: dateOf(x.post_date, x.post_days), ...(isFinite(parseFloat(x.item_days)) ? { event_at: new Date(Date.now() - parseFloat(x.item_days) * 864e5).toISOString() } : {}), original: s(x.original).slice(0, 3000), context: s(x.context).slice(0, 400), draft: s(x.draft), tag: s(x.tag), bucket: meta.home ? "home" : "outreach", rule: meta.home ? "home" : "outside", ai_risk: s(x.ai_risk) || "low", ...(voice.n ? { mem: voice.n } : {}) });
  }
  // The AI was told the rule; code checks it too. A card with no age at all is left out (src/fresh.js).
  const kept = items.filter((it) => { const bad = tooOld(it, Date.now(), true); if (bad) { const k = it.post_date || it.event_at ? OLD : NO_DATE; add.dropped[k] = (add.dropped[k] || 0) + 1; } return !bad; });
  add.worth = kept.length;
  return await checkDrafts(env, await roomFor(env, m.id, st, kept, add));
}

// ---------- DMs ----------
// Skool conversations whose last message is theirs (last FRESH_DAYS days): read each one, then draft a reply.
async function skoolDms(env, m, runId, meta, r, add) {
  let j; try { j = JSON.parse(s(r.body)); } catch { add.failed = 1; add.dropped["couldn't read Skool messages"] = 1; return; }
  add.read = 1;
  const waiting = (j.channels || []).filter((c) => c.last_message && c.user && s(c.last_message.metadata && c.last_message.metadata.src) === s(c.user.id) && Date.now() - Date.parse(c.last_message_at || c.updated_at) < FRESH_MS);
  add.found = waiting.length;
  if (!waiting.length) { add.dropped["no messages waiting on you"] = 1; return; }
  const jobs = waiting.slice(0, 6).map((c) => ({ kind: "fetch", url: `https://api2.skool.com/channels/${c.id}/messages?after=1`, meta: { ch: "skool", home: true, name: "Skool messages", step: "skool_dm_thread", channel_id: c.id, person: [c.user.first_name, c.user.last_name].filter(Boolean).join(" ") || s(c.user.name), person_id: c.user.id, last: s(c.last_message.metadata && c.last_message.metadata.content).slice(0, 2000), last_at: c.last_message_at } }));
  await queueJobs(env, m.id, jobs, "sweep:" + runId);
  await env.DB.prepare("UPDATE sweep_runs SET total=total+? WHERE id=?").bind(jobs.length, runId).run();
}
async function skoolDmThread(env, m, st, meta, r, add) {
  let j; try { j = JSON.parse(s(r.body)); } catch { j = {}; }
  const msgs = (j.messages || []).slice().sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).slice(-12);
  const convo = msgs.length ? msgs.map((x) => `${s(x.metadata && x.metadata.src) === s(meta.person_id) ? meta.person : "THEM (the member you write for)"}: ${s(x.metadata && x.metadata.content).slice(0, 600)}`).join("\n") : `${meta.person}: ${meta.last}`;
  add.read = 1;
  const dmLink = "https://www.skool.com/chat?ch=" + meta.channel_id;
  if (!(await roomFor(env, m.id, st, [{ platform: "skool", community: "Skool messages", kind: "DM", person: meta.person, link: dmLink }], add)).length) return [];
  const sot = await note(env, m.id, "SOT");
  const out = await call(env, "haiku", system(sot) + "\n\nThis is a private direct message on Skool. Answer the last message as them, warm and short, like a person texting back. Never pitch unless they asked about an offer. If nothing needs saying back, answer with SKIP only.", `Conversation (oldest first):\n${convo.slice(-6000)}`);
  const draft = s(out.text).replace(/^["“]|["”]$/g, "").trim();
  if (!draft || /^SKIP\b/i.test(draft)) { add.dropped["nothing to answer"] = (add.dropped["nothing to answer"] || 0) + 1; return []; }
  return await checkDrafts(env, [{ platform: "skool", community: "Skool messages", kind: "DM", person: meta.person, link: dmLink, channel_id: meta.channel_id, post_date: s(meta.last_at).slice(0, 10), event_at: s(meta.last_at), original: meta.last || (msgs.length ? s(msgs[msgs.length - 1].metadata && msgs[msgs.length - 1].metadata.content) : ""), context: msgs.length > 1 ? `Conversation of ${msgs.length} messages; they wrote last.` : "They wrote last.", draft, tag: "[adds: an answer to someone waiting on you]", bucket: "home", rule: "home", ai_risk: "low" }]);
}
// Who wrote last in one inbox row, read from the page text itself (20 Dec, Christopher: DM cards showed
// conversations where he wrote last: a LinkedIn link he shared had no "You:" in front, and the AI took it for
// theirs). Returns "them", "me" or "" (can't tell). LinkedIn puts the sender's first name before every message
// from the other person ("Samantha: …"); a line with no name (a link or file preview) is the user's own. Messenger
// and Instagram show "You: …" for the user's own messages and nothing for theirs. A reaction is never a message.
const DATEISH = /^(\d{1,2}[:.]\d{2}\s*(am|pm)?|\d+\s*(m|h|d|w|min|mins|hr|hrs|wk|wks|y)|now|just now|yesterday|ieri|today|oggi|(mon|tue|wed|thu|fri|sat|sun)[a-z]*|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(,\s*\d{4})?|\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|\d{1,2}\/\d{1,2}(\/\d{2,4})?|·|active now|follow up\?|reply\?|unread|seen|sent|delivered)$/i;
export function inboxRow(text, person, ch = "") {
  const t = s(text), p = s(person).trim();
  if (!p) return null;
  let i = t.indexOf(p);
  if (i < 0) { const first = p.split(/\s+/)[0]; if (first.length < 3) return null; const re = new RegExp("(^|\\n)" + first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[^\\n]*\\n"); const mm = re.exec(t); if (!mm) return null; i = mm.index + mm[1].length; }
  const lines = t.slice(i).split("\n").slice(1, 9).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out = [];
  const TIME = /^(\d{1,2}[:.]\d{2}\s*(am|pm)?|\d+\s*(m|h|d|w|min|mins|hr|hrs|wk|wks|y)|now|yesterday|ieri)$/i;
  const nameish = (l) => /^[A-Z][^:]{1,40}$/.test(l) && !DATEISH.test(l) && !/^(Reacted|Liked|Sent|Shared|Replied|Unsent|Missed|Voice|Photo|Video|Sticker|GIF)\b/i.test(l);
  for (const l of lines) {
    if (/press return to go to conversation|open the options list/i.test(l)) break;
    // A new row starts at the next name: after the preview, or (Messenger, Instagram) after the row's time.
    if (out.length && nameish(l) && (out.some((x) => !DATEISH.test(x)) || (ch !== "linkedin" && out.some((x) => TIME.test(x))))) break;
    out.push(l);
  }
  return out;
}
export function lastSender(ch, text, person, myName) {
  const rows = inboxRow(text, person, ch);
  if (!rows || !rows.length) return "";
  const me = [s(myName).trim(), s(myName).trim().split(/\s+/)[0]].filter((x) => x.length > 1);
  const msg = rows.filter((l) => !DATEISH.test(l));
  const all = rows.join("\n");
  if (/(^|\n)\s*(You|Tu|Hai|Tú|Vous)\s*:|(^|\n)\s*You (sent|replied|reacted|shared|liked)\b|(^|\n)\s*(Sent|Seen|Delivered|Inviato|Visualizzato)\b/i.test(all)) return "me";
  if (me.some((n) => msg.some((l) => l.toLowerCase().startsWith(n.toLowerCase() + ":")))) return "me";
  if (/(^|\n)\s*reacted\b[\s\S]{0,40}\bto your message/i.test(all) && !msg.some((l) => !/reacted|to your message|unread message:?/i.test(l))) return "me";
  const first = s(person).trim().split(/\s+/)[0].toLowerCase();
  const head = (msg[0] || "").toLowerCase();
  if (ch === "linkedin") return first && (head.startsWith(first + ":") || head.startsWith(first + " sent") || head.startsWith(first + " shared")) ? "them" : (/^[^:]{2,30}:/.test(head) ? "them" : "me");
  return msg.length ? "them" : "";
}
// Instagram, LinkedIn, Facebook inboxes: who is waiting on them (from the inbox list). Inbox previews are too
// short to answer well, so these are "write it yourself" cards that open the conversation.
async function dmInbox(env, m, st, meta, job, r, add) {
  let pg; try { pg = JSON.parse(s(r.body)); } catch { pg = { text: s(r.body) }; }
  const text = s(pg.text).slice(0, 15000);
  if (text.length < 100 || /enter your pin|restore (your )?chat|end-to-end encrypted chats?|create a pin/i.test(text)) {
    add.failed = 1;
    const why = /pin|restore|end-to-end/i.test(text) ? "Facebook asked for your chat PIN (Messenger's encrypted-chat lock), so the inbox couldn't be read" : /log ?in|sign ?in/i.test(text) ? "not signed in" : "inbox didn't load";
    add.dropped[why + (text.trim() ? ` (page showed: "${text.trim().replace(/\s+/g, " ").slice(0, 80)}")` : " (empty page)")] = 1;
    return [];
  }
  add.read = 1;
  const links = (pg.links || []).filter((l) => /\/direct\/t\/|\/messaging\/thread\/|\/messages\/t\/|\/messages\/e2ee\/t\//.test(s(l[0]))).slice(0, 60).map((l, i) => `[L${i}] ${s(l[0]).replace(/\?.*$/, "")} ${s(l[1]).replace(/\s+/g, " ").slice(0, 80)}`);
  // Who they are on this site, so their own last messages aren't mistaken for the other person's.
  const acc = await env.DB.prepare("SELECT dc.account FROM device_channels dc JOIN devices d ON d.id=dc.device_id WHERE d.member_id=? AND dc.channel=? AND dc.account<>'' ORDER BY d.last_seen DESC LIMIT 1").bind(m.id, meta.ch).first().catch(() => null);
  const myName = s(acc && acc.account).split("·")[0].replace(/^@/, "").trim();
  const firstName = myName.split(/\s+/)[0] || "";
  const out = await call(env, "haiku", `You read a ${LABEL[meta.ch]} messages inbox (page text) belonging to ${myName || "the user"}. List ONLY conversations where the OTHER person sent the last message, in the last ${FRESH_DAYS} days. A conversation is NOT waiting (leave it out) when its preview starts with "You:", "You sent", "Tu:", "${firstName}:" or "${myName}:", when the conversation shows a delivery status of the user's own message ("Sent", "Seen", "Delivered", "Visualizzato", "Inviato", "You reacted"), when the last message is clearly something the user wrote (their own pitch, intro, application, subject line or follow-up), or when you can't tell who wrote last. Also skip ads, sponsored InMail, spam, automated messages and group notifications. Answer with JSON only: {"waiting":[{"person":"<the other person's name>","preview":"<their last words as shown>","when":"<as shown>", "days": <how many days ago the last message was, a number>,"link":"<L number of that conversation, else empty>"}]} (at most 6; an empty list is fine).`, `LINKS:\n${links.join("\n") || "(none)"}\n\nINBOX TEXT:\n"""${text}"""`);
  const w0 = (parseJson(out.text).waiting || []).slice(0, 6);
  // The same freshness rule in code: a message known to be older than FRESH_DAYS never becomes a card.
  const w = w0.filter((x) => { const d = parseFloat(x.days); const bad = isFinite(d) && d > FRESH_DAYS; if (bad) add.dropped[OLD] = (add.dropped[OLD] || 0) + 1; return !bad; });
  // The AI's pick is checked against the inbox text: only conversations where the other person wrote last stay.
  const w1 = w.filter((x) => { const who = lastSender(meta.ch, text, x.person, myName); if (who === "me") { add.dropped["you wrote last"] = (add.dropped["you wrote last"] || 0) + 1; return false; } x.unseen = /^unread message:?$/i.test(s(x.preview).trim()) || !s(x.preview).trim(); return true; });
  w.length = 0; w.push(...w1);
  add.found = w.length;
  if (!w.length) { add.dropped["no messages waiting on you"] = 1; return []; }
  // No usable L number: the conversation whose inbox line shows the person's name (11 Dec, Christopher: a LinkedIn DM
  // card opened the inbox, not the conversation).
  const byName = (nm) => { const n = s(nm).toLowerCase().trim(); if (!n) return ""; const hit = links.find((l) => l.toLowerCase().includes(n)) || links.find((l) => n.split(/\s+/)[0].length > 2 && l.toLowerCase().includes(" " + n.split(/\s+/)[0])); return hit ? hit.split(" ")[1] : ""; };
  return w.map((x) => { const li = /^\[?L(\d+)\]?$/.exec(s(x.link).trim()); const link = li && links[+li[1]] ? links[+li[1]].split(" ")[1] : byName(x.person) || job.url; return { status: "write-it-yourself", platform: meta.ch, community: LABEL[meta.ch] + " messages", kind: "DM", person: s(x.person).slice(0, 80), link, original: x.unseen ? "(They sent something the inbox doesn't preview: a photo, voice note, sticker or link.)" : s(x.preview).slice(0, 500), ...(isFinite(parseFloat(x.days)) ? { event_at: new Date(Date.now() - parseFloat(x.days) * 864e5).toISOString() } : {}), context: `Waiting on you${x.when ? " since " + s(x.when) : ""}. Open the conversation to read it all and answer.`, draft: "", bucket: "home", rule: "home", ai_risk: "low" }; });
}

// ---------- promos ----------
// One promo for a group whose rules allow it today, from their offers and focus (SOT §3). Posted by them
// (copied, group opened), never automatically.
async function draftPromo(env, m, st, g) {
  const sot = await note(env, m.id, "SOT");
  const pick = (h) => { const i = sot.indexOf(h); if (i < 0) return ""; const j = sot.indexOf("\n## ", i + 3); return sot.slice(i, j < 0 ? undefined : j).slice(0, 3000); };
  const offers = pick("## §3") || pick("## 3.") || pick("## §1") || "";
  if (!offers && !sot) return null;
  const promoLink = g.url || (g.platform === "skool" ? "https://www.skool.com/" + g.id : "");
  if (!(await roomFor(env, m.id, st, [{ platform: g.platform, kind: "promo post", person: "", link: promoLink }], { dropped: {} })).length) return null;
  const out = await call(env, "haiku", system(sot) + `\n\nWrite ONE promotional post for this community, following its rules exactly (where, format, links allowed). Lead with something useful or a proof point, then say plainly what the offer is and who it's for, then one clear next step with the link from their notes. Only facts from their notes. Short, plain, no hype, no emojis unless the rules or their voice use them. Answer with JSON only: {"title":"<post title, if the community uses titles>","post":"<the post>"}`, `Community: ${g.name} (${g.platform})\nRules: ${g.rules}\nRule wording: ${g.quote}\n\nTheir offers, facts and focus:\n${offers || sot.slice(0, 3000)}`);
  const j = parseJson(out.text);
  const post = s(j.post).trim();
  if (!post) return null;
  const [chk] = await checkDrafts(env, [{ platform: g.platform, community: g.name, kind: "promo post", post_title: s(j.title).slice(0, 140), person: "", link: promoLink, original: "Your promo for today: this community's rules allow one. " + (g.quote || ""), context: "You post it yourself: the post is copied and the community opens.", draft: (j.title ? s(j.title) + "\n\n" : "") + post, tag: "[promo]", bucket: "promo", rule: g.rules.slice(0, 300), ai_risk: "low" }]);
  return chk;
}

// ---------- drafting ----------
function pickSystem(sot, st) {
  const pick = (h) => { const i = sot.indexOf(h); if (i < 0) return ""; const j = sot.indexOf("\n## ", i + 3); return sot.slice(i, j < 0 ? undefined : j).slice(0, 3000); };
  const themes = pick("## §2") || pick("## 2.");
  const avoid = pick("## §5") || pick("## 5.");
  const theirRules = pick("## §6 Your rules");
  return `${system(sot)}

You are also choosing what is worth answering. You get one page of a social site (as text) or one thread.
Keep only real questions, struggles or discussions that fit their themes below. Themes are subjects, not exact words: when the people they serve ask about something their themes cover, it fits even without their niche word (e.g. for someone who coaches pet photographers, any photographer asking how to find clients, price sessions, market themselves or fill their calendar fits; a pet owner asking about pet care doesn't). The thing they'd answer (a post or a comment) must be ${FRESH_DAYS} days old or newer, and the post itself must also be ${FRESH_DAYS} days old or newer (a new comment on an older post doesn't count). Ages on the page are often short ("5h", "3d", "2w", "3w", "2mo", "1y"); on Facebook the date inside the page text is often scrambled, but the text after a post's link in the LINKS list is its age ("3d", "48m"): use it, and give that post's L number as "link": up to "2w" is fine for both; "3w", months or years are too old; when you can't tell an item's age, leave it out. Keep only items that nobody has already answered well, and that they have NOT already answered themselves. Skip ads, promos, memes, news, giveaways, job posts and anything the community rules forbid. Keep only clear opportunities (a real need they can meet, a person waiting, or a thread with engagement); small talk and thank-yous don't count. At most 2 items, and none is a fine answer.
${themes}
${avoid}
${theirRules ? "Their own rules for what to keep or skip (follow them strictly; drop anything they rule out):\n" + theirRules : ""}

Answer with JSON only, no other text:
{"posts_read": <how many posts you saw>, "fresh_posts": <how many of them are ${FRESH_DAYS} days old or newer>, "newest_days": <age in days of the newest post you saw, -1 if no dates are shown>, "dropped": {"<short reason>": <count>}, "items": [{"post_title": "<first words or title of the post>", "post_author": "<who posted it>", "person": "<who you answer>", "kind": "comment|reply|DM", "link": "<L number from the links list for this post, else empty>", "post_date": "<YYYY-MM-DD if shown>", "post_days": <age of the post in days, a number, fractions for hours (15h = 0.6)>, "item_days": <age in days of the comment you'd answer, a number, fractions for hours (3h = 0.13); same as post_days for the post itself>, "original": "<their exact words, in full>", "context": "<1-2 bare facts: age, how many replies, what others already said>", "draft": "<the reply, following every rule above>", "tag": "[adds: ...] or [support]", "ai_risk": "low|medium|high - reason"}]}`;
}

async function draftAll(env, m, st, cands, threadText, meta, add) {
  const sot = await note(env, m.id, "SOT");
  const sys = system(sot) + `\n\nThe whole thread is below for context. Read it so you don't repeat what someone already said. If the best answer is only a thank-you, write a short specific one.\n\n${threadText.slice(0, 12000)}`;
  const items = [];
  for (const c of cands) {
    const who = meta.post && meta.post.author_id === meta.me ? "You wrote this post." : `The post is by ${P(meta).author || "someone else"}, NOT by you: never write as if you were its author or the person being welcomed or thanked.`;
    const voice = await voiceFor(env, m.id, { platform: "skool", community: c.community, text: s(c.original).slice(0, 3000) }); // reply memory (src/memory.js)
    if (voice.n) c.mem = voice.n;
    const r = await call(env, "haiku", sys + voice.text, `Platform: skool · Community: ${c.community} · Reply type: ${c.kind} · Writing to: ${c.person}\n${who}${meta.home ? " This is your own community: you run it with your team, so never ask how it works or where things go in it." : ""} In the thread, lines marked (THEM) are yours. Write TO the person named in "Writing to", never about them in the third person.\nRules: ${c.rule}\n\nWhat they wrote:\n"""${s(c.original).slice(0, 3000)}"""`);
    items.push({ ...c, draft: r.text.replace(/^["“]|["”]$/g, "").trim(), tag: c.kind === "top comment" ? "[adds: a comment on a post in your space]" : "[adds: an answer to someone waiting on you]", ai_risk: "low", context: `${meta.home ? "In your own community." : "Outside group."} ${P(meta).comments} comments on the post.` });
  }
  return await checkDrafts(env, items);
}
const P = (meta) => meta.post || {};

// The blind detector on every draft; 6+ gets one rewrite.
async function checkDrafts(env, items) {
  const memberId = env && env.__meter && env.__meter.memberId;
  for (const it of items) {
    if (!it.draft) continue;
    // Reply memory (src/memory.js): a draft that reuses 5+ words in a row from one of their replies in the last 60
    // days gets one rewrite before the AI-risk check. One try only (a loop would burn AI credits).
    if (memberId) {
      try {
        const rep = await repeatOf(env, memberId, it.draft);
        if (rep) {
          const re = await call(env, "haiku", "Rewrite this reply so it doesn't reuse wording they already posted elsewhere. Keep the same meaning, facts, names, links and any [CHECK: ...]. Plain, short, their voice. Output only the reply.", `Wording they already used (don't repeat it): "${rep}"\n\nReply to rewrite:\n"""${it.draft}"""`);
          const t = s(re.text).trim().replace(/^"+|"+$/g, "");
          if (t) { it.draft = t; it.repeat_fixed = rep; }
        }
      } catch (e) {}
    }
    try {
      const d = await humanize(env, it.draft, it.original);
      it.draft = d.text;
      it.detector = d.score + "/10 - " + d.why;
      it.warn_on_approval = d.score >= WARN_AT;
      // Still above 4/10 after two rewrites: not offered as ready to post.
      if (d.score >= WARN_AT) it.detector += " (still reads as AI: edit before posting)";
    } catch (e) { it.detector = ""; }
  }
  return items;
}

// ---------- saving ----------
// Cards found per member per month (shown for interest). The monthly limit is credits (src/compare.js).
export const MONTHLY_ITEMS = 2000;
const monthOf = () => new Date().toISOString().slice(0, 7);
export async function usageThisMonth(env, memberId) {
  const r = await env.DB.prepare("SELECT items FROM member_usage WHERE member_id=? AND month=?").bind(memberId, monthOf()).first().catch(() => null);
  return (r && r.items) || 0;
}
async function isOwner(env, memberId) {
  const r = await env.DB.prepare("SELECT access FROM members WHERE id=?").bind(memberId).first().catch(() => null);
  return !!(r && r.access === "owner");
}
// Credits (AI cost) decide when runs stop; cards are only counted.
export async function overAllowance(env, memberId) {
  if (await isOwner(env, memberId)) return false;
  const { creditsUsed, MONTHLY_CREDITS } = await import("./compare.js");
  return (await creditsUsed(env, memberId)) >= MONTHLY_CREDITS;
}

// A message waiting for a reply (any site): never counted toward the daily cards.
const isDm = (o) => /^dm$/i.test(s(o.kind)) || /messages$/i.test(s(o.community));
// A post date from the AI: the date it read, else today minus the age in days it read ("3d", "2w").
// Facebook groups open on "Most relevant" (old popular posts). Newest first (CHRONOLOGICAL) was tried 10 Dec and NOT
// used: in that view Facebook keeps only the last few posts on the page after scrolling and drops the date links, so a
// read gave ~1 post instead of ~5. Needs the extension to collect posts while it scrolls (EXT-BACKLOG). Kept for that.
export function fbNewest(u) {
  const url = s(u);
  if (!/facebook\.com\/groups\/[^/?#]+\/?(\?|$)/.test(url) || /sorting_setting=/.test(url)) return url;
  return url + (url.includes("?") ? "&" : "?") + "sorting_setting=CHRONOLOGICAL";
}
// "Thursday, December 10, 2026 at 8:35 AM", "December 3 at 4:10 PM" (Facebook's date tooltip) → days ago, or null.
export function dateDays(t, nowMs = Date.now()) {
  const x = s(t).replace(/^[A-Za-z]+day,\s*/, "").replace(/\s+at\s+/i, " ").trim();
  if (!/\d/.test(x)) return null;
  const y = new Date(nowMs).getUTCFullYear();
  const withYear = (yr) => /\b\d{4}\b/.test(x) ? x : x.replace(/^([A-Za-z]+ \d{1,2})\b/, "$1, " + yr);
  let ms = Date.parse(withYear(y));
  if (isNaN(ms)) return null;
  if (ms > nowMs + 864e5 && !/\b\d{4}\b/.test(x)) ms = Date.parse(withYear(y - 1));
  return isNaN(ms) ? null : Math.max(0, (nowMs - ms) / 864e5);
}
// "3d", "48m", "5h", "2w", "3mo", "1y", "Just now", "Yesterday" (a link's text on Facebook, Instagram, LinkedIn) → days.
export function ageDays(label) {
  const t = s(label).trim().toLowerCase().replace(/^(an?|one)\s+/, "1 ").replace(/\s+ago$/, "");
  if (/^(just now|now|adesso|ora)$/.test(t)) return 0;
  if (/^(yesterday|ieri)$/.test(t)) return 1;
  const m = /^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)$/.exec(t);
  if (!m) return null;
  const n = +m[1], u = m[2];
  if (/^s/.test(u)) return 0;
  if (u === "m" || /^min/.test(u)) return n / 1440;
  if (/^h/.test(u)) return n / 24;
  if (/^d/.test(u)) return n;
  if (/^w/.test(u)) return n * 7;
  if (/^mo/.test(u)) return n * 30;
  return n * 365;
}
function dateOf(d, days) {
  if (/^\d{4}-\d{2}-\d{2}/.test(s(d))) return s(d).slice(0, 10);
  const n = parseFloat(days);
  return isFinite(n) && n >= 0 ? new Date(Date.now() - n * 864e5).toISOString().slice(0, 10) : "";
}
// YouTube Studio cards all link to the comments list (S759), so the video and the comment's start tell them apart.
const keyOf = (it) => s(it.link) + "|" + s(it.person).toLowerCase() + (/studio\.youtube\.com/.test(s(it.link)) ? "|" + s(it.post_title).toLowerCase().slice(0, 80) + "|" + s(it.original).toLowerCase().replace(/\s+/g, " ").slice(0, 60) : "");
const FULL = "today's list was already full";
const DUP = "already on your list";
// Today's list as saving sees it: what's already there (same link and person), the next number, and how many
// cards count toward today's limit. One place for these rules, shared by saveItems and by the check made
// BEFORE drafting (roomFor), so a draft is never written and then dropped.
async function listState(env, memberId, st) {
  const text = await note(env, memberId, "Drafts");
  const day = today(st);
  let max = 0, sec = "", total = 0;
  const seen = new Set(), per = {};
  for (const line of text.split("\n")) {
    if (/^#/.test(line)) { const d = line.match(/(\d{4}-\d{2}-\d{2})/); if (d) sec = d[1]; continue; }
    if (!line.startsWith("ITEM ")) continue;
    try {
      const o = JSON.parse(line.slice(5));
      if (o.status === "superseded") continue; // taken off the list (recheckCards): frees its place and its post
      if ((s(o.found).slice(0, 10) || sec) === day) max = Math.max(max, +o.n || 0);
      seen.add(keyOf(o));
      if (o.status !== "info" && !isDm(o) && s(o.found).slice(0, 10) === day) { total++; per[o.platform] = (per[o.platform] || 0) + 1; }
    } catch {}
  }
  // The member's daily size and per-channel caps.
  const { USAGE, usageOf } = await import("./account.js");
  const lvl = usageOf(st);
  const MAX = { light: 25, medium: 50, heavy: 35 }[lvl] || 35; // 8 Dec (Christopher): 35 cards a day at this level, plus DMs
  const CAPS = (USAGE[lvl] && USAGE[lvl].caps) || {};
  return { seen, max, total, per, MAX, CAPS };
}
// Would this card still fit on today's list? DMs don't count toward the daily cards.
const fits = (L, it) => isDm(it) || !(L.total >= L.MAX || (L.CAPS[it.platform] && (L.per[it.platform] || 0) >= L.CAPS[it.platform]));

// Before any AI call: keep only what could still go on today's list, and say why the rest was left out.
// (8 Dec: one run wrote 123 drafts for a list with room for 30; the other 93 were paid for and thrown away.)
async function roomFor(env, memberId, st, cands, add) {
  if (!cands.length) return cands;
  const L = await listState(env, memberId, st);
  const out = [];
  for (const c of cands) {
    if (tooOld(c)) { add.dropped[OLD] = (add.dropped[OLD] || 0) + 1; continue; } // the one freshness rule (src/fresh.js)
    if (L.seen.has(keyOf(c))) { add.dropped[DUP] = (add.dropped[DUP] || 0) + 1; continue; }
    if (!fits(L, c)) { add.dropped[FULL] = (add.dropped[FULL] || 0) + 1; continue; }
    if (!isDm(c)) { L.total++; L.per[c.platform] = (L.per[c.platform] || 0) + 1; }
    L.seen.add(keyOf(c));
    out.push(c);
  }
  return out;
}

// Saves cards and notes to the Drafts note. Returns how many cards really went on the list (the daily limit and
// duplicates are applied here), so counts shown to the member match what they see.
async function saveItems(env, memberId, st, items, runId = "") {
  const L = await listState(env, memberId, st);
  let max = L.max;
  const lines = [];
  const out = { saved: 0, full: 0, dup: 0, old: 0 };
  for (const it of items) {
    const card = it.status !== "info";
    if (card && tooOld(it)) { out.old++; continue; } // last check before the list: no path can save a stale card
    if (card && L.seen.has(keyOf(it))) { out.dup++; continue; }
    if (card && !fits(L, it)) { out.full++; continue; }
    if (card && !isDm(it)) { L.total++; L.per[it.platform] = (L.per[it.platform] || 0) + 1; }
    L.seen.add(keyOf(it));
    lines.push("ITEM " + JSON.stringify({ n: ++max, found: now().slice(0, 16), ...(runId ? { run: runId } : {}), ...it, status: it.status || "waiting" }));
    if (card) out.saved++;
  }
  if (lines.length) await appendDrafts(env, memberId, lines.join("\n"));
  if (out.saved) await env.DB.prepare("INSERT INTO member_usage (member_id, month, items) VALUES (?,?,?) ON CONFLICT(member_id, month) DO UPDATE SET items=items+excluded.items").bind(memberId, monthOf(), out.saved).run().catch(() => {});
  return out;
}

// What the member actually sees from this run, counted the way Today's List shows it (after the daily limit,
// duplicates and the end-of-run curation): cards from this run, per site, and everything on today's list.
async function onList(env, memberId, runId, st) {
  const { parseDrafts } = await import("./account.js");
  const shown = parseDrafts(await note(env, memberId, "Drafts")).filter((it) => it.json && !/^(info|set_aside)/i.test(it.status));
  const mine = shown.filter((it) => s(it.o.run) === runId);
  const by = {};
  for (const it of mine) { const p = s(it.o.platform).toLowerCase(); by[p] = (by[p] || 0) + 1; }
  const dayNow = today(st);
  return { total: mine.length, by, today: shown.filter((it) => !it.day || Math.round((Date.parse(dayNow) - Date.parse(it.day)) / 864e5) <= 0).length };
}

export const __saveItemsForTest = (...a) => saveItems(...a);

async function appendDrafts(env, memberId, add) {
  const db = env.DB;
  const row = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(memberId).first();
  if (row) await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind((s(row.content) + "\n" + add).slice(-390000), now(), memberId).run();
  else await db.prepare("INSERT INTO member_notes (member_id, file, content, updated) VALUES (?,?,?,?)").bind(memberId, "Drafts", "# Drafts\n" + add, now()).run();
}

// ---------- 4. finishing ----------
async function bump(env, runId, ch, add) {
  const row = await env.DB.prepare("SELECT stats FROM sweep_runs WHERE id=?").bind(runId).first();
  if (!row) return;
  let st; try { st = JSON.parse(row.stats || "{}"); } catch { st = {}; }
  st.ch = st.ch || {};
  const c = st.ch[ch] || (st.ch[ch] = { read: 0, failed: 0, found: 0, kept: 0, dropped: {} });
  c.read += add.read; c.failed += add.failed; c.found += add.found; c.kept += add.kept;
  for (const [k, v] of Object.entries(add.dropped)) c.dropped[k] = (c.dropped[k] || 0) + v;
  // Posts collected per Facebook group (extension 0.8.0), for /account/admin/runlog.
  if (add.group && add.name) { c.groups = c.groups || []; if (c.groups.length < 30) c.groups.push({ name: s(add.name).slice(0, 60), ...add.group, kept: add.kept || 0 }); }
  if (add.likes && add.likes.length) { st.likes = st.likes || []; const seen = new Set(st.likes.map((x) => x.id)); for (const x of add.likes) if (!seen.has(x.id) && st.likes.length < 50) { st.likes.push(x); seen.add(x.id); } }
  await env.DB.prepare("UPDATE sweep_runs SET stats=? WHERE id=?").bind(JSON.stringify(st), runId).run();
}

async function maybeFinish(env, m, runId, st) {
  const db = env.DB;
  const run = await db.prepare("SELECT * FROM sweep_runs WHERE id=?").bind(runId).first();
  if (!run || run.status !== "running") return;
  const left = await db.prepare("SELECT COUNT(*) AS n FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(m.id, "sweep:" + runId).first();
  if (left && left.n > 0) return;
  // Claim the finish (one caller only), do it, then mark done. A finish cut short (Worker time limit) stays
  // "finishing" and dailySweeps finishes it again (9 Dec: a run's notes and email were lost when this was cut short).
  const claim = await db.prepare("UPDATE sweep_runs SET status='finishing', finished=? WHERE id=? AND status='running'").bind(now(), runId).run();
  if (!claim.meta || !claim.meta.changes) return;
  try { await finishRun(env, m, run, st); }
  catch (e) { console.warn("finish", e && e.message); await db.prepare("UPDATE sweep_runs SET stats=json_set(COALESCE(stats,'{}'),'$.finish_error',?) WHERE id=?").bind(s(e && e.message).slice(0, 300), runId).run().catch(() => {}); }
  await db.prepare("UPDATE sweep_runs SET status='done', finished=? WHERE id=? AND status='finishing'").bind(now(), runId).run();
}
async function finishRun(env, m, run, st) {
  const db = env.DB, runId = run.id;
  let stats; try { stats = JSON.parse(run.stats || "{}"); } catch { stats = {}; }
  const extra = [];
  // One Likes card for their own communities: Approve likes them all (on Skool, through the extension).
  if ((stats.likes || []).length) {
    const L = stats.likes.slice(0, 50);
    const posts = L.filter((x) => x.what === "post").length;
    extra.push({ platform: "skool", community: "Your communities", kind: "likes", bucket: "home", person: "", link: L[0].link, original: `Like ${L.length} thing${L.length === 1 ? "" : "s"} in your own communities (${posts} post${posts === 1 ? "" : "s"}, ${L.length - posts} comment${L.length - posts === 1 ? "" : "s"}) from the last 7 days:\n` + L.map((x) => `• ${x.who}: ${x.text}${x.text.length >= 80 ? "…" : ""}`).join("\n"), draft: "", like_targets: L.map((x) => x.id), like_items: L.map((x) => ({ id: x.id, what: x.what, who: x.who, text: x.text, link: x.link })), tag: "[support]", ai_risk: "low" });
  }
  // Promos where the rules allow one today.
  for (const g of stats.promos || []) { try { const pr = await draftPromo(env, m, st, g); if (pr) extra.push(pr); } catch (e) {} }
  if (extra.length) { const sv = await saveItems(env, m.id, st, extra, runId); const c = (stats.ch.skool = stats.ch.skool || { read: 0, failed: 0, found: 0, kept: 0, dropped: {} }); c.kept += sv.saved; }
  // Curate first, so every number below (run notes, email) is what's really on the list.
  let aside = {};
  try { aside = (await curate(env, m, st)) || {}; } catch (e) { console.warn("curate", e && e.message); }
  // What the member sees from this run (8 Dec, Christopher: "the email says 123 cards but I only have 30":
  // the old count was every draft the run wrote, before the daily limit, duplicates and curation).
  const savedAll = Object.values(stats.ch || {}).reduce((a, c) => a + (c.kept || 0), 0);
  const on = await onList(env, m.id, runId, st).catch(() => ({ total: savedAll, by: null, today: savedAll }));
  const lines = [];
  for (const [ch, c] of Object.entries(stats.ch || {})) {
    const shown = on.by ? (on.by[ch] || 0) : (c.kept || 0);
    const dropped = { ...(c.dropped || {}) };
    if (aside[ch]) dropped["set aside: smaller opportunities than the ones kept"] = aside[ch];
    const why = Object.entries(dropped).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${v} ${k}`).join(", ");
    let t = `${LABEL[ch] || ch}: read ${c.read} page${c.read === 1 ? "" : "s"}, ${c.found} fresh, ${shown} kept` + (why ? ` (dropped: ${why})` : "") + (c.failed ? `. ${c.failed} couldn't be read` : "") + ".";
    if (ch === "skool" && stats.skool_cloud) t += " Read through Skoolgrades (Chrome not needed).";
    const full = !shown && c.read > 0 && (dropped[FULL] || 0) > 0;
    if (c.nogroups) t += " " + NO_GROUPS(ch, c.groups_error);
    else if (!shown) t += " " + (c.read === 0 ? `Nothing was read on ${LABEL[ch] || ch}: check the channel is switched on and you're signed in there in Chrome (Channels page, Recheck).` : full ? "Today's list was already full, so nothing was added from here." : HOW_MORE[ch] || "");
    const off = c.read === 0 && Object.keys(dropped).some((k) => /switched off/i.test(k));
    lines.push({ status: "info", run: runId, platform: ch, kind: "summary", stats: { read: c.read, found: c.found, kept: shown, failed: c.failed }, dropped, state: off ? "off" : c.read === 0 ? "unread" : shown ? "ok" : "empty", advice: c.nogroups ? NO_GROUPS(ch, c.groups_error) : shown ? "" : c.read === 0 ? (off ? "" : "Check you're signed in to " + (LABEL[ch] || ch) + " in Chrome, then Recheck on the Channels page.") : full ? "Today's list was already full, so nothing was added from here. Tomorrow's run starts a new list." : (HOW_MORE[ch] || ""), original: t, draft: "" });
  }
  if (lines.length) await saveItems(env, m.id, st, lines, runId);
  // Every run gets its email (10 Dec, Christopher, after Kate's silent empty day: "Should a daily run with no cards
  // email members an explanation?" "Yes"). An empty run's email says, per channel, why nothing came up.
  // Owner test runs (/account/admin/run) don't email (11 Dec, Christopher: "Two alerts back to back?").
  if (!stats.quiet) await readyEmail(env, m, on.total, on.today, on.total ? [] : lines.map((l) => l.original), asleepChannels(stats), await newestExtVersion(env, m.id)).catch(() => {});
}
// Which channels need the member's computer (S759, Christopher: "say it plainly everywhere"): setup, run email,
// landing page and presentation use these words.
export const COMPUTER_RULE = "Skool runs in the cloud through Skoolgrades, so it works with your laptop closed. Substack reading is in the cloud too. Facebook, Messenger, Instagram, LinkedIn and YouTube need your computer on, Chrome open and the Chime In extension signed in to each site at run time: they're read in quiet background tabs. If your computer is asleep, those are skipped for that run and Skool still arrives.";
const CLOUD_CH = new Set(["skool", "substack"]);
// Channels the extension should have read but didn't (nothing read, not switched off): most often a sleeping computer.
export function asleepChannels(stats) {
  return Object.entries((stats && stats.ch) || {}).filter(([ch, c]) => !(CLOUD_CH.has(ch) && (ch !== "skool" || stats.skool_cloud)) && c && c.read === 0 && !c.nogroups && !Object.keys(c.dropped || {}).some((k) => /switched off|asked us to slow down/i.test(k))).map(([ch]) => ch);
}
// "Your list is ready": so they can close the tab and come back.
async function newestExtVersion(env, memberId) {
  const r = await env.DB.prepare("SELECT version FROM devices WHERE member_id=? ORDER BY last_seen DESC LIMIT 1").bind(memberId).first().catch(() => null);
  return s(r && r.version);
}
export function computerNote(asleep = []) {
  const names = asleep.map((c) => LABEL[c] || c);
  const list = names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0] || "";
  return (names.length ? `${list} couldn't be read this time: was your computer asleep or Chrome closed? Those sites are read in Chrome on your computer, so they're skipped when it's off. ` : "") + "Skool works anytime (it runs in the cloud, even with your laptop closed); Facebook, Instagram, LinkedIn and YouTube read when your computer is on with Chrome open.";
}
async function readyEmail(env, m, kept, onToday = 0, why = [], asleep = [], extVer = "") {
  if (!env.RESEND_API_KEY) return;
  let email = m.email;
  if (!email) { const r = await env.DB.prepare("SELECT email FROM members WHERE id=?").bind(m.id).first().catch(() => null); email = r && r.email; }
  if (!email) return;
  const url = (env.PUBLIC_ORIGIN || "https://chime-in-beta.christopher-ee2.workers.dev") + "/account#list";
  const head = kept ? `Your Chime In list is ready: ${kept} new card${kept === 1 ? "" : "s"}` : "Your Chime In run is done: nothing new this time";
  const more = kept && onToday > kept ? ` With the cards still waiting from earlier, there are ${onToday} on today's list.` : "";
  const body = kept ? "Each card has a draft reply waiting for you. Nothing is posted until you click Approve." + more : "Chime In read your channels and found nothing new worth answering this time. Here's what happened on each one:";
  const whyTxt = why.length ? "\n\n" + why.map((w) => "- " + w).join("\n") : "";
  const escH = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const whyHtml = why.length ? "<ul>" + why.map((w) => "<li>" + escH(w) + "</li>").join("") + "</ul>" : "";
  const { LATEST_EXT } = await import("./channelsui.js");
  // 0.8.5 Your groups: confirmed groups that left their joined list since the last email (said once, then cleared).
  let lostTxt = "";
  try {
    const row = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first();
    const stl = row ? JSON.parse(row.json || "{}") : {};
    if (Array.isArray(stl.confirmed_lost) && stl.confirmed_lost.length) {
      lostTxt = " No longer in your groups list, so Chime In stopped reading " + (stl.confirmed_lost.length === 1 ? "it" : "them") + " every day: " + stl.confirmed_lost.map((x) => s(x.name) + " (" + (LABEL[x.platform] || x.platform) + ")").join(", ") + ". You can pick others on the Targets page.";
      delete stl.confirmed_lost;
      await env.DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(stl), m.id).run();
    }
  } catch { lostTxt = ""; }
  const pc = lostTxt.trim() + (lostTxt ? " " : "") + computerNote(asleep) + (extVer && verAtLeast(LATEST_EXT, extVer) && extVer !== LATEST_EXT ? ` Your Chime In extension is ${extVer}; the newest is ${LATEST_EXT}. Open Chime In on your computer and click Update now (or restart Chrome).` : "");
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>", to: [email], subject: head, text: `${head}.\n\n${body}${whyTxt}\n\n${kept ? "See " + kept + " result" + (kept === 1 ? "" : "s") : "Open your list"}: ${url}\n\n${pc}\n\nChime In by Dreamtech`, html: `<p style="font-size:17px"><b>${head}.</b></p><p>${body}</p>${whyHtml}<p><a href="${url}" style="display:inline-block;background:#16A34A;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:700">${kept ? "See " + kept + " result" + (kept === 1 ? "" : "s") : "Open today's list"}</a></p><p style="color:#555;font-size:14px">${escH(pc)}</p><p style="color:#888">Chime In by Dreamtech</p>` }),
  });
}
const HOW_MORE = {
  skool: "To find more: join 2 or 3 active groups where your people ask questions (Targets page) or let discovery suggest some.",
  facebook: "To find more: add busier Facebook groups on the Targets page; quiet or promo-only groups rarely have questions.",
  instagram: "To find more: follow a few more accounts in your field that post often and get real comments.",
  linkedin: "To find more: follow 5 to 10 people in your field who post weekly, so your feed shows their posts.",
  youtube: "No comments waiting on your newest videos.",
  substack: "To find more: subscribe to a few active writers in your field; their notes show up in your feed.",
};

// ---------- helpers ----------
// Fewer, better cards (8 Dec, Christopher: "more thoughtfully curated, fewer cards, big opportunities!").
// When a run finishes, Haiku ranks today's waiting cards (not messages, likes or promos) and keeps the best KEEP_BEST;
// the rest are set aside (status "set_aside", hidden from the list).
export const KEEP_BEST = 20;
async function curate(env, m, st) {
  const db = env.DB;
  const row = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(m.id).first();
  const text = s(row && row.content);
  const day = now().slice(0, 10);
  const cand = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("ITEM ")) continue;
    let o; try { o = JSON.parse(line.slice(5)); } catch { continue; }
    if (s(o.found).slice(0, 10) !== day || s(o.status || "waiting") !== "waiting" || isDm(o) || /^(likes|promo post|summary|notice)$/i.test(s(o.kind))) continue;
    cand.push({ line, o });
  }
  if (cand.length <= KEEP_BEST) return {};
  const sot = await note(env, m.id, "SOT");
  const list = cand.map((c, i) => `${i + 1}. [${s(c.o.platform)} · ${s(c.o.community).slice(0, 50)}${c.o.bucket === "home" ? " · their own space" : ""}] ${s(c.o.post_title || c.o.kind).slice(0, 90)} | ${s(c.o.original).replace(/\s+/g, " ").slice(0, 220)}`).join("\n");
  const out = await call(env, "haiku", system(sot) + `\n\nYou curate this person's daily list of conversations to join. Pick the ${KEEP_BEST} BIGGEST opportunities: a real question or struggle they can genuinely help with, from their ideal clients, with visible engagement or a person clearly waiting, where a reply builds trust or leads to their offer. In their own spaces, favour members who are waiting on them. Drop small talk, thank-yous, congratulations, low-stakes chatter and anything a one-line reply would cover. Answer with the numbers only, best first, comma-separated.`, list);
  const keep = new Set((s(out.text).match(/\d+/g) || []).map(Number).filter((n) => n >= 1 && n <= cand.length).slice(0, KEEP_BEST));
  if (keep.size < Math.min(5, KEEP_BEST)) return {}; // a bad answer: leave the list alone
  let next = text;
  const aside = {};
  cand.forEach((c, i) => { if (!keep.has(i + 1)) { next = next.replace(c.line, "ITEM " + JSON.stringify({ ...c.o, status: "set_aside" })); const p = s(c.o.platform).toLowerCase(); aside[p] = (aside[p] || 0) + 1; } });
  if (next !== text) await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(next, now(), m.id).run();
  return aside; // how many cards were set aside, per site (for the run notes)
}
async function note(env, memberId, file) {
  const r = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file=?").bind(memberId, file).first();
  return s(r && r.content);
}
async function getSt(env, memberId) {
  const r = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(memberId).first();
  try { return JSON.parse((r && r.json) || "{}"); } catch { return {}; }
}
function today(st) {
  try { return new Date().toLocaleDateString("en-CA", { timeZone: st.timezone || "Europe/Rome" }); } catch { return now().slice(0, 10); }
}
export function parseJson(t) {
  const a = s(t).indexOf("{"), b = s(t).lastIndexOf("}");
  if (a < 0 || b < a) return {};
  try { return JSON.parse(s(t).slice(a, b + 1)); } catch { return {}; }
}

// ---------- the daily app run (Cloudflare timer, every 15 minutes) ----------
// Members with settings.app_run = true get their run started at their run time (run_days, timezone), once a day.
// A run started with Clear and re-run doesn't replace the daily one.
export async function dailySweeps(env, at = new Date()) {
  // Finishes that were cut short: do them again (notes, curation, email).
  try {
    const stuck = (await env.DB.prepare("SELECT * FROM sweep_runs WHERE status='finishing' AND finished < ? LIMIT 5").bind(new Date(at.getTime() - 3 * 60e3).toISOString()).all()).results || [];
    for (const run of stuck) {
      const mm = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(run.member_id).first();
      if (mm) { try { await finishRun(env, mm, run, await getSt(env, mm.id)); } catch (e) { console.warn("refinish", e && e.message); } }
      await env.DB.prepare("UPDATE sweep_runs SET status='done', finished=? WHERE id=? AND status='finishing'").bind(new Date().toISOString(), run.id).run();
    }
  } catch (e) { console.warn("stuck finishes", e && e.message); }
  const db = env.DB;
  const { todayPlan } = await import("./beta.js");
  const rows = (await db.prepare("SELECT ms.member_id AS id, ms.json AS json FROM member_settings ms JOIN members m ON m.id=ms.member_id WHERE m.active=1").all()).results || [];
  const started = [];
  for (const r of rows) {
    let st; try { st = JSON.parse(r.json || "{}"); } catch { continue; }
    if (!st.app_run || !/^\d\d:\d\d$/.test(s(st.run_time))) continue;
    const tz = st.timezone || "Europe/Rome";
    let parts; try { parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(at).map((p) => [p.type, p.value])); } catch { continue; }
    const day = at.toLocaleDateString("en-CA", { timeZone: tz });
    if (Array.isArray(st.run_days) && st.run_days.length && !st.run_days.includes(parts.weekday)) continue;
    const nowMin = (+parts.hour % 24) * 60 + +parts.minute;
    const [h, mi] = st.run_time.split(":").map(Number);
    // Groups joined since yesterday: re-read the Skool and Facebook group lists about an hour before the run.
    try { const { dailyGroupRecheck } = await import("./groupfit.js"); await dailyGroupRecheck(env, r.id, st, day, nowMin, h * 60 + mi); } catch (e) { console.warn("group recheck", e && e.message); }
    if (nowMin < h * 60 + mi) continue;
    const last = await db.prepare("SELECT started FROM sweep_runs WHERE member_id=? AND kind='daily' ORDER BY started DESC LIMIT 1").bind(r.id).first();
    if (last && new Date(last.started).toLocaleDateString("en-CA", { timeZone: tz }) === day) continue;
    const m = { id: r.id };
    const plan = await todayPlan(env, m, { action: "plan" }).catch(() => null);
    if (!plan || plan.ready === false) continue;
    const run = await startSweep(env, m, plan, st, "daily");
    started.push({ member: r.id, run: run.id, jobs: run.jobs });
  }
  try { await offlineAlerts(env, at); } catch (e) { console.warn("offline alerts", e && e.message); }
  return started;
}

// ---------- "Chime In couldn't run" email (20 Dec, Christopher) ----------
// When a member's extension work (today's run, or replies they approved) has waited OFFLINE_WAIT_MIN with no
// browser checking in, email them once that day: computer awake, Chrome open, signed in to each site. The work
// stays queued and runs as soon as Chrome is back; owner test runs never trigger it.
export const OFFLINE_WAIT_MIN = 30;   // work waiting this long…
export const OFFLINE_SEEN_MIN = 20;   // …with no browser seen this long (the extension checks in at least every 5 minutes)
export function offlineEmail(what, skoolCloud) {
  const subject = "Chime In couldn't run today";
  const lead = what === "post" ? "Chime In wasn't able to send the replies you approved." : "Your Chime In wasn't able to run today.";
  const steps = ["Your computer is on and not asleep.", "Google Chrome is open.", "You're signed in to all your social media sites in Chrome (Facebook, Instagram, LinkedIn and the others you use)."];
  const after = (what === "post" ? "Your approved replies are waiting and go out" : "Chime In picks up where it left off and emails you your list") + " as soon as your computer and Chrome are back on." + (skoolCloud && what !== "post" ? " Skool runs in the cloud, so your Skool cards still come through either way." : "");
  const text = `${lead} Please check that:\n\n${steps.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\n${after}`;
  const html = `<p style="font-size:17px"><b>${lead}</b></p><p>Please check that:</p><ol>${steps.map((x) => `<li>${x}</li>`).join("")}</ol><p>${after}</p>`;
  return { subject, text, html };
}
export async function offlineAlerts(env, at = new Date()) {
  const db = env.DB;
  const waitedSince = new Date(at.getTime() - OFFLINE_WAIT_MIN * 60e3).toISOString();
  const dayAgo = new Date(at.getTime() - DAY).toISOString();
  const seenSince = new Date(at.getTime() - OFFLINE_SEEN_MIN * 60e3).toISOString();
  // Work no browser has picked up: never sent, waiting 30+ minutes (and from the last day). Run jobs count only for
  // runs that email (not owner test runs); approved replies always count.
  const rows = (await db.prepare(`SELECT j.member_id AS id, MIN(CASE WHEN j.batch LIKE 'post:%' THEN 'post' ELSE 'run' END) AS what FROM ext_jobs j
    LEFT JOIN sweep_runs r ON j.batch = 'sweep:' || r.id
    WHERE j.status='pending' AND (j.sent_at IS NULL OR j.sent_at='') AND j.created < ? AND j.created > ?
      AND j.job NOT LIKE '%"via":"cloud"%' AND j.job NOT LIKE '%"via":"ss"%'
      AND (j.batch LIKE 'post:%' OR (j.batch LIKE 'sweep:%' AND r.status='running' AND COALESCE(json_extract(r.stats,'$.quiet'),0)=0))
    GROUP BY j.member_id LIMIT 50`).bind(waitedSince, dayAgo).all().catch(() => ({ results: [] }))).results || [];
  const sent = [];
  for (const r of rows) {
    const seen = await db.prepare("SELECT MAX(last_seen) AS t FROM devices WHERE member_id=?").bind(r.id).first().catch(() => null);
    if (seen && seen.t && seen.t > seenSince) continue; // a browser is checking in: it's busy, not off
    const ms = await db.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(r.id).first().catch(() => null);
    let st; try { st = JSON.parse((ms && ms.json) || "{}"); } catch { st = {}; }
    const day = at.toLocaleDateString("en-CA", { timeZone: st.timezone || "Europe/Rome" });
    const claim = await db.prepare("INSERT OR IGNORE INTO offline_alerts (member_id, day, sent) VALUES (?,?,?)").bind(r.id, day, at.toISOString()).run().catch(() => null);
    if (!claim || !claim.meta || !claim.meta.changes) continue; // once a day
    const m = await db.prepare("SELECT email FROM members WHERE id=? AND active=1").bind(r.id).first().catch(() => null);
    if (!m || !m.email || !env.RESEND_API_KEY) continue;
    const e = offlineEmail(r.what === "post" ? "post" : "run", !!st.skool_cloud);
    const url = (env.PUBLIC_ORIGIN || "https://chime-in-beta.christopher-ee2.workers.dev") + "/account#list"; // 22 Dec: the list shows the red run warning with Initiate now
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>", to: [m.email], subject: e.subject, text: `${e.text}\n\nOpen Chime In: ${url}\n\nChime In by Dreamtech`, html: `${e.html}<p><a href="${url}" style="display:inline-block;background:#DC2626;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:700">Open Chime In</a></p><p style="color:#888">Chime In by Dreamtech</p>` }),
    }).catch(() => {});
    sent.push(r.id);
  }
  return sent;
}

// "Expand the list for today?": read the watched places that today's runs haven't read yet (the plan picks the
// least recently read first), plus a deeper scroll of the feeds. Home spaces were already covered.
export async function expandSweep(env, m, plan, st) {
  const day = today(st);
  const tz = st.timezone || "Europe/Rome";
  const notToday = (g) => !g.last_checked_by_you || new Date(g.last_checked_by_you).toLocaleDateString("en-CA", { timeZone: tz }) !== day;
  const more = (plan.check_today || []).filter(notToday);
  const p2 = { ...plan, home: [], check_today: more, feeds: plan.feeds || [], deep: true };
  return { ...(await startSweep(env, m, p2, st, "expand")), places: more.length };
}

// ---------- recheck the cards already on a list (8 Dec, Christopher: fix existing cards in place, no re-run) ----------
// Sonnet looks at each waiting Skool reply/comment card with what the card knows (post, who wrote it, the comment
// being answered, the draft) and decides: keep, keep with a better draft, or take it off the list because it isn't
// really for them (people talking to someone else, their team's own comments, a draft that talks about the person
// instead of to them). Cards taken off get status "superseded" and a reason; nothing is posted.
export async function recheckCards(env, memberId, { team = [] } = {}) {
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(memberId).first();
  if (!row) return { checked: 0, removed: 0, redrafted: 0, kept: 0, posted: 0, approved: 0, waiting: 0 };
  const sot = await note(env, memberId, "SOT");
  const name = (sot.match(/^\s*-?\s*Name:\s*(.+)$/im) || [, ""])[1].trim();
  const lines = s(row.content).split("\n");
  const counts = { checked: 0, removed: 0, redrafted: 0, kept: 0, posted: 0, approved: 0, waiting: 0, examples: [] };
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("ITEM ")) continue;
    let o; try { o = JSON.parse(lines[i].slice(5)); } catch { continue; }
    if (/^posted/i.test(o.status)) counts.posted++;
    if (/^approved/i.test(o.status)) counts.approved++;
    if (o.status !== "waiting") continue;
    counts.waiting++;
    if (o.platform !== "skool" || !/reply|comment/i.test(s(o.kind)) || o.rechecked) continue;
    counts.checked++;
    const sys = system(sot) + `

You are checking a card on their list before they see it. Decide like they would.
- "remove" when the comment isn't really waiting on them: someone talking to another person (a thank-you, welcome or answer meant for someone else, an @mention of someone else), a comment by their own team${team.length ? " (" + team.join(", ") + ")" : ""}, or a comment on someone else's post that is meant for that post's author.
- "redraft" when it is for them but the draft is wrong: it talks about the person instead of to them, writes as if they were new or the one being welcomed, or asks how their own community works.
- "keep" otherwise.
Answer with JSON only: {"decision":"keep|redraft|remove","why":"<one short line>","draft":"<only for redraft: the new reply, to the person>"}`;
    const msg = `They are: ${name || "the community owner"}\nCommunity: ${o.community}${o.bucket === "home" ? " (THEIR OWN)" : ""}\nPost: "${s(o.post_title)}" by ${s(o.post_author)}\nCard type: ${o.kind}, answering ${s(o.person)}\nWhat ${s(o.person)} wrote:\n"""${plainMentions(o.original).slice(0, 2000)}"""\n\nCurrent draft:\n"""${s(o.draft)}"""`;
    let d = {};
    try { d = parseJson((await call(env, "sonnet", sys, msg)).text); } catch { continue; }
    o.rechecked = new Date().toISOString();
    if (d.decision === "remove") { o.status = "superseded"; o.superseded_why = s(d.why).slice(0, 200); counts.removed++; if (counts.examples.length < 8) counts.examples.push(`removed: ${s(o.person)} — ${s(d.why).slice(0, 100)}`); }
    else if (d.decision === "redraft" && s(d.draft).trim()) {
      o.draft = s(d.draft).replace(/^["“]|["”]$/g, "").trim();
      const [c] = await checkDrafts(env, [o]).catch(() => [o]);
      Object.assign(o, c, { why: s(d.why).slice(0, 200) });
      counts.redrafted++; if (counts.examples.length < 8) counts.examples.push(`redrafted: ${s(o.person)} — ${s(d.why).slice(0, 100)}`);
    } else counts.kept++;
    if (o.original) o.original = plainMentions(o.original);
    lines[i] = "ITEM " + JSON.stringify(o);
  }
  await env.DB.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(lines.join("\n"), new Date().toISOString(), memberId).run();
  return counts;
}
