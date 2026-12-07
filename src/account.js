// ---------- Chime In account dashboard (/account) ----------
// One page where a member sees and changes everything Chime In keeps for them. It reads and writes the
// same stored settings Claude uses (member_settings), so a change here shows up in the next chat or run,
// and a change made in chat shows up here. Signed in with the same browser sign-in as /setup.

import { ICON_LINKS } from "./icon.js";
import { getSettings, cleanSettings, extStatus, linkFor, PLAN_ITEMS, maxItemsFor } from "./beta.js";
import { communityKey } from "./v4.js";
import { makeInstallLink } from "./ext.js";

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
export const DEFAULT_CAPS = { skool: 15, facebook: 10, linkedin: 8, instagram: 8, youtube: 8, substack: 8 };
const SWITCH = { skool: "https://www.skool.com/settings", facebook: "https://www.facebook.com/", instagram: "https://www.instagram.com/", linkedin: "https://www.linkedin.com/feed/", youtube: "https://www.youtube.com/account", substack: "https://substack.com/settings" };
const ICON = { skool: "https://www.skool.com/favicon.ico", facebook: "https://www.facebook.com/favicon.ico", instagram: "/icons/instagram.png", linkedin: "https://www.linkedin.com/favicon.ico", youtube: "https://www.youtube.com/favicon.ico", substack: "https://substack.com/favicon.ico" };
// The same sentence the extension's Channels screen shows: "Ready as <name> · <what it found>".
export function stateLine(c) {
  const r = (c && c.row) || {};
  const st = r.status || "Off";
  if (st === "Off") return { text: "Off", cls: "off" };
  if (st === "Ready") return { text: [r.account, r.found].filter(Boolean).join(" · ") || "Connected", cls: "ok" };
  return { text: st + (r.account ? " (" + r.account + ")" : "") + (st === "Signed out" ? ": sign in on the site, then Recheck" : ""), cls: "warn" };
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const PLANS = { "Pro": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Pro"] }, "Max 5x": { groups_per_run: 10, threads_per_group: 2, max_items: PLAN_ITEMS["Max 5x"] }, "Max 20x": { groups_per_run: 18, threads_per_group: 3, max_items: PLAN_ITEMS["Max 20x"] }, "Team": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Team"] }, "Enterprise": { groups_per_run: 5, threads_per_group: 1, max_items: PLAN_ITEMS["Enterprise"] }, "Free": { groups_per_run: 2, threads_per_group: 1, max_items: PLAN_ITEMS["Free"] } };
const DRAFTING = { "draft": "Draft every reply for me", "draft-own-note-first-elsewhere": "Draft in my own communities, note-first elsewhere", "note-first": "Note-first everywhere (I write, Chime In tidies)" };
const DISCOVERY = { "weekly": "Weekly", "daily": "Up to 3 a day", "off": "Off" };
export const csrfFor = async (tok) => (await sha256hex("account:" + tok)).slice(0, 32);

