// ---------- Chime In account dashboard (/account) ----------
// One page where a member sees and changes everything Chime In keeps for them. It reads and writes the
// same stored settings Claude uses (member_settings), so a change here shows up in the next chat or run,
// and a change made in chat shows up here. Signed in with the same browser sign-in as /setup.

import { tooOld } from "./fresh.js";
import { CI_CLIENT, MIN_EXT, CH_DEFS, LATEST_EXT } from "./channelsui.js";
import { ICON_LINKS } from "./icon.js";
import { getSettings, cleanSettings, extStatus, linkFor, PLAN_ITEMS, maxItemsFor, nextRunText } from "./beta.js";
import { communityKey } from "./v4.js";
import { makeInstallLink } from "./ext.js";
import { call as askClaude, judge, WARN_AT, humanize, system as voiceSystem } from "./compare.js";
import { queueJobs, skoolPostUrl } from "./work.js";
import { startSweep, expandSweep } from "./sweep.js";
import { todayPlan } from "./beta.js";
import { groupChoices, saveConfirmed, myGroupsBox, MYGROUPS_JS, MYGROUPS_CSS, groupReview, saveReview, reviewDialog, REVIEW_JS } from "./mygroups.js";

const s = (v) => (v === undefined || v === null ? "" : String(v));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const sha256hex = async (x) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Same-site check. These pages send no referrer, so Chrome reports a form's origin as "null"; that's fine
// because every write also needs the page's own token. A different site's origin is refused.
const sameOrigin = (request, url) => { const o = request.headers.get("origin"); return !o || o === "null" || o === url.origin; };
export const PLATFORMS = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
export const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
// Usage level (Christopher, 7 Dec; 25/50/75 since 8 Dec): one Light / Medium / Heavy switch instead of a cap per channel.
// Each level sets the most replies per site per day and the size of the daily list.
export const USAGE = {
  light: { label: "Light", caps: { skool: 10, facebook: 6, linkedin: 5, instagram: 5, youtube: 4, substack: 4 }, max_items: 25, say: "Up to 25 items a day. Fewest replies, lowest chance a site notices a lot of activity, quickest to review (about 10 minutes)." },
  medium: { label: "Medium", caps: { skool: 20, facebook: 12, linkedin: 10, instagram: 10, youtube: 8, substack: 8 }, max_items: 50, say: "Up to 50 items a day. A good daily rhythm for most people (about 20 minutes to review)." },
  heavy: { label: "Heavy", caps: { skool: 30, facebook: 18, linkedin: 15, instagram: 15, youtube: 12, substack: 12 }, max_items: 35, say: "Up to 35 cards a day, plus messages waiting for a reply." },
};
// 8 Dec (Christopher): the Light / Medium / Heavy choice is hidden and everyone runs on Heavy. Set
// USAGE_CHOICE = true to show the choice again (saved choices are kept and then apply again).
export const USAGE_CHOICE = false;
export function usageOf(st) {
  if (!USAGE_CHOICE) return "heavy";
  if (st.usage && USAGE[st.usage]) return st.usage;
  const sk = Number((st.caps || {}).skool) || 15;
  return sk <= 12 ? "light" : sk >= 26 ? "heavy" : "medium";
}
export const DEFAULT_CAPS = { skool: 15, facebook: 10, linkedin: 8, instagram: 8, youtube: 8, substack: 8 };
const SWITCH = { skool: "https://www.skool.com/settings", facebook: "https://www.facebook.com/", instagram: "https://www.instagram.com/", linkedin: "https://www.linkedin.com/feed/", youtube: "https://www.youtube.com/account", substack: "https://substack.com/settings" };
const ICON = { skool: "https://www.skool.com/favicon.ico", facebook: "https://www.facebook.com/favicon.ico", instagram: "/icons/instagram.png", linkedin: "https://www.linkedin.com/favicon.ico", youtube: "https://www.youtube.com/favicon.ico", substack: "https://substack.com/favicon.ico" };
// The same sentence the extension's Channels screen shows: "Ready as <name> · <what it found>".
// Channels still being tuned show a Beta pill (same list as src/channelsui.js CH_DEFS).
const BETA_CH = new Set(["facebook", "linkedin", "youtube", "substack"]);
export function stateLine(c) {
  // The extension's raw reason when it couldn't read the account name is for us, not the member (S757).
  const r0 = (c && c.row) || {};
  const r = /^Account not read \(/.test(r0.account || "") ? { ...r0, account: "Signed in (name not read yet: press Recheck)" } : r0;
  const st = r.status || "Off";
  if (st === "Off") return { text: "Off", cls: "off" };
  // 0.8.0: the extension tells the server when reading the joined-groups list failed (EXT-BACKLOG #7).
  if (st === "Ready" && c.groups_error) return { text: [r.account, r.found].filter(Boolean).join(" · ") + (r.account || r.found ? " · " : "") + c.groups_error, cls: "warn" };
  if (st === "Ready") return { text: [r.account, r.found].filter(Boolean).join(" · ") || "Connected", cls: "ok" };
  return { text: st + (r.account ? " (" + r.account + ")" : "") + (st === "Signed out" ? ": sign in on the site, then Recheck" : ""), cls: "warn" };
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const PLANS = { "Pro": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Pro"] }, "Max 5x": { groups_per_run: 10, threads_per_group: 2, max_items: PLAN_ITEMS["Max 5x"] }, "Max 20x": { groups_per_run: 18, threads_per_group: 3, max_items: PLAN_ITEMS["Max 20x"] }, "Team": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Team"] }, "Enterprise": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Enterprise"] }, "Free": { groups_per_run: 2, threads_per_group: 1, max_items: PLAN_ITEMS["Free"] } };
const DRAFTING = { "draft": "Draft every reply for me", "draft-own-note-first-elsewhere": "Draft in my own communities, note-first elsewhere", "note-first": "Note-first everywhere (I write, Chime In tidies)" };
const DISCOVERY = { "weekly": "Weekly", "daily": "Up to 3 a day", "off": "Off" };
export const csrfFor = async (tok) => (await sha256hex("account:" + tok)).slice(0, 32);

// Post for me is on unless they switched it off (8 Dec, Christopher: "this should be auto-checked").
const pfm = (st, p) => !(st.post_for_me && st.post_for_me[p] === false);
// The "Browser · extension · last seen" line on Channels (S759, backlog #11): the browser that checked in most
// recently (extStatus sorts by last_seen), so a removed copy or an old install never shows its stale version.
// The page redraws it from /account/status after every recheck (devLineJs below, same wording).
export function devLine(ext) {
  const b = (ext && ext.browsers) || [];
  if (!b.length) return "";
  const t = (x) => s(x).slice(0, 16).replace("T", " ");
  const n = b.length - 1;
  return `Browser: ${b[0].browser || "Chrome"} · extension ${b[0].version || "?"} · last seen ${t(b[0].last_seen)} UTC` + (n ? ` · ${n} older browser ${n === 1 ? "entry" : "entries"} not used (last seen ${t(b[1].last_seen)} UTC)` : "");
}
const devLineJs = `function devLine(st){var b=(st&&st.browsers)||[];if(!b.length)return '';var t=function(x){return String(x||'').slice(0,16).replace('T',' ');};var n=b.length-1;
  return 'Browser: '+(b[0].browser||'Chrome')+' \\u00b7 extension '+(b[0].version||'?')+' \\u00b7 last seen '+t(b[0].last_seen)+' UTC'+(n?' \\u00b7 '+n+' older browser '+(n===1?'entry':'entries')+' not used (last seen '+t(b[1].last_seen)+' UTC)':'');}`;
// The line under the "Skool runs in the cloud" switch on Channels: how it's going for this member.
function cloudLine(st, m, on, heldUntil) {
  if (!on) return "Off: Skool runs in Chrome, through the Chime In extension.";
  if (heldUntil) return `Paused for about ${Math.max(1, Math.round((heldUntil - Date.now()) / 60000))} more minutes: Skool asked us to slow down, so Chime In stopped. It carries on by itself, and nothing is lost.`;
  if (st.skool_cloud_state === "ok") return "✓ Working: Skool is read and your approved Skool replies, likes and messages are sent through your Skoolgrades connection, so Chrome doesn't need to be open for Skool.";
  if (st.skool_cloud_state === "none") return "No working Skool connection found in Skoolgrades for " + esc(m.email) + ", so Skool runs in Chrome for now. Connect Skool in Skoolgrades (same email), and it switches over by itself within 6 hours.";
  return "On. Chime In uses it from your next run, and this line then says whether it's working. Facebook, Instagram and LinkedIn still need Chrome open at run time.";
}
export async function handleAccount(request, env0, url, path, m, ctx) {
  if (!m) return handleAccount2(request, env0, url, path, m);
  const { meterEnv, flushMeter } = await import("./compare.js");
  const env = meterEnv(env0, m.id);
  // Right after an Approve: send approved Skool items that go through the cloud now, not at the next minute.
  env.__kick = (memberId) => { if (ctx && ctx.waitUntil) ctx.waitUntil(import("./cloud.js").then((c) => c.cloudTick(env0, 15_000, memberId, { only: "post" })).catch((e) => console.warn("cloud kick", e && e.message))); };
  try { return await handleAccount2(request, env, url, path, m); } finally { await flushMeter(env); }
}
async function handleAccount2(request, env, url, path, m) {
  if (!m) {
    if (request.method === "GET") return Response.redirect(url.origin + "/setup?next=account", 302);
    return json({ error: "signed_out", message: "You've been signed out. Reload the page to sign in again." }, 401);
  }
  if (path === "/account" && request.method === "GET") return accountPage(env, url, m);
  if (path === "/account/save" && request.method === "POST") return accountSave(request, env, url, m);
  // Your groups (0.8.5): the picker's data, and saving the confirmed list (at most 7 per site).
  if (path === "/account/groups" && request.method === "GET") {
    if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
    const { settings: st } = await getSettings(env, m.id);
    return json(await groupChoices(env, m, st, { site: s(url.searchParams.get("site")), q: s(url.searchParams.get("q")).trim() }));
  }
  // Weekly group review pop-up (22 Dec): add the ticked groups, never offer the unticked ones again, or "Not now".
  if (path === "/account/groups/review" && request.method === "POST") {
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
    let body = {}; try { body = await request.json(); } catch { body = {}; }
    const { settings: st } = await getSettings(env, m.id);
    return json(await saveReview(env, m, st, body));
  }
  if (path === "/account/groups/confirm" && request.method === "POST") {
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
    let body = {}; try { body = await request.json(); } catch { body = {}; }
    const { settings: st } = await getSettings(env, m.id);
    return json(await saveConfirmed(env, m, st, body));
  }
  if (path === "/account/targets/pick" && request.method === "POST") {
    // Targets opened with groups not yet scored or picked: do it now instead of waiting for the next run.
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token" }, 403);
    const gf = await import("./groupfit.js");
    try { await gf.scoreGroups(env, m); const { settings: st } = await getSettings(env, m.id); await gf.autoPick(env, m, st); return json({ ok: true }); }
    catch (e) { return json({ ok: false, message: String(e && e.message).slice(0, 160) }); }
  }
  // Log out: end this browser's session and go back to the sign-in page.
  if (path === "/account/logout" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
    const tok = ((request.headers.get("cookie") || "").match(/(?:^|;\s*)ci_setup=([^;]+)/) || [])[1];
    if (tok) await env.DB.prepare("DELETE FROM web_sessions WHERE hash=? AND member_id=?").bind(await sha256hex(tok), m.id).run();
    return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "cache-control": "no-store", "set-cookie": "ci_setup=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax" } });
  }
  if (path === "/account/run" && request.method === "GET") return json({ ...(await runStatus(env, m)), health: await runHealthFor(env, m).catch(() => ({ state: "ok" })) });
  if (path === "/account/rerun" && request.method === "POST") {
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(((request.headers.get("cookie") || "").match(/(?:^|;\s*)ci_setup=([^;]+)/) || [])[1] || ""))) return json({ error: "forbidden" }, 403);
    let b = {}; try { b = await request.json(); } catch {}
    return json(await rerunAction(env, m, b));
  }
  if (path === "/account/status" && request.method === "GET") return json(await extStatus(env, m));
  // Admin (owners only): members list, give access (creates the account and sends the welcome email), remove access.
  if (path.startsWith("/account/admin/")) {
    if (m.access !== "owner") return json({ error: "forbidden" }, 403);
    if (request.method === "GET" && path === "/account/admin/members") {
      const rows = (await env.DB.prepare("SELECT m.id, m.email, m.name, m.access, m.active, m.created, (SELECT MAX(last_seen) FROM devices d WHERE d.member_id=m.id) AS seen, (SELECT json FROM member_settings s WHERE s.member_id=m.id) AS st, (SELECT cost FROM member_credits c WHERE c.member_id=m.id AND c.month=strftime('%Y-%m','now')) AS cost FROM members m ORDER BY m.created DESC LIMIT 500").all()).results;
      return json({ members: rows.map((r) => { let st = {}; try { st = JSON.parse(r.st || "{}"); } catch {} return { id: r.id, email: r.email, name: r.name || "", access: r.access, active: !!r.active, created: s(r.created).slice(0, 10), extension: r.seen ? s(r.seen).slice(0, 10) : "", setup: st.setup === "complete" ? "done" : s(st.setup) || "not started", credits: Math.round((r.cost || 0) * 1000), ai_usd: Math.round((r.cost || 0) * 100) / 100 }; }) });
    }
    // Reply memory test numbers (src/memory.js): ?id=<member>&days=14.
    if (request.method === "GET" && path === "/account/admin/memory") {
      const { memoryStats } = await import("./memory.js");
      return json(await memoryStats(env, s(url.searchParams.get("id")) || m.id, Math.min(60, Math.max(1, +url.searchParams.get("days") || 14))));
    }
    // AI cost per member per day, plus totals (owners; read by the daily cost-report scheduled task). Dollars.
    if (request.method === "GET" && path === "/account/admin/costs") {
      const days = Math.min(31, Math.max(1, +url.searchParams.get("days") || 7));
      const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
      const rows = (await env.DB.prepare("SELECT c.member_id, m.name, m.access, c.day, c.cost FROM member_cost_day c LEFT JOIN members m ON m.id=c.member_id WHERE c.day>=? ORDER BY c.day DESC, c.cost DESC").bind(since).all().catch(() => ({ results: [] }))).results || [];
      const month = new Date().toISOString().slice(0, 7);
      const mon = (await env.DB.prepare("SELECT c.member_id, m.name, m.access, c.cost FROM member_credits c LEFT JOIN members m ON m.id=c.member_id WHERE c.month=? ORDER BY c.cost DESC").bind(month).all()).results || [];
      const r2 = (x) => Math.round(x * 100) / 100;
      const byDay = {};
      for (const r of rows) { const d = (byDay[r.day] = byDay[r.day] || { total: 0, members: [] }); d.total = r2(d.total + r.cost); d.members.push({ name: r.name || r.member_id, owner: r.access === "owner", cost: r2(r.cost) }); }
      const active = (await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE active=1").first()).n;
      return json({ since, days: byDay, month: { month, total: r2(mon.reduce((t, r) => t + r.cost, 0)), members: mon.map((r) => ({ name: r.name || r.member_id, owner: r.access === "owner", cost: r2(r.cost), credits_left: r.access === "owner" ? null : Math.max(0, 5000 - Math.round(r.cost * 1000)) })) }, active_members: active, note: "Per-day figures start 9 Dec 2026; earlier days only exist in the month total." });
    }
    // Cloud queue health (owners): pending cloud jobs per member, and optionally one traced tick for a member.
    if (request.method === "GET" && path === "/account/admin/cloudq") {
      const q = (await env.DB.prepare(`SELECT member_id, status, COUNT(*) AS n, MIN(created) AS oldest, MAX(sent_at) AS last_sent FROM ext_jobs WHERE job LIKE '%"via":"cloud"%' AND status IN ('pending','sent') GROUP BY member_id, status`).all()).results;
      let trace = null;
      if (url.searchParams.get("tick")) { const { cloudTick } = await import("./cloud.js"); trace = []; const t = Date.now(); let ran = 0; try { ran = await cloudTick(env, 20000, s(url.searchParams.get("id")) || null, { trace }); } catch (e) { trace.push("THREW " + s(e && e.message)); } trace.push(`total ${Date.now() - t}ms ran ${ran}`); }
      // S757: ?sstick=1&id= runs one traced Substack tick (src/sscloud.js).
      if (url.searchParams.get("sstick")) { const { ssTick } = await import("./sscloud.js"); trace = trace || []; const t = Date.now(); let ran = 0; try { ran = await ssTick(env, 20000, s(url.searchParams.get("id")) || null, { trace }); } catch (e) { trace.push("SS THREW " + s(e && e.message)); } trace.push(`ss total ${Date.now() - t}ms ran ${ran}`); }
      return json({ queue: q, trace });
    }
    // One member's setup and extension state (owners, for helping someone stuck in setup).
    if (request.method === "GET" && path === "/account/admin/member") {
      const id = s(url.searchParams.get("id"));
      const mm = await env.DB.prepare("SELECT id, name, access, active FROM members WHERE id=?").bind(id).first();
      if (!mm) return json({ error: "not_found" }, 404);
      const { settings } = await getSettings(env, id);
      const ext = await extStatus(env, mm).catch((e) => ({ error: s(e && e.message) }));
      const devs = (await env.DB.prepare("SELECT d.id, d.browser, d.version, d.created, d.last_seen, (SELECT json_group_array(json_object('ch',channel,'on',enabled,'state',state,'groups_error',groups_error,'groups_error_at',groups_error_at,'groups_note',groups_note)) FROM device_channels c WHERE c.device_id=d.id) AS chans FROM devices d WHERE d.member_id=? ORDER BY d.last_seen DESC LIMIT 3").bind(id).all()).results;
      const groups = (await env.DB.prepare("SELECT channel, COUNT(*) AS n FROM member_groups WHERE member_id=? GROUP BY channel").bind(id).all().catch((e) => ({ results: [{ error: s(e && e.message) }] }))).results;
      const jobs = (await env.DB.prepare("SELECT status, COUNT(*) AS n, MAX(created) AS last FROM ext_jobs WHERE member_id=? GROUP BY status").bind(id).all()).results;
      // Group picks (10 Dec): how each joined group scored for this member and which are watched, plus their schedule.
      const fits = (await env.DB.prepare("SELECT channel, group_id, name, fit, members, COALESCE(admin,0) AS admin FROM member_groups WHERE member_id=? AND channel IN ('skool','facebook') ORDER BY channel, fit DESC, members DESC LIMIT 1200").bind(id).all().catch(() => ({ results: [] }))).results || [];
      const picks = {};
      for (const ch of ["skool", "facebook"]) {
        const rows = fits.filter((g) => g.channel === ch);
        const watch = new Set(((settings.watch || {})[ch] || []).map(String));
        const by = {}; for (const g of rows) { const k = g.admin ? "theirs" : g.fit == null || g.fit < 0 ? "unscored" : String(g.fit); by[k] = (by[k] || 0) + 1; }
        picks[ch] = { joined: rows.length, watched: watch.size, auto: ((settings.auto_watch || {})[ch] || []).length, unticked: ((settings.unwatch || {})[ch] || []).length, kept: ((settings.keep_watch || {})[ch] || []).length, dropped_quiet: ((settings.auto_dropped || {})[ch] || []).length, by_score: by,
          top: rows.filter((g) => !g.admin).slice(0, 40).map((g) => `${g.fit == null ? "?" : g.fit} ${watch.has(String(g.group_id)) ? "✓" : "·"} ${s(g.name).slice(0, 60)}`) };
      }
      // ?full=1: their notes (SOT) and every joined group with its score, tick and read history, for an owner choosing targets.
      let full = null;
      if (url.searchParams.get("full") === "1") {
        const sotRow = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(id).first().catch(() => null);
        const sw = new Map(((await env.DB.prepare("SELECT platform, group_id, reads, found FROM member_sweeps WHERE member_id=?").bind(id).all().catch(() => ({ results: [] }))).results || []).map((r) => [r.platform + ":" + r.group_id, r]));
        full = { sot: s(sotRow && sotRow.content).slice(0, 6000), groups: fits.map((g) => { const r = sw.get(g.channel + ":" + g.group_id) || {}; return { ch: g.channel, id: g.group_id, name: g.name, fit: g.fit, members: g.members, theirs: !!g.admin, watched: ((settings.watch || {})[g.channel] || []).map(String).includes(String(g.group_id)), reads: r.reads || 0, found: r.found || 0 }; }) };
      }
      const schedule = { app_run: !!settings.app_run, run_time: settings.run_time || "05:30", run_days: settings.run_days || [], timezone: settings.timezone || "" };
      return json({ member: mm, setup: settings.setup || "", step: settings.setup_step || settings.step || "", settings_keys: Object.keys(settings), schedule, ext, devices: devs, groups, picks, jobs, ...(full ? { full } : {}) });
    }
    // What a run did, per channel (owners, for troubleshooting): run notes plus today's cards by channel and status.
    // S755: the jobs still waiting on a member's browser (which page, since when, tries), to find a read that hangs.
    if (request.method === "GET" && path === "/account/admin/jobs") {
      const id = s(url.searchParams.get("id")) || m.id;
      // ?recent=instagram.com: the last finished reads for one site, with the start of what the page gave (S755).
      const recent = s(url.searchParams.get("recent")).slice(0, 40);
      if (recent) {
        const rows = (await env.DB.prepare("SELECT status, done_at, substr(job,1,400) AS job, substr(result,1,2000) AS result FROM ext_jobs WHERE member_id=? AND status IN ('done','failed') AND instr(job, ?) > 0 ORDER BY done_at DESC LIMIT 20").bind(id, recent).all()).results || [];
        return json({ jobs: rows.map((r) => {
          const u = (/"url":"([^"]*)"/.exec(r.job) || [])[1] || "";
          let body = ""; try { body = JSON.parse(r.result).body || s(r.result); } catch { body = s(r.result); }
          const text = (/"text":"((?:[^"\\]|\\.)*)/.exec(body) || [])[1] || "";
          return { status: r.status, done: r.done_at, url: u.replace(/\?.*$/, ""), visible: /"visible":true/.test(r.job), title: (/"title":"([^"]*)"/.exec(body) || [])[1] || "", text_start: text.slice(0, 300), body_start: body.slice(0, 2000) };
        }) });
      }
      const rows = (await env.DB.prepare("SELECT id, status, tries, created, sent_at, substr(job,1,600) AS job FROM ext_jobs WHERE member_id=? AND status IN ('pending','sent') ORDER BY created LIMIT 50").bind(id).all()).results || [];
      return json({ jobs: rows.map((r) => { let j = {}; try { j = JSON.parse(r.job); } catch { j = {}; } const g = (k) => (new RegExp('"' + k + '":"([^"]*)"').exec(r.job) || [])[1] || ""; return { id: r.id, status: r.status, tries: r.tries, created: r.created, sent_at: r.sent_at, kind: j.kind || g("kind"), url: s(j.url || g("url")).replace(/\?.*$/, "").slice(0, 140), step: (j.meta && j.meta.step) || g("step"), visible: /"visible":true/.test(r.job), posts: /"posts":\{/.test(r.job), via: j.via || g("via") }; }) });
    }
    if (request.method === "GET" && path === "/account/admin/runlog") {
      const id = s(url.searchParams.get("id")) || m.id;
      const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(id).first();
      const runs = (await env.DB.prepare("SELECT id, kind, status, started, finished, substr(stats,1,60000) AS stats FROM sweep_runs WHERE member_id=? ORDER BY started DESC LIMIT 2").bind(id).all()).results;
      const since = s(url.searchParams.get("since")) || new Date(Date.now() - 30 * 3600e3).toISOString();
      const notes = [], cards = {};
      for (const line of s(row && row.content).split("\n")) {
        if (!line.startsWith("ITEM ")) continue;
        let o; try { o = JSON.parse(line.slice(5)); } catch { continue; }
        if (s(o.found) && s(o.found) < since.slice(0, 10)) continue;
        if (o.status === "info") notes.push({ platform: o.platform, original: s(o.original).slice(0, 600), stats: o.stats, dropped: o.dropped, run: o.run });
        else { const k = s(o.platform) + ":" + s(o.status); cards[k] = (cards[k] || 0) + 1; }
      }
      const jobs = (await env.DB.prepare("SELECT status, COUNT(*) AS n, substr(job,1,0) AS x FROM ext_jobs WHERE member_id=? AND created>? GROUP BY status").bind(id, since).all().catch(() => ({ results: [] }))).results;
      return json({ runs, notes: notes.slice(-12), cards, jobs });
    }
    if (request.method === "POST") {
      if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
      const b = await request.json().catch(() => ({}));
      // Recheck a member's waiting cards in place (Sonnet): cards not really for them come off the list, wrong drafts are rewritten.
      if (path === "/account/admin/recheck") {
        const ids = b.all ? ((await env.DB.prepare("SELECT id FROM members WHERE active=1").all()).results || []).map((r) => r.id) : [s(b.id)];
        const { recheckCards } = await import("./sweep.js");
        const out = [];
        for (const id of ids.filter(Boolean)) out.push({ id, ...(await recheckCards(env, id, { team: (b.team || []).map(s).slice(0, 10) })) });
        return json({ ok: true, results: out });
      }
      // Score every joined group again with the current picker and re-pick (10 Dec: the picker learned who the
      // customers are and to skip closed/past-event/alumni groups). Their own ticks and untick stay.
      if (path === "/account/admin/rescore") {
        const ids = b.all ? ((await env.DB.prepare("SELECT id FROM members WHERE active=1").all()).results || []).map((r) => r.id) : [s(b.id)];
        const gf = await import("./groupfit.js");
        const out = [];
        for (const id of ids.filter(Boolean)) {
          await env.DB.prepare("UPDATE member_groups SET fit=NULL WHERE member_id=? AND channel IN ('skool','facebook')").bind(id).run();
          const scored = await gf.scoreGroups(env, { id }).catch(() => 0);
          const { settings: st0 } = await getSettings(env, id);
          const st = await gf.autoPick(env, { id }, st0);
          out.push({ id, scored, skool: ((st.watch || {}).skool || []).length, facebook: ((st.watch || {}).facebook || []).length });
        }
        return json({ ok: true, results: out });
      }
      // S755: queue a few read-only test reads for a member's browser (batch "test:<time>"), e.g. to prove a read
      // that gives up doesn't stall the rest. Reads only (GET); results in /account/admin/jobs?recent=<site>.
      if (path === "/account/admin/testjobs") {
        const id = s(b.id);
        const jobs = (Array.isArray(b.jobs) ? b.jobs : []).slice(0, 10).map((j) => ({ kind: j.kind === "page" ? "page" : "fetch", url: s(j.url), method: "GET", headers: j.headers && typeof j.headers === "object" ? j.headers : {}, timeout_ms: j.timeout_ms, visible: !!j.visible, links: !!j.links, via: j.via === "ss" ? "ss" : undefined })).filter((j) => /^https:\/\//.test(j.url));
        if (!jobs.length) return json({ error: "no_jobs" }, 400);
        const { queueJobs } = await import("./work.js");
        const batch = "test:" + new Date().toISOString();
        const ids = await queueJobs(env, id, jobs, batch);
        return json({ ok: true, batch, ids });
      }
      // S755: post one test reply through a member's extension (Facebook), optionally under a named person's comment.
      // Only with the owner's yes for that exact text and place (it posts publicly under the member's name).
      if (path === "/account/admin/testpost") {
        const id = s(b.id), link = s(b.url), text = s(b.text).trim().slice(0, 3000);
        const plat = /^https:\/\/www\.instagram\.com\//.test(link) ? "instagram" : /^https:\/\/www\.facebook\.com\//.test(link) ? "facebook" : "";
        if (!plat || !text) return json({ error: "bad_input", message: "Facebook or Instagram link and text needed." }, 400);
        const rt = b.reply_to && b.reply_to.name ? { name: s(b.reply_to.name).slice(0, 80), text: s(b.reply_to.text).slice(0, 200) } : undefined;
        const { queueJobs } = await import("./work.js");
        const ids = await queueJobs(env, id, [{ kind: "comment", url: link, text, ...POST_RECIPES[plat], ...(plat === "instagram" ? { wide: true } : {}), ...(rt && plat === "facebook" ? { reply_to: rt } : {}), approved_item: "owner-test" }], "test:post:" + new Date().toISOString());
        return json({ ok: true, ids });
      }
      // S755: clear a member's "quiet group" marks on one channel and re-pick (groups dropped by the old Facebook reader
      // gave 142 fresh posts with 0.8.0). Reads and finds for groups that never gave anything go back to zero; their own
      // ticks and unticks stay.
      if (path === "/account/admin/unquiet") {
        const id = s(b.id), ch = s(b.channel || "facebook");
        if (!["skool", "facebook"].includes(ch)) return json({ error: "bad_channel" }, 400);
        const gf = await import("./groupfit.js");
        const cleared = (await env.DB.prepare("UPDATE member_sweeps SET reads=0 WHERE member_id=? AND platform=? AND COALESCE(found,0)=0 AND COALESCE(reads,0)>0").bind(id, ch).run()).meta?.changes || 0;
        const { settings: st0 } = await getSettings(env, id);
        const before = ((st0.watch || {})[ch] || []).length, dropped = ((st0.auto_dropped || {})[ch] || []).length;
        const st1 = { ...st0, auto_dropped: { ...(st0.auto_dropped || {}), [ch]: [] } };
        await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(id, JSON.stringify(st1), new Date().toISOString()).run();
        const st = await gf.autoPick(env, { id }, st1);
        return json({ ok: true, channel: ch, cleared_reads: cleared, was_dropped: dropped, watched_before: before, watched_now: ((st.watch || {})[ch] || []).length, picks: ((st.auto_watch || {})[ch] || []).slice(0, 20) });
      }
      // Start a fresh run for a member now (10 Dec, Christopher: "rerun her list automatically for me"). Nothing on
      // their list is cleared; a run still going is stopped first (its cards already found stay). Their extension reads.
      if (path === "/account/admin/run") {
        const id = s(b.id);
        const mm2 = await env.DB.prepare("SELECT * FROM members WHERE id=? AND active=1").bind(id).first();
        if (!mm2) return json({ error: "not_found" }, 404);
        const t = new Date().toISOString();
        const live = (await env.DB.prepare("SELECT id FROM sweep_runs WHERE member_id=? AND status='running'").bind(id).all().catch(() => ({ results: [] }))).results || [];
        for (const r of live) {
          await env.DB.prepare("UPDATE sweep_runs SET status='cleared', finished=? WHERE id=?").bind(t, r.id).run();
          await env.DB.prepare("DELETE FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(id, "sweep:" + r.id).run();
        }
        await env.DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(id).run().catch(() => {});
        const { settings: st } = await getSettings(env, id);
        const plan = await todayPlan(env, mm2, { action: "plan" });
        if (!plan || plan.ready === false) return json({ ok: false, message: "Couldn't start: " + s((plan && (plan.message || plan.error)) || "setup isn't finished") });
        // S755 (testing): optional { channels: ["facebook"] } reads only those; { groups: [{channel, id}] } reads just
        // these joined groups this once (their targets aren't changed). No home pages or feeds when groups are given.
        if (Array.isArray(b.channels) && b.channels.length) plan.channels = (plan.channels || []).filter((c) => b.channels.includes(c));
        if (Array.isArray(b.groups) && b.groups.length) {
          const pick = [];
          for (const g of b.groups.slice(0, 20)) {
            const row = await env.DB.prepare("SELECT channel, group_id, name, url FROM member_groups WHERE member_id=? AND channel=? AND group_id=?").bind(id, s(g.channel), s(g.id)).first();
            if (row) pick.push({ platform: row.channel, id: row.group_id, name: row.name || row.group_id, url: row.url, rules: "unknown" });
          }
          if (!pick.length) return json({ ok: false, message: "None of those groups are in their joined list." });
          plan.check_today = pick; plan.home = []; plan.feeds = [];
        }
        const run = await startSweep(env, mm2, plan, st, "rerun", { quiet: true });
        return json({ ok: true, run: run.id, jobs: run.jobs, off: run.off, stopped: live.length });
      }
      // Skip a member's daily run today (10 Dec: an owner sent them an update instead). Stops any run still going and
      // marks today's daily run as done, so the cron doesn't start one; tomorrow's runs as usual.
      if (path === "/account/admin/skiptoday") {
        const id = s(b.id);
        const t = new Date().toISOString();
        const live = (await env.DB.prepare("SELECT id FROM sweep_runs WHERE member_id=? AND status='running'").bind(id).all().catch(() => ({ results: [] }))).results || [];
        for (const r of live) {
          await env.DB.prepare("UPDATE sweep_runs SET status='cleared', finished=? WHERE id=?").bind(t, r.id).run();
          await env.DB.prepare("DELETE FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(id, "sweep:" + r.id).run();
        }
        const rid = "r_skip_" + Date.now().toString(36);
        await env.DB.prepare("INSERT INTO sweep_runs (id, member_id, started, finished, status, total, stats, kind) VALUES (?,?,?,?,?,?,?,?)").bind(rid, id, t, t, "done", 0, JSON.stringify({ ch: {}, skipped: "owner" }), "daily").run();
        return json({ ok: true, stopped: live.length, skipped_run: rid });
      }
      // Set a member's Skool or Facebook targets (10 Dec, Christopher: "scan for what communities Ina should be in ...
      // and add those to her group for the next run"). Kept like their own ticks, so the AI picker won't undo them.
      if (path === "/account/admin/targets") {
        const id = s(b.id), ch = s(b.channel);
        if (!["skool", "facebook"].includes(ch)) return json({ error: "bad_channel" }, 400);
        const known = new Set(((await env.DB.prepare("SELECT group_id FROM member_groups WHERE member_id=? AND channel=?").bind(id, ch).all()).results || []).map((r) => String(r.group_id)));
        const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(String))].filter((x) => known.has(x)).slice(0, 80);
        if (!ids.length) return json({ error: "no_known_groups", message: "None of those ids are groups this member has joined." }, 400);
        const { settings: cur } = await getSettings(env, id);
        const st = JSON.parse(JSON.stringify(cur || {}));
        for (const k of ["watch", "keep_watch", "auto_watch", "unwatch"]) st[k] = st[k] || {};
        st.watch[ch] = ids; st.keep_watch[ch] = ids; st.auto_watch[ch] = [];
        st.unwatch[ch] = (st.unwatch[ch] || []).map(String).filter((x) => !ids.includes(x));
        await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(id, JSON.stringify(st), new Date().toISOString()).run();
        return json({ ok: true, channel: ch, watched: ids.length, ignored: (b.ids || []).length - ids.length });
      }
      const email = s(b.email).trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email", message: "That doesn't look like an email address." }, 400);
      const { grant, sendWelcomeEmail } = await import("./index.js");
      if (path === "/account/admin/grant") {
        const g = await grant(env.DB, { email, name: s(b.name).slice(0, 80) });
        const sent = await sendWelcomeEmail(env, url.origin, email).catch(() => false);
        return json({ ok: true, message: `${email} has access${sent ? " and the welcome email is on its way." : ". The welcome email couldn't be sent: send them " + url.origin + "/setup yourself."}`, id: g.id });
      }
      if (path === "/account/admin/welcome") {
        const sent = await sendWelcomeEmail(env, url.origin, email).catch(() => false);
        return json({ ok: sent, message: sent ? `Welcome email sent to ${email}.` : `Couldn't send the email. Send them ${url.origin}/setup yourself.` });
      }
      if (path === "/account/admin/revoke") {
        const r = await env.DB.prepare("UPDATE members SET active=0, updated=? WHERE email=? AND access<>'owner'").bind(new Date().toISOString(), email).run();
        return json({ ok: true, message: r.meta && r.meta.changes ? `${email} no longer has access.` : `No member with ${email} (owners can't be removed here).` });
      }
    }
    return json({ error: "not_found" }, 404);
  }
  if (path === "/account/claude" && request.method === "GET") return json({ connected: !!(await env.DB.prepare("SELECT 1 AS x FROM oauth_tokens WHERE member_id=? AND expires>? LIMIT 1").bind(m.id, Date.now()).first().catch(() => null)) });
  if (path === "/account/recheck" && request.method === "POST") return accountRecheck(request, env, url, m);
  if (path === "/account/snippets" && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "bad_origin" }, 403);
    if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
    let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
    return json(await snippetsAction(env, m, b));
  }
  if ((path === "/account/item" || path === "/account/chat") && request.method === "POST") {
    if (!sameOrigin(request, url)) return json({ error: "bad_origin" }, 403);
    if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
    let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
    return json(path === "/account/item" ? await itemAction(env, m, b) : await chatAction(env, m, b));
  }
  if (path === "/account/pair" && request.method === "POST") {
    // A one-time code so the extension in this browser can connect to the signed-in member, from this page.
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token" }, 403);
    const link = await makeInstallLink(env, url.origin, m.id, false);
    return json({ token: new URL(link).searchParams.get("t") });
  }
  return new Response("Not found", { status: 404 });
}

