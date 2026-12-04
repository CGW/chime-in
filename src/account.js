// ---------- Chime In account dashboard (/account) ----------
// One page where a member sees and changes everything Chime In keeps for them. It reads and writes the
// same stored settings Claude uses (member_settings), so a change here shows up in the next chat or run,
// and a change made in chat shows up here. Signed in with the same browser sign-in as /setup.

import { ICON_LINKS } from "./icon.js";
import { getSettings, cleanSettings, extStatus } from "./beta.js";

const s = (v) => (v === undefined || v === null ? "" : String(v));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const sha256hex = async (x) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export const PLATFORMS = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
const DEFAULT_CAPS = { skool: 15, facebook: 10, linkedin: 8, instagram: 8, youtube: 8, substack: 8 };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PLANS = { "Pro": { groups_per_run: 5, threads_per_group: 1, max_items: 15 }, "Max 5x": { groups_per_run: 10, threads_per_group: 2, max_items: 30 }, "Max 20x": { groups_per_run: 18, threads_per_group: 3, max_items: 60 }, "Team": { groups_per_run: 5, threads_per_group: 1, max_items: 15 }, "Enterprise": { groups_per_run: 5, threads_per_group: 1, max_items: 15 }, "Free": { groups_per_run: 2, threads_per_group: 1, max_items: 5 } };
const DRAFTING = { "draft": "Draft every reply for me", "draft-own-note-first-elsewhere": "Draft in my own communities, note-first elsewhere", "note-first": "Note-first everywhere (I write, Chime In tidies)" };
const DISCOVERY = { "weekly": "Weekly", "daily": "Up to 3 a day", "off": "Off" };
const csrfFor = async (tok) => (await sha256hex("account:" + tok)).slice(0, 32);

export async function handleAccount(request, env, url, path, m) {
  if (!m) {
    if (request.method === "GET") return Response.redirect(url.origin + "/setup?next=account", 302);
    return json({ error: "signed_out", message: "You've been signed out. Reload the page to sign in again." }, 401);
  }
  if (path === "/account" && request.method === "GET") return accountPage(env, url, m);
  if (path === "/account/save" && request.method === "POST") return accountSave(request, env, url, m);
  return new Response("Not found", { status: 404 });
}

async function accountSave(request, env, url, m) {
  if (request.headers.get("origin") !== url.origin) return json({ error: "bad_origin" }, 403);
  if (request.headers.get("x-ci-csrf") !== (await csrfFor(m._setupTok))) return json({ error: "bad_token", message: "This page is out of date. Reload it and try again." }, 403);
  let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const errors = [];
  const inp = {};
  if (Array.isArray(b.channels)) inp.channels = b.channels.filter((p) => PLATFORMS.includes(p));
  if (Array.isArray(b.run_days)) inp.run_days = DAYS.filter((d) => b.run_days.includes(d));
  if (b.run_time !== undefined) { if (/^([01]\d|2[0-3]):[0-5]\d$/.test(s(b.run_time))) inp.run_time = s(b.run_time); else errors.push("Run time must look like 05:30."); }
  if (b.timezone !== undefined) { try { new Intl.DateTimeFormat("en-US", { timeZone: s(b.timezone) }); inp.timezone = s(b.timezone); } catch { errors.push("Unknown time zone: " + s(b.timezone).slice(0, 40)); } }
  if (b.max_items !== undefined) { const n = Math.round(Number(b.max_items)); if (n >= 1 && n <= 100) inp.max_items = n; else errors.push("Items a day must be between 1 and 100."); }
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
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  if (typeof b.share_rules === "boolean") await env.DB.prepare("UPDATE members SET share_rules=? WHERE id=?").bind(b.share_rules ? 1 : 0, m.id).run();
  return json({ ok: true, saved: new Date().toISOString() });
}