export async function handleAccount(request, env, url, path, m) {
  if (!m) {
    if (request.method === "GET") return Response.redirect(url.origin + "/setup?next=account", 302);
    return json({ error: "signed_out", message: "You've been signed out. Reload the page to sign in again." }, 401);
  }
  if (path === "/account" && request.method === "GET") return accountPage(env, url, m);
  if (path === "/account/save" && request.method === "POST") return accountSave(request, env, url, m);
  if (path === "/account/status" && request.method === "GET") return json(await extStatus(env, m));
  if (path === "/account/recheck" && request.method === "POST") return accountRecheck(request, env, url, m);
  if (path === "/account/pair" && request.method === "POST") {
    // A one-time code so the extension in this browser can connect to the signed-in member, from this page.
    if (!sameOrigin(request, url) || request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token" }, 403);
    const link = await makeInstallLink(env, url.origin, m.id, false);
    return json({ token: new URL(link).searchParams.get("t") });
  }
  return new Response("Not found", { status: 404 });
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
  if (b.max_items !== undefined) { const n = Math.round(Number(b.max_items)); if (n >= 1 && n <= 200) inp.max_items = n; else errors.push("Items a day must be between 1 and 200."); }
  if (b.push !== undefined) inp.push = !!b.push;
  if (b.drafting !== undefined && DRAFTING[b.drafting]) inp.drafting = b.drafting;
  if (b.discovery !== undefined && DISCOVERY[b.discovery]) inp.discovery = b.discovery;
  if (b.promotion !== undefined) inp.promotion = s(b.promotion).slice(0, 200);
  if (b.plan !== undefined && PLANS[b.plan]) { inp.plan = b.plan; inp.groups_per_run = PLANS[b.plan].groups_per_run; inp.threads_per_group = PLANS[b.plan].threads_per_group; }
  if (b.dms && typeof b.dms === "object") { inp.dms = {}; for (const p of PLATFORMS) if (p in b.dms) inp.dms[p] = !!b.dms[p]; }
  if (b.caps && typeof b.caps === "object") { inp.caps = {}; for (const p of PLATFORMS) if (p in b.caps) { const n = Math.round(Number(b.caps[p])); if (n >= 0 && n <= 50) inp.caps[p] = n; else errors.push(LABEL[p] + " cap must be 0 to 50."); } }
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
  const ext = await extStatus(env, m);
  const groups = (await db.prepare("SELECT channel, group_id, name, url, members FROM member_groups WHERE member_id=? ORDER BY channel, members DESC, name").bind(m.id).all()).results;
  const notes = (await db.prepare("SELECT file, content, updated FROM member_notes WHERE member_id=?").bind(m.id).all()).results;
  const share = !(m.share_rules === 0 || m.share_rules === "0");
  const targets = await buildTargets(db, m, st, groups);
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
    return `<tr data-ch="${p}"><td class="chn"><img src="${ICON[p]}" alt="" width="22" height="22" referrerpolicy="no-referrer"><b>${esc(LABEL[p])}</b></td>
<td><div class="state ${sl.cls}" data-f="state">${esc(sl.text)}</div><div class="m" data-f="id">${c.home_id ? esc(c.home_id) : ""}</div>${on ? `<div class="m">Not you? <a href="${SWITCH[p]}" target="_blank" rel="noopener">Switch account on ${esc(LABEL[p])}</a>, then Recheck.</div>` : ""}</td>
<td class="swc"></td><td class="acts">${on ? `<button type="button" class="btn3" data-act="recheck">Recheck</button><button type="button" class="btn3 rm" data-act="remove">Remove</button>` : `<button type="button" class="btn3 addc" data-act="add">Add</button>`}</td>
<td>${p === "youtube" ? `<span class="m" title="YouTube has no DMs">–</span>` : `<input type="checkbox" data-k="dms" value="${p}" aria-label="${esc(LABEL[p])} DMs"${(st.dms || {})[p] ? " checked" : ""}>`}</td>
<td><input type="number" min="0" max="50" data-k="caps" data-p="${p}" value="${esc(caps[p])}" class="num" aria-label="${esc(LABEL[p])} daily cap"></td></tr>`;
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

  const body = `<header><div class="brand">${LOGO}<span>Chime In</span></div><span class="who">Signed in as <b>${esc(m.email)}</b></span></header>
<main id="acct" data-csrf="${esc(csrf)}" data-email="${esc(m.email)}">
<section class="lead"><div class="eye">Your account</div><h1>Chime In settings</h1>
<p class="big">Everything Chime In keeps for you, in one place. Changes here apply from the next daily run. You can also change any of it by asking Claude.</p>
<p class="m">Setup: <b>${esc(st.setup || "not started")}</b>${updated ? " · last changed " + esc(s(updated).slice(0, 16).replace("T", " ")) + " UTC" : ""}</p></section>

<section><h2>Channels</h2>
<p class="m">Your channels, as the Chime In extension sees them in this browser. A channel that's on is one Chime In uses. Flip a switch to turn it on (Chrome asks you to Allow the site the first time) or off. Recheck after signing in or switching accounts. Caps are the most items posted per day on that site.</p>
<div class="tbar"><button type="button" class="btn3 addc" id="ch-addall" hidden>Switch on all</button><button type="button" class="btn2" id="ch-all">Recheck all</button><button type="button" class="btn2" id="ch-groups">Re-read my groups</button><span class="m" id="ch-msg" role="status"></span></div>
<div class="tw"><table><thead><tr><th>Channel</th><th>Account</th><th>On</th><th></th><th>DMs</th><th>Cap</th></tr></thead><tbody id="ch-body">${chRows}</tbody></table></div>
${ext.connected ? `<p class="m">Browser: ${esc((ext.browsers[0] || {}).browser || "")} · extension ${esc((ext.browsers[0] || {}).version || "")} · last seen ${esc(s((ext.browsers[0] || {}).last_seen).slice(0, 16).replace("T", " "))} UTC</p>` : `<p class="warn">No browser connected yet. <a href="/setup">Set up the extension</a>.</p>`}</section>

<section><h2>Daily run</h2><div class="grid">
<label>Claude plan<select data-k="plan">${Object.keys(PLANS).map((p) => `<option${(st.plan || "Pro") === p || (s(st.plan).toLowerCase().replace(/\s/g, "") === p.toLowerCase().replace(/\s/g, "")) ? " selected" : ""}>${p}</option>`).join("")}</select></label>
<label>Start time<input type="time" data-k="run_time" value="${esc(st.run_time || "05:30")}"></label>
<label>Time zone<input type="text" data-k="timezone" value="${esc(st.timezone || "Europe/Rome")}"></label>
<label>Items in the daily list (at most)<input type="number" min="1" max="200" data-k="max_items" value="${esc(maxItemsFor(st))}"></label>
</div>
<div class="days">${DAYS.map((d) => `<label class="chip"><input type="checkbox" data-k="run_days" value="${d}"${!Array.isArray(st.run_days) || !st.run_days.length || st.run_days.map((x) => s(x).slice(0, 3).toLowerCase()).includes(d.toLowerCase()) ? " checked" : ""}> ${d}</label>`).join("")}</div>
<label class="sw"><input type="checkbox" data-k="push"${st.push !== false ? " checked" : ""}> Send me a notification when the list is ready</label>
<p class="m">The scheduled task in Claude keeps its own time. If you change the days or time here, also say "update my daily run time" in Claude.</p></section>

<section><h2>Replies</h2><div class="grid">
<label>Drafting<select data-k="drafting">${Object.entries(DRAFTING).map(([v, t]) => `<option value="${v}"${(st.drafting || "draft") === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
<label>New communities to join<select data-k="discovery">${Object.entries(DISCOVERY).map(([v, t]) => `<option value="${v}"${(st.discovery || "weekly") === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
</div>
<label>Promotion: what to promote, and when<textarea data-k="promotion" maxlength="200" rows="2">${esc(st.promotion || "")}</textarea></label>
<p class="m">Promos only go out where a community's rules allow one that day. Skool's own communities are always write-it-yourself.</p></section>

<section><h2>Your own spaces</h2><p class="m">Communities, pages and accounts you run. Chime In checks these first every run.</p><div class="lists">${listBlock("home", "Home", HINTS)}</div></section>

<section id="targets"><h2>Where Chime In listens</h2>
<p class="m">Every community, group, account and hashtag Chime In knows for you. Tick the ones to watch: as many as you like, they're checked in rotation so every one is covered every few days. Rules come from what Chime In has read on each community's page.</p>
<div class="tbar"><select id="t-p" aria-label="Platform"><option value="">All platforms</option>${PLATFORMS.map((p) => `<option value="${p}">${LABEL[p]}</option>`).join("")}</select>
<input type="search" id="t-q" placeholder="Search names" aria-label="Search targets"><label class="sw"><input type="checkbox" id="t-w"> Watching only</label>
<span class="m" id="t-n"></span></div>
<div class="tw tt"><table><thead><tr><th>Watch</th><th>Platform</th><th>Name</th><th>Members</th><th>Rules</th><th>Last checked</th></tr></thead><tbody id="t-body">${targets.map(targetRow).join("")}</tbody></table></div>
<div class="add tadd"><select id="t-addp" aria-label="Platform to add to">${PLATFORMS.map((p) => `<option value="${p}">${LABEL[p]}</option>`).join("")}</select><input type="text" id="t-addid" placeholder="@handle, #hashtag, in/name, community slug or link" aria-label="Add a target"><button type="button" class="btn2" id="t-add">Add</button></div>
</section>

<section><h2>Sharing</h2><label class="sw"><input type="checkbox" data-k="share_rules"${share ? " checked" : ""}> Share the community rules Chime In reads with other Chime In members, so everyone follows them. Never your posts, DMs or anything about you.</label></section>

<section><h2>Your notes</h2><p class="m">What Chime In knows about your business and voice (SOT), today's drafts, and what was posted (History). To change them, ask Claude.</p>${noteBlock}</section>
</main>
<div class="bar"><span id="msg" class="m" role="status">No changes yet.</span><button type="button" class="btn" id="save" disabled>Save changes</button></div>`;

  return new Response(shell("Your Chime In", body, nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src chrome-extension:; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  });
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
  return `<tr data-p="${r.p}" data-id="${esc(r.id)}" data-s="${esc((r.name + " " + r.id).toLowerCase())}"><td>${r.home ? "" : `<input type="checkbox" aria-label="Watch ${esc(r.name)}"${r.watch ? " checked" : ""}>`}</td>
<td>${esc(LABEL[r.p])}</td><td>${name}${r.home ? '<span class="tag home">Yours</span>' : ""}${r.name !== r.id && !/^\d+$/.test(r.id) ? ` <span class="m">${esc(r.id)}</span>` : ""}</td>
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
header{display:flex;justify-content:space-between;align-items:center;padding:18px 32px;border-bottom:1px solid #E9E3DA;background:#fff}
.brand{display:flex;gap:10px;align-items:center;font:700 20px 'Space Grotesk',Inter,sans-serif}.who{color:#6B645B;font-size:14px}
main{max-width:1040px;margin:0 auto;padding:28px 32px}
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
.tt td{font-size:13.5px}.tt td.r{color:#45403A;max-width:300px}.tag{display:inline-block;font-size:11.5px;font-weight:600;padding:1px 8px;border-radius:999px;background:#F3F0EB;color:#6B645B;margin-left:6px}.tag.home{background:#FDF0E7;color:#9A3412}
.tadd{margin-top:10px;max-width:640px}.tadd select{flex:0 0 140px}
.btn3{background:#fff;border:1px solid #DDD5C9;border-radius:8px;padding:5px 10px;font:600 12.5px Inter,sans-serif;cursor:pointer;margin-right:4px}.btn3.rm{color:#9A3412}.btn3.addc{background:#B54A22;color:#fff;border-color:#B54A22}.btn3:disabled{opacity:.5}
.acts{white-space:nowrap}.swc{width:76px}.swc iframe{width:72px;height:44px;border:0;display:block;background:transparent}.addnote{white-space:normal;max-width:240px;margin-top:6px;color:#9A3412}.chn{white-space:nowrap}.chn img{vertical-align:middle;margin-right:10px;border-radius:5px}.mk{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;margin-right:10px;border-radius:5px;background:#F3F0EB;color:#6B645B;font-size:10px;font-weight:700;vertical-align:middle}
.state{font-weight:600}.state.checking{color:#6B645B;display:flex;align-items:center;gap:8px}
.spin{width:14px;height:14px;border:2px solid #E9E3DA;border-top-color:#C2410C;border-radius:50%;display:inline-block;animation:ci-spin .8s linear infinite;flex:none}
@keyframes ci-spin{to{transform:rotate(360deg)}}.state.ok{color:#166534}.state.off{color:#6B645B}.state.warn{color:#9A3412}
.btn{background:#B54A22;color:#fff;border:none;border-radius:12px;padding:12px 22px;font:600 15px Inter,sans-serif;cursor:pointer}.btn:disabled{opacity:.45;cursor:default}
.btn2{background:#fff;border:1px solid #DDD5C9;border-radius:10px;padding:8px 14px;font:600 14px Inter,sans-serif;cursor:pointer}
details{border-top:1px solid #F0EBE3;padding:10px 0}summary{cursor:pointer}pre{white-space:pre-wrap;word-break:break-word;background:#FAF8F5;border-radius:10px;padding:14px;font:13px/1.5 ui-monospace,Menlo,monospace;max-height:480px;overflow:auto}
.bar{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #E9E3DA;display:flex;justify-content:flex-end;align-items:center;gap:16px;padding:12px 32px}
a{color:#B54A22}
@media (max-width:640px){header,main,.bar{padding-left:16px;padding-right:16px}h1{font-size:30px}}
</style></head><body>${body}<script nonce="${nonce}">
(function(){
var root=document.getElementById('acct'),save=document.getElementById('save'),msg=document.getElementById('msg'),dirty=false;
function mark(){dirty=true;save.disabled=false;msg.textContent='Unsaved changes.';}
root.addEventListener('input',mark);root.addEventListener('change',mark);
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
    else if(k==='caps'){o.caps[el.dataset.p]=Number(el.value);}
    else if(el.type==='checkbox'){o[k]=el.checked;}
    else{o[k]=el.value;}});
  q('.plist').forEach(function(box){o[box.dataset.kind][box.dataset.p]=Array.prototype.map.call(box.querySelectorAll('li'),function(li){return li.dataset.id});});
  delete o.watch;o.watch={};
  q('#t-body tr').forEach(function(tr){var p=tr.dataset.p;o.watch[p]=o.watch[p]||[];var c=tr.querySelector('input[type=checkbox]');if(c&&c.checked)o.watch[p].push(tr.dataset.id);});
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
function checking(tr){var s=tr.querySelector('[data-f=state]');if(!s)return;s.innerHTML='<span class="spin" aria-hidden="true"></span>Checking\u2026'+(tr.dataset.ch==='facebook'?' <span class="m">(Facebook takes a minute or two)</span>':'');s.className='state checking';
  Array.prototype.forEach.call(s.parentNode.children,function(el){if(el!==s)el.hidden=true;});}
function hdr(){return {'content-type':'application/json','x-ci-csrf':root.dataset.csrf};}
function paint(st){var ch=(st&&st.channels)||{};
  Array.prototype.forEach.call(chBody.rows,function(tr){var c=ch[tr.dataset.ch]||{},r=c.row||{};
    var stt=r.status||'Off',txt,cls;
    if(stt==='Off'){txt='Off';cls='off';}else if(stt==='Ready'){txt=[r.account,r.found].filter(Boolean).join(' \u00b7 ')||'Connected';cls='ok';}else{txt=stt+(r.account?' ('+r.account+')':'')+(stt==='Signed out'?': sign in on the site, then Recheck':'');cls='warn';}
    var s=tr.querySelector('[data-f=state]');s.textContent=txt;s.className='state '+cls;
    Array.prototype.forEach.call(s.parentNode.children,function(el){el.hidden=false;});tr.querySelector('[data-f=id]').textContent=c.home_id||'';
    var acts=tr.querySelector('.acts');if(panelOn&&acts){acts.innerHTML=c.enabled?'<button type="button" class="btn3" data-act="recheck">Recheck</button>':'';}
    else if(acts&&!acts.querySelector('.addnote')){var on=!!c.enabled;
      acts.innerHTML=on?'<button type="button" class="btn3" data-act="recheck">Recheck</button><button type="button" class="btn3 rm" data-act="remove">Remove</button>':'<button type="button" class="btn3 addc" data-act="add">Add</button>';}});
  var offRows=Array.prototype.filter.call(chBody.rows,function(tr){var c=ch[tr.dataset.ch]||{};return !c.enabled;});
  document.getElementById('ch-addall').hidden=panelOn||!(offRows.length>1&&document.documentElement.getAttribute('data-chimein-connected')==='1');
  return Object.keys(ch).some(function(k){return ch[k].enabled;});}
function watch(before,label){var n=0;clearInterval(poller);chMsg.textContent='';
  poller=setInterval(function(){n++;fetch('/account/status').then(function(r){return r.json()}).then(function(st){
    var seen=Object.keys(st.channels||{}).some(function(k){var c=st.channels[k];return c.checked_at&&c.checked_at>before;});
    var heard=((st.browsers||[])[0]||{}).last_seen>before;
    var anyOn=Object.keys(st.channels||{}).some(function(k){return st.channels[k].enabled;});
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
  panelOn=true;
  Array.prototype.forEach.call(chBody.rows,function(tr){var cell=tr.querySelector('.swc');if(!cell)return;var f=document.createElement('iframe');
    f.title=tr.querySelector('b').textContent+' on or off';f.src='chrome-extension://'+id+'/welcome.html?embed=1&only='+tr.dataset.ch;cell.appendChild(f);});
  fetch('/account/status').then(function(x){return x.json()}).then(paint).catch(function(){});}
window.addEventListener('message',function(e){var d=e.data||{};if(!d.chimein||String(e.origin).indexOf('chrome-extension://')!==0)return;
  var row=d.only?chBody.querySelector('tr[data-ch="'+d.only+'"]'):null,st=row&&row.querySelector('[data-f=state]');
  if(st&&d.chimein==='checking')checking(row);
  if(st&&d.chimein==='stopping'){st.textContent='Switching off\u2026';st.className='state off';}
  if(d.chimein==='changed'){setTimeout(function(){fetch('/account/status').then(function(x){return x.json()}).then(function(st){paint(st);chMsg.textContent='';}).catch(function(){});},1500);}});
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
new MutationObserver(extChanged).observe(document.documentElement,{attributes:true,attributeFilter:['data-chimein-ext','data-chimein-connected','data-chimein-pairerr']});extChanged();
document.getElementById('ch-addall').addEventListener('click',function(){
  var ids=Array.prototype.filter.call(chBody.rows,function(tr){return tr.querySelector('[data-act=add]');}).map(function(tr){return tr.dataset.ch;});
  var used=ids.filter(function(p){var u=chBody.querySelector('tr[data-ch="'+p+'"] input[data-k=channels]');return u&&u.checked;});
  var list=(used.length?used:ids).join(',');if(!list)return;
  document.documentElement.setAttribute('data-chimein-open',list);window.dispatchEvent(new Event('chimein-open'));
  chMsg.textContent='In the Chime In tab that just opened: press Switch on all, then Allow. It closes by itself and this page updates.';watch(new Date().toISOString(),'Switching on your channels.');});
document.getElementById('ch-all').addEventListener('click',function(){Array.prototype.forEach.call(chBody.rows,function(tr){if(tr.querySelector('[data-act=recheck]'))checking(tr);});ask({},'Rechecking every channel.');});
document.getElementById('ch-groups').addEventListener('click',function(){ask({groups:true},'Re-reading your communities and groups (Facebook takes a minute or two and opens a small window).');});
chBody.addEventListener('click',function(e){var b=e.target.closest('button[data-act]');if(!b)return;var tr=b.closest('tr'),p=tr.dataset.ch,name=tr.querySelector('b').textContent;
  if(b.dataset.act==='recheck'){checking(tr);ask({channels:[p]},'Rechecking '+name+'.');}
  else if(b.dataset.act==='remove'){if(!window.confirm('Remove '+name+' from Chime In? You can add it back any time.'))return;
    ask({disable:[p]},'Switching '+name+' off.').then(function(ok){if(!ok)return;var u=tr.querySelector('input[data-k=channels]');if(u)u.checked=false;b.parentNode.innerHTML='<span class="m">Removed</span>';});}
  else if(b.dataset.act==='add'&&document.documentElement.getAttribute('data-chimein-connected')==='0'){chMsg.textContent='Connecting this browser first… then press Add again.';connect();}
  else if(b.dataset.act==='add'){var note=document.createElement('div');note.className='m addnote';var old=tr.querySelector('.addnote');if(old)old.remove();
    if(document.documentElement.getAttribute('data-chimein-ext')==='1'){document.documentElement.setAttribute('data-chimein-open',p);window.dispatchEvent(new Event('chimein-open'));note.textContent='In the Chime In tab that just opened: switch on '+name+' and click Allow. It closes by itself and this page updates.';watch(new Date().toISOString(),'Adding '+name+'.');}
    else note.textContent='Your Chime In extension needs updating to add '+name+' from here. For now: click the Chime In icon in Chrome\u2019s toolbar, open Channels and switch on '+name+'. Older versions don\u2019t have '+name+' yet.';
    b.parentNode.appendChild(note);}});
save.addEventListener('click',function(){save.disabled=true;msg.textContent='Saving…';
  fetch('/account/save',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':root.dataset.csrf},body:JSON.stringify(collect())})
  .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
  .then(function(x){if(x.ok){dirty=false;msg.textContent='Saved. It applies from the next daily run.';}else{save.disabled=false;msg.textContent=(x.j&&x.j.message)||'Could not save. Try again.';}})
  .catch(function(){save.disabled=false;msg.textContent='Could not save (no connection). Try again.';});});
window.addEventListener('beforeunload',function(e){if(dirty){e.preventDefault();e.returnValue='';}});
})();
</script></body></html>`;
}