// Snippets (S760, Christopher: "a place where I can say create a short link: title, summary, save"): short saved texts
// (an offer, a product, a story) shown as pills in ✨ Rewrite. Kept in member_notes, file 'Snippets', as JSON.
export const SNIP_MAX = 30;
export async function loadSnippets(db, memberId) {
  const row = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Snippets'").bind(memberId).first().catch(() => null);
  try { const a = JSON.parse(s(row && row.content) || "[]"); return Array.isArray(a) ? a.filter((x) => x && x.id && x.title) : []; } catch { return []; }
}
export async function snippetsAction(env, m, b) {
  const db = env.DB;
  let list = await loadSnippets(db, m.id);
  const title = s(b.title).replace(/[\[\]]/g, "").trim().slice(0, 60), text = s(b.text).trim().slice(0, 3000);
  if (b.action === "delete") list = list.filter((x) => x.id !== s(b.id));
  else if (b.action === "save") {
    if (!title || !text) return { error: "invalid", message: "Give it a title and some text." };
    const same = list.find((x) => x.id === s(b.id));
    if (list.some((x) => x.title.toLowerCase() === title.toLowerCase() && x.id !== s(b.id))) return { error: "invalid", message: "You already have a snippet called " + title + "." };
    if (same) { same.title = title; same.text = text; same.updated = new Date().toISOString(); }
    else { if (list.length >= SNIP_MAX) return { error: "invalid", message: "You have " + SNIP_MAX + " snippets: delete one first." }; list.push({ id: "sn_" + Math.random().toString(36).slice(2, 10), title, text, updated: new Date().toISOString() }); }
  } else return { error: "bad_request" };
  const now = new Date().toISOString(), body = JSON.stringify(list);
  const had = await db.prepare("SELECT 1 AS x FROM member_notes WHERE member_id=? AND file='Snippets'").bind(m.id).first().catch(() => null);
  if (had) await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Snippets'").bind(body, now, m.id).run();
  else await db.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?)").bind(m.id, "Snippets", body, now).run();
  return { ok: true, list };
}

async function accountSave(request, env, url, m) {
  if (!sameOrigin(request, url)) return json({ error: "bad_origin" }, 403);
  if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
  let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const errors = [];
  const inp = {};
  if (Array.isArray(b.channels)) inp.channels = b.channels.filter((p) => PLATFORMS.includes(p));
  if (Array.isArray(b.run_days)) inp.run_days = DAYS.filter((d) => b.run_days.includes(d));
  if (b.run_time !== undefined) { if (/^([01]\d|2[0-3]):[0-5]\d$/.test(s(b.run_time))) inp.run_time = s(b.run_time); else errors.push("Run time must look like 05:30."); }
  if (b.timezone !== undefined) { try { new Intl.DateTimeFormat("en-US", { timeZone: s(b.timezone) }); inp.timezone = s(b.timezone); } catch { errors.push("Unknown time zone: " + s(b.timezone).slice(0, 40)); } }
  if (b.max_items !== undefined && !b.usage) { const n = Math.round(Number(b.max_items)); if (n >= 1 && n <= 200) inp.max_items = n; else errors.push("Items a day must be between 1 and 200."); }
  if (b.push !== undefined) inp.push = !!b.push;
  if (b.skool_cloud !== undefined) inp.skool_cloud = !!b.skool_cloud; // "Skool runs in the cloud" (Channels)
  if (b.drafting !== undefined && DRAFTING[b.drafting]) inp.drafting = b.drafting;
  if (b.discovery !== undefined && DISCOVERY[b.discovery]) inp.discovery = b.discovery;
  if (b.promotion !== undefined) inp.promotion = s(b.promotion).slice(0, 200);
  // Settings "Your offers" box = SOT §3 "Offers, facts and focus" (one place for offers: runs, promos and the chat use it).
  if (typeof b.offers === "string") {
    const { sectionOf, putSection } = await import("./chatdo.js");
    const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
    const sot = s(row && row.content) || "# SOT\n";
    const text = s(b.offers).slice(0, 6000).trim();
    if (text !== sectionOf(sot, 3)) {
      const next = putSection(sot, 3, "Offers, facts and focus", text || "- (none)");
      if (row) await env.DB.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='SOT'").bind(next, new Date().toISOString(), m.id).run();
      else await env.DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?)").bind(m.id, "SOT", next, new Date().toISOString()).run();
    }
  }
  if (b.plan !== undefined && PLANS[b.plan]) { inp.plan = b.plan; inp.groups_per_run = PLANS[b.plan].groups_per_run; inp.threads_per_group = PLANS[b.plan].threads_per_group; }
  if (b.dms && typeof b.dms === "object") { inp.dms = {}; for (const p of PLATFORMS) if (p in b.dms) inp.dms[p] = !!b.dms[p]; }
  if (b.usage && USAGE[b.usage]) { inp.usage = b.usage; inp.caps = { ...USAGE[b.usage].caps }; inp.max_items = USAGE[b.usage].max_items; }
  else if (b.caps && typeof b.caps === "object") { inp.caps = {}; for (const p of PLATFORMS) if (p in b.caps) { const n = Math.round(Number(b.caps[p])); if (n >= 0 && n <= 50) inp.caps[p] = n; else errors.push(LABEL[p] + " cap must be 0 to 50."); } }
  for (const k of ["home", "watch"]) if (b[k] && typeof b[k] === "object") {
    inp[k] = {};
    for (const p of PLATFORMS) if (Array.isArray(b[k][p])) inp[k][p] = Array.from(new Set(b[k][p].map((x) => s(x).trim().slice(0, 200)).filter(Boolean))).slice(0, 500);
  }
  if (errors.length) return json({ error: "invalid", message: errors.join(" ") }, 400);
  const { settings: cur } = await getSettings(env, m.id);
  const clean = cleanSettings(inp);
  const next = { ...cur, ...clean };
  // Per-platform maps merge, so a platform the page didn't show keeps what it had.
  for (const k of ["caps", "dms", "home", "watch"]) if (clean[k]) next[k] = { ...(cur[k] || {}), ...clean[k] };
  // "Skool runs in the cloud" switched on or off (every save carries the switch, so only a real change counts):
  // the Skoolgrades connection is checked afresh and the status line starts over. A pause after a warning from
  // Skool (skool_cloud_hold) is never cleared by the switch.
  if (clean.skool_cloud !== undefined) {
    const was = cur.skool_cloud === true || (cur.skool_cloud !== false && m.access === "owner");
    if (clean.skool_cloud !== was) { next.skool_cloud_state = ""; next.skool_cloud_state_at = ""; }
  }
  if (clean.watch) {
    // Only boxes they changed on the page count (watch_was: what was ticked when the page loaded), so picks the AI
    // made after the page loaded aren't taken as unticked.
    const { rememberUnticks } = await import("./groupfit.js");
    const was = b.watch_was && typeof b.watch_was === "object" ? b.watch_was : null;
    rememberUnticks(was ? { ...cur, watch: { ...(cur.watch || {}), ...was } } : cur, next);
    if (was) for (const p of Object.keys(next.watch || {})) {
      // keep the AI's newer picks that the page never showed
      const shown = new Set((was[p] || []).map(String).concat((b.watch[p] || []).map(String)));
      const newer = ((cur.auto_watch || {})[p] || []).map(String).filter((id) => !shown.has(id) && !((next.unwatch || {})[p] || []).includes(id));
      if (newer.length) next.watch[p] = [...new Set(next.watch[p].concat(newer))];
    }
  }
  // The scheduled task in Claude has its own time: flag a change so Claude reminds them and can move it.
  if ((clean.run_time && clean.run_time !== cur.run_time) || (clean.run_days && JSON.stringify(clean.run_days) !== JSON.stringify(cur.run_days || [])) || (clean.timezone && clean.timezone !== cur.timezone)) {
    if (cur.setup === "complete") next.schedule_dirty = true;
  }
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  if (typeof b.share_rules === "boolean") await env.DB.prepare("UPDATE members SET share_rules=? WHERE id=?").bind(b.share_rules ? 1 : 0, m.id).run();
  return json({ ok: true, saved: new Date().toISOString() });
}

// Recheck, re-read groups or switch a channel off, through the extension (it asks every minute).
async function accountRecheck(request, env, url, m) {
  if (!sameOrigin(request, url)) return json({ error: "bad_origin" }, 403);
  if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
  let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const db = env.DB;
  const devs = (await db.prepare("SELECT id FROM devices WHERE member_id=?").bind(m.id).all()).results;
  if (!devs.length) return json({ error: "no_browser", message: "No browser is connected yet. Set up the extension first." }, 409);
  const channels = Array.isArray(b.channels) ? b.channels.filter((p) => PLATFORMS.includes(p)) : [];
  const disable = Array.isArray(b.disable) ? b.disable.filter((p) => PLATFORMS.includes(p)) : [];
  const req = JSON.stringify({ channels: disable.length ? [] : channels.length ? channels : null, groups: b.groups === true, disable, at: new Date().toISOString() });
  await db.batch(devs.map((d) => db.prepare("UPDATE devices SET recheck=? WHERE id=?").bind(req, d.id)));
  if (disable.length) {
    const { settings: cur } = await getSettings(env, m.id);
    const next = { ...cur, channels: (Array.isArray(cur.channels) ? cur.channels : []).filter((p) => !disable.includes(p)) };
    await db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  }
  return json({ ok: true, queued: true });
}

async function accountPage(env, url, m) {
  const db = env.DB;
  const { settings: st, updated } = await getSettings(env, m.id);
  // Setup not finished (a new member, or after a reset): back into the setup steps.
  if (st.setup !== "complete") return Response.redirect(url.origin + "/setup", 302);
  const ext = await extStatus(env, m);
  const groups = (await db.prepare("SELECT channel, group_id, name, url, members FROM member_groups WHERE member_id=? ORDER BY channel, members DESC, name").bind(m.id).all()).results;
  const notes = (await db.prepare("SELECT file, content, updated FROM member_notes WHERE member_id=?").bind(m.id).all()).results;
  const drafts = s((notes.find((x) => x.file === "Drafts") || {}).content);
  const targets = await buildTargets(db, m, st, groups);
  const pickNow = await (await import("./groupfit.js")).needsPick(env, m, st).catch(() => false);
  const snipList = await loadSnippets(db, m.id);
  const offersText = (await import("./chatdo.js")).sectionOf(s((await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first() || {}).content), 3);
  const nonce = rand(16);
  const csrf = await csrfFor(m._setupTok);

  const names = {};
  for (const g of groups) names[g.channel + "|" + g.group_id] = g.name;
  const caps = { ...DEFAULT_CAPS, ...(st.caps || {}) };
  const extCh = ext.channels || {};
  // Nothing saved yet (new or reset setup): the channels switched on in the extension are the ones in use.
  const chOn = new Set(Array.isArray(st.channels) ? st.channels : PLATFORMS.filter((p) => extCh[p] && extCh[p].enabled));
  const shown = PLATFORMS.filter((p) => chOn.has(p) || extCh[p] || ((st.watch || {})[p] || []).length || ((st.home || {})[p] || []).length);
  const platformsShown = shown.length ? shown : PLATFORMS.slice(0, 4);

  // Channels table: the extension's own view, plus whether the daily run uses it.
  const chRows = PLATFORMS.map((p) => {
    const c = extCh[p] || {};
    const row = c.row || { channel: LABEL[p], account: "", status: "Off", found: "" };
    const on = !!c.enabled;
    const sl = stateLine(c);
    return `<tr data-ch="${p}"><td class="chn"><img src="${ICON[p]}" alt="" width="22" height="22" referrerpolicy="no-referrer"><b>${esc(LABEL[p])}</b>${BETA_CH.has(p) ? '<span class="chbeta">Beta</span>' : ""}</td>
<td class="acct"><div class="state ${sl.cls}" data-f="state">${esc(sl.text)}</div><div class="m meta" data-f="id">${c.home_id ? esc(c.home_id) : ""}</div><div class="m who" data-f="who"${on ? "" : " hidden"}>Not you? <a href="${SWITCH[p]}" target="_blank" rel="noopener">Switch account on ${esc(LABEL[p])}</a>, then Recheck.</div></td>
<td class="swc"></td><td class="acts">${on ? `<button type="button" class="btn3" data-act="recheck">Recheck</button><button type="button" class="btn3 rm" data-act="remove">Remove</button>` : `<button type="button" class="btn3 addc" data-act="add">Add</button>`}</td>
<td>${p === "youtube" ? `<span class="m" title="YouTube has no DMs">–</span>` : `<input type="checkbox" data-k="dms" value="${p}" aria-label="${esc(LABEL[p])} DMs"${(st.dms || {})[p] ? " checked" : ""}>`}</td>
</tr>`;
  }).join("");

  const listBlock = (kind, title, hint) => platformsShown.map((p) => {
    const ids = ((st[kind] || {})[p]) || [];
    const opts = kind === "watch" ? groups.filter((g) => g.channel === p && !ids.includes(g.group_id)).slice(0, 600) : [];
    return `<div class="plist" data-kind="${kind}" data-p="${p}"><h4>${esc(LABEL[p])} <span class="m" data-count>${ids.length}</span></h4>
<ul>${ids.map((id) => `<li data-id="${esc(id)}"><span>${esc(names[p + "|" + id] || id)}${names[p + "|" + id] ? ` <span class="m">${esc(id)}</span>` : ""}</span><button type="button" class="x" aria-label="Remove">×</button></li>`).join("")}</ul>
<div class="add">${opts.length ? `<select aria-label="Add one of your ${esc(LABEL[p])} groups"><option value="">Add one of your groups…</option>${opts.map((g) => `<option value="${esc(g.group_id)}">${esc(g.name || g.group_id)}${g.members ? " (" + Number(g.members).toLocaleString("en-US") + ")" : ""}</option>`).join("")}</select>` : ""}<input type="text" placeholder="${esc(hint[p] || "Add an id or link")}" aria-label="Add to ${esc(LABEL[p])}"><button type="button" class="btn2">Add</button></div></div>`;
  }).join("");
  const HINTS = { skool: "community slug, e.g. tech-mastery", facebook: "group id or link", instagram: "@handle or #hashtag", linkedin: "in/name, company/name, #tag", youtube: "@channel", substack: "@writer or jane.substack.com" };

  const noteBlock = ["SOT", "Drafts", "History"].map((f) => {
    const n = notes.find((x) => x.file === f);
    const c = n ? s(n.content) : "";
    const shownC = c.length > 30000 ? "…(older part not shown)\n" + c.slice(-30000) : c;
    return `<details><summary><b>${f}</b> <span class="m">${n ? (c.length < 1000 ? "under 1k" : Math.round(c.length / 1000) + "k") + " characters · updated " + esc(s(n.updated).slice(0, 10)) : "empty"}</span></summary><pre>${esc(shownC) || "Nothing yet."}</pre></details>`;
  }).join("");

  const claudeOn = !!(await env.DB.prepare("SELECT 1 AS x FROM oauth_tokens WHERE member_id=? AND expires>? LIMIT 1").bind(m.id, Date.now()).first().catch(() => null));
  // Skool in the cloud (src/cloud.js): the switch, and how it's going.
  const cloudOn = st.skool_cloud === true || (st.skool_cloud !== false && m.access === "owner");
  const cloudHeld = cloudOn ? await (await import("./cloud.js")).cloudHold(env, m.id).catch(() => 0) : 0;
  const body = `<header class="mbar"><div class="brand"><button type="button" class="burger" id="burger" aria-label="Menu" aria-expanded="false"><span></span><span></span><span></span></button>${LOGO}<span>Chime In</span></div></header>
<div class="app"><nav class="side" id="side"><div class="brand sbrand">${LOGO}<span>Chime In</span></div>
<a href="#list" data-go="list" class="on">Today's List</a><a href="#channels" data-go="channels">Channels</a><a href="#settings" data-go="settings">Settings</a><a href="#targets" data-go="targets">Targets</a><a href="#claude" data-go="claude">Get the MCP</a>${m.access === "owner" ? `<a href="#admin" data-go="admin">Admin</a>` : ""}${await (async () => { const { creditsUsed, MONTHLY_CREDITS } = await import("./compare.js"); const used = await creditsUsed(env, m.id); const own = m.access === "owner"; const raw = used / MONTHLY_CREDITS * 100; const pct = Math.min(100, raw < 10 ? Math.round(raw * 10) / 10 : Math.round(raw)); return `<div class="susage" title="How much of this month's AI Chime In has used for you: reading, picking and drafting${own ? " (owners have no limit)" : ""}"><div class="su-top"><span>Monthly AI usage</span><b>${used > 0 && pct < 0.1 ? "<0.1" : pct}%</b></div><div class="su-bar"><i style="width:${Math.max(pct, used > 0 ? 1 : 0)}%"></i></div><p>${own ? "no limit (owner)" : pct >= 100 ? "All used: runs start again on the 1st." : "resets on the 1st"}</p></div>`; })()}
<div class="sfoot"><span class="who">Signed in as <b>${esc(m.email)}</b></span><button type="button" class="logout" id="logout">Log out</button></div></nav>
<dialog id="fb-dlg" class="dlg"><h2>Heads up</h2><p>Scanning Facebook requires opening some windows in your browser. If you see small windows pop up for a moment, this is normal: Chime In is reading your groups, and they close by themselves.</p><div class="dbtns"><button type="button" class="btn3 addc" id="fb-ok">Got it</button></div></dialog>
<main id="acct" data-latest="${esc(m.access === "owner" && /^\d+\.\d+\.\d+$/.test(url.searchParams.get("pretend_latest") || "") ? url.searchParams.get("pretend_latest") : LATEST_EXT)}" data-csrf="${esc(csrf)}" data-email="${esc(m.email)}" data-run="${esc((await runStatus(env, m)).status)}">
<div class="extupd" id="ext-upd" role="status" hidden><div><b>Your Chime In extension needs an update</b> <span class="m" id="ext-upd-v"></span></div><div class="extupd-r" id="ext-upd-r"></div></div>
${healthBanner(await runHealthFor(env, m).catch(() => ({ state: "ok" })))}
${reviewDialog(await groupReview(env, m, st).catch(() => ({ due: false, groups: [] })))}
<div class="page" data-page="list">${listPage(drafts, st.timezone, homeKeys(st, groups), { ...(m.access === "owner" ? { today: false, left: 99 } : await rerunUse(env, m, st.timezone)), next: nextRunText(st), cloud: cloudOn && st.skool_cloud_state === "ok", dailyToday: m.access !== "owner" && await dailyRanToday(env, m, st.timezone), ...(await (async () => { const rs = await runStatus(env, m); return { running: rs.status === "running", runId: rs.id || "" }; })()) })}</div>
<div class="page" data-page="channels" hidden>
<section class="lead"><div class="eye">Your account</div><h1>Channels</h1>
<p class="big">The sites Chime In works on, as the Chime In extension sees them in this browser.</p>
<p class="m">Setup: <b>${esc(st.setup || "not started")}</b>${updated ? " · last changed " + esc(s(updated).slice(0, 16).replace("T", " ")) + " UTC" : ""}</p></section>

<section><h2>Channels</h2>
<p class="m">Your channels, as the Chime In extension sees them in this browser. A channel that's on is one Chime In uses. Flip a switch to turn it on (Chrome asks you to Allow the site the first time) or off. Recheck after signing in or switching accounts.</p>

<div class="tbar"><button type="button" class="btn3 addc" id="ch-addall" hidden>Switch on all</button><button type="button" class="btn2 chall" id="ch-all">Recheck all</button><span class="m" id="ch-msg" role="status"></span></div>
<div class="tw"><table class="chtab"><colgroup><col class="c-ch"><col><col class="c-on"><col class="c-act"><col class="c-dm"></colgroup><thead><tr><th>Channel</th><th>Account</th><th>On</th><th></th><th>DMs</th></tr></thead><tbody id="ch-body">${chRows}</tbody></table></div>
<div class="cloudsk"><label class="sw"><input type="checkbox" data-k="skool_cloud"${cloudOn ? " checked" : ""}> <b>Allow Skool to run in the cloud</b></label>
<p class="m" id="cloud-state">${cloudLine(st, m, cloudOn, cloudHeld)}</p>
<details class="cloudmore"><summary class="m">How this works</summary><p class="m">With this on, Chime In reads Skool and sends the Skool replies, likes and messages you approve from Dreamtech's servers, through the Skool connection saved in your Skoolgrades account (same email), instead of from your own browser. It works at the same careful pace, stops at the first warning from Skool, and still sends nothing without your Approve. <a href="/privacy#skoolgrades" target="_blank" rel="noopener">What this shares</a></p></details></div>
${ext.connected ? `<p class="m" id="ch-dev">${esc(devLine(ext))}</p>` : `<p class="warn" id="ch-dev">No browser connected yet. <a href="/setup">Set up the extension</a>.</p>`}
<div class="tbar" id="ch-upd"></div></section>

</div>
<div class="page" data-page="settings" hidden><section class="lead"><div class="eye">Your account</div><h1>Settings</h1><p class="big">Changes apply from the next daily run.</p></section>
<section${USAGE_CHOICE ? "" : " hidden"}><div class="usage"><b>How much Chime In does each day</b><div class="seg">${Object.entries(USAGE).map(([k, u]) => `<label><input type="radio" name="usage" data-k="usage" value="${k}"${usageOf(st) === k ? " checked" : ""}><span>${u.label}</span></label>`).join("")}</div><p class="m" id="usage-say">${esc(USAGE[usageOf(st)].say)}</p></div></section>
<section><h2>Daily run</h2><div class="grid">
<label>Start time<input type="time" data-k="run_time" value="${esc(st.run_time || "05:30")}"></label>
<label>Time zone<input type="text" data-k="timezone" value="${esc(st.timezone || "Europe/Rome")}"></label>
</div>
<div class="days">${DAYS.map((d) => `<label class="chip"><input type="checkbox" data-k="run_days" value="${d}"${!Array.isArray(st.run_days) || !st.run_days.length || st.run_days.map((x) => s(x).slice(0, 3).toLowerCase()).includes(d.toLowerCase()) ? " checked" : ""}> ${d}</label>`).join("")}</div>
</section>

<section><h2>Your offers</h2><p class="m">What Chime In can mention: your offers, prices, links and facts. Promo posts and replies use only what's here (your notes, "Offers, facts and focus"). Promos only go out where a community's rules allow one that day.</p>
<label>Offers, facts and focus<textarea data-k="offers" rows="8" maxlength="6000">${esc(offersText)}</textarea></label></section>
<section id="snips-sec"><h2>Snippets</h2><p class="m">Short texts you can drop into a reply: an offer, a product, a story. Save one here; in any reply, click <b>✨ Rewrite</b>, click the snippet to add it, and tell Chime In how to use it (for example "use this to answer her question about saving time, but don't name Chime In"). It writes a new reply that answers the post. Each snippet saves on its own.</p>
<ul class="snl" id="snip-list"></ul>
<button type="button" class="btn3 addc" id="snip-new">+ Create a snippet</button>
<div id="snip-form" hidden><label>Title<input type="text" id="snip-title" maxlength="60" placeholder="e.g. Chime In"></label><label>Text<textarea id="snip-text" rows="7" maxlength="3000" placeholder="What it is, who it helps, what it does, the result. Up to 3,000 characters."></textarea></label>
<div class="tbar"><button type="button" class="btn" id="snip-save">Save</button><button type="button" class="btn3" id="snip-cancel">Cancel</button><span class="m" id="snip-msg" role="status"></span></div></div></section>
<script type="application/json" id="ci-snips">${JSON.stringify(snipList.map((x) => ({ id: x.id, title: x.title, text: x.text }))).replace(/</g, "\\u003c")}</script>
<section><h2>Post for me</h2>
<p class="m">What happens when you click <b>Approve</b> on a reply: Chime In posts it for you, or copies it and opens the post so you paste it yourself.</p>
<ul class="pfm"><li><b>Skool:</b> always posted for you.</li>
<li><label class="sw"><input type="checkbox" data-k="post_for_me" value="facebook"${pfm(st, "facebook") ? " checked" : ""}> <b>Facebook:</b> post my approved replies for me</label></li>
<li><label class="sw"><input type="checkbox" data-k="post_for_me" value="instagram"${pfm(st, "instagram") ? " checked" : ""}> <b>Instagram:</b> post my approved replies for me</label></li>
<li><b>LinkedIn, Substack, YouTube and all DMs:</b> always copied for you to paste.</li></ul>
<p class="m">Switched off, Approve copies your reply and opens the post. Facebook and Instagram watch for automation, so Chime In posts at most 10 Facebook and 5 Instagram replies a day, spaced out; after that it copies them for you. This keeps the risk low, but not zero. Posting needs Chrome open with the Chime In extension.</p></section>


<section><h2>Your notes</h2><p class="m">What Chime In knows about your business and voice (SOT), today's drafts, and what was posted (History). Your offers are edited above; for anything else, tell Ask Chime In (for example \"add a rule: never reply to crypto posts\").</p>${noteBlock}</section>
</div>
<div class="page" data-page="claude" hidden><section class="lead"><div class="eye">Optional</div><h1>Chime In in Claude</h1>
<p class="big">You don't need Claude for Chime In: your daily run, Today's List and posting all happen here. If you use Claude, add Chime In there too, then ask Claude about your list, your groups or your notes in any chat.</p></section>
<section><div id="cl-on" class="okline"${claudeOn ? "" : " hidden"}>✓ Chime In is connected to your Claude. <a href="claude://claude.ai/new?q=${encodeURIComponent("What's on my Chime In list today?")}">Open the Claude app</a></div>
<ol class="clsteps">
<li><b>Add Chime In to Claude.</b> This opens Claude with the name and address already filled in.<br><a class="btn3 rerunb" id="cl-add" href="${esc("https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=" + encodeURIComponent("Chime In") + "&connectorUrl=" + encodeURIComponent(url.origin + "/mcp"))}" target="_blank" rel="noopener">${claudeOn ? "Add it again" : "Add Chime In to Claude"}</a></li>
<li><b>In Claude, click Add, then Connect.</b> Don't see Connect? It's under Customize → Connectors → Chime In.</li>
<li><b>Approve on the Chime In page that opens</b>, signed in as ${esc(m.email)}.</li>
<li><b>The Claude app opens</b> with a first question about your list. If Chrome asks "Open Claude?", click Open. No app yet? <a href="https://claude.ai/download" target="_blank" rel="noopener">Download Claude for your computer</a>.</li></ol>
<p class="m" id="cl-wait" hidden><span class="spin" aria-hidden="true"></span>Waiting for Claude to connect… this page updates by itself.</p></section></div>
${m.access === "owner" ? `<div class="page" data-page="admin" hidden><section class="lead"><div class="eye">Owners only</div><h1>Members</h1><p class="big">Give someone access: Chime In creates their account and emails them their setup link.</p></section>
<section><div class="tbar"><button type="button" class="btn3 rerunb" id="ad-test">Test run: Skool only, 3 groups</button><span class="m" id="ad-test-msg" role="status"></span></div></section>
<section><div class="tbar"><input type="email" id="ad-email" placeholder="their@email.com" aria-label="Email" style="min-width:260px"><input type="text" id="ad-name" placeholder="Name (optional)" aria-label="Name"><button type="button" class="btn3 rerunb" id="ad-grant">Give access</button><span class="m" id="ad-msg" role="status"></span></div>
<div class="tw"><table><thead><tr><th>User</th><th>Access</th><th>Setup</th><th>Extension</th><th>Credits</th><th>Since</th><th></th></tr></thead><tbody id="ad-body"><tr><td colspan="7" class="m">Loading…</td></tr></tbody></table></div></section></div>` : ""}
<div class="page" data-page="targets" hidden><section class="lead"><div class="eye">Your account</div><h1>Targets</h1></section>
${myGroupsBox(csrf, "targets")}
<section id="targets"><h2>Where Chime In listens</h2>
<p class="m">Every community, group, account and hashtag Chime In knows for you. Tick the ones to watch: as many as you like, they're checked in rotation so every one is covered every few days. Rules come from what Chime In has read on each community's page.</p>
<p class="m">Skool and Facebook: Chime In checks every group you\'ve joined against your themes and ticks the ones that fit (marked <b>Picked for you</b>), unticking the rest. Facebook keeps the best 15, since each is read every run. New groups you join are checked daily. Your own ticks win: untick a group and it stays off, tick one and it stays on. A pick that gives you nothing in 3 runs is swapped for the next-best group.</p>${pickNow ? `<p class="m" id="t-picking" data-pick="1"><span class="spin" aria-hidden="true"></span>Choosing your groups… this takes about half a minute the first time.</p>` : ""}
<div class="tbar"><select id="t-p" aria-label="Platform"><option value="">All platforms</option>${PLATFORMS.map((p) => `<option value="${p}">${LABEL[p]}</option>`).join("")}</select>
<input type="search" id="t-q" placeholder="Search names" aria-label="Search targets"><label class="sw"><input type="checkbox" id="t-w"> Watching only</label>
<span class="m" id="t-n"></span></div>
<div class="tw tt"><table><thead><tr><th>Watch</th><th>Platform</th><th>Name</th><th>Members</th><th>Rules</th><th>Last checked</th></tr></thead><tbody id="t-body">${targets.map(targetRow).join("")}</tbody></table></div>
</section>
<section><h2>Add a community</h2><p class="m">Pick the site, then paste a link, a community slug, an @handle, a #hashtag or an in/name. Things you add are always read.</p><div class="add tadd"><select id="t-addp" aria-label="Platform to add to">${PLATFORMS.map((p) => `<option value="${p}">${LABEL[p]}</option>`).join("")}</select><input type="text" id="t-addid" placeholder="@handle, #hashtag, in/name, community slug or link" aria-label="Add a target"><button type="button" class="btn2" id="t-add">Add</button></div>
</section>


</div>
</main></div>
<div class="bar" id="savebar" hidden><span id="msg" class="m" role="status">No changes yet.</span><button type="button" class="btn" id="save" disabled>Save changes</button></div>`;

  return new Response(shell("Your Chime In", body, nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src chrome-extension:; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  });
}