async function accountPage(env, url, m) {
  const db = env.DB;
  const { settings: st, updated } = await getSettings(env, m.id);
  const ext = await extStatus(env, m);
  const groups = (await db.prepare("SELECT channel, group_id, name, url, members FROM member_groups WHERE member_id=? ORDER BY channel, members DESC, name").bind(m.id).all()).results;
  const notes = (await db.prepare("SELECT file, content, updated FROM member_notes WHERE member_id=?").bind(m.id).all()).results;
  const share = !(m.share_rules === 0 || m.share_rules === "0");
  const nonce = rand(16);
  const csrf = await csrfFor(m._setupTok);

  const names = {};
  for (const g of groups) names[g.channel + "|" + g.group_id] = g.name;
  const caps = { ...DEFAULT_CAPS, ...(st.caps || {}) };
  const chOn = new Set(Array.isArray(st.channels) ? st.channels : []);
  const extCh = ext.channels || {};
  const shown = PLATFORMS.filter((p) => chOn.has(p) || extCh[p] || ((st.watch || {})[p] || []).length || ((st.home || {})[p] || []).length);
  const platformsShown = shown.length ? shown : PLATFORMS.slice(0, 4);

  // Channels table: the extension's own view, plus whether the daily run uses it.
  const chRows = PLATFORMS.map((p) => {
    const c = extCh[p] || {};
    const row = c.row || { channel: LABEL[p], account: "", status: "Off", found: "" };
    return `<tr><td><b>${esc(LABEL[p])}</b></td><td>${esc(row.account || "")}${c.home_id ? ` <span class="m">${esc(c.home_id)}</span>` : ""}</td><td><span class="pill ${row.status === "Ready" ? "ok" : row.status === "Off" ? "off" : "warn"}">${esc(row.status)}</span></td><td class="m">${esc(row.found || "")}</td>
<td><label class="sw"><input type="checkbox" data-k="channels" value="${p}"${chOn.has(p) ? " checked" : ""}> Use</label></td>
<td><label class="sw"><input type="checkbox" data-k="dms" value="${p}"${(st.dms || {})[p] ? " checked" : ""}${p === "youtube" ? " disabled title=\"YouTube has no DMs\"" : ""}> DMs</label></td>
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
<main id="acct" data-csrf="${esc(csrf)}">
<section class="lead"><div class="eye">Your account</div><h1>Chime In settings</h1>
<p class="big">Everything Chime In keeps for you, in one place. Changes here apply from the next daily run. You can also change any of it by asking Claude.</p>
<p class="m">Setup: <b>${esc(st.setup || "not started")}</b>${updated ? " · last changed " + esc(s(updated).slice(0, 16).replace("T", " ")) + " UTC" : ""}</p></section>

<section><h2>Channels</h2>
<p class="m">Sign-ins and accounts come from the Chime In extension in your browser (toolbar icon → Channels). "Use" decides whether the daily run includes the channel. Caps are the most items posted per day on that site.</p>
<div class="tw"><table><thead><tr><th>Channel</th><th>Account</th><th>Status</th><th>Found</th><th>Daily run</th><th>DMs</th><th>Cap</th></tr></thead><tbody>${chRows}</tbody></table></div>
${ext.connected ? `<p class="m">Browser: ${esc((ext.browsers[0] || {}).browser || "")} · extension ${esc((ext.browsers[0] || {}).version || "")} · last seen ${esc(s((ext.browsers[0] || {}).last_seen).slice(0, 16).replace("T", " "))} UTC</p>` : `<p class="warn">No browser connected yet. <a href="/setup">Set up the extension</a>.</p>`}</section>

<section><h2>Daily run</h2><div class="grid">
<label>Claude plan<select data-k="plan">${Object.keys(PLANS).map((p) => `<option${(st.plan || "Pro") === p || (s(st.plan).toLowerCase().replace(/\s/g, "") === p.toLowerCase().replace(/\s/g, "")) ? " selected" : ""}>${p}</option>`).join("")}</select></label>
<label>Start time<input type="time" data-k="run_time" value="${esc(st.run_time || "05:30")}"></label>
<label>Time zone<input type="text" data-k="timezone" value="${esc(st.timezone || "Europe/Rome")}"></label>
<label>Items in the daily list (at most)<input type="number" min="1" max="100" data-k="max_items" value="${esc(st.max_items || 15)}"></label>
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

<section><h2>Where Chime In listens</h2><p class="m">Watch as many as you like: Chime In checks them in rotation, so every one is covered every few days.</p><div class="lists">${listBlock("watch", "Watch", HINTS)}</div></section>

<section><h2>Sharing</h2><label class="sw"><input type="checkbox" data-k="share_rules"${share ? " checked" : ""}> Share the community rules Chime In reads with other Chime In members, so everyone follows them. Never your posts, DMs or anything about you.</label></section>

<section><h2>Your notes</h2><p class="m">What Chime In knows about your business and voice (SOT), today's drafts, and what was posted (History). To change them, ask Claude.</p>${noteBlock}</section>
</main>
<div class="bar"><span id="msg" class="m" role="status">No changes yet.</span><button type="button" class="btn" id="save" disabled>Save changes</button></div>`;

  return new Response(shell("Your Chime In", body, nonce), {
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    },
  });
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
input[type=text],input[type=time],input[type=number],select,textarea{font:inherit;font-weight:400;padding:9px 11px;border:1px solid #DDD5C9;border-radius:10px;background:#fff;color:#1C1A17;width:100%}
input.num{width:72px}textarea{resize:vertical}input[type=checkbox]{width:17px;height:17px;accent-color:#C2410C}
.days{display:flex;flex-wrap:wrap;gap:8px}.chip{border:1px solid #DDD5C9;border-radius:999px;padding:4px 12px;margin:0}
.lists{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px;margin-top:10px}
.plist{border:1px solid #F0EBE3;border-radius:12px;padding:12px 14px}.plist ul{list-style:none;margin:0 0 8px;padding:0;max-height:260px;overflow:auto}
.plist li{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:5px 0;border-bottom:1px solid #F6F2EC;font-size:14px}
.x{border:none;background:none;color:#9A3412;font-size:18px;cursor:pointer;padding:0 6px}.add{display:flex;flex-wrap:wrap;gap:6px}.add select{flex:1 1 100%}.add input{flex:1}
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
  var o={channels:[],run_days:[],dms:{},caps:{},home:{},watch:{}};
  q('[data-k]').forEach(function(el){var k=el.dataset.k;
    if(k==='channels'||k==='run_days'){if(el.checked)o[k].push(el.value);}
    else if(k==='dms'){if(!el.disabled)o.dms[el.value]=el.checked;}
    else if(k==='caps'){o.caps[el.dataset.p]=Number(el.value);}
    else if(el.type==='checkbox'){o[k]=el.checked;}
    else{o[k]=el.value;}});
  q('.plist').forEach(function(box){o[box.dataset.kind][box.dataset.p]=Array.prototype.map.call(box.querySelectorAll('li'),function(li){return li.dataset.id});});
  return o;}
save.addEventListener('click',function(){save.disabled=true;msg.textContent='Saving…';
  fetch('/account/save',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':root.dataset.csrf},body:JSON.stringify(collect())})
  .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})})
  .then(function(x){if(x.ok){dirty=false;msg.textContent='Saved. It applies from the next daily run.';}else{save.disabled=false;msg.textContent=(x.j&&x.j.message)||'Could not save. Try again.';}})
  .catch(function(){save.disabled=false;msg.textContent='Could not save (no connection). Try again.';});});
window.addEventListener('beforeunload',function(e){if(dirty){e.preventDefault();e.returnValue='';}});
})();
</script></body></html>`;
}