// How the extension finds each site's comment box (data, so a site change is fixed here, not in the extension).
const POST_RECIPES = {
  instagram: { editors: ['textarea[aria-label*="omment" i]', 'textarea[aria-label*="ommento" i]', "form textarea"], submit: "button", submit_text: ["Post", "Pubblica", "Publicar", "Publier", "Posten", "Share"] },
  facebook: { editors: ['div[role="textbox"][contenteditable="true"][aria-label*="omment" i]', 'div[role="textbox"][contenteditable="true"][aria-label*="ommento" i]', 'div[role="textbox"][contenteditable="true"][aria-label*="isposta" i]', 'div[role="textbox"][contenteditable="true"]'], submit: "enter" },
};
// The AI-detector score already shown on the card, while its draft is unchanged (S757, Christopher: the pill said
// 4/10 and the warning 6/10, from a fresh check each time). null = check again.
function storedScore(o, draft, it) {
  const src = o && o.detector ? s(o.detector) : (/DETECTOR: "?(\d+)\/10/i.exec(s(it && it.raw)) || [])[1] || "";
  const n = parseInt(src, 10);
  if (!isFinite(n)) return null; // only asked when the draft wasn't edited (b.edited), and Rewrite updates the score
  return { score: n, why: s(src).replace(/^\d+\/10\s*-\s*/, "") || "reads a bit like AI" };
}
// Will Approve post it for them (a 5-second countdown with Cancel), or only copy it (S757)?
// Instagram "Post for me" is off until the extension opens its comment window wide (11 Dec test: the narrow window
// gets Instagram's phone layout, which has no comment box: "couldn't find the comment box"). Needs extension 0.8.2
// (doComment passes job.wide); until then Instagram comments are copied and opened, like DMs.
export const IG_POST_FOR_ME = true; // on since 0.8.2 was published (12 Dec)
export const willPost = (o) => { const p = s(o && o.platform).toLowerCase(); if (!o || isDmCard(o) || !/^https:\/\//.test(s(o.link))) return false; return p === "skool" || ((p === "facebook" || (p === "instagram" && IG_POST_FOR_ME)) && !/promo|new post|own post|intro/i.test(s(o.kind))); };
// A message (DM) card rather than a comment (S755).
const isDmCard = (o) => /^dm$/i.test(s(o && o.kind)) || /messages$/i.test(s(o && o.community)) || /\/(direct|messages|messaging)\//.test(s(o && o.link));
// Why a DM is copied instead of sent (S755, Christopher: "They'll be in their flow and wish they could just send a DM").
export const DM_WHY = (p) => p === "skool" ? "" : `Chime In doesn't send ${LABEL[p] || "these"} messages for you: ${p === "instagram" ? "Instagram" : p === "facebook" ? "Facebook" : LABEL[p] || "the site"}'s security watches for messages sent by apps and can restrict your account, so a message is always sent by you.`;
export const DM_COPY = (p) => ("Copied your reply. Open the conversation and paste it there. " + DM_WHY(p)).trim();
// Posted for them at most this many a day per site; after that, they post the rest themselves (copied + opened).
// Instagram is the strictest about automated activity.
export const POST_PER_DAY = { instagram: 5, facebook: 10 };
async function postedToday(env, m, p) {
  const since = new Date(Date.now() - 24 * 36e5).toISOString();
  const host = p === "instagram" ? "%instagram.com%" : "%facebook.com%";
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM ext_jobs WHERE member_id=? AND batch LIKE 'post:%' AND created>? AND job LIKE '%\"kind\":\"comment\"%' AND job LIKE ?").bind(m.id, since, host).first().catch(() => null);
  return (r && r.n) || 0;
}
// "Post for me" is on for this site, the browser's extension can do it (0.7.1+), and today's limit isn't reached.
async function canPostFor(env, m, p) {
  const { settings: st } = await getSettings(env, m.id);
  if (!pfm(st, p)) return false;
  if (POST_PER_DAY[p]) { const { postsPerDay } = await import("./throttle.js"); const cap = postsPerDay(st, p); if ((await postedToday(env, m, p)) >= cap) return "limit"; }
  const ext = await extStatus(env, m).catch(() => null);
  const v = s(ext && ext.browsers && ext.browsers[0] && ext.browsers[0].version);
  const { versionLess } = await import("./work.js");
  return !!v && !versionLess(v, "0.7.1");
}

async function itemAction(env, m, b) {
  const db = env.DB;
  const row = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(m.id).first();
  const text = s(row && row.content);
  const want = s(b.key);
  const pick = (x) => (want ? x.key === want : x.n === parseInt(b.n, 10));
  // Posted items leave the list, but the page still asks how its post went.
  // Unskip (22 Dec): a skipped card is no longer "open", so look in every item.
  let it = (b.do === "status" || b.do === "unskip" ? parseAll(text) : parseDrafts(text)).find(pick);
  if (!it) return { error: "not_found", message: "That item isn't in today's list any more. Reload the page." };
  let raw = it.raw;
  const draft = typeof b.draft === "string" ? b.draft.trim().slice(0, 3000) : "";
  // The page asks how a post is going: read the extension's job.
  if (b.do === "status") {
    const st = s(it.o && it.o.status) || it.status;
    const site = LABEL[s(it.o && it.o.platform).toLowerCase()] || "Skool"; // S755: the card's own site, not always Skool
    if (/^posted/i.test(st)) return { ok: true, status: "posted", done: true, message: "Posted on " + site + (it.o.post_note ? " (" + it.o.post_note + ")" : "") + "." };
    if (/^failed/i.test(st)) return { ok: true, status: "failed", done: true, message: "Not posted: " + (it.o.post_note || "something went wrong") + ". Your next daily run tries again, or post it yourself." };
    const job = it.o && it.o.post_job ? await db.prepare("SELECT status, job FROM ext_jobs WHERE id=? AND member_id=?").bind(it.o.post_job, m.id).first() : null;
    // Through the cloud (Skoolgrades) there is no Chrome to wait for; after a warning from Skool it waits out the pause.
    const viaCloud = !!job && /"via":"cloud"/.test(s(job.job));
    const held = viaCloud ? await (await import("./cloud.js")).cloudHold(env, m.id).catch(() => 0) : 0;
    // Likes go out one at a time, a few seconds apart (to keep their Skool account safe): show how far along it is.
    if (Array.isArray(it.o && it.o.like_targets) && it.o.like_targets.length) {
      const total = Math.min(50, (Array.isArray(it.o.liked) ? it.o.liked : it.o.like_targets).length);
      const r = await db.prepare("SELECT COUNT(*) AS c FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(m.id, "post:" + it.key).first().catch(() => null);
      const left = Math.min(total, +(r && r.c) || 0);
      if (left) return { ok: true, status: st.split(/\s/)[0], done: false, slow: true, message: `Liked ${total - left} of ${total}. About ${Math.max(1, Math.round(left * 20 / 60))} min left: Skool gets one like every few seconds, so it looks like you. You can leave this page.` };
    }
    if (!job) return { ok: true, status: st.split(/\s/)[0], done: !/^approved/i.test(st), message: /^approved/i.test(st) ? "Finishing up…" : "" };
    return { ok: true, status: st.split(/\s/)[0], done: false, message: job && job.status === "sent" ? "Posting on " + site + "…" : held ? `Skool asked us to slow down. This goes out by itself in about ${Math.max(1, Math.round((held - Date.now()) / 60000))} minutes.` : viaCloud ? "Sending through your Skoolgrades connection…" : job ? "Waiting for the Chime In extension in Chrome…" : "" };
  }
  if (it.json) {
    if (text.lastIndexOf(it.raw) < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
    const o = { ...it.o };
    if (!o.found && it.day) o.found = it.day;
    if (draft && draft !== it.draft) { if (!o.first_draft && it.draft) o.first_draft = it.draft; o.draft = draft; o.edited = true; }
    // "Fix this": rewrite until the AI detector scores 4/10 or lower, save it, and show it (nothing is posted).
    if (b.do === "fix") {
      if (!env.ANTHROPIC_API_KEY || !(o.draft || "")) return { error: "no_fix", message: "Couldn't rewrite this one. Edit it yourself, then Approve." };
      if ((b.keep || b.green) && !s(b.say).trim() && (+o.aifix || 0) >= 3) return { error: "limit", message: "This one has been fixed 3 times already. Change a phrase or two yourself, then Approve." };
      // "What would you like this to say?" (9 Dec, Christopher): their own words, rough or spoken, become the reply.
      const snips = Array.isArray(b.snips) ? b.snips.map((x) => s(x).slice(0, 60)).filter(Boolean).slice(0, 5) : [];
      const say = s(b.say).trim().slice(0, snips.length ? 9000 : 2000);
      if (say && snips.length) {
        // Snippets (S760, Christopher): background they saved, plus their instructions. A brand-new reply that answers
        // what the person wrote, uses the snippet only as knowledge, and follows their instructions (e.g. don't name it).
        const sotRow = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
        // S760 (Christopher): with no instructions it still ties the snippet to this community and post; their
        // instructions come on top (e.g. "include the exact workflow and other details").
        const own = say.replace(/\[([^\]]+)\][\s\S]*?\[end of \1\]/g, "").trim();
        const sys = voiceSystem(s(sotRow && sotRow.content)) + "\n\nThis time the box below holds background they saved (between [Title] and [end of Title] markers: " + snips.join(", ") + ")" + (own ? " and their own instructions around it" : ", with no other instructions") + ". Write a brand-new reply to " + s(o.person || "the person") + " in " + s(o.community || "this community") + " on " + s(o.platform || "this site") + ". Always make it relevant to this community and to what that person actually wrote: connect the background to their question or situation, in their words and context, and leave out parts of the background that don't help them. Their voice, plain, written for this community. " + (own ? "Then follow their instructions exactly; they come first. When they ask for specifics (an exact workflow, steps, numbers, names, links), include them in full from the background. When they say not to mention or name something, don't. " : "Mention what the background is about only where it genuinely helps this person, and keep any mention light and helpful, never a pitch. ") + "Add no facts that aren't in the background, their instructions or their notes. Answer with the reply text only.";
        const r = await askClaude(env, "sonnet", sys, `Platform: ${s(o.platform)} · Community: ${s(o.community)} · Reply type: ${s(o.kind)} · Writing to: ${s(o.person)}\nWhat they are answering:\n"""${s(it.original).slice(0, 3000)}"""\n\nThe current draft (replace it):\n"""${s(o.draft).slice(0, 2000)}"""\n\nThe box (background and instructions):\n"""${say}"""`);
        o.draft = s(r.text).replace(/^["“]|["”]$/g, "").trim() || o.draft;
      } else if (say) {
        const sotRow = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
        const sys = voiceSystem(s(sotRow && sotRow.content)) + "\n\nThis time they told you what they want to say, in rough words (maybe dictated). Turn it into the reply: keep their meaning, every point and fact they gave, and nothing they didn't say; their voice, plain and short; written to " + s(o.person || "the person") + ". Answer with the reply text only.";
        const r = await askClaude(env, "sonnet", sys, `Platform: ${s(o.platform)} · Community: ${s(o.community)} · Reply type: ${s(o.kind)} · Writing to: ${s(o.person)}\nWhat they are answering:\n"""${s(it.original).slice(0, 3000)}"""\n\nWhat they want to say:\n"""${say}"""`);
        o.draft = s(r.text).replace(/^["“]|["”]$/g, "").trim() || o.draft;
      }
      const before = o.draft;
      const f = await humanize(env, o.draft, it.original, "", b.green && !say ? "green" : !!b.keep && !say);
      o.draft = f.text; o.detector = f.score + "/10 - " + f.why; o.fixed = true;
      const same = (!!b.keep || !!b.green) && !say && f.text.trim() === s(before).trim();
      const canGreen = !!b.keep && !b.green && !say && f.score >= 6;
      if ((b.keep || b.green) && !say) o.aifix = (+o.aifix || 0) + 1;
      const j0 = text.lastIndexOf(it.raw);
      if (j0 < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
      await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(text.slice(0, j0) + "ITEM " + JSON.stringify(o) + text.slice(j0 + it.raw.length), new Date().toISOString(), m.id).run();
      if (same) return { ok: true, fixed: true, draft: f.text, score: f.score, can_green: canGreen, message: f.score < 6 ? `It's fine: ${f.score}/10. Nothing to fix.` : b.green ? `Still reads as AI (${f.score}/10). Change a phrase or two yourself.` : `Still reads as AI (${f.score}/10) with exactly the same meaning.` };
      if (b.green && !say) return { ok: true, fixed: true, greened: true, draft: f.text, score: f.score, message: `${f.score < 6 ? "Fixed" : "Still reads as AI"} (${f.score}/10). It's shorter now: read it to check nothing you need was cut, or Undo.` };
      return { ok: true, fixed: true, draft: f.text, score: f.score, can_green: canGreen, message: b.keep && !say ? (f.score < 6 ? `Fixed (${f.score}/10), same meaning. Read it, then Approve.` : `Still reads as AI (${f.score}/10) with the same meaning.`) : f.score < WARN_AT ? `Rewritten. AI detector now ${f.score}/10. Read it, then Approve.` : `Rewritten, but it still scores ${f.score}/10. Make it sound more like you, then Approve.` };
    }
    // 23 Dec: a [CHECK: …] blank is something only they can answer; it must never be posted as it is.
    if (b.do === "approve" && HAS_CHECK.test(draft || o.draft || it.draft || "")) return { error: "check", message: "Fill in the [CHECK: …] part with your own answer (or delete it), then Approve." };
    if (b.do === "approve" && !b.force && !b.edited && env.ANTHROPIC_API_KEY && (draft || it.draft)) {
      try { const d = storedScore(o, draft, it) || await judge(env, draft || it.draft, it.original); if (d.score >= 6) return { warn: true, score: d.score, why: d.why, message: `AI detector: ${d.score}/10 (${d.why}). Post it anyway, or edit it first?` }; } catch (e) { /* no warning if the detector is down */ }
    }
    // Undo a skip (22 Dec, Christopher: "I should be able to unskip something I skipped by accident"): the card goes
    // back to what it was before the skip.
    // 23 Dec (Christopher: approved LinkedIn cards "don't turn green and lock … I don't know if they've sent"): a
    // copy-and-paste card (a site Chime In doesn't post on) is marked posted by the member, then it locks green.
    if (b.do === "mine") {
      if (!/^approved/i.test(s(o.status))) return { error: "not_approved", message: "Approve it first." };
      o.status = "posted"; o.posted_at = new Date().toISOString(); o.post_note = "you posted it yourself";
      const jm = text.lastIndexOf(it.raw);
      if (jm < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
      await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(text.slice(0, jm) + "ITEM " + JSON.stringify(o) + text.slice(jm + it.raw.length), new Date().toISOString(), m.id).run();
      return { ok: true, status: "posted", message: "Marked as posted." };
    }
    // An approved card Chime In is sending can't be edited or approved again (it would post twice).
    if (/^approved/i.test(s(o.status)) && o.post_job && /^(save|fix|approve)$/.test(s(b.do))) return { ok: true, status: "approved", message: "Already approved: Chime In is sending it." };
    if (b.do === "unskip") {
      if (s(o.status) !== "skipped") return { ok: true, status: o.status, message: "It's on your list." };
      o.status = s(o.prev_status) || "waiting"; delete o.prev_status;
      const ju = text.lastIndexOf(it.raw);
      if (ju < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
      await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(text.slice(0, ju) + "ITEM " + JSON.stringify(o) + text.slice(ju + it.raw.length), new Date().toISOString(), m.id).run();
      return { ok: true, status: o.status, unskipped: true, message: "Back on your list." };
    }
    if (b.do === "skip" && s(o.status) !== "skipped") o.prev_status = s(o.status) || "waiting";
    const to2 = b.do === "approve" ? "approved" : b.do === "skip" ? "skipped" : null;
    if (to2) o.status = to2;
    // Approve = post now: a reply on a Skool post goes straight to the extension (likes and new posts
    // still go out with the daily run).
    const url = skoolPostUrl(o.link);
    const reply = o.draft || "";
    const isLike = /like/i.test(s(o.kind)) && !reply;
    const isNewPost = /promo|new post|own post|intro/i.test(s(o.kind)) && !/comment|reply/i.test(s(o.kind));
    let posting = false, limitHit = false;
    const isSkool = /^skool/i.test(s(o.platform));
    // Reply memory (src/memory.js): an approved text reply is kept so later drafts sound like them (owners for now).
    if (to2 === "approved" && reply && !isLike && !(Array.isArray(o.like_targets) && o.like_targets.length)) { try { await (await import("./memory.js")).rememberReply(env, m.id, o); } catch (e) {} }
    // Likes card: like every post and comment on it (Skool's own vote call, through the extension).
    if (to2 === "approved" && isSkool && Array.isArray(o.like_targets) && o.like_targets.length) {
      const picked = Array.isArray(b.pick) ? o.like_targets.filter((x) => b.pick.map(String).includes(String(x))) : o.like_targets; // the ones they left ticked
      if (Array.isArray(b.pick)) o.liked = picked;
      const ids = await queueJobs(env, m.id, picked.slice(0, 50).map((pid) => ({ kind: "fetch", method: "PUT", url: `https://api2.skool.com/posts/${encodeURIComponent(pid)}/vote`, headers: { "content-type": "application/json" }, body: { old: "", new: "up" }, approved_item: String(o.n) })), "post:" + it.key);
      if (ids.length) { o.post_job = ids[ids.length - 1]; posting = true; }
    }
    // A Skool DM: sent in that conversation (Skool's own message call, through the extension).
    else if (to2 === "approved" && isSkool && o.channel_id && reply) {
      const [id] = await queueJobs(env, m.id, [{ kind: "fetch", method: "POST", url: `https://api2.skool.com/channels/${encodeURIComponent(o.channel_id)}/messages`, headers: { "content-type": "application/json" }, body: { content: reply, attachments: [], video_ids: [] }, approved_item: String(o.n) }], "post:" + it.key);
      if (id) { o.post_job = id; posting = true; }
    }
    // Facebook and Instagram (extension 0.7.1+, only with "Post for me" switched on for that site): the extension
    // types the approved reply into the post's comment box. Otherwise it's copied and the post opened.
    // S755: never for a DM (Instagram/Facebook messages): the extension only posts comments, so a DM is copied and its
    // conversation opened (an Instagram DM card sent to the comment poster failed "couldn't find the comment box").
    else if (to2 === "approved" && POST_RECIPES[s(o.platform).toLowerCase()] && (s(o.platform).toLowerCase() !== "instagram" || IG_POST_FOR_ME) && reply && /^https:\/\//.test(s(o.link)) && !isLike && !isNewPost && !/^dm$/i.test(s(o.kind)) && !/messages$/i.test(s(o.community)) && !/\/(direct|messages)\//.test(s(o.link)) && (limitHit = await canPostFor(env, m, s(o.platform).toLowerCase())) === true) {
      const p = s(o.platform).toLowerCase(), rc = POST_RECIPES[p];
      const text = p === "instagram" && /reply/i.test(s(o.kind)) && o.person && !/^@/.test(reply) && !/\s/.test(s(o.person)) ? "@" + s(o.person).replace(/^@/, "") + " " + reply : reply;
      // S755 (EXT-BACKLOG #1): on Facebook, a reply to someone's comment goes under that comment, tagged (0.8.1+;
      // older extensions ignore reply_to and post a comment as before). Not for the post's own author.
      const replyTo = p === "facebook" && o.person && s(o.person).trim().toLowerCase() !== s(o.post_author).trim().toLowerCase() && !/^post$/i.test(s(o.kind)) ? { name: s(o.person), text: s(o.original).slice(0, 200) } : null;
      const [id] = await queueJobs(env, m.id, [{ kind: "comment", url: o.link, text, ...rc, ...(s(o.platform).toLowerCase() === "instagram" ? { wide: true, min_version: "0.8.2" } : {}), ...(replyTo ? { reply_to: replyTo } : {}), approved_item: String(o.n) }], "post:" + it.key);
      if (id) { o.post_job = id; posting = true; }
    }
    else if (to2 === "approved" && isSkool && url && reply && !isLike && !isNewPost) {
      // Skool in the cloud (9 Dec): the reply is posted through Skoolgrades as Skool's own comment call, so Chrome
      // doesn't need to be open. Cards made before then don't know where they go, and without the cloud nothing
      // changes: the extension types the reply into Skool's comment box.
      const { skoolCloudOn, replyJob } = await import("./cloud.js");
      const cj = replyJob(o, reply, url); // under the right comment, from the cloud or from their browser (skoolCloudOn decides in queueJobs)
      const [id] = await queueJobs(env, m.id, [cj || { kind: "skool_comment", url, text: reply, approved_item: String(o.n) }], "post:" + it.key);
      if (id) { o.post_job = id; posting = true; }
    }
    // Approved Skool items that go through the cloud are sent now rather than at the next minute.
    if (posting && isSkool && env.__kick) env.__kick(m.id);
    raw = "ITEM " + JSON.stringify(o);
    const j = text.lastIndexOf(it.raw);
    if (j < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
    await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(text.slice(0, j) + raw + text.slice(j + it.raw.length), new Date().toISOString(), m.id).run();
    return { ok: true, status: o.status, posting, copy: to2 === "approved" && !posting && reply && o.link ? { text: reply, link: o.link, dm: isDmCard(o), why: isDmCard(o) ? DM_WHY(s(o.platform).toLowerCase()) : "" } : null, limit: limitHit === "limit" ? `You've had ${POST_PER_DAY[s(o.platform).toLowerCase()]} ${LABEL[s(o.platform).toLowerCase()]} replies posted for you in the last 24 hours, the most Chime In posts a day to keep your account safe. Post this one yourself:` : "", message: posting ? (Array.isArray(o.like_targets) && o.like_targets.length ? "Approved. Liking them on Skool now…" : o.channel_id ? "Approved. Sending your message on Skool now…" : "Approved. Posting on " + (LABEL[s(o.platform).toLowerCase()] || "Skool") + " now…") : to2 === "approved" ? (reply && o.link ? (isDmCard(o) ? DM_COPY(s(o.platform).toLowerCase()) : "Copied your reply. Open the post and paste it there.") : isLike ? "Approved. Likes aren't sent for you yet: open the post and like them yourself." : "Approved. Chime In can't post this one for you: open it and post it yourself.") : to2 === "skipped" ? "Skipped." : "Saved." };
  }
  if (draft && draft !== it.draft) {
    raw = it.draft && raw.includes(it.draft) ? raw.replace(it.draft, draft.replace(/"/g, "'")) : raw + ` | DRAFT: "${draft.replace(/"/g, "'")}" | edited in the app`;
  }
  if (b.do === "approve" && HAS_CHECK.test(draft || it.draft || "")) return { error: "check", message: "Fill in the [CHECK: …] part with your own answer (or delete it), then Approve." };
  // Decision 7 Dec: an item approved without edits that the AI detector scores 4+ gets one warning first.
  if (b.do === "approve" && !b.force && !b.edited && env.ANTHROPIC_API_KEY && (draft || it.draft)) {
    try {
      const d = storedScore(null, draft, it) || await judge(env, draft || it.draft, it.original);
      if (d.score >= 6) return { warn: true, score: d.score, why: d.why, message: `AI detector: ${d.score}/10 (${d.why}). Post it anyway, or edit it first?` };
    } catch (e) { /* no warning if the detector is down */ }
  }
  const to = b.do === "approve" ? "approved" : b.do === "skip" ? "skipped" : null;
  if (to) raw = raw.replace(/^(\d+\.\s+)[^|\n]*/, (x, p) => p + to + " ");
  const i = text.lastIndexOf(it.raw);
  if (i < 0) return { error: "changed", message: "Your list changed meanwhile. Reload the page." };
  const next = text.slice(0, i) + raw + text.slice(i + it.raw.length);
  await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(next, new Date().toISOString(), m.id).run();
  return { ok: true, status: to || it.status.split(/\s/)[0], message: to === "approved" ? "Approved. It goes out with your next run." : to === "skipped" ? "Skipped." : "Saved." };
}

// "Clear and re-run" (Christopher, 7 Dec): clears today's list and starts a fresh run in a new Claude chat.
// At most once a day and RERUN_PER_MONTH times a month (the scheduled daily run doesn't count).
export const RERUN_PER_MONTH = 8;
async function rerunUse(env, m, tz) {
  const day = (d) => { try { return new Date(d).toLocaleDateString("en-CA", { timeZone: tz || "Europe/Rome" }); } catch { return new Date(d).toISOString().slice(0, 10); } };
  const today = day(Date.now());
  const rows = (await env.DB.prepare("SELECT at FROM member_reruns WHERE member_id=? AND at>?").bind(m.id, new Date(Date.now() - 40 * 864e5).toISOString()).all().catch(() => ({ results: [] }))).results || [];
  const month = rows.filter((r) => day(r.at).slice(0, 7) === today.slice(0, 7)).length;
  return { today: rows.some((r) => day(r.at) === today), left: Math.max(0, RERUN_PER_MONTH - month) };
}
async function rerunAction(env, m, b) {
  const { settings: st } = await getSettings(env, m.id);
  // "Start today's run now" (empty list): today's daily run, early. Once per calendar day; nothing is cleared.
  // "Expand the list for today?": more places than today's run covered. Once a day for members.
  if (b.expand) {
    if ((await runStatus(env, m)).status === "running") return { error: "running", message: "A run is already going. Try again when it's done." };
    if (m.access !== "owner") {
      const r = await env.DB.prepare("SELECT started FROM sweep_runs WHERE member_id=? AND kind='expand' ORDER BY started DESC LIMIT 1").bind(m.id).first().catch(() => null);
      const d = (x) => { try { return new Date(x).toLocaleDateString("en-CA", { timeZone: st.timezone || "Europe/Rome" }); } catch { return s(x).slice(0, 10); } };
      if (r && d(r.started) === d(Date.now())) return { error: "limit", message: "You've already expanded today's list. Tomorrow's run reads the next places." };
    }
    await env.DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run().catch(() => {});
    const plan = await todayPlan(env, m, { action: "plan" });
    if (!plan || plan.ready === false) return { error: "not_ready", message: "Couldn't expand: " + s((plan && (plan.message || plan.error)) || "your setup isn't finished") + "." };
    const run = await expandSweep(env, m, plan, st);
    if (!run.jobs) return { ok: true, started: false, message: run.places && (run.off || []).length ? `Couldn't expand: ${run.off.map((c) => CH_LABEL[c] || c).join(", ")} ${run.off.length === 1 ? "is" : "are"} switched off in your Chime In extension. Switch them on on the Channels page first.` : "Nothing more to read today: every place you watch has been read. To find more, add groups or accounts on the Targets page." };
    return { ok: true, started: true, run: run.id, message: `Expanding today's list: ${run.places ? `reading ${run.places} more place${run.places === 1 ? "" : "s"} you watch` : "every place you watch was read today, so"} ${run.places ? "and " : ""}scrolling further in your feeds. New cards appear here as they're ready.` };
  }
  // Owner test run (9 Dec): Skool only, their own community + 3 groups, no promos, nothing cleared. About 25 Skool
  // reads and a few drafts, to check reading through Skoolgrades with Chrome closed without a full run's cost.
  if (b.test && m.access === "owner") {
    if ((await runStatus(env, m)).status === "running") return { error: "running", message: "A run is already going." };
    const plan = await todayPlan(env, m, { action: "plan" });
    if (!plan || plan.ready === false) return { error: "not_ready", message: "Couldn't start: " + s((plan && (plan.message || plan.error)) || "setup isn't finished") + "." };
    const sk = (x) => s(x && x.platform) === "skool";
    const small = { ...plan, channels: ["skool"], home: (plan.home || []).filter(sk).slice(0, 1), check_today: (plan.check_today || []).filter(sk).slice(0, 3).map((g) => ({ ...g, promo_today: false })), feeds: [] };
    const run = await startSweep(env, m, small, st, "test");
    return { ok: true, started: true, run: run.id, message: `Test run started: Skool only, ${run.jobs} places. Cards appear on Today's List in a few minutes.` };
  }
  if (b.start) {
    if (m.access !== "owner" && await dailyRanToday(env, m, st.timezone)) return { error: "limit", message: "Today's run already happened. Your next run is " + nextRunText(st) + "." };
    if ((await runStatus(env, m)).status === "running") return { error: "running", message: "A run is already going." };
    const plan = await todayPlan(env, m, { action: "plan" });
    if (!plan || plan.ready === false) return { error: "not_ready", message: "Today's run couldn't start: " + s((plan && (plan.message || plan.error)) || "your setup isn't finished") + "." };
    const run = await startSweep(env, m, plan, st, "daily");
    return { ok: true, started: true, run: run.id, message: `Today's run has started: your Chime In extension is reading ${run.jobs} places. Keep Chrome open; cards appear here as they're ready (about 10 to 20 minutes).` };
  }
  const u = await rerunUse(env, m, st.timezone);
  // Dreamtech owners test runs all day: no limits for them.
  if (m.access === "owner") { u.today = false; u.left = Math.max(u.left, 99); }
  if (u.today) return { error: "limit", message: "You've already cleared and re-run today. You can do it again tomorrow; your scheduled run still happens as usual." };
  if (u.left <= 0) return { error: "limit", message: `You've used all ${RERUN_PER_MONTH} re-runs this month. Your scheduled daily run still happens as usual.` };
  if (!b.confirm) return { ok: true, ask: true, left: u.left };
  const db = env.DB;
  const t = new Date().toISOString();
  const row = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(m.id).first();
  const mark = `\n## Cleared by you ${t} (Clear and re-run): cards above still waiting stay on the list; everything else above is cleared. Approved items above still get posted.\n`;
  if (row) await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='Drafts'").bind(s(row.content) + mark, t, m.id).run();
  await db.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run().catch(() => {});
  // Stop any run still going: its waiting pages are dropped and late results are ignored (no old notes or cards).
  const live = (await db.prepare("SELECT id FROM sweep_runs WHERE member_id=? AND status='running'").bind(m.id).all().catch(() => ({ results: [] }))).results;
  for (const r of live) {
    await db.prepare("UPDATE sweep_runs SET status='cleared', finished=? WHERE id=?").bind(t, r.id).run();
    await db.prepare("DELETE FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('pending','sent')").bind(m.id, "sweep:" + r.id).run();
  }
  await db.prepare("INSERT INTO member_reruns (member_id, at) VALUES (?,?)").bind(m.id, t).run();
  // The run happens in the app: the extension reads, Chime In picks and drafts. No Claude chat.
  const plan = await todayPlan(env, m, { action: "plan" });
  if (!plan || plan.ready === false) return { ok: true, cleared: true, left: u.left - 1, message: "Cleared, but the new run couldn't start: " + s((plan && (plan.message || plan.error)) || "your setup isn't finished") + "." };
  const run = await startSweep(env, m, plan, st);
  return { ok: true, cleared: true, run: run.id, left: u.left - 1, message: `Cleared. Your new run has started: your Chime In extension is reading ${run.jobs} places now. Keep Chrome open; new cards appear here as they're ready (about 5 to 15 minutes).` };
}

// Has today's daily run already happened in the app (scheduled, or started early with "Start today's run now")?
async function dailyRanToday(env, m, tz) {
  const r = await env.DB.prepare("SELECT started FROM sweep_runs WHERE member_id=? AND kind='daily' ORDER BY started DESC LIMIT 1").bind(m.id).first().catch(() => null);
  if (!r) return false;
  const d = (x) => { try { return new Date(x).toLocaleDateString("en-CA", { timeZone: tz || "Europe/Rome" }); } catch { return s(x).slice(0, 10); } };
  return d(r.started) === d(Date.now());
}

// The latest app run: how far it is (for the live line on Today's List).
async function runStatus(env, m) {
  const r = await env.DB.prepare("SELECT id, status, total, started FROM sweep_runs WHERE member_id=? ORDER BY started DESC LIMIT 1").bind(m.id).first().catch(() => null);
  if (!r) return { status: "none" };
  const runIdOut = r.id;
  const d = await env.DB.prepare("SELECT COUNT(*) AS n FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('done','failed')").bind(m.id, "sweep:" + r.id).first();
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='Drafts'").bind(m.id).first();
  const tail = s(row && row.content).split("run " + r.id)[1] || "";
  const done = (d && d.n) || 0;
  const items = (tail.match(/^ITEM /gm) || []).length;
  let doing = "";
  if (r.status === "running") {
    // What's in the browser right now (oldest job picked up), else what's next in line.
    const cur = await env.DB.prepare("SELECT job, status FROM ext_jobs WHERE member_id=? AND batch=? AND status IN ('sent','pending') ORDER BY CASE status WHEN 'sent' THEN 0 ELSE 1 END, created LIMIT 1").bind(m.id, "sweep:" + r.id).first().catch(() => null);
    let j = {}; try { j = JSON.parse((cur && cur.job) || "{}"); } catch (e) {}
    if (!cur) doing = items ? "Writing your reply drafts and checking each one sounds like you…" : "Choosing which conversations are worth your time and drafting replies…";
    else if (j.via === "cloud") {
      // Skool through Skoolgrades: no Chrome needed (src/cloud.js). After a warning from Skool it waits out the pause.
      const held = await (await import("./cloud.js")).cloudHold(env, m.id).catch(() => 0);
      doing = held ? `Skool asked us to slow down, so Chime In paused. It carries on by itself in about ${Math.max(1, Math.round((held - Date.now()) / 60000))} minutes.` : describeJob(j);
    }
    else if (!done && cur.status === "pending") {
      // Nothing picked up yet: is the computer with the extension awake? (it checks in every minute)
      const dev = await env.DB.prepare("SELECT last_seen FROM devices WHERE member_id=? ORDER BY last_seen DESC LIMIT 1").bind(m.id).first().catch(() => null);
      const seen = dev && Date.parse(dev.last_seen);
      const quiet = !seen || Date.now() - seen > 7 * 60 * 1000;
      const waited = Date.now() - Date.parse(r.started) > 90 * 1000;
      // A page for a channel no browser has switched on would wait forever: say so.
      const chj = (await import("./work.js")).chOf(s(j.url));
      const onAny = chj ? await env.DB.prepare("SELECT 1 AS x FROM device_channels dc JOIN devices d ON d.id=dc.device_id WHERE d.member_id=? AND dc.channel=? AND dc.enabled=1 LIMIT 1").bind(m.id, chj).first().catch(() => null) : true;
      if (!onAny) doing = `Waiting: ${LABEL[chj] || chj} is switched off in your Chime In extension. Open Channels and switch it on (Switch on and recheck all), and the run carries on by itself.`;
      else doing = quiet && waited ? "Waiting for Chrome on your computer. The Chime In extension there does the reading, and that computer hasn't checked in for a while (asleep, or Chrome closed?). The run starts by itself as soon as it's back." : "Waking up the Chime In extension in Chrome on your computer…";
    }
    else doing = describeJob(j);
  }
  // Rough time left: the pace so far (or ~25 s a place before the first one is back), plus ~20 s to draft.
  let eta = 0;
  if (r.status === "running") {
    const spent = Math.max(0, (Date.now() - Date.parse(r.started)) / 1000);
    const per = done ? Math.min(120, Math.max(8, spent / done)) : 25;
    // Overestimate on purpose (Christopher, 7 Dec): better to finish early than late. +10 minutes.
    eta = Math.round(Math.max(0, (r.total || 0) - done) * per + 20 + 600);
  }
  return { id: runIdOut, status: r.status, total: r.total, done, items, started: r.started, doing, eta };
}
// Today's run, as a warning on Today's List (22 Dec, Christopher): "if there hasn't been a run that has been able to
// happen, there should be a warning that I can click and remove and I can click Initiate now. If it is in motion and
// running, that warning should change to something yellow that says Delayed, active now."
//   missed:  a run day, 20+ min after the run time, and today's run never started → red-orange, "Initiate now".
//   stalled: today's run started but waits for the computer (extension work pending, no browser for 7+ min) → same
//            colour, saying the computer seems asleep or Chrome closed (a button can't wake it).
//   delayed: today's run is going now, but it started or got going 20+ min late → yellow "Delayed, active now".
// Pure, so it can be tested: info = { now, st, run: {kind,status,started}|null, lastSeen, pendingExt, firstPickup }.
export const LATE_MIN = 20;
export function runHealth(info) {
  const st = (info && info.st) || {};
  const nowMs = +((info && info.now) || Date.now());
  if (!st.app_run) return { state: "ok" };
  const tz = st.timezone || "Europe/Rome";
  const part = (o) => { try { return new Date(nowMs).toLocaleString("en-US", { timeZone: tz, ...o }); } catch { return new Date(nowMs).toLocaleString("en-US", o); } };
  const day = part({ weekday: "short" });
  const days = Array.isArray(st.run_days) && st.run_days.length ? st.run_days : ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s(st.run_time) || "05:30") || [0, "5", "30"];
  const nowMin = (+part({ hour: "numeric", hour12: false }) % 24) * 60 + +part({ minute: "numeric" });
  const runMin = +hm[1] * 60 + +hm[2];
  const dayOf = (x) => { try { return new Date(x).toLocaleDateString("en-CA", { timeZone: tz }); } catch { return s(x).slice(0, 10); } };
  const today = dayOf(nowMs);
  const r = info.run && dayOf(info.run.started) === today && /^(daily|rerun)$/.test(s(info.run.kind)) ? info.run : null;
  const late = (ms) => ms - Date.parse(r.started) >= LATE_MIN * 60000;
  const runAt = s(st.run_time) || "05:30";
  if (r && r.status === "running") {
    const quiet = !info.lastSeen || nowMs - Date.parse(info.lastSeen) > 7 * 60000;
    if (info.pendingExt && quiet) return { state: "stalled", run_time: runAt };
    const startedLate = s(r.kind) !== "daily" || (dayOf(r.started) === today && (() => { const d = new Date(r.started); const m = (+d.toLocaleString("en-US", { timeZone: tz, hour: "numeric", hour12: false }) % 24) * 60 + +d.toLocaleString("en-US", { timeZone: tz, minute: "numeric" }); return m - runMin >= LATE_MIN; })());
    const gotGoingLate = info.firstPickup ? late(Date.parse(info.firstPickup)) : late(nowMs);
    if (startedLate || gotGoingLate) return { state: "delayed", run_time: runAt };
    return { state: "ok" };
  }
  if (!days.includes(day) || nowMin < runMin + LATE_MIN) return { state: "ok" };
  if (!info.dailyToday) return { state: "missed", run_time: runAt };
  return { state: "ok" };
}
async function runHealthFor(env, m) {
  const { settings: st } = await getSettings(env, m.id);
  const run = await env.DB.prepare("SELECT id, kind, status, started FROM sweep_runs WHERE member_id=? AND kind IN ('daily','rerun') ORDER BY started DESC LIMIT 1").bind(m.id).first().catch(() => null);
  const dev = await env.DB.prepare("SELECT last_seen FROM devices WHERE member_id=? ORDER BY last_seen DESC LIMIT 1").bind(m.id).first().catch(() => null);
  let pendingExt = 0, firstPickup = "";
  if (run && run.status === "running") {
    const rows = ((await env.DB.prepare("SELECT status, sent_at, job FROM ext_jobs WHERE member_id=? AND batch=?").bind(m.id, "sweep:" + run.id).all().catch(() => ({ results: [] }))).results) || [];
    const ext = rows.filter((x) => !/"via":"(cloud|ss)"/.test(s(x.job)));
    pendingExt = ext.filter((x) => x.status === "pending" || x.status === "sent").length;
    firstPickup = ext.map((x) => s(x.sent_at)).filter(Boolean).sort()[0] || "";
  }
  return runHealth({ st, run, lastSeen: dev && dev.last_seen, pendingExt, firstPickup, dailyToday: await dailyRanToday(env, m, st.timezone) });
}
export function healthBanner(h) {
  const st = (h && h.state) || "ok";
  const hid = st === "ok" ? " hidden" : "";
  const txt = st === "missed" ? `<b>Today's run hasn't happened.</b> It was due at ${esc(h.run_time || "")}: was your computer asleep or Chrome closed? Open Chrome on your computer, then start it now.`
    : st === "stalled" ? `<b>Today's run is waiting for your computer.</b> Your Chime In extension hasn't checked in for a while (computer asleep, or Chrome closed?). Wake your computer and open Chrome: the run carries on by itself.`
    : st === "delayed" ? `<b>Delayed, active now.</b> Today's run started late and is reading your channels now. Cards appear here as they're ready.` : "";
  return `<div class="runwarn ${st === "delayed" ? "rw-yellow" : "rw-red"}" id="runwarn" data-state="${st}"${hid} role="status"><button type="button" class="rw-x" id="runwarn-x" aria-label="Hide this warning for today">×</button><span id="runwarn-t">${txt}</span>${st === "missed" ? `<div><button type="button" class="btn3 rerunb" id="runwarn-go">Initiate now</button></div>` : ""}</div>`;
}
// One plain line for what the extension is reading right now.
const CH_NAME = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
export function describeJob(j) {
  const mt = (j && j.meta) || {};
  const ch = CH_NAME[mt.ch] || "";
  const name = s(mt.name).slice(0, 60);
  const own = mt.home ? "your " : "";
  switch (mt.step) {
    case "skool_feed": return `Reading the newest posts in ${name || "a Skool community"} (Skool)…`;
    case "skool_comments": return `Reading the comments on a post in ${name || "a Skool community"} to see who's waiting for a reply…`;
    case "ig_profile": return mt.home ? `Opening your Instagram ${name} to find your recent posts…` : `Opening ${name} on Instagram to find their recent posts…`;
    case "yt_videos": return `Listing ${own || "the "}recent YouTube videos on ${name || "the channel"}…`;
    case "skool_dms": return "Checking your Skool messages for people waiting on you…";
    case "skool_dm_thread": return `Reading your Skool conversation with ${s(mt.person) || "someone"} and drafting a reply…`;
    case "dm_inbox": return `Checking your ${ch} messages for people waiting on you…`;
  }
  const w = s(mt.what);
  if (/LinkedIn/.test(w) && /notifications/.test(w)) return "Reading your LinkedIn notifications for comments and mentions on your posts…";
  if (/feed: posts/.test(w) && /^their /.test(w)) return `Scrolling your ${ch} feed for recent posts…`;
  if (/Facebook group/.test(w)) return `Reading the recent posts in ${name || "a Facebook group"} (Facebook)…`;
  if (/Instagram post/.test(w)) return mt.home ? "Reading the comments on one of your Instagram posts…" : `Reading a recent Instagram post from ${name || "an account you follow"}…`;
  if (/YouTube video/.test(w)) return "Reading viewer comments on one of your YouTube videos…";
  if (/own page/.test(w)) return `Reading comments on your recent ${ch} posts…`;
  if (w) return `Reading ${name || "a page"}${ch ? " on " + ch : ""}…`;
  return "Reading your channels…";
}

// "Ask Chime In": answers and makes changes (rules, themes, offers, settings, groups, drafts): src/chatdo.js.
async function chatAction(env, m, b) {
  const { chatAction: run } = await import("./chatdo.js");
  try { return await run(env, m, b, { getSettings, askClaude, itemAction, parseDrafts }); }
  catch (e) { console.error("chat", e && e.stack); return { answer: "Something went wrong on our side (" + String(e && e.message).slice(0, 160) + "). Try again in a minute." }; }
}

// ---------- Today's List (parsed from the Drafts note) ----------
const ACTIVE = /^(info|waiting|approved|failed|needs you|write-it-yourself|write it yourself|like only|held)/i;
export function parseDrafts(text) {
  return parseAll(text).filter((x) => ACTIVE.test(x.status));
}
// Every item in the Drafts note, newest entry per day+number. An item's day is its "found" date, else the date
// in the section header above it ("## Sweep 2026-12-07 ..."). Numbers restart each day, so the key is day#n.
export function parseAll(text) {
  const items = [];
  let cur = null, secDay = "";
  for (const line of s(text).split("\n")) {
    // New format (7 Dec): one "ITEM {json}" line per item.
    if (line.startsWith("ITEM ")) {
      cur = null;
      try { const o = JSON.parse(line.slice(5)); if (o && o.n != null) items.push({ json: true, raw: line, o, day: s(o.found).slice(0, 10) || secDay }); } catch (e) { /* skip a broken line */ }
      continue;
    }
    // Clear and re-run: cards still waiting for them stay (8 Dec, Christopher: unapproved cards should still show);
    // approved, posted, skipped and run-note items above the mark are cleared.
    if (line.startsWith("## Cleared by you")) { const keep = items.filter((it) => it.json && /^(waiting|new|)$/.test(s(it.o.status)) && it.o.kind !== "summary"); items.length = 0; items.push(...keep); cur = null; continue; }
    const m = line.match(/^(\d+)\.\s+(.*)$/);
    if (m) { cur = { n: +m[1], raw: line, body: m[2], day: secDay }; items.push(cur); continue; }
    if (/^#/.test(line)) { cur = null; const d = line.match(/(\d{4}-\d{2}-\d{2})/); if (d) secDay = d[1]; continue; }
    if (cur && line.trim()) { cur.body += "\n" + line; cur.raw += "\n" + line; }
  }
  const unq = (x) => s(x).trim().replace(/^["“]|["”]$/g, "").trim();
  const out = items.map((it) => {
    if (it.json) {
      const o = it.o;
      return { n: +o.n, day: it.day, key: it.day + "#" + o.n, json: true, raw: it.raw, o, status: s(o.status || "waiting"), plat: s(o.platform), where: s(o.community), title: s(o.post_title), author: s(o.post_author), summary: s(o.summary), kind: [s(o.kind), s(o.person)].filter(Boolean).join(" · "), link: s(o.link), original: s(o.original), context: s(o.context), draft: s(o.draft), risk: [o.ai_risk ? "AI-risk: " + o.ai_risk : "", o.detector ? "AI detector: " + o.detector : ""].filter(Boolean).join(" · ") };
    }
    // Older one-line items: "N. status | community | title or kind | ... | link | "draft"".
    const parts = it.body.split(" | ").map((x) => x.trim());
    const status = s(parts[0]);
    const dm = it.body.match(/DRAFT:\s*"([\s\S]*?)"(?:\s*\||\s*$)/) || it.body.match(/(?:DRAFT|STARTING POINT[^:]*):\s*([\s\S]*?)(?:\s\|\s|$)/);
    const om = it.body.match(/ORIGINAL:\s*([\s\S]*?)(?:\s\|\s(?:DRAFT|Earlier|Context)|$)/);
    const cm = it.body.match(/(?:Context|Earlier):\s*([\s\S]*?)(?:\s\|\s|$)/);
    const link = (it.body.match(/https:\/\/[^\s|)"]+/) || [""])[0];
    const rest = parts.slice(1).filter((x) => x && !/^https?:/.test(x) && !/^(ORIGINAL|DRAFT|Context|Earlier|AI-risk|STARTING POINT|Tag|Rule)/i.test(x));
    let draft = dm ? dm[1].trim() : "";
    if (!draft) { const q = parts.slice(1).reverse().find((x) => /^["“].{12,}["”]$/.test(x)); if (q) draft = unq(q); }
    const plain = rest.filter((x) => !/^["“]/.test(x));
    const where = plain[0] || "";
    const plat = (where.match(/^(Skool|Facebook|Instagram|LinkedIn|YouTube|Substack)\b/i) || [""])[0];
    const KIND = /^(reply|comment|top comment|DM|promo|post|like only|own post|note-first|write.it.yourself|likes)/i;
    const kindPart = plain.slice(1).find((x) => KIND.test(x)) || "";
    const title = plain.slice(1).find((x) => x !== kindPart && !KIND.test(x) && x.length < 120) || "";
    return { n: it.n, day: it.day, key: it.day + "#" + it.n, json: false, raw: it.raw, status, plat, where: plat ? where.slice(plat.length).trim() || where : where, title, author: "", summary: "", kind: kindPart, link, original: om ? unq(om[1]) : "", context: cm ? cm[1].trim() : "", draft, risk: (it.body.match(/AI-risk[^|]*/) || [""])[0].trim() };
  });
  // Once a run has saved items in the new format, the old one-line entries are history: show only the new ones.
  const list = out.some((x) => x.json) ? out.filter((x) => x.json) : out;
  const by = new Map();
  for (const it of list) by.set(it.key, it); // the newest entry for a day+number wins
  return [...by.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.n - b.n));
}

// Filter buttons on Today's List (Christopher, 7 Dec): All | Home | Outreach | Promotions.
// An item says its own bucket ("bucket": home|outreach|promo, PART 7 of the playbook); older
// items are sorted here: promo kinds → Promotions, the member's own spaces → Home, else Outreach.
export function homeKeys(st, groups) {
  const keys = new Set();
  const home = (st && st.home) || {};
  for (const p of Object.keys(home)) for (const id of home[p] || []) {
    const sid = String(id).toLowerCase();
    if (sid) keys.add(sid);
    const g = (groups || []).find((x) => x.channel === p && String(x.group_id) === String(id));
    if (g && g.name) keys.add(String(g.name).toLowerCase());
  }
  return keys;
}
export function bucketOf(it, keys) {
  const b = s(it.o && it.o.bucket).toLowerCase();
  if (b === "home" || b === "outreach" || b === "promo") return b;
  if (/promo/i.test(it.kind)) return "promo";
  const where = s(it.where).toLowerCase(), link = s(it.link).toLowerCase();
  for (const k of keys || []) {
    if (!k) continue;
    if (where === k || (k.length > 3 && link.includes("/" + k))) return "home";
  }
  return "outreach";
}

// "From today's run": one tidy row per channel (read / fresh / kept, why things were left out, what to do).
const CH_LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
const CH_TILE = { skool: ["Sk", "#F59E0B"], facebook: ["f", "#1877F2"], instagram: ["IG", "linear-gradient(135deg,#F58529,#DD2A7B 55%,#8134AF)"], linkedin: ["in", "#0A66C2"], youtube: ["YT", "#FF0000"], substack: ["Ss", "#FF6719"] };
// The site's own logo (same icons as the Channels page); the coloured letters only for an unknown channel.
const chTile = (ch) => { const d = CH_DEFS.find((x) => x.id === ch); if (d) return `<span class="rn-tile rn-logo" aria-hidden="true"><img src="${d.icon}" alt="" width="20" height="20" referrerpolicy="no-referrer"></span>`; const c = CH_TILE[ch] || [s(ch).slice(0, 2), "#9A9186"]; return `<span class="rn-tile" style="background:${c[1]}" aria-hidden="true">${c[0]}</span>`; };
function summaryOf(x) {
  const o = x.o || {};
  if (o.stats) return { ch: s(o.platform), st: o.stats, dropped: o.dropped || {}, state: o.state, advice: s(o.advice) };
  // older summaries saved as one sentence: "Skool: read 0 pages, 0 fresh, 0 kept (dropped: 27 Skool is switched off). ..."
  const m = s(x.original).match(/^(\w+): read (\d+) pages?, (\d+) fresh, (\d+) kept(?: \(dropped: ([^)]*)\))?/);
  if (!m) return null;
  const dropped = {};
  for (const part of s(m[5]).split(/,\s*/)) { const d = part.match(/^(\d+)\s+(.*)$/); if (d) dropped[d[2]] = +d[1]; }
  const read = +m[2], kept = +m[4];
  const off = !read && Object.keys(dropped).some((k) => /switched off/i.test(k));
  return { ch: m[1].toLowerCase(), st: { read, found: +m[3], kept }, dropped, state: off ? "off" : !read ? "unread" : kept ? "ok" : "empty", advice: "" };
}
function runNotes(notes, open) {
  if (!notes.length) return "";
  const sums = notes.map(summaryOf).filter(Boolean);
  const other = notes.filter((x) => !summaryOf(x));
  // Shown only when something came up empty: a channel with 0 kept, one that couldn't be read, or a notice.
  if (!other.length && !sums.some((x) => !x.st.kept)) return "";
  const offAll = sums.filter((x) => x.state === "off");
  const go = `<a href="#channels" class="btn3 rerunb" data-go-page="channels">Go to Channels</a>`;
  let banner = "";
  if (offAll.length) banner = `<div class="rn-banner"><b>${offAll.length === sums.length ? "Nothing could be read." : "Some channels weren't read."}</b> ${offAll.map((x) => `<span class="rn-inl">${chTile(x.ch)}${esc(CH_LABEL[x.ch] || x.ch)}</span>`).join(" ")} ${offAll.length === 1 ? "is" : "are"} switched off in your Chime In extension. On the Channels page, click <b>Switch on and recheck all</b>, then start the run again.<div>${go}</div></div>`;
  const rows = sums.filter((x) => x.state !== "off").map((x) => {
    const badge = x.state === "ok" ? `<span class="rn-badge ok">${x.st.kept} new card${x.st.kept === 1 ? "" : "s"}</span>` : x.state === "unread" ? `<span class="rn-badge warn">Couldn't read</span>` : `<span class="rn-badge none">Nothing new</span>`;
    const chips = Object.entries(x.dropped).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `<span class="rn-chip">${v} ${esc(k)}</span>`).join("");
    return `<div class="rn-row"><div class="rn-ch">${chTile(x.ch)}${esc(CH_LABEL[x.ch] || x.ch)}</div><div class="rn-stats"><span><b>${x.st.read}</b> read</span><span><b>${x.st.found}</b> fresh</span><span><b>${x.st.kept}</b> kept</span></div>${badge}${chips ? `<div class="rn-chips"><span class="rn-why">Left out:</span>${chips}</div>` : ""}${x.advice ? `<p class="rn-tip">${esc(x.advice)}</p>` : ""}</div>`;
  }).join("");
  const extra = other.filter((x) => !(offAll.length && /switched off/i.test(x.original))).map((x) => `<div class="rn-banner">${esc(x.original)}${x.o && x.o.action === "channels" ? `<div>${go}</div>` : ""}</div>`).join("");
  const expand = offAll.length === sums.length && sums.length ? "" : `<div class="rn-more"><div><b>Want more to answer today?</b> Chime In can read the places you watch that today's run didn't get to, and scroll further in your feeds.</div><button type="button" class="btn3 rerunb" id="expand">Expand the list for today?</button><p class="m" id="expand-msg" role="status"></p></div>`;
  return `<details class="runnotes"${open ? " open" : ""}><summary>From today's run: channels that came up empty</summary>${banner}${extra}${rows ? `<div class="rn-rows">${rows}</div>` : ""}${expand}</details>`;
}

const SCAN = (show) => `<div class="scan"${show ? "" : " hidden"} id="scan" aria-hidden="true"><div class="track">${["sk", "fb", "ig", "li", "yt", "ss", "sk", "fb", "ig", "li", "yt", "ss"].map((c) => `<span class="pg ${c}"><i></i><i></i><i></i></span>`).join("")}</div><div class="glass"><span class="lens"></span><span class="handle"></span></div></div>`;
// Two short pills (rules-based AI-risk, blind detector score) with the reasons under a small "Why?".
// 23 Dec (Christopher: "never sends with a [CHECK"): any [CHECK …] blank, any case or spacing.
export const HAS_CHECK = /\[\s*check\b/i;
export function riskHtml(it) {
  const o = it.o || {};
  const split = (v) => { const m = s(v).match(/^\s*([^-–:|]+?)\s*(?:[-–:|]\s*([\s\S]*))?$/); return m ? [m[1].trim(), s(m[2]).trim()] : ["", ""]; };
  let [rl, rwhy] = split(o.ai_risk);
  let [dl, dwhy] = split(o.detector);
  if (!o.ai_risk && !o.detector && it.risk) { const r = s(it.risk).match(/AI-risk:?\s*(\w+)/i); rl = r ? r[1] : ""; }
  const lv = (x) => (/high/i.test(x) ? "high" : /medium/i.test(x) ? "medium" : "low");
  const score = (dl.match(/(\d+)\s*\/\s*10/) || [])[1];
  const dlv = score ? (+score >= 6 ? "high" : +score >= 4 ? "medium" : "low") : "low";
  // S760 (Christopher: "one single indicator for AI detection risk"): the blind detector's score decides when there is
  // one; the rules-based label only when there isn't. Yellow or red gets a "Fix AI risk" button (same meaning, new wording).
  const level = score ? dlv : rl && !/^n\/?a$|^none$/i.test(rl) ? lv(rl) : "";
  // Green and yellow show nothing (S760, Christopher: "don't show green or yellow, just show red and fix").
  const red = level === "high";
  const pills = (red ? `<span class="risk high" data-ai="1">AI risk: high${score ? ` · ${esc(score)}/10` : ""}</span>` : "") + (o.draft ? `<button type="button" class="btn3 fixai" data-fix="1"${red ? "" : " hidden"}>Fix AI risk</button><button type="button" class="btn3 rw" data-rw="1" title="Tell Chime In what to say, or add a snippet">✨ Rewrite</button>` : "");
  if (!pills) return "<span></span>";
  const why = red ? [dwhy ? `<p>${esc(dwhy)}</p>` : "", rwhy && !dwhy ? `<p>${esc(rwhy)}</p>` : ""].join("") : "";
  return `<div class="riskbox"><div class="pills">${pills}</div>${why ? `<details class="why"><summary>Why?</summary>${why}</details>` : ""}</div>`;
}

// When the thing being answered happened: the comment or reply for replies, the post for comments (8 Dec, Christopher).
function whenText(o, tz) {
  o = o || {};
  const at = o.event_at || o.post_date;
  if (!at || isNaN(Date.parse(at))) return "";
  const what = /reply/i.test(o.kind || "") ? "commented" : /dm|message/i.test(o.kind || "") ? "sent" : "posted";
  const hasTime = /T\d\d:\d\d/.test(String(at));
  try {
    const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz || "Europe/Rome", weekday: "short", day: "numeric", month: "short", ...(hasTime ? { hour: "2-digit", minute: "2-digit" } : {}) });
    return what + " " + f.format(new Date(at)).replace(",", "");
  } catch { return what + " " + String(at).slice(0, 10); }
}
// The Likes card (9 Dec, Christopher): "We found N posts and comments for you to like. [Like all N]", with the
// list folded underneath so they can untick any they don't want. Rows come from like_items (runs from 9 Dec) or,
// for older cards, from the bullet lines of the text, in the same order as like_targets.
const isLikes = (it) => !!(it.o && /^likes?$/i.test(s(it.o.kind)) && Array.isArray(it.o.like_targets) && it.o.like_targets.length);
const cleanMention = (x) => s(x).replace(/\[@([^\]]{1,80})\]\(obj:\/\/user\/[0-9a-f]{32}\)/g, "@$1").replace(/\[@([^\]]{1,80})\]\(obj:\/\/user\/[^)]*$/, "@$1");
function likeRows(it) {
  const o = it.o || {};
  if (Array.isArray(o.like_items) && o.like_items.length) return o.like_items.map((x) => ({ id: s(x.id), who: s(x.who), text: cleanMention(x.text), what: s(x.what), link: s(x.link) }));
  const lines = s(o.original).split("\n").filter((l) => /^•\s/.test(l));
  return (o.like_targets || []).map((id, i) => { const m = /^•\s([^:]+):\s?([\s\S]*)$/.exec(lines[i] || "") || []; return { id: s(id), who: s(m[1]).trim(), text: cleanMention(m[2]), what: "", link: "" }; });
}
function likesBody(it) {
  const rows = likeRows(it), n = rows.length;
  const posts = rows.filter((r) => r.what === "post").length;
  const what = posts ? `${posts} post${posts === 1 ? "" : "s"} and ${n - posts} comment${n - posts === 1 ? "" : "s"}` : `${n} posts and comments`;
  return `<p class="likehead">We found ${posts ? what : n + " posts and comments"} from the last 7 days for you to like.</p>
<details class="likes"><summary>See them all (untick any you don't want to like)</summary><ul class="likelist">${rows.map((r, j) => `<li><input type="checkbox" class="lk" id="lk-${it.n}-${j}" value="${esc(r.id)}" checked><label for="lk-${it.n}-${j}"><b>${esc(r.who || "Someone")}</b>${r.what === "post" ? " (post)" : ""}: ${r.text.replace(/…$/, "").trim() ? esc(r.text) : "<i>a picture, link or reaction</i>"}</label></li>`).join("")}</ul></details>`;
}
function listPage(drafts, tz, keys = new Set(), rr = { today: false, left: RERUN_PER_MONTH }) {
  let today;
  try { today = new Date().toLocaleDateString("en-US", { timeZone: tz || "Europe/Rome", month: "short", day: "numeric", year: "numeric" }); } catch { today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); }
  // Today's items first; items not addressed from the last 48 hours follow as "Past content", then drop off.
  let dayNow; try { dayNow = new Date().toLocaleDateString("en-CA", { timeZone: tz || "Europe/Rome" }); } catch { dayNow = new Date().toISOString().slice(0, 10); }
  const ageOf = (it) => { if (!it.day) return 0; const d = Math.round((Date.parse(dayNow) - Date.parse(it.day)) / 864e5); const f = it.o && Date.parse(it.o.found); return /T/.test(s(it.o && it.o.found)) && f && Date.now() - f > 48 * 36e5 ? 9 : d; };
  const every = parseDrafts(drafts).map((it) => ({ ...it, age: ageOf(it) }));
  // Notes from today's run (what was read, why nothing was found, what's switched off): a small box, not cards.
  // Only the latest finished run's notes (none while a run is going; a cleared run's notes are gone).
  const notes = rr.running ? [] : every.filter((it) => /^info/i.test(it.status) && it.age <= 0 && (!it.o || !it.o.run || !rr.runId || it.o.run === rr.runId));
  const all = every.filter((it) => !/^(info|set_aside|superseded)/i.test(it.status) && it.age <= 2 && !(it.o && !/^approved/i.test(it.status) && tooOld(it.o))); // a waiting card whose post passed the freshness rule while on the list drops off (src/fresh.js) // set_aside: curated out at the end of a run (src/sweep.js curate)
  const items = all.filter((it) => it.age <= 0).sort((a, b) => a.n - b.n).concat(all.filter((it) => it.age > 0).sort((a, b) => a.age - b.age || a.n - b.n));
  const lvl = (r) => /high/i.test(r) ? "high" : /medium/i.test(r) ? "medium" : "low";
  const bucket = items.map((it) => (it.age > 0 ? "past" : bucketOf(it, keys)));
  const count = (b) => bucket.filter((x) => x === b).length;
  const filters = items.length ? `<div class="ifilter" role="group" aria-label="Filter today's list">${[["all", "All", items.length], ["home", "Home", count("home")], ["outreach", "Outreach", count("outreach")], ["promo", "Promotions", count("promo")], ["past", "Past content", count("past")]].map(([k, l, n], j) => `<button type="button" class="${j ? "" : "on"}" data-f="${k}" aria-pressed="${j ? "false" : "true"}"${n || !j ? "" : " disabled"}>${l} <span>${n}</span></button>`).join("")}${(() => { const pk = (it) => s(it.plat || (it.o && it.o.platform)).toLowerCase(); const ps = CH_DEFS.filter((d) => items.some((it) => pk(it) === d.id)); return ps.length > 1 ? `<span class="ipsep" aria-hidden="true"></span>` + ps.map((d) => { const n = items.filter((it) => pk(it) === d.id).length; return `<button type="button" class="ich" data-p="${d.id}" aria-pressed="false" title="Only ${esc(d.label)}" aria-label="Only ${esc(d.label)} (${n})"><img src="${d.icon}" alt="" width="16" height="16" referrerpolicy="no-referrer"><span>${n}</span></button>`; }).join("") : ""; })()}</div>` : "";
  // 23 Dec: an approved card is drawn locked after a reload too. "send" = Chime In is sending it (the page follows it);
  // "copy" = a site Chime In doesn't post on, copied for them to paste: Copy and open again, or "I posted it".
  // You send it yourself (23 Dec, Christopher: "cards that require you to open and send should have different buttons
  // and messages"): any card with a link that Chime In doesn't post (LinkedIn, YouTube, Substack, DMs, posts of your own…).
  const selfSend = (it) => !isLikes(it) && !!it.link && !willPost(it.o) && !(it.o && it.o.post_job);
  const siteOf = (it) => LABEL[s(it.o && it.o.platform || it.plat).toLowerCase()] || "the site";
  const mode = (it) => !/^approved/i.test(it.status) ? "" : it.o && it.o.post_job ? "send" : it.link && !isLikes(it) ? "copy" : "done";
  const cards = items.map((it, i) => `<div class="item${isLikes(it) ? " likescard" : ""}${/^approved/i.test(it.status) ? " approved" : ""}${mode(it) ? " locked" : ""}${it.age > 0 ? " past" : ""}" data-mode="${mode(it)}" data-link="${esc(it.link || "")}" data-site="${esc(LABEL[s(it.o && it.o.platform || it.plat).toLowerCase()] || "the site")}" data-dm="${it.o && isDmCard(it.o) ? 1 : 0}" data-n="${it.n}" data-k="${esc(it.key)}" data-post="${willPost(it.o) ? 1 : 0}" data-b="${bucket[i]}" data-p="${esc(s(it.plat || (it.o && it.o.platform)).toLowerCase())}">
<div class="ihead"><span class="num">${i + 1}</span>${it.age > 0 ? `<span class="ago">${it.age === 1 ? "24" : "48"} hours ago</span>` : ""}${it.plat ? `<span class="plat">${esc(it.plat[0].toUpperCase() + it.plat.slice(1))}</span>` : ""}<span class="where">${[esc(it.where), it.title ? `Post titled “${esc(it.title)}”` : "", it.author ? `by ${esc(it.author)}` : ""].filter(Boolean).join(" • ")}</span><span class="st">${mode(it) === "copy" ? "Not sent yet" : selfSend(it) && !/^approved/i.test(it.status) ? "You send" : esc(it.status.split(/\s/)[0])}</span>${it.link ? `<a href="${esc(it.link)}" target="_blank" rel="noopener" class="open">Open ↗</a>` : ""}</div>
${isLikes(it) ? likesBody(it) : `${it.kind ? `<p class="kind">${esc(it.kind)}${whenText(it.o, tz) ? ` · <span class="when">${esc(whenText(it.o, tz))}</span>` : ""}</p>` : ""}
${it.original ? (() => { it.original = String(it.original).replace(/\[@([^\]]{1,80})\]\(obj:\/\/user\/[0-9a-f]{32}\)/g, "@$1"); const w = it.original.split(/\s+/); const short = w.length > 40 ? w.slice(0, 40).join(" ") + "…" : it.original; return w.length > 40 ? `<div class="lbl">They wrote</div><div class="orig"><span class="o-short">${esc(short)}</span><span class="o-full" hidden>${esc(it.original)}</span></div><button type="button" class="more">Show the full text</button>` : `<div class="lbl">They wrote</div><div class="orig">${esc(short)}</div>`; })() : ""}
${it.context ? `<p class="ctx"><b>Context:</b> ${esc(it.context)}</p>` : ""}
${/like/i.test(it.kind + " " + it.where + " " + it.title) && !/likes? only/i.test(it.status) && !it.draft ? (it.original ? "" : `<p class="ctx">${esc(it.title || it.where)}</p>`) : `${selfSend(it) && !/^approved/i.test(it.status) ? `<p class="selfhint"><b>You send this one yourself.</b> Chime In doesn't send on ${esc(siteOf(it))}: when the reply is ready, it's copied for you and ${it.o && isDmCard(it.o) ? "the conversation" : "the post"} opens, so you paste it and send it there.</p>` : ""}<div class="lbl">Draft</div>${HAS_CHECK.test(it.draft || "") ? `<p class="chkhint">Fill in the <b>[CHECK: …]</b> part with your own answer before you approve: only you know it.</p>` : ""}<textarea class="draft" aria-label="Draft ${i + 1}" placeholder="No draft yet: write yours here">${esc(it.draft)}</textarea>`}`}
<div class="ifoot">${isLikes(it) ? "<span></span>" : riskHtml(it)}<div class="acts"><button type="button" class="btn3 rm" data-do="skip">Skip</button><button type="button" class="btn3 addc" data-do="approve">${isLikes(it) && likeRows(it).length ? "Like all " + likeRows(it).length : selfSend(it) ? "Ready: copy it" : "Approve"}</button></div></div>
<p class="meta" data-f="msg" role="status"></p></div>`).join("");
  const rerunBtn = items.length && !rr.running ? `<div class="rerun"><button type="button" class="btn3 rerunb" id="rerun"${rr.today || rr.left <= 0 ? ` disabled title="${rr.today ? "Already re-run today. Next one tomorrow." : "No re-runs left this month."}"` : ""}>Clear and re-run</button><span class="m" id="rerun-msg" role="status"></span></div>` : `<span id="rerun-msg" role="status" hidden></span>`;
  // Empty list: say when the next run is, and offer to start today's run now (once per calendar day).
  const empty = rr.running ? `${SCAN(true)}<p class="big" id="run-live"><span class="spinner" aria-hidden="true"></span>Your run is going: your Chime In extension is reading your channels. New cards appear here as soon as each one is found.</p>`
    : `<p class="big">Nothing waiting right now. ${rr.dailyToday ? "Today's run is done." : ""} Your next run is scheduled for ${esc(rr.next || "your run time")}.</p>${rr.dailyToday ? "" : `<p><button type="button" class="btn3 rerunb" id="start-now">Start today's run now</button></p><p class="m">You can use this once per calendar day to start today's run right away instead of waiting.</p>`}<p class="m" id="start-msg" role="status"></p>`;
  return `<section class="lead">${rr.running ? "" : SCAN(false)}${rerunBtn}
<dialog id="rerun-dlg" class="dlg"><h2>Clear and re-run?</h2><p>This clears today's list and starts a fresh run now. Your Chime In extension reads your channels in Chrome, and new cards appear here as they're ready.</p><p class="m">You can do this once a day.${rr.left >= 90 ? "" : ` <b>${rr.left}</b> left this month.`}</p><div class="dbtns"><button type="button" class="btn3 rm" id="rerun-no">Cancel</button><button type="button" class="btn3 addc" id="rerun-yes">Yes, clear and re-run</button></div></dialog><div class="eye">Today ${esc(today)}</div><h1>Today's List</h1>${items.length ? '<p class="big">' : ""}${items.length ? (items.length - count("past")) + " new today" + (count("past") ? ", " + count("past") + " still open from the last 48 hours" : "") + ". Edit, approve or skip each one. Nothing is ever posted without your Approve: a Skool reply goes out right away" + (rr.cloud ? "" : " from your browser") + "; for other sites, Approve copies your reply and gives you a link to the post to paste it."  : ""}${items.length ? "</p>" : empty}
</section>
<div class="lcols"><div class="lmain">${filters}${cards}${runNotes(notes, true)}</div>
<aside class="chat" id="chat"><div class="chead"><h2>Ask Chime In</h2><button type="button" class="cclose" id="chat-close" aria-label="Close chat">×</button></div><p class="m">Ask anything, or tell it what to change. For example: "never reply to posts about crypto", "stop reading the Knitting group", "make item 5 warmer", "run at 7am on weekdays".</p><div class="log" id="chat-log"></div><div class="cin"><textarea id="chat-q" rows="5" placeholder="Type a question… (Enter sends, Shift+Enter for a new line)" aria-label="Ask Chime In"></textarea><div class="cbtns"><button type="button" class="clr" id="chat-clear">Clear chat</button><button type="button" class="btn2" id="chat-go">Send</button></div></div></aside></div>
<button type="button" class="chatfab" id="chatfab" aria-controls="chat">💬 Ask Chime In</button>`;
}

// Every target: watched ids (imported or typed, e.g. @handle, #tag), home spaces, and every group the
// extension imported. Watched first, then the biggest. Rules from the shared rules book; last checked
// from the rotation record.
async function buildTargets(db, m, st, groups) {
  const rows = new Map();
  const put = (p, id, g, flags) => {
    const k = p + "|" + id;
    const r = rows.get(k) || { p, id: String(id), name: (g && g.name) || String(id), url: (g && g.url) || linkFor(p, String(id)), members: (g && g.members) || 0, watch: false, home: false };
    Object.assign(r, flags); rows.set(k, r);
  };
  const byKey = new Map(groups.map((g) => [g.channel + "|" + g.group_id, g]));
  for (const g of groups) put(g.channel, g.group_id, g, {});
  for (const [p, ids] of Object.entries(st.watch || {})) for (const id of ids || []) put(p, id, byKey.get(p + "|" + id), { watch: true });
  for (const [p, ids] of Object.entries(st.home || {})) for (const id of ids || []) put(p, id, byKey.get(p + "|" + id), { home: true });
  for (const [p, ids] of Object.entries(st.auto_watch || {})) for (const id of ids || []) { const r = rows.get(p + "|" + id); if (r) r.auto = true; }
  const list = [...rows.values()].filter((r) => PLATFORMS.includes(r.p));
  for (const r of list) { try { r.key = r.url ? communityKey(r.p, r.url).key : ""; } catch (e) { r.key = ""; } }
  const rules = new Map();
  const keys = [...new Set(list.map((r) => r.key).filter(Boolean))];
  for (let i = 0; i < keys.length && i < 1600; i += 80) {
    const part = keys.slice(i, i + 80);
    try { for (const x of (await db.prepare(`SELECT key, fields, last_verified FROM community_rules WHERE key IN (${part.map(() => "?").join(",")})`).bind(...part).all()).results) rules.set(x.key, x); } catch (e) { /* rules stay unknown */ }
  }
  const swept = new Map((await db.prepare("SELECT platform, group_id, last_swept FROM member_sweeps WHERE member_id=?").bind(m.id).all()).results.map((x) => [x.platform + "|" + x.group_id, x.last_swept]));
  for (const r of list) {
    const x = rules.get(r.key);
    let f = {}; try { f = x ? JSON.parse(x.fields || "{}") || {} : {}; } catch (e) { f = {}; }
    r.rules = x ? ruleSummary(f) : "";
    r.last = swept.get(r.p + "|" + r.id) || "";
  }
  return list.sort((a, b) => (b.home - a.home) || (b.watch - a.watch) || (b.members - a.members) || a.name.localeCompare(b.name));
}

function ruleSummary(f) {
  const v = (k) => s(f[k]).trim();
  const parts = [];
  if (v("level")) parts.push(v("level"));
  const pa = v("promo_allowed").toLowerCase();
  if (pa) parts.push(/^(no|none)\b/.test(pa) ? "no promo" : "promo: " + v("promo_allowed") + (v("promo_days") && !/^(none|unknown|n\/a)$/i.test(v("promo_days")) ? " (" + v("promo_days") + ")" : ""));
  if (v("links_allowed")) parts.push("links: " + v("links_allowed"));
  if (/ban|no ai|not allowed/i.test(v("ai_policy"))) parts.push("bans AI posts");
  return parts.join(" · ").slice(0, 220);
}

// Groups and communities have their own rules; accounts, channels, writers and hashtags don't.
const isCommunity = (r) => r.p === "skool" || r.p === "facebook" || (r.p === "linkedin" && /^groups\//.test(r.id));

function targetRow(r) {
  const name = r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.name)}</a>` : esc(r.name);
  const last = r.last ? esc(s(r.last).slice(0, 10)) : r.watch ? "not yet" : "";
  return `<tr data-p="${r.p}" data-id="${esc(r.id)}" data-w0="${r.watch ? 1 : 0}" data-s="${esc((r.name + " " + r.id).toLowerCase())}"><td>${r.home ? "" : `<input type="checkbox" aria-label="Watch ${esc(r.name)}"${r.watch ? " checked" : ""}>`}</td>
<td>${esc(LABEL[r.p])}</td><td>${name}${r.home ? '<span class="tag home">Yours</span>' : ""}${r.auto && r.watch ? '<span class="tag auto" title="Chime In picked this group because it matches your themes. Untick it and it won\'t be picked again.">Picked for you</span>' : ""}${r.name !== r.id && !/^\d+$/.test(r.id) ? ` <span class="m">${esc(r.id)}</span>` : ""}</td>
<td>${r.members ? Number(r.members).toLocaleString("en-US") : ""}</td><td class="r">${r.home ? '<span class="m">your own space</span>' : r.rules ? esc(r.rules) : isCommunity(r) ? '<span class="m">rules not read yet</span>' : '<span class="m">account or hashtag: no group rules</span>'}</td><td class="m">${last}</td></tr>`;
}

const LOGO = `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="5" fill="#C2410C"/><circle cx="14" cy="14" r="9.5" fill="none" stroke="#C2410C" stroke-width="1.6" stroke-opacity=".45"/><circle cx="14" cy="14" r="13" fill="none" stroke="#C2410C" stroke-width="1.2" stroke-opacity=".2"/></svg>`;

function shell(title, body, nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">${ICON_LINKS}
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
<style>
[hidden]{display:none!important}
*{box-sizing:border-box}body{margin:0;background:#FAF8F5;color:#1C1A17;font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;padding-bottom:90px}
header{display:none;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid #E9E3DA;background:#fff}.sbrand{padding:2px 14px 18px}
.brand{display:flex;gap:10px;align-items:center;font:700 20px 'Space Grotesk',Inter,sans-serif}.who{color:#6B645B;font-size:13px;overflow-wrap:anywhere}.who b{display:block;color:#1C1A17;font-weight:600}
.susage{margin:auto 0 14px;padding:12px 14px;border:1px solid #E9E3DA;border-radius:12px;background:#fff;font-size:13px}.susage+.sfoot{margin-top:0!important}.su-top{display:flex;justify-content:space-between;gap:8px;color:#6B645B}.su-top b{color:#1C1A17}.su-bar{height:6px;border-radius:99px;background:#F1ECE4;margin:8px 0 4px;overflow:hidden}.su-bar i{display:block;height:100%;background:#C2410C;border-radius:99px}.susage p{margin:4px 0 0;color:#8A8278;font-size:12px}.sfoot{margin-top:auto;padding:14px;border-top:1px solid #E9E3DA;display:flex;flex-direction:column;gap:10px}.logout{align-self:flex-start;background:#fff;border:1px solid #DDD5C9;border-radius:8px;padding:7px 14px;font:inherit;font-size:14px;font-weight:600;color:#45403A;cursor:pointer}.logout:hover{background:#FAF8F5}
.app{display:flex;min-height:100vh}.side{flex:0 0 210px;background:#fff;border-right:1px solid #E9E3DA;padding:22px 12px;display:flex;flex-direction:column;gap:4px;position:sticky;top:0;align-self:flex-start;height:100vh;box-sizing:border-box;overflow-y:auto}
.side a{display:block;padding:10px 14px;border-radius:10px;color:#45403A;text-decoration:none;font-weight:600}.side a:hover{background:#FAF8F5}.side a.on{background:#FDF0E7;color:#9A3412}
main{flex:1;max-width:1040px;margin:0 auto;padding:28px 32px}
.item{background:#fff;border:1px solid #E9E3DA;border-radius:16px;padding:18px 20px;margin:0 0 14px;box-shadow:0 1px 2px rgba(28,26,23,.04)}
.item .meta{font-size:14px;color:#333;margin:6px 0 0}
.ihead{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.ihead .num{width:28px;height:28px;border-radius:50%;background:#1C1A17;color:#fff;font:700 13px Inter,sans-serif;display:inline-flex;align-items:center;justify-content:center}
.ihead .plat{font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;background:#FDF0E7;color:#9A3412}
.ihead .where{font-weight:700;font-size:15px;color:#1C1A17}.item .kind{font-size:13px;color:#6B645B;margin:-6px 0 6px;text-transform:capitalize}.item .sum{font-size:15px;color:#333;margin:4px 0 6px}
.ihead .st{font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#9A3412;background:#FAF8F5;border:1px solid #F0EBE3;padding:2px 8px;border-radius:999px}
.ihead .open{margin-left:auto;font-size:14px;font-weight:600}
.lbl{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#6B645B;margin:10px 0 4px}
.item .more{background:none;border:0;padding:4px 0 0;color:#6B5E4E;font:inherit;font-size:14px;text-decoration:underline;cursor:pointer}.item .orig{background:#FAF8F5;border-left:3px solid #DDD5C9;border-radius:8px;padding:10px 14px;white-space:pre-wrap;font-size:15px;line-height:1.55;color:#1C1A17}
.ctx{font-size:14px;color:#333;margin:8px 0 0}.item details.full{border:0;padding:4px 0}.item details.full summary{font-size:13px;color:#B54A22;font-weight:600}
.item .draft{width:100%;min-height:84px;font-size:15px;line-height:1.55;border:1px solid #DDD5C9;border-radius:10px;padding:10px 12px}
.item .draft:focus{outline:2px solid #F4C9AE;border-color:#B54A22}
.ifoot{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:12px}.ifoot .acts{display:flex;gap:6px;flex-basis:100%}.wdlg{border:0;border-radius:14px;padding:20px;max-width:420px;width:calc(100% - 32px);box-shadow:0 20px 60px rgba(0,0,0,.25)}.wdlg::backdrop{background:rgba(28,26,23,.45)}.wdlg h3{margin:0 0 8px;font:700 18px Inter,sans-serif}.wdlg p{margin:0 0 16px;color:#4B463F;line-height:1.45}.wdlg .wrow{display:flex;gap:8px;flex-wrap:wrap}.wdlg .btn3{padding:10px 16px;font-size:14px}.ifoot .btn3{padding:8px 14px;font-size:13.5px}
.risk{display:inline-block;font-size:12.5px;font-weight:700;padding:3px 10px;border-radius:999px;white-space:nowrap}.riskbox{display:flex;flex-direction:column;gap:6px;max-width:65%;min-width:0}.riskbox .pills{display:flex;gap:6px;flex-wrap:wrap}.riskbox .why summary{cursor:pointer;font-size:12.5px;color:#6B645B;text-decoration:underline;list-style:none}.riskbox .why summary::-webkit-details-marker{display:none}.riskbox .why p{margin:6px 0 0;font-size:13px;line-height:1.5;color:#45403A;background:#FAF8F5;border:1px solid #EFE9E0;border-radius:10px;padding:8px 10px}.risk.low{background:#ECFDF3;color:#166534}.risk.medium{background:#FEF9C3;color:#854D0E}.risk.high{background:#FEE2E2;color:#991B1B}
.item.likescard{background:linear-gradient(180deg,#FFF5F7 0%,#FFFFFF 70%);border:1px solid #F9C6D2;border-left:6px solid #E11D48}
.item.likescard .likehead{font-size:18px;font-weight:600;color:#1C1A17;margin:10px 0 8px}.item.likescard .likehead::before{content:"♥";color:#E11D48;margin-right:8px}
.item.likescard details.likes{background:#fff;border:1px solid #F9C6D2;border-radius:12px;padding:10px 14px;margin:6px 0 4px}
.item.likescard details.likes summary{cursor:pointer;color:#9F1239;font-weight:600;font-size:14px}
.item.likescard .likelist{list-style:none;margin:10px 0 0;padding:0;max-height:360px;overflow:auto}
.item.likescard .likelist li{padding:6px 2px;border-top:1px solid #FDE4EA;font-size:14px;line-height:1.45}.item.likescard .likelist li:first-child{border-top:0}
.item.likescard .likelist li{display:grid!important;grid-template-columns:18px 1fr;column-gap:10px;align-items:start}.item.likescard .likelist li label{display:block!important;margin:0!important;font-weight:400;font-size:14px;line-height:1.45;color:#1C1A17;cursor:pointer;text-transform:none;letter-spacing:0}.item.likescard .likelist li label b{font-weight:600}.item.likescard .likelist input.lk{accent-color:#E11D48;width:16px!important;height:16px!important;margin:2px 0 0!important;padding:0;position:static!important;opacity:1!important}
.item.likescard [data-do=approve]{background:#E11D48;border-color:#E11D48;color:#fff}.item.likescard [data-do=approve]:disabled{opacity:.5}
.item.approved{border-color:#86efac;background:#FBFFFC}.item.locked textarea.draft{background:#F3F4F6;color:#374151}.copyrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}.selfhint{margin:6px 0 8px;padding:8px 12px;border-radius:10px;background:#EFF6FF;border:1px solid #BFDBFE;color:#1E3A8A;font-size:15px}.item.tosend{border-color:#FCD34D;background:#FFFBEB}.item.tosend .ihead .st{color:#92400E;background:#FEF3C7;border-color:#FDE68A}.item.posted{border-color:#16a34a;background:#F0FDF4}.item.approved .ihead .st{color:#166534;background:#ECFDF3;border-color:#BBF7D0}.item.skipped{opacity:.5}
.usage{margin:6px 0 14px;padding:16px 18px;border:1px solid #F0EBE3;border-radius:12px}.usage>b{display:block;margin-bottom:10px}.seg{display:inline-flex;border:1px solid #DDD5C9;border-radius:999px;overflow:hidden;margin:0 0 10px}.usage .m{margin:0}.seg label{margin:0;flex-direction:row}.seg input{position:absolute;opacity:0}.seg span{padding:8px 18px;cursor:pointer;font-weight:600}.seg input:checked+span{background:#B54A22;color:#fff}
.lcols{display:flex;gap:20px;align-items:flex-start}.lmain{flex:1;min-width:0}
.ifilter{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 14px}.ifilter button{font:inherit;font-size:14px;font-weight:700;padding:7px 14px;border-radius:999px;border:1px solid #E4DED4;background:#fff;color:#1C1A17;cursor:pointer}.ifilter button span{font-weight:600;color:#6B645B;margin-left:4px}.ifilter button.on{background:#1C1A17;color:#fff;border-color:#1C1A17}.ifilter button.on span{color:#d8d2c8}.ifilter button:disabled{opacity:.45;cursor:default}.lmain .item[hidden]{display:none}.ipsep{width:1px;background:#E4DED4;margin:4px 4px}.ifilter .ich{display:inline-flex;align-items:center;gap:6px;padding:6px 11px}.ifilter .ich img{border-radius:3px;display:block}.ifilter .ich.on{background:#FFF1E8;border-color:#C2410C;color:#1C1A17}.ifilter .ich.on span{color:#9A3412}
.item .ago{font-size:12px;font-weight:700;color:#6B645B;background:#F3EFE9;border-radius:999px;padding:2px 9px}.item.past{background:#FCFBF9}
.lead{position:relative}.rerun{position:absolute;top:0;right:0;display:flex;flex-direction:column;align-items:flex-end;gap:6px;max-width:320px;text-align:right}.rerun .m{color:#6B645B;font-size:13px}.runnotes{background:#fff;border:1px solid #E9E3DA;border-radius:14px;padding:16px 18px;margin:0 0 18px;font-size:14px;color:#45403A}.runnotes summary{cursor:pointer;font:700 15px Inter,sans-serif;color:#1C1A17;list-style:none}.runnotes summary::-webkit-details-marker{display:none}.runnotes summary::before{content:"▸";display:inline-block;margin-right:8px;color:#B54A22;transition:transform .15s}.runnotes[open] summary::before{transform:rotate(90deg)}
.chkhint{margin:4px 0 8px;padding:8px 12px;border-radius:10px;background:#FEF9C3;border:1px solid #FDE68A;color:#713F12;font-size:15px}.runwarn{position:relative;margin:14px 0 4px;padding:14px 44px 14px 16px;border-radius:12px;line-height:1.55}.runwarn div{margin-top:10px}.rw-red{background:#FDECEA;border:1px solid #F5C2BC;color:#7F1D1D}.rw-yellow{background:#FEF9C3;border:1px solid #FDE68A;color:#713F12}.rw-x{position:absolute;top:8px;right:10px;background:none;border:0;font-size:22px;line-height:1;cursor:pointer;color:inherit;opacity:.7}.rn-banner{margin:14px 0 4px;padding:14px 16px;border-radius:12px;background:#FDF0E7;border:1px solid #F5D3BF;color:#7C2D12;line-height:1.55}.rn-banner div{margin-top:10px}.rn-banner a.rerunb{display:inline-block;text-decoration:none}
.rn-rows{margin-top:12px;display:flex;flex-direction:column}.rn-row{display:grid;grid-template-columns:150px 1fr auto;gap:6px 14px;align-items:center;padding:12px 0;border-top:1px solid #F1ECE4}.rn-row:first-child{border-top:0}
.rn-ch{font-weight:700;color:#1C1A17;display:flex;align-items:center;gap:10px}.rn-logo{background:#fff!important;box-shadow:inset 0 0 0 1px #E9E3DA}.rn-logo img{display:block;border-radius:4px}.rn-tile{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:7px;color:#fff;font:800 12px Inter,sans-serif;letter-spacing:-.3px;flex:0 0 26px}.rn-inl{display:inline-flex;align-items:center;gap:6px;margin:2px 6px 2px 0;font-weight:700;vertical-align:middle}.rn-inl .rn-tile{width:20px;height:20px;flex-basis:20px;font-size:10px;border-radius:5px}.rn-dot{width:10px;height:10px;border-radius:50%;background:#bbb}.rn-dot.skool{background:#F59E0B}.rn-dot.facebook{background:#1877F2}.rn-dot.instagram{background:#E1306C}.rn-dot.linkedin{background:#0A66C2}.rn-dot.youtube{background:#FF0000}.rn-dot.substack{background:#FF6719}
.rn-stats{display:flex;gap:16px;color:#6B645B;font-size:13px}.rn-stats b{color:#1C1A17;font-size:15px;margin-right:3px}
.rn-badge{font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px;white-space:nowrap}.rn-badge.ok{background:#ECFDF3;color:#166534}.rn-badge.none{background:#F3EFE9;color:#6B645B}.rn-badge.warn{background:#FEF3C7;color:#92400E}
.rn-chips{grid-column:2 / 4;display:flex;flex-wrap:wrap;gap:6px;align-items:center}.rn-why{font-size:12px;color:#8A8378;margin-right:2px}.rn-chip{font-size:12px;background:#FAF8F5;border:1px solid #EFE9E0;border-radius:999px;padding:2px 9px;color:#45403A}
#ch-all-ext{border:0;width:260px;height:44px;background:transparent;vertical-align:middle;color-scheme:normal}
.claudecard .opt{font-size:12px;font-weight:700;color:#6B645B;background:#F3EFE9;border-radius:999px;padding:3px 9px;vertical-align:middle;margin-left:6px}.claudecard .okline,.okline{color:#166534;font-weight:700}
.rn-more{margin-top:14px;padding:14px 16px;border-radius:12px;background:#FAF8F5;border:1px dashed #E4DED4;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}.rn-more>div{flex:1 1 260px;line-height:1.5}.rn-more .m{flex-basis:100%;margin:0;color:#6B645B;font-size:13px}
.rn-tip{grid-column:2 / 4;margin:0;font-size:13px;color:#6B645B}
@media (max-width:820px){.rn-row{grid-template-columns:1fr auto}.rn-stats{grid-column:1 / 3}.rn-chips,.rn-tip{grid-column:1 / 3}}
.scan{position:relative;height:96px;margin:18px 0 6px;max-width:520px;overflow:hidden;border-radius:14px;background:#fff;border:1px solid #EFE9E0;-webkit-mask-image:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent);mask-image:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)}
.scan .track{position:absolute;top:22px;left:0;display:flex;gap:22px;width:max-content;animation:ci-slide 9s linear infinite}
.scan .pg{position:relative;width:40px;height:52px;border-radius:6px;background:#fff;border:1.5px solid #E4DED4;box-shadow:0 2px 6px rgba(28,26,23,.06);padding:9px 7px;box-sizing:border-box;display:flex;flex-direction:column;gap:5px;animation:ci-read 9s linear infinite}
.scan .pg::before{content:"";position:absolute;top:-4px;left:-4px;width:10px;height:10px;border-radius:50%;background:var(--c)}
.scan .pg i{display:block;height:3px;border-radius:2px;background:#E9E3DA}.scan .pg i:nth-child(2){width:80%}.scan .pg i:nth-child(3){width:55%}
.scan .sk{--c:#F59E0B}.scan .fb{--c:#1877F2}.scan .ig{--c:#E1306C}.scan .li{--c:#0A66C2}.scan .yt{--c:#FF0000}.scan .ss{--c:#FF6719}
.scan .pg:nth-child(1){animation-delay:0s}.scan .pg:nth-child(2){animation-delay:-1.5s}.scan .pg:nth-child(3){animation-delay:-3s}.scan .pg:nth-child(4){animation-delay:-4.5s}.scan .pg:nth-child(5){animation-delay:-6s}.scan .pg:nth-child(6){animation-delay:-7.5s}.scan .pg:nth-child(7){animation-delay:0s}.scan .pg:nth-child(8){animation-delay:-1.5s}.scan .pg:nth-child(9){animation-delay:-3s}.scan .pg:nth-child(10){animation-delay:-4.5s}.scan .pg:nth-child(11){animation-delay:-6s}.scan .pg:nth-child(12){animation-delay:-7.5s}
.scan .glass{position:absolute;left:calc(50% - 22px);top:14px;width:44px;height:60px;animation:ci-bob 1.6s ease-in-out infinite;filter:drop-shadow(0 3px 4px rgba(28,26,23,.18))}
.scan .lens{position:absolute;left:0;top:0;width:30px;height:30px;border-radius:50%;border:4px solid #B54A22;background:rgba(255,255,255,.35);box-sizing:border-box}
.scan .lens::after{content:"";position:absolute;left:5px;top:4px;width:8px;height:5px;border-radius:50%;background:rgba(255,255,255,.9);transform:rotate(-30deg)}
.scan .handle{position:absolute;left:25px;top:25px;width:6px;height:18px;border-radius:3px;background:#7C2D12;transform:rotate(-45deg);transform-origin:top center}
@keyframes ci-slide{from{transform:translateX(0)}to{transform:translateX(-372px)}}
@keyframes ci-bob{0%,100%{transform:translate(0,0) rotate(-6deg)}50%{transform:translate(4px,-6px) rotate(6deg)}}
@keyframes ci-read{0%,40%{transform:none;border-color:#E4DED4}46%,54%{transform:translateY(-6px) scale(1.08);border-color:#B54A22}60%,100%{transform:none;border-color:#BBF7D0}}
@media (prefers-reduced-motion:reduce){.scan .track,.scan .glass,.scan .pg{animation:none}}
.spinner{display:inline-block;width:.9em;height:.9em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:ci-spin .8s linear infinite;margin-right:8px;vertical-align:-.1em;opacity:.8}@keyframes ci-spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.spinner{animation-duration:2.4s}}
.btn3.rerunb{background:#B54A22;color:#fff;border:1px solid #B54A22;font-weight:700;padding:9px 16px;font-size:14px}.btn3.rerunb:hover{background:#9A3412;border-color:#9A3412;color:#fff}.rerun button:disabled{opacity:.5;cursor:default}
.dlg{border:0;border-radius:16px;padding:24px 26px;max-width:440px;box-shadow:0 20px 60px rgba(28,26,23,.25)}.dlg::backdrop{background:rgba(28,26,23,.45)}.dlg h2{margin:0 0 10px;font-size:22px}.dlg p{margin:0 0 10px;line-height:1.5}.dlg .m{color:#6B645B;font-size:14px}.dlg .dbtns{display:flex;justify-content:flex-end;gap:10px;margin-top:18px}
@media (max-width:820px){.rerun{position:static;align-items:flex-start;text-align:left;margin-bottom:12px}}
.chat{position:fixed;top:0;right:0;bottom:0;width:380px;background:#fff;border-left:1px solid #E9E3DA;padding:18px 18px 16px;display:flex;flex-direction:column;z-index:30}.chat .log{flex:1;min-height:120px;overflow:auto;font-size:14px;margin:6px 0}
.chat .cin textarea{width:100%;box-sizing:border-box;min-height:120px;resize:vertical;font:inherit;font-size:15px;line-height:1.5;padding:10px 12px;border:1px solid #DDD5C9;border-radius:10px}
.chat .cbtns{display:flex;justify-content:space-between;align-items:center;margin-top:8px}.chat .clr{background:none;border:0;color:#6B645B;font:inherit;font-size:13px;text-decoration:underline;cursor:pointer;padding:0}
@media (min-width:1001px){body:has(.page[data-page="list"]:not([hidden])){padding-right:380px}}
main:has(.page[data-page="list"]:not([hidden])){max-width:1320px}
.chead{display:flex;justify-content:space-between;align-items:center}.cclose,.chatfab{display:none}
@media (max-width:1000px){.lcols{display:block}
.chat{width:min(100%,420px);z-index:50;transform:translateX(100%);transition:transform .25s ease;box-shadow:-8px 0 24px rgba(28,26,23,.15)}
.chat.open{transform:none}.cclose{display:block;background:none;border:0;font-size:28px;line-height:1;cursor:pointer;color:#45403A;padding:4px 8px}
.chatfab{display:block;position:fixed;right:16px;bottom:20px;z-index:40;background:#B54A22;color:#fff;border:0;border-radius:999px;padding:13px 18px;font:600 15px Inter,sans-serif;box-shadow:0 6px 18px rgba(28,26,23,.25);cursor:pointer}
body:has(.page[data-page="list"][hidden]) .chatfab{display:none}}.chat .u{margin:8px 0;font-weight:600}.chat .a{margin:4px 0 12px;white-space:pre-wrap;color:#45403A}
.burger{display:none;background:none;border:0;padding:6px;margin-right:4px;cursor:pointer;flex-direction:column;gap:4px}.burger span{display:block;width:22px;height:2px;background:#1C1A17;border-radius:2px}
header{position:relative}
@media (max-width:820px){header.mbar{display:flex}.sbrand{display:none}.app{display:block;position:relative}.burger{display:flex}.sfoot{margin-top:8px}
.side{display:none;position:absolute;top:0;left:0;right:0;height:auto;z-index:30;border-right:0;border-bottom:1px solid #E9E3DA;box-shadow:0 8px 24px rgba(28,26,23,.12);padding:10px}
.side.open{display:flex}.side a{padding:14px 16px}}
section{background:#fff;border:1px solid #E9E3DA;border-radius:16px;padding:22px 24px;margin:0 0 18px}
section.lead{background:none;border:none;padding:8px 0 4px}
.eye{font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#C2410C}
h1{font:700 38px/1.1 'Space Grotesk',Inter,sans-serif;letter-spacing:-.02em;margin:8px 0}
h2{font:600 21px 'Space Grotesk',Inter,sans-serif;margin:0 0 6px}h4{margin:0 0 6px;font-size:15px}
.big{font-size:17px;color:#45403A;max-width:680px;margin:6px 0}.m{color:#6B645B;font-size:13.5px}.warn{color:#9A3412}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:10px 0}th,td{text-align:left;padding:9px 8px;border-bottom:1px solid #F0EBE3;font-size:14px;vertical-align:middle}th{font-size:12px;color:#6B645B;font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12.5px;font-weight:600}.pill.ok{background:#ECFDF3;color:#166534}.pill.off{background:#F3F0EB;color:#6B645B}.pill.warn{background:#FDF0E7;color:#9A3412}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:12px 0}
label{display:flex;flex-direction:column;gap:5px;font-size:13.5px;font-weight:600;color:#45403A;margin:8px 0}
label.sw,label.chip{flex-direction:row;align-items:center;gap:8px;font-weight:500}
input[type=text],input[type=search],input[type=time],input[type=number],select,textarea{font:inherit;font-weight:400;padding:9px 11px;border:1px solid #DDD5C9;border-radius:10px;background:#fff;color:#1C1A17;width:100%}
input.num{width:72px}textarea{resize:vertical}input[type=checkbox]{width:17px;height:17px;accent-color:#C2410C}
.days{display:flex;flex-wrap:wrap;gap:8px}.chip{border:1px solid #DDD5C9;border-radius:999px;padding:4px 12px;margin:0}
.lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-top:10px}
.plist{border:1px solid #F0EBE3;border-radius:12px;padding:12px 14px}.plist ul{list-style:none;margin:0 0 8px;padding:0;max-height:260px;overflow:auto}
.plist li{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid #F6F2EC;font-size:14px}
.x{border:none;background:none;color:#9A3412;font-size:18px;cursor:pointer;padding:0 6px}.add{display:flex;flex-wrap:wrap;gap:6px}.add select{flex:1 1 100%}.add input{flex:1}
.tbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:12px 0}.tbar select,.tbar input[type=search]{width:auto;min-width:180px}.tbar label{margin:0}
.tt{max-height:560px;overflow:auto;border:1px solid #F0EBE3;border-radius:12px}.tt table{margin:0}.tt thead th{position:sticky;top:0;background:#fff;z-index:1}
.tt td{font-size:13.5px}.tt td.r{color:#45403A;max-width:300px}.tag{display:inline-block;font-size:11.5px;font-weight:600;padding:1px 8px;border-radius:999px;background:#F3F0EB;color:#6B645B;margin-left:6px}.tag.home{background:#FDF0E7;color:#9A3412}.cloudsk{margin-top:16px;padding:14px 16px;border-radius:12px;background:#F4F8F4}.btn3.rw{padding:4px 10px;font-size:13px;margin-left:6px}.risk:hover{filter:brightness(.95);text-decoration:underline}.ad-n{font-weight:600}.ad-e{color:#6B645B;font-size:13px;word-break:break-all}.ad-b{display:flex;flex-direction:column;gap:6px;align-items:stretch}.tag.auto{background:#ECF6EE;color:#166534}
.tadd{margin-top:10px;max-width:640px}.tadd select{flex:0 0 140px}
.btn3{background:#fff;border:1px solid #DDD5C9;border-radius:8px;padding:5px 10px;font:600 12.5px Inter,sans-serif;cursor:pointer;margin-right:4px}.btn3.rm{color:#9A3412}.btn3.addc{background:#B54A22;color:#fff;border-color:#B54A22}.btn3:disabled{opacity:.5}.clsteps{display:flex;flex-direction:column;gap:14px;padding-left:22px;max-width:640px;line-height:1.55}.clsteps .btn3{margin-top:8px;display:inline-block;padding:9px 16px;font-size:14px}.btn3.addc:disabled{background:#D6D0C7;border-color:#D6D0C7;color:#fff;opacity:1;cursor:default}
.chbeta{display:inline-block;margin-left:8px;padding:2px 9px;border-radius:999px;background:#FFEDD5;color:#9A3412;border:1px solid #FDBA74;font:800 11px/1.3 Inter,sans-serif;letter-spacing:.4px;text-transform:uppercase;vertical-align:middle}.acts{white-space:nowrap}.swc{width:76px}.swc iframe{width:72px;height:44px;border:0;display:block;background:transparent}.addnote{white-space:normal;max-width:240px;margin-top:6px;color:#9A3412}.chn{white-space:nowrap}.chn img{vertical-align:middle;margin-right:10px;border-radius:5px}.mk{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;margin-right:10px;border-radius:5px;background:#F3F0EB;color:#6B645B;font-size:10px;font-weight:700;vertical-align:middle}
.state{font-weight:600}.state.checking{color:#6B645B;display:flex;align-items:center;gap:8px}
.spin{width:14px;height:14px;border:2px solid #E9E3DA;border-top-color:#C2410C;border-radius:50%;display:inline-block;animation:ci-spin .8s linear infinite;flex:none}
@keyframes ci-spin{to{transform:rotate(360deg)}}.state.ok{color:#166534}.state.off{color:#6B645B}.state.warn{color:#9A3412}
.btn{background:#B54A22;color:#fff;border:none;border-radius:12px;padding:12px 22px;font:600 15px Inter,sans-serif;cursor:pointer}.btn:disabled{opacity:.45;cursor:default}
.btn2{background:#fff;border:1px solid #DDD5C9;border-radius:10px;padding:8px 14px;font:600 14px Inter,sans-serif;cursor:pointer}
.extupd{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;justify-content:space-between;background:#FFF1E8;border:1px solid #F4B48C;border-radius:12px;padding:12px 16px;margin:0 0 16px}.extupd>div:first-child{flex:1 1 280px}.extupd-r{flex:1 1 320px}.extupd[hidden]{display:none}.extupd-r{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.ciupd-msg{font-size:14px;color:#1C1A17;max-width:560px}.ciupd-msg code{background:#fff;border:1px solid #E4DED4;border-radius:6px;padding:1px 6px}
.btn2.busy,.btn2:disabled{opacity:.55;cursor:default}.btn2.chall{background:#B54A22;border-color:#B54A22;color:#fff}.btn2.chall:hover{background:#9A3412;border-color:#9A3412}.btn2.chall:disabled,.btn2.chall.busy{background:#E9E3DA;border-color:#E9E3DA;color:#6B645B;opacity:1}#ch-msg{font-weight:600;color:#1C1A17;margin-left:10px}
details{border-top:1px solid #F0EBE3;padding:10px 0}summary{cursor:pointer}pre{white-space:pre-wrap;word-break:break-word;background:#FAF8F5;border-radius:10px;padding:14px;font:13px/1.5 ui-monospace,Menlo,monospace;max-height:480px;overflow:auto}
.bar[hidden]{display:none}.rwing{display:flex;align-items:center;justify-content:center;gap:10px;background:#F1EEE9;border:1px solid #E4DED4;border-radius:10px;color:#6B645B;font-weight:600;font-size:14px}.fixai{margin-left:6px}.fixai[hidden]{display:none}.snp{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.snp button{border:1px solid #E4DED4;background:#FFF7F0;border-radius:999px;padding:5px 12px;font:600 13px Inter,sans-serif;cursor:pointer}.snp button.used{background:#B54A22;color:#fff;border-color:#B54A22}.snl{list-style:none;padding:0;margin:8px 0;display:grid;gap:8px}.snl li{border:1px solid #E9E3DA;border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:flex-start}.snl .t{flex:1;min-width:0}.snl .t b{display:block}.snl .t span{display:block;color:#6B645B;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#snip-form label{display:block;margin:8px 0}#snip-form input,#snip-form textarea{width:100%}.pfm{list-style:none;padding:0;margin:8px 0;display:grid;gap:8px}.pfm li{font-size:14px}.chtab{table-layout:fixed;width:100%;min-width:760px}.chtab col.c-ch{width:190px}.chtab col.c-on{width:72px}.chtab col.c-act{width:250px}.chtab col.c-dm{width:56px}#ch-body tr{height:92px}#ch-body td.acct>div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.45}#ch-body .state{font-size:15px}#ch-body .meta{min-height:1.45em}#ch-body .who{font-size:12.5px}#ch-body .warnt{color:#9A3412}#ch-body td.acts{white-space:nowrap}#ch-body td.acts .btn3{margin:0 6px 0 0}#ch-body td.chn{white-space:nowrap}.cloudmore summary{cursor:pointer;margin-top:4px}.cloudmore p{margin-top:6px}.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #E9E3DA;display:flex;justify-content:flex-end;align-items:center;gap:16px;padding:12px 32px}
a{color:#B54A22}
@media (max-width:640px){header,main,.bar{padding-left:16px;padding-right:16px}h1{font-size:30px}}
.rwbg{position:fixed;inset:0;background:rgba(30,20,10,.35);display:flex;align-items:center;justify-content:center;z-index:50;padding:16px}.rwbox{background:#fffdf9;border-radius:14px;max-width:520px;width:100%;padding:20px 22px;box-shadow:0 10px 40px rgba(0,0,0,.2)}.rwbox h3{margin:0 0 6px}.rwbox textarea{width:100%;box-sizing:border-box;margin:10px 0;font:inherit;padding:10px;border-radius:10px;border:1px solid #ddd}.rwact{text-align:right}${MYGROUPS_CSS}</style></head><body>${body}<script nonce="${nonce}">${MYGROUPS_JS}${REVIEW_JS}${CI_CLIENT}var CI_MIN='${MIN_EXT}';
(function(){
var root=document.getElementById('acct'),save=document.getElementById('save'),msg=document.getElementById('msg'),dirty=false;
// Usage switch: show what the chosen level means.
(function(){var say=${JSON.stringify(Object.fromEntries(Object.entries(USAGE).map(([k, u]) => [k, u.say])))};[].slice.call(document.querySelectorAll('input[name=usage]')).forEach(function(r){r.addEventListener('change',function(){var p=document.getElementById('usage-say');if(p&&r.checked)p.textContent=say[r.value];});});})();
// Mobile: Ask Chime In opens as a panel from the right.
(function(){var f=document.getElementById('chatfab'),c=document.getElementById('chat'),x=document.getElementById('chat-close');if(!f||!c)return;
f.addEventListener('click',function(){c.classList.add('open');var q=document.getElementById('chat-q');if(q)setTimeout(function(){q.focus()},250);});
if(x)x.addEventListener('click',function(){c.classList.remove('open');});})();
// Mobile: the menu opens from the burger button and closes when a page is picked.
(function(){var b=document.getElementById('burger'),side=document.getElementById('side');if(!b||!side)return;
b.addEventListener('click',function(){var o=side.classList.toggle('open');b.setAttribute('aria-expanded',o?'true':'false');});
[].slice.call(side.querySelectorAll('a')).forEach(function(a){a.addEventListener('click',function(){side.classList.remove('open');b.setAttribute('aria-expanded','false');});});})();
// Clear and re-run: a modal asks first, then it clears the list and opens a new Claude chat that runs the sweep.
(function(){var b=document.getElementById('rerun'),msg=document.getElementById('rerun-msg'),dlg=document.getElementById('rerun-dlg'),root=document.getElementById('acct');if(!b||!dlg)return;
b.addEventListener('click',function(){msg.textContent='';if(dlg.showModal)dlg.showModal();else dlg.setAttribute('open','');});
document.getElementById('rerun-no').addEventListener('click',function(){dlg.close();});
document.getElementById('rerun-yes').addEventListener('click',function(){var y=this;y.disabled=true;busy(y,'Clearing…');
fetch('/account/rerun',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':root.dataset.csrf},body:JSON.stringify({confirm:true})}).then(function(r){return r.json()}).then(function(d){dlg.close();y.disabled=false;y.textContent='Yes, clear and re-run';
msg.textContent=d.message||d.error||'';if(d.cleared){b.disabled=true;[].slice.call(document.querySelectorAll('.lmain .item')).forEach(function(c){c.remove()});try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}watchRun();}}).catch(function(){dlg.close();y.disabled=false;y.textContent='Yes, clear and re-run';msg.textContent='Something went wrong. Try again.';});});})();
// Today's run warning (22 Dec): × hides it for the day; Initiate now starts today's run; the poll keeps it current.
var CI_HT={stalled:'<b>Today\u2019s run is waiting for your computer.</b> Your Chime In extension hasn\u2019t checked in for a while (computer asleep, or Chrome closed?). Wake your computer and open Chrome: the run carries on by itself.',delayed:'<b>Delayed, active now.</b> Today\u2019s run started late and is reading your channels now. Cards appear here as they\u2019re ready.'};
function ciHKey(s){return 'ciRunWarn:'+new Date().toDateString()+':'+s;}
function ciHealth(h){var w=document.getElementById('runwarn');if(!w||!h)return;var s=h.state||'ok';if(s===w.dataset.state)return;w.dataset.state=s;var off=false;try{off=!!localStorage.getItem(ciHKey(s));}catch(e){}w.hidden=(s==='ok'||off);w.className='runwarn '+(s==='delayed'?'rw-yellow':'rw-red');var t=document.getElementById('runwarn-t');if(t&&CI_HT[s])t.innerHTML=CI_HT[s];var g=document.getElementById('runwarn-go');if(g&&s!=='missed')g.parentNode.remove();}
(function(){var w=document.getElementById('runwarn');if(!w)return;try{if(localStorage.getItem(ciHKey(w.dataset.state)))w.hidden=true;}catch(e){}
document.getElementById('runwarn-x').addEventListener('click',function(){w.hidden=true;try{localStorage.setItem(ciHKey(w.dataset.state),'1');}catch(e){}});
var g=document.getElementById('runwarn-go');if(g)g.addEventListener('click',function(){g.disabled=true;busy(g,'Starting…');fetch('/account/rerun',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':document.getElementById('acct').dataset.csrf},body:JSON.stringify({start:true})}).then(function(r){return r.json()}).then(function(d){if(d.started){ciHealth({state:'delayed'});try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}watchRun();}else{g.disabled=false;g.textContent='Initiate now';var t=document.getElementById('runwarn-t');if(t)t.appendChild(document.createTextNode(' '+(d.message||d.error||'')));}}).catch(function(){g.disabled=false;g.textContent='Initiate now';});});
if(w.dataset.state==='stalled'||w.dataset.state==='delayed'){try{watchRun();}catch(e){}}})();
// Empty list: "Start today's run now".
(function(){var b=document.getElementById('start-now'),msg=document.getElementById('start-msg');if(!b)return;
b.addEventListener('click',function(){b.disabled=true;busy(b,'Starting…');fetch('/account/rerun',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':document.getElementById('acct').dataset.csrf},body:JSON.stringify({start:true})}).then(function(r){return r.json()}).then(function(d){msg.textContent=d.message||d.error||'';if(d.started){b.hidden=true;try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}watchRun();}else{b.disabled=false;b.textContent='Start today\u2019s run now';}}).catch(function(){b.disabled=false;b.textContent='Start today\u2019s run now';msg.textContent='Something went wrong. Try again.';});});})();
// While an app run is going, check every 20 seconds and reload when new cards are ready.
function watchRun(){var last=null,k=0;(function tick(){fetch('/account/run',{headers:{'x-ci-csrf':document.getElementById('acct').dataset.csrf}}).then(function(r){return r.json()}).then(function(d){try{ciHealth(d.health);}catch(e){}var m=document.getElementById('start-msg')||document.getElementById('run-live')||document.getElementById('expand-msg')||document.getElementById('rerun-msg');var sc=document.getElementById('scan');if(sc)sc.hidden=d.status!=='running';if(d.status==='running'&&m){m.hidden=false;var e=d.eta||0,el=e<60?'under a minute':e<90?'about a minute':'about '+Math.round(e/60)+' minutes';busy(m,d.doing||'Reading your channels…');m.appendChild(document.createElement('br'));m.appendChild(document.createTextNode('('+d.done+' of '+d.total+' places read, '+d.items+' new card'+(d.items===1?'':'s')+' so far. '+el+' left)'));var cn=document.getElementById('close-note');if(!cn){cn=document.createElement('p');cn.id='close-note';cn.className='m';cn.appendChild(document.createTextNode('1. You can close this tab and come back later: we’ll email you when your list is ready.'));cn.appendChild(document.createElement('br'));cn.appendChild(document.createTextNode('2. Keep Chrome open so the extension can keep reading.'));m.parentNode.insertBefore(cn,m.nextSibling);}}
if((last!==null&&d.items>last)||d.status==='done'){if(!busyEditing()){try{sessionStorage.setItem('ci-y',String(window.scrollY));}catch(x){}location.reload();return;}}else last=d.items;if(++k<360)setTimeout(tick,5000);}).catch(function(){if(++k<360)setTimeout(tick,5000);});})();}
// New cards show up as they're found (the page refreshes itself), but never while they're typing in a draft or a post is counting down.
function busyEditing(){var a=document.activeElement;if(a&&(a.tagName==='TEXTAREA'||a.tagName==='INPUT'))return true;return [].some.call(document.querySelectorAll('.item [data-f=msg]'),function(o){return /Posting|Editing|Saving/.test(o.textContent);});}
try{var y=sessionStorage.getItem('ci-y');if(y!==null){sessionStorage.removeItem('ci-y');window.scrollTo(0,+y);}}catch(x){}
if(document.getElementById('acct')&&document.getElementById('acct').dataset.run==='running')watchRun();
// "Expand the list for today?"
(function(){var b=document.getElementById('expand'),msg=document.getElementById('expand-msg');if(!b)return;
b.addEventListener('click',function(){b.disabled=true;busy(b,'Starting…');fetch('/account/rerun',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':document.getElementById('acct').dataset.csrf},body:JSON.stringify({expand:true})}).then(function(r){return r.json()}).then(function(d){say(msg,d.message||d.error||'');if(d.started){b.hidden=true;try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}var sc=document.getElementById('scan');if(sc){sc.hidden=false;b.parentNode.insertBefore(sc,msg);}watchRun();}else{b.disabled=false;b.textContent='Expand the list for today?';}}).catch(function(){b.disabled=false;b.textContent='Expand the list for today?';msg.textContent='Something went wrong. Try again.';});});})();
(function(){var d=document.getElementById('fb-dlg'),b=document.getElementById('fb-ok');if(d&&b)b.addEventListener('click',function(){d.close();});})();
// "Go to Channels" inside the run notes.
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('[data-go-page]');if(!a)return;e.preventDefault();var l=document.querySelector('#side a[data-go="'+a.getAttribute('data-go-page')+'"]');if(l)l.click();});
// Log out (bottom of the left menu).
(function(){var b=document.getElementById('logout');if(!b)return;b.addEventListener('click',function(){b.disabled=true;busy(b,'Logging out…');fetch('/account/logout',{method:'POST'}).then(function(){location.href='/setup';},function(){location.href='/setup';});});})();
// Admin tab (owners): list members, give and remove access.
(function(){var tp=document.getElementById('t-picking');if(!tp)return;var a=document.getElementById('acct');var k='ciPicked';try{if(sessionStorage.getItem(k)){tp.textContent='Your groups will be finished on your next run.';return;}sessionStorage.setItem(k,'1');}catch(e){}fetch('/account/targets/pick',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':a.dataset.csrf},body:'{}'}).then(function(r){return r.json()}).then(function(d){if(d&&d.ok){location.hash='targets';location.reload();}else{tp.textContent='Couldn\u2019t choose your groups just now'+(d&&d.message?' ('+d.message+')':'')+'. They\u2019ll be chosen on your next run.';}}).catch(function(){tp.textContent='Your groups will be chosen on your next run.';});})();
(function(){var b=document.getElementById('ad-test');if(!b)return;b.addEventListener('click',function(){var mm=document.getElementById('ad-test-msg');b.disabled=true;mm.textContent='Starting…';fetch('/account/rerun',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':document.getElementById('acct').dataset.csrf},body:JSON.stringify({test:true})}).then(function(r){return r.json()}).then(function(d){mm.textContent=d.message||d.error||'';b.disabled=false;}).catch(function(){mm.textContent='Could not start.';b.disabled=false;});});})();
(function(){var body=document.getElementById('ad-body');if(!body)return;var msg=document.getElementById('ad-msg'),H2=function(){return {'content-type':'application/json','x-ci-csrf':document.getElementById('acct').dataset.csrf};};
function td(x){var c=document.createElement('td');c.textContent=x==null?'':String(x);return c;}
function load(){fetch('/account/admin/members').then(function(r){return r.json()}).then(function(d){body.textContent='';(d.members||[]).forEach(function(mm){var tr=document.createElement('tr');var u=document.createElement('td');if(mm.name){var nm=document.createElement('div');nm.className='ad-n';nm.textContent=mm.name;u.appendChild(nm);}var em=document.createElement('div');em.className='ad-e';em.textContent=mm.email;u.appendChild(em);tr.appendChild(u);[(mm.active?'':'off · ')+mm.access,mm.setup,mm.extension?String(mm.extension).slice(0,10):'-',(mm.credits||0).toLocaleString('en-US')+' ($'+(mm.ai_usd||0).toFixed(2)+')',mm.created].forEach(function(x){tr.appendChild(td(x));});var c=document.createElement('td');var cw=document.createElement('div');cw.className='ad-b';c.appendChild(cw);c=cw;if(mm.active){var w=document.createElement('button');w.type='button';w.className='btn3';w.textContent='Send welcome email';w.onclick=function(){if(!confirm('Send the welcome email to '+mm.email+'?'))return;act('welcome',mm.email);};c.appendChild(w);}if(mm.active&&mm.access!=='owner'){var b=document.createElement('button');b.type='button';b.className='btn3 rm';b.textContent='Remove access';b.onclick=function(){if(!confirm('Remove Chime In access for '+mm.email+'?'))return;act('revoke',mm.email);};c.appendChild(b);}else if(!mm.active){var g=document.createElement('button');g.type='button';g.className='btn3';g.textContent='Give access again';g.onclick=function(){act('grant',mm.email);};c.appendChild(g);}tr.appendChild(c.parentNode);body.appendChild(tr);});}).catch(function(){body.innerHTML='<tr><td colspan="7" class="m">Couldn\u2019t load the members.</td></tr>';});}
function act(what,email,name){busy(msg,what==='grant'?'Giving access…':what==='welcome'?'Sending…':'Removing access…');fetch('/account/admin/'+what,{method:'POST',headers:H2(),body:JSON.stringify({email:email,name:name||''})}).then(function(r){return r.json()}).then(function(d){say(msg,d.message||d.error||'');load();}).catch(function(){say(msg,'Something went wrong. Try again.');});}
document.getElementById('ad-grant').addEventListener('click',function(){var e=document.getElementById('ad-email'),n=document.getElementById('ad-name');if(!e.value.trim())return;act('grant',e.value.trim(),n.value.trim());e.value='';n.value='';});
load();})();
// Claude tab: after "Add Chime In to Claude", watch until Claude has connected.
(function(){var a=document.getElementById('cl-add'),w=document.getElementById('cl-wait'),on=document.getElementById('cl-on');if(!a)return;var n=0;
function poll(){fetch('/account/claude').then(function(r){return r.json()}).then(function(d){if(d.connected){w.hidden=true;on.hidden=false;return;}if(++n<200)setTimeout(poll,3000);}).catch(function(){if(++n<200)setTimeout(poll,5000);});}
a.addEventListener('click',function(){if(on.hidden){w.hidden=false;n=0;setTimeout(poll,4000);}});})();
// Left menu: pages remembered in the address (#list, #channels, #settings, #targets, #claude).
(function(){var pages=[].slice.call(document.querySelectorAll('.page')),links=[].slice.call(document.querySelectorAll('#side a')),bar=document.querySelector('.bar');
function go(id){if(!pages.some(function(p){return p.dataset.page===id}))id='list';pages.forEach(function(p){p.hidden=p.dataset.page!==id});links.forEach(function(a){a.classList.toggle('on',a.dataset.go===id)});if(bar)bar.hidden=id==='list'||!dirty;}
links.forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();history.replaceState(null,'','#'+a.dataset.go);if(window.__ciStale&&!dirtyNow()){window.__ciStale=false;location.reload();return;}go(a.dataset.go);window.scrollTo(0,0);});});
function dirtyNow(){var m=document.getElementById('msg');return !!(m&&/Unsaved/.test(m.textContent));}
go((location.hash||'#list').slice(1));})();
// Today's List filter: All | Home | Outreach | Promotions.
// Two filters that combine: the kind (All, Home, Outreach…) and, by its icon, one channel (click it again for all).
var fKind='all',fPlat='';
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('.ifilter button');if(!b||b.disabled)return;
if(b.dataset.p!==undefined){fPlat=fPlat===b.dataset.p?'':b.dataset.p;[].slice.call(document.querySelectorAll('.ifilter .ich')).forEach(function(x){var on=x.dataset.p===fPlat;x.classList.toggle('on',on);x.setAttribute('aria-pressed',on?'true':'false')});}
else{fKind=b.dataset.f;[].slice.call(document.querySelectorAll('.ifilter button[data-f]')).forEach(function(x){x.classList.toggle('on',x===b);x.setAttribute('aria-pressed',x===b?'true':'false')});}
[].slice.call(document.querySelectorAll('.lmain .item')).forEach(function(c){c.hidden=(fKind!=='all'&&c.dataset.b!==fKind)||(fPlat&&c.dataset.p!==fPlat)});});
// A spinning loader in front of any "…in progress" text.
function busy(el,txt){if(!el)return;el.textContent='';var sp=document.createElement('span');sp.className='spinner';sp.setAttribute('aria-hidden','true');el.appendChild(sp);el.appendChild(document.createTextNode(txt));}
document.addEventListener('change',function(e){var x=e.target;if(!x||!x.classList||!x.classList.contains('lk'))return;var c=x.closest('.item');if(!c)return;var all=c.querySelectorAll('input.lk'),on=[].filter.call(all,function(y){return y.checked}).length,b=c.querySelector('[data-do=approve]');if(b){b.textContent=on===all.length?'Like all '+on:'Like '+on;b.disabled=on===0;}});
function say(el,txt){if(!el)return;if(/…$/.test(txt||''))busy(el,txt);else el.textContent=txt||'';}
// "Show the full text" opens the quote in place (and "Show less" closes it).
document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('.item .more');if(!b)return;var o=b.previousElementSibling,f=o.querySelector('.o-full'),sh=o.querySelector('.o-short'),open=f.hidden;f.hidden=!open;sh.hidden=open;b.textContent=open?'Show less':'Show the full text';});
// Today's List: approve / save edit / skip, with the AI-detector warning on an unedited approve.
(function(){function H(){return {'content-type':'application/json','x-ci-csrf':root.dataset.csrf};}
[].slice.call(document.querySelectorAll('.item')).forEach(function(card){var ta=card.querySelector('textarea.draft'),first=ta?ta.value:'',orig=first,out=card.querySelector('[data-f=msg]'),tm=null;
// Approve greys out from the click until it's posted (or cancelled, or the draft needs a look).
function lock(on){var a=card.querySelector('[data-do=approve]');if(a)a.disabled=!!on;}
function warnDlg(d,posts){var g=document.createElement('dialog');g.className='wdlg';var h=document.createElement('h3');h.textContent='This reply may read as AI-written';var p=document.createElement('p');p.textContent='The AI detector scores it '+d.score+'/10'+(d.why?' ('+d.why+')':'')+'. People can tell, and it can cost you trust. Fix it first, or '+(posts?'post':'save')+' it as it is?';var r=document.createElement('div');r.className='wrow';var f=document.createElement('button');f.type='button';f.className='btn3 addc';f.textContent='Fix this first';f.onclick=function(){g.close();g.remove();fix(true);};var a=document.createElement('button');a.type='button';a.className='btn3';a.textContent=posts?'Post anyway':'Save anyway';a.onclick=function(){g.close();g.remove();approveSoon(true);};var c=document.createElement('button');c.type='button';c.className='btn3 rm';c.textContent='Cancel';c.onclick=function(){g.close();g.remove();};r.appendChild(f);r.appendChild(a);r.appendChild(c);g.appendChild(h);g.appendChild(p);g.appendChild(r);document.body.appendChild(g);try{g.showModal()}catch(e){g.setAttribute('open','')}}
var sayTxt='',saySn=[],keepFix=false,greenFix=false,prevDraft=null,ov=null;function fix(k){keepFix=k===true;greenFix=k==='green';lock(true);send('fix');}
// While it rewrites (S760): the box gives way to a grey "Rewriting…" area of the same size, so nobody types into it.
function rwOn(txt){if(!ta||ov)return;prevDraft=ta.value;ov=document.createElement('div');ov.className='rwing';ov.style.height=Math.max(ta.offsetHeight,90)+'px';ov.innerHTML='<span class="spin" aria-hidden="true"></span>';ov.appendChild(document.createTextNode(txt));ta.style.display='none';ta.parentNode.insertBefore(ov,ta);[].forEach.call(card.querySelectorAll('[data-fix],[data-rw]'),function(b){b.disabled=true;});}
function rwOff(){if(ov){ov.remove();ov=null;}if(ta)ta.style.display='';[].forEach.call(card.querySelectorAll('[data-fix],[data-rw]'),function(b){b.disabled=false;});}
function ask(){var bg=document.createElement('div');bg.className='rwbg';bg.innerHTML='<div class="rwbox" role="dialog" aria-modal="true"><h3>What would you like this to say?</h3><p class="mut">Say it however it comes out: rough notes or dictated. Chime In turns it into the reply, in your voice, with a low AI score. Leave it empty to just rewrite the draft.</p><textarea rows="6" placeholder="e.g. thank her, say the lead magnet builder is in the classroom, ask what she sells"></textarea><div class="snp" data-snp></div><div class="rwact"><button type="button" class="btn3" data-x>Cancel</button> <button type="button" class="btn" data-go>Rewrite it</button></div></div>';document.body.appendChild(bg);var t=bg.querySelector('textarea');t.focus();
  // Saved snippets (Settings → Snippets) as pills: a click adds the snippet to the box; their words say how to use it.
  var sp=bg.querySelector('[data-snp]'),SN=window.CI_SNIPS||[];if(!SN.length){sp.innerHTML='<span class="mut">Tip: save snippets (an offer, a product, a story) in Settings to add them here in one click.</span>';}
  SN.forEach(function(x){var b=document.createElement('button');b.type='button';b.textContent='+ '+x.title;b.title=x.text.slice(0,200);b.onclick=function(){var add='['+x.title+']\\n'+x.text+'\\n[end of '+x.title+']\\n\\n',at=t.selectionStart||0;if(t.value.indexOf('['+x.title+']')>=0){t.focus();return;}t.value=t.value.slice(0,at)+add+t.value.slice(at);t.focus();t.selectionStart=t.selectionEnd=at+add.length;b.classList.add('used');};sp.appendChild(b);});function close(){bg.remove();}bg.querySelector('[data-x]').onclick=close;bg.addEventListener('click',function(e){if(e.target===bg)close();});bg.addEventListener('keydown',function(e){if(e.key==='Escape')close();if(e.key==='Enter'&&(e.metaKey||e.ctrlKey))bg.querySelector('[data-go]').click();});bg.querySelector('[data-go]').onclick=function(){sayTxt=t.value;saySn=(window.CI_SNIPS||[]).filter(function(x){return t.value.indexOf('['+x.title+']')>=0;}).map(function(x){return x.title;});close();fix();};}
[].forEach.call(card.querySelectorAll('[data-rw]'),function(x){x.addEventListener('click',function(e){e.preventDefault();ask();});});
[].forEach.call(card.querySelectorAll('[data-fix]'),function(x){x.title='Rewrite the wording so it reads less like AI, keeping what it says';x.addEventListener('click',function(e){e.preventDefault();fix(true);});});
function send(what,force){busy(out,what==='approve'?(card.dataset.post==='1'?'Posting…':card.querySelector('.selfhint')?'Copying…':'Saving…'):what==='skip'?'Skipping…':what==='unskip'?'Putting it back…':what==='fix'?(keepFix?'Fixing the AI risk, same meaning…':'Rewriting it in your voice…'):'Saving…');var body={n:+card.dataset.n,key:card.dataset.k,do:what,edited:!!(ta&&ta.value!==first),force:!!force};if(ta)body.draft=ta.value;if(what==='fix'&&sayTxt){body.say=sayTxt;if(saySn.length)body.snips=saySn;sayTxt='';saySn=[];}if(what==='fix'&&keepFix){body.keep=true;keepFix=false;}if(what==='fix'&&greenFix){body.green=true;greenFix=false;}if(what==='fix')rwOn(body.green?'Making it green\u2026':body.keep?'Fixing the AI risk, same meaning\u2026':'Rewriting\u2026');var lks=card.querySelectorAll('input.lk');if(lks.length){body.pick=[].filter.call(lks,function(x){return x.checked}).map(function(x){return x.value});}
fetch('/account/item',{method:'POST',headers:H(),body:JSON.stringify(body)}).then(function(r){return r.json()}).then(function(d){rwOff();
if(d.warn){lock(false);out.innerHTML='';warnDlg(d,card.dataset.post==='1');return;var t=document.createElement('span');t.textContent='This draft may read as AI-written ('+d.score+'/10). ';var fx=document.createElement('button');fx.type='button';fx.className='btn3 addc';fx.textContent='Fix this';fx.onclick=function(){fix()};var b=document.createElement('button');b.type='button';b.className='btn3';b.textContent='Post anyway';b.onclick=function(){approveSoon(true)};out.appendChild(t);out.appendChild(fx);out.appendChild(document.createTextNode(' '));out.appendChild(b);return;}
if(d.fixed){lock(false);if(ta){ta.value=d.draft;first=orig=d.draft;}if(d.score!=null){var isRed=d.score>=6;[].forEach.call(card.querySelectorAll('.risk[data-ai]'),function(p){if(isRed)p.textContent='AI risk: high \u00b7 '+d.score+'/10';p.hidden=!isRed;});[].forEach.call(card.querySelectorAll('[data-fix]'),function(b){b.hidden=!isRed;});var wy=card.querySelector('details.why');if(wy&&!isRed)wy.hidden=true;var w=card.querySelector('details.why');if(w){[].forEach.call(w.querySelectorAll('p'),function(q){if(/^Detector/.test(q.textContent))q.textContent='Detector: '+d.score+'/10 after the rewrite.';});}}say(out,d.message);
  if(d.can_green){var g=document.createElement('button');g.type='button';g.className='btn3 addc';g.textContent='Force it';g.title='Shortens it and may drop a minor point to get it out of red';g.onclick=function(){fix('green');};var lv=document.createElement('button');lv.type='button';lv.className='btn3';lv.textContent='Leave it';lv.onclick=function(){out.textContent='';};out.appendChild(document.createTextNode(' Forcing it may trim a detail: '));out.appendChild(g);out.appendChild(document.createTextNode(' '));out.appendChild(lv);}
  if(d.greened&&prevDraft!=null){var keepPrev=prevDraft,u=document.createElement('button');u.type='button';u.className='btn3';u.textContent='Undo';u.onclick=function(){ta.value=keepPrev;send('save');};out.appendChild(document.createTextNode(' '));out.appendChild(u);}
  return;}
if(what==='approve'&&(!d.ok||d.status!=='approved'))lock(false);
if(!(what==='save'&&wait))out.textContent=d.message||d.error||'';if(d.ok){orig=ta?ta.value:orig;card.classList.toggle('approved',d.status==='approved');card.classList.toggle('skipped',d.status==='skipped');var st=card.querySelector('.st');if(st)st.textContent=d.status;if(d.status==='skipped'){var un=document.createElement('button');un.type='button';un.className='btn3';un.textContent='Undo';un.onclick=function(){un.disabled=true;send('unskip');};out.appendChild(document.createTextNode(' '));out.appendChild(un);card.querySelectorAll('[data-do]').forEach(function(x){x.disabled=true});}if(d.unskipped){card.querySelectorAll('[data-do]').forEach(function(x){x.disabled=false});lock(false);}if(d.status==='approved'&&!d.copy)freeze();if(d.posting)follow();if(d.copy){if(d.limit)out.textContent=d.limit;copyMode(d.copy.why||'');}}}).catch(function(){rwOff();lock(false);out.textContent='Not saved. Check your connection.';});}
// Approved Skool replies: wake the extension now, then show how the post is going.
function follow(){if(document.documentElement.getAttribute('data-chimein-ext')!=='1')out.textContent='Approved. The Chime In extension isn’t in this browser, so it posts from the browser where it is, within a minute or two.';
try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}var k=0,lim=45;(function tick(){var ac=window.AbortController?new AbortController():null;var to=setTimeout(function(){if(ac)ac.abort();},10000);fetch('/account/item',{method:'POST',headers:H(),signal:ac?ac.signal:undefined,body:JSON.stringify({n:+card.dataset.n,key:card.dataset.k,do:'status'})}).finally(function(){clearTimeout(to);}).then(function(r){return r.json()}).then(function(d){if(d.message)say(out,d.message);var st=card.querySelector('.st');if(st&&d.status)st.textContent=d.status;if(d.status==='posted'){card.classList.add('posted');if(ta)ta.readOnly=true;card.querySelectorAll('[data-do]').forEach(function(b){b.disabled=true});}
if(d.slow)lim=k+45;if(!d.done&&++k<lim)setTimeout(tick,4000);else if(!d.done)gaveUp();}).catch(function(){if(++k<lim)setTimeout(tick,4000);else gaveUp();});})();
function gaveUp(){out.textContent='Taking longer than usual. Reload the page to see whether it posted.';}}
// Approve waits 5 seconds with a Cancel button before anything is sent.
var wait=null;function cancelWait(){clearInterval(wait);wait=null;lock(false);out.textContent='Cancelled. Nothing was posted.';}
function approveSoon(force){if(wait)return;if(card.dataset.post!=='1'){lock(true);send('approve',force);return;}lock(true);var left=5;out.innerHTML='';var t=document.createElement('span'),c=document.createElement('button');c.type='button';c.className='btn3 rm';c.textContent='Cancel';c.onclick=cancelWait;out.appendChild(t);out.appendChild(c);
t.textContent='Posting in '+left+'… ';wait=setInterval(function(){left--;if(left>0){t.textContent='Posting in '+left+'… ';return;}clearInterval(wait);wait=null;send('approve',force);},1000);}
card.querySelectorAll('[data-do]').forEach(function(b){b.addEventListener('click',function(){if(b.dataset.do==='approve')approveSoon();else send(b.dataset.do)})});
// 23 Dec: approved cards stay locked. Sending: follow it to Posted. Copy-and-paste sites: Copy and open again, or I posted it.
function freeze(){if(ta)ta.readOnly=true;card.classList.add('locked');[].forEach.call(card.querySelectorAll('[data-do],[data-fix],[data-rw]'),function(b){b.disabled=true;});}
function copyMode(why){freeze();var acts=card.querySelector('.acts');if(!acts||card.querySelector('.copyrow'))return;var site=card.dataset.site||'the site',dm=card.dataset.dm==='1',st=card.querySelector('.st');card.classList.add('tosend');if(st)st.textContent='Not sent yet';var row=document.createElement('div');row.className='copyrow';var c=document.createElement('button');c.type='button';c.className='btn3 addc';c.textContent=(dm?'Open the conversation on ':'Open on ')+site+' ↗';c.onclick=function(){try{navigator.clipboard.writeText(ta?ta.value:'')}catch(e){}if(card.dataset.link)window.open(card.dataset.link,'_blank','noopener');out.textContent='Your reply is copied. Paste it on '+site+' and send it there, then come back and tap I sent it.';};var mn=document.createElement('button');mn.type='button';mn.className='btn3';mn.textContent='I sent it';mn.onclick=function(){mn.disabled=true;fetch('/account/item',{method:'POST',headers:H(),body:JSON.stringify({n:+card.dataset.n,key:card.dataset.k,do:'mine'})}).then(function(r){return r.json()}).then(function(d){if(d.ok&&d.status==='posted'){card.classList.remove('tosend');card.classList.add('posted');if(st)st.textContent='Sent';row.remove();out.textContent='Sent by you on '+site+'. Done.';}else{mn.disabled=false;out.textContent=d.message||'Not saved.';}}).catch(function(){mn.disabled=false;out.textContent='Not saved. Check your connection.';});};row.appendChild(c);row.appendChild(mn);acts.style.display='none';acts.parentNode.appendChild(row);out.textContent='Not sent yet. Chime In doesn\u2019t send on '+site+': tap Open on '+site+', paste your reply (it\u2019s copied) and send it, then tap I sent it.'+(why?' '+why:'');}
if(card.dataset.mode==='copy')copyMode('');else if(card.dataset.mode==='send'){freeze();follow();}else if(card.dataset.mode==='done')freeze();
// Edits save by themselves a moment after typing stops (and when leaving the box).
if(ta){ta.addEventListener('input',function(){out.textContent='Editing…';clearTimeout(tm);tm=setTimeout(function(){if(ta.value!==orig)send('save');},1200);});ta.addEventListener('blur',function(){clearTimeout(tm);if(ta.value!==orig)send('save');});}});
var q=document.getElementById('chat-q'),go=document.getElementById('chat-go'),log=document.getElementById('chat-log'),hist=[],KEY='ci-chat-'+(root.dataset.email||'');
// The chat stays after a refresh (kept in this browser only).
function keep(){try{localStorage.setItem(KEY,JSON.stringify(hist.slice(-40)))}catch(e){}}
function line(who,text){var d=document.createElement('div');d.className=who==='me'?'u':'a';d.textContent=text;log.appendChild(d);return d;}
try{hist=JSON.parse(localStorage.getItem(KEY)||'[]')||[];}catch(e){hist=[];}
hist.forEach(function(m){line(m.who,m.text)});log.scrollTop=log.scrollHeight;
function ask(){var t=(q.value||'').trim();if(!t)return;q.value='';line('me',t);var a=line('ci','');busy(a,'Thinking…');log.scrollTop=log.scrollHeight;
fetch('/account/chat',{method:'POST',headers:H(),body:JSON.stringify({q:t,history:hist.slice(-12)})}).then(function(r){return r.json()}).then(function(d){a.textContent=(d.answer||d.message||'No answer.')+(d.done&&d.done.length?'\\n\\n'+d.done.map(function(x){return '✓ '+x;}).join('\\n')+(d.other?'\\n(Used from your next run. Shown when you next open a page from the menu.)':''):'');a.style.whiteSpace='pre-line';hist.push({who:'me',text:t},{who:'ci',text:a.textContent});keep();log.scrollTop=log.scrollHeight;(d.cards||[]).forEach(function(c){var el=document.querySelector('.item[data-n="'+c.n+'"]');if(!el)return;if(c.skipped){el.classList.add('skipped');var st=el.querySelector('.st');if(st)st.textContent='skipped';return;}var ta=el.querySelector('textarea.draft');if(ta&&c.draft)ta.value=c.draft;});if(d.other)window.__ciStale=true;}).catch(function(){a.textContent='Something went wrong. Try again.';});}
var clr=document.getElementById('chat-clear');if(clr)clr.addEventListener('click',function(){hist=[];keep();log.innerHTML='';});
if(go){go.addEventListener('click',ask);q.addEventListener('keydown',function(e){if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();ask();}});}})();
// S759 (Christopher): the Save bar only appears once something has changed.
function mark(){dirty=true;save.disabled=false;msg.textContent='Unsaved changes.';var sb=document.getElementById('savebar');if(sb)sb.hidden=false;}
function markIf(e){var x=e.target,pg=x&&x.closest&&x.closest('.page');if(x&&x.closest&&x.closest('#snips-sec'))return;if(!pg||pg.dataset.page==='list'||pg.dataset.page==='admin'||x.id==='chat-q'||(x.closest&&x.closest('.item')))return;mark();}
root.addEventListener('input',markIf);root.addEventListener('change',markIf);
(function(){var el=document.getElementById('ci-snips');try{window.CI_SNIPS=JSON.parse(el?el.textContent:'[]')||[];}catch(x){window.CI_SNIPS=[];}
  var ul=document.getElementById('snip-list'),nw=document.getElementById('snip-new'),fm=document.getElementById('snip-form'),ti=document.getElementById('snip-title'),tx=document.getElementById('snip-text'),sv=document.getElementById('snip-save'),cn=document.getElementById('snip-cancel'),ms=document.getElementById('snip-msg'),editing='';
  if(!ul)return;
  function post(b){return fetch('/account/snippets',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':root.dataset.csrf},body:JSON.stringify(b)}).then(function(r){return r.json();});}
  function draw(){ul.innerHTML='';window.CI_SNIPS.forEach(function(x){var li=document.createElement('li'),t=document.createElement('div');t.className='t';var b=document.createElement('b');b.textContent=x.title;var sp=document.createElement('span');sp.textContent=x.text;t.appendChild(b);t.appendChild(sp);li.appendChild(t);
    var e=document.createElement('button');e.type='button';e.className='btn3';e.textContent='Edit';e.onclick=function(){editing=x.id;ti.value=x.title;tx.value=x.text;fm.hidden=false;nw.hidden=true;ms.textContent='';ti.focus();};
    var d=document.createElement('button');d.type='button';d.className='btn3 rm';d.textContent='Delete';d.onclick=function(){if(d.dataset.sure!=='1'){d.dataset.sure='1';d.textContent='Delete for good?';setTimeout(function(){d.dataset.sure='';d.textContent='Delete';},4000);return;}post({action:'delete',id:x.id}).then(function(r){if(r.ok){window.CI_SNIPS=r.list;draw();}});};
    li.appendChild(e);li.appendChild(d);ul.appendChild(li);});}
  function close(){fm.hidden=true;nw.hidden=false;editing='';ti.value='';tx.value='';}
  nw.onclick=function(){editing='';ti.value='';tx.value='';fm.hidden=false;nw.hidden=true;ms.textContent='';ti.focus();};
  cn.onclick=close;
  sv.onclick=function(){sv.disabled=true;ms.textContent='Saving…';post({action:'save',id:editing,title:ti.value,text:tx.value}).then(function(r){sv.disabled=false;if(r.ok){window.CI_SNIPS=r.list;draw();close();ms.textContent='';}else ms.textContent=r.message||'Couldn\u2019t save. Try again.';}).catch(function(){sv.disabled=false;ms.textContent='Couldn\u2019t save (no connection). Try again.';});};
  draw();})();
function q(sel){return Array.prototype.slice.call(root.querySelectorAll(sel));}
q('.plist').forEach(function(box){
  var ul=box.querySelector('ul'),inp=box.querySelector('.add input'),sel=box.querySelector('.add select'),cnt=box.querySelector('[data-count]');
  function count(){cnt.textContent=ul.children.length;}
  function add(id,label){id=(id||'').trim();if(!id)return;if(q('.plist[data-kind="'+box.dataset.kind+'"][data-p="'+box.dataset.p+'"] li').some(function(li){return li.dataset.id===id}))return;
    var li=document.createElement('li');li.dataset.id=id;var sp=document.createElement('span');sp.textContent=label||id;var b=document.createElement('button');b.type='button';b.className='x';b.textContent='×';b.setAttribute('aria-label','Remove');li.appendChild(sp);li.appendChild(b);ul.appendChild(li);count();mark();}
  ul.addEventListener('click',function(e){if(e.target.classList.contains('x')){e.target.parentNode.remove();count();mark();}});
  box.querySelector('.btn2').addEventListener('click',function(){add(inp.value);inp.value='';});
  inp.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();add(inp.value);inp.value='';}});
  if(sel)sel.addEventListener('change',function(){if(sel.value){add(sel.value,sel.options[sel.selectedIndex].text);sel.querySelector('option[value="'+CSS.escape(sel.value)+'"]').remove();sel.value='';}});
});
function collect(){
  var o={run_days:[],dms:{},caps:{},home:{},watch:{}};
  q('[data-k]').forEach(function(el){var k=el.dataset.k;
    if(k==='run_days'){if(el.checked)o[k].push(el.value);}
    else if(k==='dms'){if(!el.disabled)o.dms[el.value]=el.checked;}
    else if(k==='post_for_me'){o.post_for_me=o.post_for_me||{};o.post_for_me[el.value]=el.checked;}
    else if(k==='caps'){o.caps[el.dataset.p]=Number(el.value);}
    else if(el.type==='radio'){if(el.checked)o[k]=el.value;}
    else if(el.type==='checkbox'){o[k]=el.checked;}
    else{o[k]=el.value;}});
  q('.plist').forEach(function(box){o[box.dataset.kind][box.dataset.p]=Array.prototype.map.call(box.querySelectorAll('li'),function(li){return li.dataset.id});});
  delete o.watch;o.watch={};
  o.watch_was={};q('#t-body tr').forEach(function(tr){var p=tr.dataset.p;o.watch[p]=o.watch[p]||[];o.watch_was[p]=o.watch_was[p]||[];var c=tr.querySelector('input[type=checkbox]');if(c&&c.checked)o.watch[p].push(tr.dataset.id);if(tr.dataset.w0==='1')o.watch_was[p].push(tr.dataset.id);});
  return o;}
var tp=document.getElementById('t-p'),tq=document.getElementById('t-q'),tw=document.getElementById('t-w'),tn=document.getElementById('t-n'),tb=document.getElementById('t-body');
function filt(){var p=tp.value,s=tq.value.toLowerCase().trim(),w=tw.checked,n=0,wn=0;
  Array.prototype.forEach.call(tb.rows,function(tr){var c=tr.querySelector('input[type=checkbox]');var on=c&&c.checked;if(on)wn++;
    var show=(!p||tr.dataset.p===p)&&(!s||tr.dataset.s.indexOf(s)>=0)&&(!w||on);tr.hidden=!show;if(show)n++;});
  tn.textContent=n+' shown · '+wn+' watched';}
[tp,tq,tw].forEach(function(el){el.addEventListener('input',filt);el.addEventListener('change',filt);});
tb.addEventListener('change',filt);
document.getElementById('t-add').addEventListener('click',function(){var p=document.getElementById('t-addp').value,inp=document.getElementById('t-addid'),id=inp.value.trim();if(!id)return;
  var ex=Array.prototype.find.call(tb.rows,function(tr){return tr.dataset.p===p&&tr.dataset.id===id});
  if(ex){ex.querySelector('input').checked=true;}else{var tr=document.createElement('tr');tr.dataset.p=p;tr.dataset.id=id;tr.dataset.s=id.toLowerCase();
    var td=function(t){var x=document.createElement('td');x.textContent=t;return x};var c=document.createElement('td');var cb=document.createElement('input');cb.type='checkbox';cb.checked=true;c.appendChild(cb);
    tr.appendChild(c);tr.appendChild(td(tp.querySelector('option[value="'+p+'"]').textContent));tr.appendChild(td(id));tr.appendChild(td(''));tr.appendChild(td('rules not read yet'));tr.appendChild(td('never'));tb.insertBefore(tr,tb.firstChild);}
  inp.value='';mark();filt();});
filt();
q('.chn img').forEach(function(img){function swap(){var s=document.createElement('span');s.className='mk';s.textContent=(img.closest('tr').dataset.ch||'?').slice(0,2).toUpperCase();img.replaceWith(s);}
  if(img.complete&&!img.naturalWidth)swap();else img.addEventListener('error',swap);});
var chMsg=document.getElementById('ch-msg'),chBody=document.getElementById('ch-body'),poller=null;
// While a recheck runs, the row's Account cell shows only "Checking…"; paint() puts the content back.
function checking(tr){tr.dataset.busy='1';var s=tr.querySelector('[data-f=state]');if(!s)return;s.innerHTML='<span class="spin" aria-hidden="true"></span>Checking\u2026'+(tr.dataset.ch==='facebook'?' <span class="m">(Facebook takes a minute or two)</span>':'');s.className='state checking';
  Array.prototype.forEach.call(s.parentNode.children,function(el){if(el!==s)el.hidden=true;});}
function hdr(){return {'content-type':'application/json','x-ci-csrf':root.dataset.csrf};}
function paint(st){if(st&&st.channels)lastSt=st;var ch=(st&&st.channels)||{};
  Array.prototype.forEach.call(chBody.rows,function(tr){if(tr.dataset.busy==='1')return;var c=ch[tr.dataset.ch]||{},r=c.row||{};var noName=(r.account||'').indexOf('Account not read (')===0;if(noName)r={status:r.status,found:r.found,account:'Signed in'};
    // S760 (Christopher: "rows the same height… the text lays out on the same lines"): three fixed lines, never wrapping.
    var stt=r.status||'Off',txt,cls,meta='',mcls='m meta',acct=String(r.account||''),cut=acct.indexOf(' \u00b7 '),head=cut<0?acct:acct.slice(0,cut),rest=cut<0?'':acct.slice(cut+3),hd=c.home_id||'';
    if(rest)rest=rest.charAt(0).toUpperCase()+rest.slice(1);
    if(stt==='Off'){txt='Off';cls='off';meta='Switch it on to use it';}
    else if(stt==='Ready'){txt=head||'Connected';cls='ok';meta=[rest,hd&&hd!==head?hd:'',r.found].filter(Boolean).join(' \u00b7 ');
      // S760: 0.8.3 can't read the Instagram name (fixed in 0.8.4); say so instead of "press Recheck".
      if(noName){var bv=((st.browsers||[])[0]||{}).version||'';meta=bv&&CI.less(bv,'0.8.4')?'Your name shows after the next extension update (0.8.4)':'Name not read yet: press Recheck';}if(c.groups_error){meta=c.groups_error;mcls+=' warnt';}}
    else{txt=stt;cls='warn';meta=[acct,stt==='Signed out'?'Sign in on the site, then Recheck':''].filter(Boolean).join(' \u00b7 ');}
    var s=tr.querySelector('[data-f=state]');s.textContent=txt;s.title=txt;s.className='state '+cls;
    var mt=tr.querySelector('[data-f=id]');mt.textContent=meta;mt.title=meta;mt.className=mcls;mt.hidden=false;
    var wh=tr.querySelector('[data-f=who]');if(wh)wh.style.visibility=c.enabled?'visible':'hidden',wh.hidden=false;
    var acts=tr.querySelector('.acts');if(panelOn&&acts&&tr.querySelector('.swc iframe')){acts.innerHTML=c.enabled?'<button type="button" class="btn3" data-act="recheck">Recheck</button>':'';}
    else if(acts&&!acts.querySelector('.addnote')){var on=!!c.enabled;
      acts.innerHTML=on?'<button type="button" class="btn3" data-act="recheck">Recheck</button><button type="button" class="btn3 rm" data-act="remove">Remove</button>':'<button type="button" class="btn3 addc" data-act="add">Add</button>';}
    if(acts&&c.enabled&&(tr.dataset.ch==='facebook'||tr.dataset.ch==='skool')&&!acts.querySelector('[data-act=groups]')){var gb=document.createElement('button');gb.type='button';gb.className='btn3';gb.dataset.act='groups';gb.textContent='Refresh groups';gb.title=c.groups_read_at?'Groups list read '+String(c.groups_read_at).slice(0,10):'';acts.appendChild(gb);}});
  var offRows=Array.prototype.filter.call(chBody.rows,function(tr){var c=ch[tr.dataset.ch]||{};return !c.enabled;});
  document.getElementById('ch-addall').hidden=panelOn||!(offRows.length>1&&document.documentElement.getAttribute('data-chimein-connected')==='1');
  drawSwitches(ch);
  var ab=document.getElementById('ch-all');if(ab)ab.textContent=Object.keys(ch).length&&Array.prototype.every.call(chBody.rows,function(t){return (ch[t.dataset.ch]||{}).enabled;})?'Recheck all':'Switch on and recheck all';
  var dv=document.getElementById('ch-dev'),dl=devLine(st);if(dv&&dl){dv.textContent=dl;dv.className='m';}
  return Object.keys(ch).some(function(k){return ch[k].enabled;});}
${devLineJs}
// "Recheck all" progress (S759, backlog #11): "Checking… 3 of 6" while it runs, then "All checked ✓ just now",
// with the button greyed out meanwhile so a second press can't start a second round.
var prog={on:false,done:0,total:0,bad:0,at:0,tick:null},allBtn=document.getElementById('ch-all');
function ago(t){var m=Math.round((Date.now()-t)/60000);return m<1?'just now':m===1?'1 min ago':m<60?m+' min ago':'over an hour ago';}
function progShow(){if(prog.on){chMsg.textContent='Checking'+(prog.name?' '+prog.name:'')+'\u2026 '+Math.min(prog.done+1,prog.total)+' of '+prog.total+(/^Facebook and/.test(prog.name||'')?' (reading 300+ groups takes a minute or two)':'');return;}
  if(prog.at)chMsg.textContent=(prog.slow&&prog.slow.length?prog.slow.join(', ')+' didn\u2019t answer in time (skipped; press Recheck on that row to try again) \u00b7 ':'')+(prog.bad?'Checked '+prog.total+' \u00b7 '+prog.bad+' need'+(prog.bad===1?'s':'')+' a look below':'All checked \u2713')+' '+ago(prog.at);}
function progStart(n){clearInterval(prog.tick);prog={on:true,done:0,total:n,bad:0,at:0,tick:null,name:'',slow:[]};if(allBtn){allBtn.disabled=true;allBtn.classList.add('busy');}progShow();}
function progStep(done,name){if(!prog.on)return;prog.done=Math.max(prog.done,done);if(name!==undefined)prog.name=name;progShow();}
function progEnd(bad){if(!prog.on)return;prog.on=false;prog.bad=bad||0;prog.at=Date.now();if(allBtn){allBtn.disabled=false;allBtn.classList.remove('busy');}progShow();prog.tick=setInterval(progShow,30000);}
function badCount(st,ids){var ch=(st&&st.channels)||{};return ids.filter(function(id){var c=ch[id]||{};return c.enabled&&(c.state!=='ready'||c.groups_error);}).length;}
function watch(before,label){var n=0;clearInterval(poller);chMsg.textContent='';
  poller=setInterval(function(){n++;fetch('/account/status').then(function(r){return r.json()}).then(function(st){
    var seen=Object.keys(st.channels||{}).some(function(k){var c=st.channels[k];return c.checked_at&&c.checked_at>before;});
    var heard=((st.browsers||[])[0]||{}).last_seen>before;
    var anyOn=Object.keys(st.channels||{}).some(function(k){return st.channels[k].enabled;});
    var onIds=Object.keys(st.channels||{}).filter(function(k){return st.channels[k].enabled;}),fresh=onIds.filter(function(k){var c=st.channels[k];return c.checked_at&&c.checked_at>before;});
    if(prog.on){Array.prototype.forEach.call(chBody.rows,function(t){var c=(st.channels||{})[t.dataset.ch];if(!c||!c.enabled||(c.checked_at&&c.checked_at>before))delete t.dataset.busy;});paint(st);progStep(fresh.length);if(onIds.length&&fresh.length>=onIds.length){clearInterval(poller);paint(st);progEnd(badCount(st,onIds));return;}if(n>=25){clearInterval(poller);paint(st);progEnd(onIds.length-fresh.length);chMsg.textContent='Checked '+fresh.length+' of '+onIds.length+'. The rest didn\u2019t answer yet: is Chrome open on the computer with the extension? This page updates when it next checks in.';return;}return;}
    Array.prototype.forEach.call(chBody.rows,function(t){var c=(st.channels||{})[t.dataset.ch];if(n>=25||!c||!c.enabled||(c.checked_at&&c.checked_at>before))delete t.dataset.busy;});
    if(seen||n>=25)paint(st);
    if(!anyOn&&(seen||heard)){clearInterval(poller);paint(st);chMsg.textContent='';}
    else if(seen){clearInterval(poller);chMsg.textContent='';}else if(n>=25){clearInterval(poller);paint(st);chMsg.textContent='No answer yet. Is Chrome open on the computer with the extension? It will update when it next checks in.';}
  }).catch(function(){});},4000);}
function ask(body,label){var before=new Date().toISOString();chMsg.textContent='';
  return fetch('/account/recheck',{method:'POST',headers:hdr(),body:JSON.stringify(body)}).then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
  .then(function(x){if(!x.ok){chMsg.textContent=(x.j&&x.j.message)||'Could not send.';fetch('/account/status').then(function(r){return r.json()}).then(paint).catch(function(){});return false;}watch(before,label);return true;});}
// The extension in this browser: connect it to this account if it isn't yet (no trip through /setup).
var pairing=false,pairedNow=false,panelOn=false;
// The extension's own channel switches, shown right here (Chrome only lets the extension ask to Allow a site).
function showPanel(){var r=document.documentElement,id=r.getAttribute('data-chimein-id');if(panelOn||!id||!/^[a-p]{32}$/.test(id))return;
  // 0.7.0+: this page draws the channels; the extension only draws the switch that asks Chrome for site access.
  if(CI.less(r.getAttribute('data-chimein-version')||'0',CI_MIN)){chMsg.textContent='Please update your Chime In extension to '+CI_MIN+' or newer. ';CI.updBtn(chMsg);return;}
  panelOn=true;
  // What this browser's extension really has switched on wins over the last report the server got.
  Promise.all([fetch('/account/status').then(function(x){return x.json()}),CI.call('state')]).then(function(r){var st=r[0],ex=r[1];
    if(ex&&ex.channels&&st&&st.channels){for(var k in ex.channels){var e=ex.channels[k],c=st.channels[k]=st.channels[k]||{};if(!e.enabled){c.enabled=false;c.state='off';c.status='Off';c.found='';c.account_name='';}}}
    paint(st);}).catch(function(){});}
var frames={};
function allowFrame(key,params,cls){var f=frames[key],src=CI.allowSrc(params);if(!f){f=document.createElement('iframe');f.className=cls||'';f.title=params.label||'Switch';frames[key]=f;}if(f.getAttribute('src')!==src)f.setAttribute('src',src);return f;}
// Draw (or update) the extension's switches and the "switch on" button from the latest status.
function drawSwitches(ch){if(!panelOn)return;
  Array.prototype.forEach.call(chBody.rows,function(tr){var cell=tr.querySelector('.swc');if(!cell)return;var c=ch[tr.dataset.ch]||{};
    var f=allowFrame('sw-'+tr.dataset.ch,{mode:'switch',ch:tr.dataset.ch,on:c.enabled?1:0,label:tr.querySelector('b').textContent},'');if(f.parentNode!==cell)cell.appendChild(f);});
  var off=Array.prototype.filter.call(chBody.rows,function(tr){return !(ch[tr.dataset.ch]||{}).enabled;}).map(function(tr){return tr.dataset.ch;});
  var allb=document.getElementById('ch-all'),fa=document.getElementById('ch-all-ext');
  if(off.length){fa=allowFrame('all',{mode:'button',ch:off.join(','),label:'Switch on and recheck all',look:'secondary'},'');fa.id='ch-all-ext';if(!fa.parentNode)allb.parentNode.insertBefore(fa,allb);allb.hidden=true;}
  else{if(fa&&fa.parentNode)fa.parentNode.removeChild(fa);allb.hidden=false;}}
var fbOk=false,fbWait=null;
// 0.8.4+ reads the Facebook groups list in a background tab, never a window: no heads-up needed (S759).
function fbNotice(){if(fbOk||!CI.less(document.documentElement.getAttribute('data-chimein-version')||'0','0.8.3'))return Promise.resolve();if(fbWait)return fbWait;var d=document.getElementById('fb-dlg');fbWait=new Promise(function(res){d.addEventListener('close',function(){fbOk=true;fbWait=null;res();},{once:true});try{d.showModal()}catch(x){d.setAttribute('open','');}});return fbWait;}
// Check channels here, one at a time (Facebook last, after Got it), then repaint from the server.
// S759 (Christopher: "limit the number of Facebook groups checked"): Recheck confirms the sign-in in seconds; the
// whole Skool/Facebook group list (Facebook: 300+ groups, a minute or two) is re-read only when it's over a week
// old, was never read, or they press "Refresh groups list". New joins still arrive through the daily re-read.
var GROUP_DAYS=7,lastSt=null;
function needGroups(id,force){if(force)return true;if(id!=='facebook'&&id!=='skool')return false;var c=((lastSt||{}).channels||{})[id]||{};return !c.groups||!c.groups_read_at||(Date.now()-Date.parse(c.groups_read_at))>GROUP_DAYS*864e5;}
function checkHere(ids,force){ids=ids.slice().sort(function(a,b){return (a==='facebook')-(b==='facebook');});
  if(!ids.length)return Promise.resolve();
  ids.forEach(function(id){var tr=chBody.querySelector('tr[data-ch="'+id+'"]');if(tr)checking(tr);});
  var many=ids.length>1,errs=[],last=null;if(many)progStart(ids.length);
  var fb=ids.indexOf('facebook')>=0?fbNotice():null;
  // S759 (Christopher: "it just stalls"): one channel that doesn't answer no longer holds the rest for 5 minutes.
  // Each gets a time limit (Facebook reads its whole groups list, so longer); a slow one is named and skipped.
  var slow=[];
  function limit(id){var ms=needGroups(id,force)&&id==='facebook'?240000:90000;return new Promise(function(res){setTimeout(function(){res({ok:false,slow:true});},ms);});}
  return ids.reduce(function(p,id,i){return p.then(function(){var tr=chBody.querySelector('tr[data-ch="'+id+'"]'),nm=tr?tr.querySelector('b').textContent:id;if(many)progStep(i,nm+(needGroups(id,force)?' and its groups list':''));return (id==='facebook'&&fb?fb:Promise.resolve()).then(function(){return Promise.race([CI.call('check',{chId:id,groups:needGroups(id,force)}),limit(id)]);}).then(function(r){if(tr)delete tr.dataset.busy;if(r&&r.slow){slow.push(nm);}else if(r&&r.ok===false&&r.message){errs.push(r.message);if(!many)chMsg.textContent=r.message;}return fetch('/account/status').then(function(x){return x.json()}).then(function(st){last=st;paint(st);});},function(){if(tr)delete tr.dataset.busy;errs.push(id);});});},Promise.resolve())
    .then(function(){Array.prototype.forEach.call(chBody.rows,function(t){delete t.dataset.busy;});if(many){prog.slow=slow;progEnd(Math.max(errs.length,badCount(last,ids)));if(errs.length&&typeof errs[0]==='string'&&errs[0].length>12)chMsg.textContent+=' \u00b7 '+errs[0];}CI.call('workNow');}).catch(function(){if(many)progEnd(ids.length);});}
window.addEventListener('message',function(e){var d=e.data||{};if(!d.chimein||String(e.origin).indexOf('chrome-extension://')!==0)return;
  var ids=(d.ch||[]).filter(function(id){return chBody.querySelector('tr[data-ch="'+id+'"]');});
  if(d.chimein==='allowed'){if(!d.granted){chMsg.textContent='Chrome didn’t get your OK for those sites. Click again and choose Allow.';return;}chMsg.textContent='';checkHere(ids);}
  if(d.chimein==='switchoff'){ids.forEach(function(id){var tr=chBody.querySelector('tr[data-ch="'+id+'"]'),st=tr&&tr.querySelector('[data-f=state]');if(st){st.textContent='Switching off…';st.className='state off';}});
    Promise.all(ids.map(function(id){return CI.call('disable',{chId:id});})).then(function(){return fetch('/account/status').then(function(x){return x.json()}).then(paint);}).catch(function(){});}});
function connect(){if(pairing)return;pairing=true;chMsg.textContent='';
  fetch('/account/pair',{method:'POST',headers:hdr(),body:'{}'}).then(function(r){return r.json()}).then(function(j){
    if(!j.token){pairing=false;chMsg.textContent='Could not connect this browser. Reload the page and try again.';return;}
    document.documentElement.setAttribute('data-chimein-pair',j.token);pairedNow=true;window.dispatchEvent(new Event('chimein-pair'));
  }).catch(function(){pairing=false;chMsg.textContent='Could not connect this browser (no connection).';});}
function extChanged(){var r=document.documentElement;
  if(r.getAttribute('data-chimein-pairerr')){chMsg.textContent=r.getAttribute('data-chimein-pairerr');pairing=false;return;}
  if(r.getAttribute('data-chimein-ext')!=='1')return;
  var c=r.getAttribute('data-chimein-connected');
  if(c==='0')connect();
  else if(c==='1'&&pairedNow){pairedNow=false;pairing=false;ask({},'This browser is connected (extension '+(r.getAttribute('data-chimein-version')||'')+'). Reading your channels.');}
  if(c==='1')showPanel();
  if(c==='1')fetch('/account/status').then(function(x){return x.json()}).then(function(st){paint(st);}).catch(function(){});}
// "Update now" banner (S759): this browser's extension is older than the store's (LATEST_EXT). The button is
// CI.updBtn: 0.8.4+ fetches and installs the store version in one click; older ones are told to restart Chrome.
(function(){var box=document.getElementById('ext-upd'),slot=document.getElementById('ext-upd-r'),vv=document.getElementById('ext-upd-v'),latest=root.dataset.latest||'',made=false;
  function look(){var v=document.documentElement.getAttribute('data-chimein-version')||'';if(v)CI.updDone();if(!v||!latest||!CI.less(v,latest)){box.hidden=true;return;}
    box.hidden=false;vv.textContent='You have '+v+'; the newest is '+latest+'. Your settings and sign-ins are kept.';if(!made){made=true;CI.updBtn(slot);CI.updPopup();}}
  // Always there on Channels (S759): "Check for updates", whatever the version.
  var cu=document.getElementById('ch-upd');if(cu&&!cu.firstChild)CI.updBtn(cu,{check:true});
  new MutationObserver(look).observe(document.documentElement,{attributes:true,attributeFilter:['data-chimein-version']});look();setTimeout(look,2000);})();
new MutationObserver(extChanged).observe(document.documentElement,{attributes:true,attributeFilter:['data-chimein-ext','data-chimein-connected','data-chimein-pairerr']});extChanged();
// The extension marks the page a moment after it loads; look again in case that was missed.
setTimeout(extChanged,1500);setTimeout(extChanged,4000);
fetch('/account/status').then(function(x){return x.json()}).then(function(st){paint(st);}).catch(function(){});
document.getElementById('ch-addall').addEventListener('click',function(){
  var ids=Array.prototype.filter.call(chBody.rows,function(tr){return tr.querySelector('[data-act=add]');}).map(function(tr){return tr.dataset.ch;});
  var used=ids.filter(function(p){var u=chBody.querySelector('tr[data-ch="'+p+'"] input[data-k=channels]');return u&&u.checked;});
  var list=(used.length?used:ids).join(',');if(!list)return;
  document.documentElement.setAttribute('data-chimein-open',list);window.dispatchEvent(new Event('chimein-open'));
  chMsg.textContent='In the Chime In tab that just opened: press Switch on all, then Allow. It closes by itself and this page updates.';watch(new Date().toISOString(),'Switching on your channels.');});
// "Switch on and recheck all" (Christopher, 7 Dec): channels that are off get switched on (Chrome asks Allow once
// per site in the Chime In tab that opens), and every channel is rechecked.
document.getElementById('ch-all').addEventListener('click',function(){var btn=this;
  // 0.7.0: everything is on (the "switch on" part is the extension's button): recheck them all right here.
  if(prog.on)return;
  if(panelOn){btn.disabled=true;fetch('/account/status').then(function(x){return x.json()}).then(function(st){var on=Object.keys(st.channels||{}).filter(function(k){return st.channels[k].enabled;});if(on.length<2)btn.disabled=false;if(!on.length){chMsg.textContent='No channels are on yet: switch one on first.';return;}return checkHere(on);}).catch(function(){btn.disabled=false;chMsg.textContent='Couldn\u2019t reach Chime In. Check your connection and try again.';});return;}
  btn.disabled=true;
  fetch('/account/status').then(function(x){return x.json()}).then(function(st){btn.disabled=false;paint(st);
  var off=Object.keys(st.channels||{}).filter(function(k){return !st.channels[k].enabled;});
  if(!off.length)off=Array.prototype.map.call(chBody.rows,function(tr){return tr.dataset.ch;}).filter(function(k){return !(st.channels||{})[k]||!st.channels[k].enabled;});
  if(document.documentElement.getAttribute('data-chimein-ext')!=='1'){chMsg.textContent='The Chime In extension isn\u2019t answering in this browser. Open chrome://extensions, check Chime In is on, then reload this page.';return;}
  Array.prototype.forEach.call(chBody.rows,function(tr){if(tr.querySelector('[data-act=recheck]'))checking(tr);});
  if(off.length&&document.documentElement.getAttribute('data-chimein-connected')==='1'){document.documentElement.setAttribute('data-chimein-open',off.join(','));window.dispatchEvent(new Event('chimein-open'));
    chMsg.textContent='In the Chime In tab that just opened: press Switch on all, then Allow for each site. It closes by itself, then every channel is rechecked here.';watch(new Date().toISOString(),'Switching on your channels.');}
  else if(off.length){chMsg.textContent='This browser isn\u2019t connected to your Chime In account yet. Connecting\u2026 then press the button again.';connect();return;}
  var onN=Object.keys(st.channels||{}).filter(function(k){return st.channels[k].enabled;}).length;if(onN>1)progStart(onN);
  ask({},'Rechecking every channel.').then(function(ok){if(!ok&&prog.on)progEnd(0);});}).catch(function(){btn.disabled=false;chMsg.textContent='Couldn\u2019t reach Chime In. Check your connection and try again.';});});
chBody.addEventListener('click',function(e){var b=e.target.closest('button[data-act]');if(!b)return;var tr=b.closest('tr'),p=tr.dataset.ch,name=tr.querySelector('b').textContent;
  if(b.dataset.act==='groups'&&panelOn){checkHere([p],true);return;}
  if(b.dataset.act==='recheck'&&panelOn){checkHere([p]);}
  else if(b.dataset.act==='recheck'){checking(tr);ask({channels:[p]},'Rechecking '+name+'.');}
  else if(b.dataset.act==='remove'){if(!window.confirm('Remove '+name+' from Chime In? You can add it back any time.'))return;
    ask({disable:[p]},'Switching '+name+' off.').then(function(ok){if(!ok)return;var u=tr.querySelector('input[data-k=channels]');if(u)u.checked=false;b.parentNode.innerHTML='<span class="m">Removed</span>';});}
  else if(b.dataset.act==='add'&&document.documentElement.getAttribute('data-chimein-connected')==='0'){busy(chMsg,'Connecting this browser first… then press Add again.');connect();}
  else if(b.dataset.act==='add'){var note=document.createElement('div');note.className='m addnote';var old=tr.querySelector('.addnote');if(old)old.remove();
    if(document.documentElement.getAttribute('data-chimein-ext')==='1'){document.documentElement.setAttribute('data-chimein-open',p);window.dispatchEvent(new Event('chimein-open'));note.textContent='In the Chime In tab that just opened: switch on '+name+' and click Allow. It closes by itself and this page updates.';watch(new Date().toISOString(),'Adding '+name+'.');}
    else note.textContent='Your Chime In extension needs updating to add '+name+' from here. For now: click the Chime In icon in Chrome\u2019s toolbar, open Channels and switch on '+name+'. Older versions don\u2019t have '+name+' yet.';
    b.parentNode.appendChild(note);}});
save.addEventListener('click',function(){save.disabled=true;busy(msg,'Saving…');
  fetch('/account/save',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':root.dataset.csrf},body:JSON.stringify(collect())})
  .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
  .then(function(x){if(x.ok){dirty=false;msg.textContent='Saved. It applies from the next daily run.';setTimeout(function(){var sb=document.getElementById('savebar');if(sb&&!dirty)sb.hidden=true;},4000);}else{save.disabled=false;msg.textContent=(x.j&&x.j.message)||'Could not save. Try again.';}})
  .catch(function(){save.disabled=false;msg.textContent='Could not save (no connection). Try again.';});});
window.addEventListener('beforeunload',function(e){if(dirty){e.preventDefault();e.returnValue='';}});
})();
</script></body></html>`;
}
