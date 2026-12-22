// Your groups (0.8.5, Chime In spec §2): the member confirms a short list of Skool and Facebook groups once, and every
// run reads those first. Spare room still goes to the best automatic picks (src/groupfit.js), as before.
// Saved in member_settings: confirmed[p] = [group ids] (at most CONFIRM_MAX a site), confirmed_names[p][id] = name,
// groups_confirmed_at. A confirmed group that disappears from their joined-groups list is unconfirmed by autoPick
// and named once in the next run email (confirmed_lost). With nothing confirmed, runs work exactly as before.
import { deadName } from "./groupfit.js";

const s = (x) => (x == null ? "" : String(x));
export const CONFIRM_SITES = ["skool", "facebook"];
export const CONFIRM_MAX = 7; // keeps runs within Facebook's reading time and the slow-down limits
export const SUGGEST_N = 10;
const SITE_LABEL = { skool: "Skool", facebook: "Facebook" };

export function whyLine(fit, found) {
  const f = Number(fit);
  const base = !Number.isFinite(f) || f < 0 ? "Not checked against your themes yet" : f >= 8 ? "Strong match for your themes (" + f + "/10)" : f >= 6 ? "Good match for your themes (" + f + "/10)" : f >= 4 ? "Some overlap with your themes (" + f + "/10)" : "Weak match for your themes (" + f + "/10)";
  return base + (found > 0 ? " · gave you " + found + " card" + (found === 1 ? "" : "s") + " so far" : "");
}

// The picker's data: per site, the top SUGGEST_N groups (best fit first) plus anything already confirmed; or, with q,
// up to 20 groups whose name matches (the "Show more groups" search over the full list).
export async function groupChoices(env, m, st, { site = "", q = "" } = {}) {
  const db = env.DB;
  const out = { max: CONFIRM_MAX, sites: {} };
  const conf = (st && st.confirmed) || {};
  const found = new Map((((await db.prepare("SELECT platform, group_id, COALESCE(found,0) AS found FROM member_sweeps WHERE member_id=?").bind(m.id).all().catch(() => ({ results: [] }))).results) || []).map((r) => [r.platform + "|" + r.group_id, +r.found || 0]));
  for (const p of CONFIRM_SITES) {
    if (site && site !== p) continue;
    const mine = new Set((conf[p] || []).map(String));
    const row = (g) => ({ id: s(g.group_id), name: s(g.name) || s(g.group_id), members: +g.members || 0, why: whyLine(g.fit, found.get(p + "|" + g.group_id) || 0), confirmed: mine.has(s(g.group_id)) });
    const total = ((await db.prepare("SELECT COUNT(*) AS n FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0").bind(m.id, p).first().catch(() => null)) || {}).n || 0;
    if (q) {
      const rows = ((await db.prepare("SELECT group_id, name, members, fit FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0 AND name LIKE ? ORDER BY fit DESC, members DESC, name LIMIT 20").bind(m.id, p, "%" + s(q).slice(0, 60).replace(/[%_]/g, "") + "%").all().catch(() => ({ results: [] }))).results) || [];
      out.sites[p] = { label: SITE_LABEL[p], total, groups: rows.map(row) };
      continue;
    }
    const top = ((await db.prepare("SELECT group_id, name, members, fit FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0 ORDER BY fit DESC, members DESC, name LIMIT 60").bind(m.id, p).all().catch(() => ({ results: [] }))).results) || [];
    const picked = top.filter((g) => !deadName(g.name)).slice(0, SUGGEST_N);
    const have = new Set(picked.map((g) => s(g.group_id)));
    const missing = [...mine].filter((id) => !have.has(id));
    if (missing.length) {
      const extra = ((await db.prepare(`SELECT group_id, name, members, fit FROM member_groups WHERE member_id=? AND channel=? AND group_id IN (${missing.map(() => "?").join(",")})`).bind(m.id, p, ...missing).all().catch(() => ({ results: [] }))).results) || [];
      picked.unshift(...extra);
    }
    out.sites[p] = { label: SITE_LABEL[p], total, groups: picked.map(row) };
  }
  out.confirmed_at = s(st && st.groups_confirmed_at);
  return out;
}

// Pure: apply a confirmed list to the settings. Returns { st, error }.
export function applyConfirmed(st0, body, known) {
  const st = JSON.parse(JSON.stringify(st0 || {}));
  for (const k of ["confirmed", "confirmed_names", "watch", "keep_watch", "unwatch"]) st[k] = st[k] || {};
  for (const p of CONFIRM_SITES) {
    if (!Array.isArray(body && body[p])) continue;
    const ids = [...new Set(body[p].map(String))].filter((id) => known[p] && known[p].has(id));
    if (ids.length > CONFIRM_MAX) return { st: st0, error: `Pick at most ${CONFIRM_MAX} ${SITE_LABEL[p]} groups.` };
    const before = (st.confirmed[p] || []).map(String);
    st.confirmed[p] = ids;
    st.confirmed_names[p] = Object.fromEntries(ids.map((id) => [id, known[p].get(id)]));
    // Confirmed = watched and kept (their own word); unconfirming leaves it to the automatic picks, not unwatched.
    st.watch[p] = [...new Set(ids.concat((st.watch[p] || []).map(String)))];
    st.keep_watch[p] = [...new Set(ids.concat((st.keep_watch[p] || []).map(String).filter((id) => !before.includes(id) || ids.includes(id))))];
    st.unwatch[p] = (st.unwatch[p] || []).map(String).filter((id) => !ids.includes(id));
  }
  st.groups_confirmed_at = new Date().toISOString();
  return { st, error: "" };
}

export async function saveConfirmed(env, m, st0, body) {
  const known = {};
  for (const p of CONFIRM_SITES) {
    if (!Array.isArray(body && body[p])) continue;
    const ids = [...new Set(body[p].map(String))].slice(0, 50);
    known[p] = new Map();
    if (!ids.length) continue;
    const rows = ((await env.DB.prepare(`SELECT group_id, name FROM member_groups WHERE member_id=? AND channel=? AND group_id IN (${ids.map(() => "?").join(",")})`).bind(m.id, p, ...ids).all()).results) || [];
    for (const r of rows) known[p].set(s(r.group_id), s(r.name));
  }
  const { st, error } = applyConfirmed(st0, body, known);
  if (error) return { ok: false, message: error };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(st), new Date().toISOString()).run();
  return { ok: true, confirmed: st.confirmed };
}

// Within each site's rotation: confirmed groups first (read every run), then the rest in their usual order.
export function confirmedFirst(list, st) {
  const c = (st && st.confirmed) || {};
  const rank = (x) => ((c[x.platform] || []).map(String).includes(String(x.id)) ? 0 : 1);
  return list.map((x, i) => [x, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((a) => a[0]);
}

// The picker (setup step 5 and the Targets page). Needs a container: <div class="mg" data-csrf="…" data-where="…">.
export const MYGROUPS_CSS = `.mg{margin:18px 0}.mg h2{margin:0 0 4px}.mg .mgs{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px;margin-top:12px}.mg .mgsite{border:1px solid #E9E3DA;border-radius:12px;padding:12px 14px;background:#fff}.mg .mgsite h3{margin:0 0 8px;font-size:17px;display:flex;justify-content:space-between}.mg .mgsite h3 span{font-weight:500;color:#6B645B;font-size:14px}.mg label.mgr{display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-top:1px solid #F1ECE4;cursor:pointer}.mg label.mgr:first-of-type{border-top:0}.mg label.mgr input{margin-top:4px}.mg .mgn{font-weight:600;line-height:1.3}.mg .mgw{font-size:13.5px;color:#6B645B}.mg .mgmore{margin-top:8px;display:flex;gap:6px}.mg .mgmore input{flex:1;min-width:0;padding:6px 10px;border:1px solid #DDD5C9;border-radius:8px;font:inherit;font-size:15px}.mg .mgbar{margin-top:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}.mg .mgbar button{background:#C2410C;color:#fff;border:0;border-radius:10px;padding:10px 18px;font:inherit;font-weight:700;cursor:pointer}.mg .mgbar button[disabled]{opacity:.5;cursor:default}.mg .mgbtn2{background:#fff!important;color:#1C1A17!important;border:1px solid #DDD5C9!important;font-weight:600!important;padding:6px 12px!important}`;
export const MYGROUPS_JS = `(function(){document.querySelectorAll('.mg').forEach(function(box){
var csrf=box.dataset.csrf,max=7,picked={},names={};
function h(t){return String(t==null?'':t).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function count(p){return Object.keys(picked[p]||{}).length;}
function row(p,g){return '<label class="mgr"><input type="checkbox" data-p="'+p+'" value="'+h(g.id)+'"'+((picked[p]||{})[g.id]?' checked':'')+'><span><span class="mgn">'+h(g.name)+'</span><br><span class="mgw">'+(g.members?Number(g.members).toLocaleString()+' members · ':'')+h(g.why)+'</span></span></label>';}
function head(p,label){return label+'<span id="mgc-'+p+'">'+count(p)+' of '+max+' picked</span>';}
function draw(d){max=d.max||7;var html='',any=false;['facebook','skool'].forEach(function(p){var S=d.sites[p];if(!S||!S.groups.length)return;any=true;picked[p]=picked[p]||{};S.groups.forEach(function(g){names[p+'|'+g.id]=g.name;if(g.confirmed)picked[p][g.id]=1;});
html+='<div class="mgsite" data-site="'+p+'"><h3>'+head(p,h(S.label))+'</h3><div class="mgl">'+S.groups.map(function(g){return row(p,g);}).join('')+'</div>'+(S.total>S.groups.length?'<div class="mgmore"><input type="search" placeholder="Show more groups: search your '+S.total+' '+h(S.label)+' groups" data-p="'+p+'"><button type="button" class="mgbtn2" data-find="'+p+'">Search</button></div>':'')+'</div>';});
box.querySelector('.mgs').innerHTML=any?html:'<p class="m">Chime In hasn\\u2019t read your Skool or Facebook groups list yet. It does that when those sites are switched on; come back after your first run.</p>';box.querySelector('.mgbar').hidden=!any;}
function upd(){['facebook','skool'].forEach(function(p){var e=box.querySelector('#mgc-'+p);if(e)e.textContent=count(p)+' of '+max+' picked';});box.querySelector('.mgsave').disabled=false;box.querySelector('.mgmsg').textContent='';}
box.addEventListener('change',function(e){var c=e.target;if(!c.dataset||!c.dataset.p)return;var p=c.dataset.p;picked[p]=picked[p]||{};if(c.checked){if(count(p)>=max){c.checked=false;box.querySelector('.mgmsg').textContent='At most '+max+' groups per site: untick one first.';return;}picked[p][c.value]=1;}else delete picked[p][c.value];upd();});
box.addEventListener('click',function(e){var b=e.target.closest('[data-find]');if(!b)return;var p=b.dataset.find,inp=box.querySelector('.mgmore input[data-p="'+p+'"]');var q=(inp.value||'').trim();if(!q)return;fetch('/account/groups?site='+p+'&q='+encodeURIComponent(q),{headers:{'x-ci-csrf':csrf}}).then(function(r){return r.json();}).then(function(d){var S=d.sites&&d.sites[p];var l=box.querySelector('.mgsite[data-site="'+p+'"] .mgl');if(!S||!S.groups.length){box.querySelector('.mgmsg').textContent='No '+p+' group matches \\u201c'+q+'\\u201d.';return;}var have={};l.querySelectorAll('input').forEach(function(i){have[i.value]=1;});S.groups.forEach(function(g){if(!have[g.id])l.insertAdjacentHTML('beforeend',row(p,g));});});});
box.querySelector('.mgsave').addEventListener('click',function(){var b=this;b.disabled=true;var body={};['facebook','skool'].forEach(function(p){if(picked[p])body[p]=Object.keys(picked[p]);});fetch('/account/groups/confirm',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':csrf},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){var m=box.querySelector('.mgmsg');if(d&&d.ok){m.textContent='Saved. Chime In reads these every day, first.';}else{m.textContent=(d&&d.message)||'Couldn\\u2019t save just now. Try again.';b.disabled=false;}}).catch(function(){box.querySelector('.mgmsg').textContent='Couldn\\u2019t save just now. Try again.';b.disabled=false;});});
fetch('/account/groups',{headers:{'x-ci-csrf':csrf}}).then(function(r){return r.json();}).then(draw).catch(function(){box.querySelector('.mgs').innerHTML='<p class="m">Couldn\\u2019t load your groups just now. Reload the page to try again.</p>';});
});})();`;
export function myGroupsBox(csrf, where = "targets") {
  return `<section class="mg" data-csrf="${s(csrf).replace(/"/g, "&quot;")}" data-where="${where}"><h2>Your groups</h2><p class="m">Tick 5 to 7 groups per site where your customers ask questions. Chime In reads these every day, first. Best fits for your themes are on top; you can change this any time on the Targets page.</p><div class="mgs"><p class="m">Loading your groups…</p></div><div class="mgbar" hidden><button type="button" class="mgsave" disabled>Save my groups</button><span class="m mgmsg" role="status"></span></div></section>`;
}

// Weekly group review (22 Dec, Christopher: "a pop-up that says 'We found new groups for you', then a list, all
// checked, with Add All; you can uncheck some if you don't want them"). Once a week at most, only when there's
// something new: on-theme Skool and Facebook groups they've joined that Chime In doesn't read yet, never offered
// before and never unticked by them. Added ones become their own ticks; unticked ones are never offered again;
// "Not now" asks again next week.
export const REVIEW_EVERY_DAYS = 7;
export const REVIEW_MAX = 8;
const REVIEW_MIN = { facebook: 4, skool: 5 };
const FB_OWN_MAX = 15; // every watched Facebook group is read each run: keep their own Facebook ticks within the auto cap
export async function groupReview(env, m, st, nowMs = Date.now()) {
  const last = Date.parse(s(st && st.groups_review_at)) || 0;
  if (last && nowMs - last < REVIEW_EVERY_DAYS * 864e5) return { due: false, groups: [] };
  const seen = (p) => new Set([].concat(((st.watch || {})[p]) || [], ((st.unwatch || {})[p]) || [], ((st.groups_reviewed || {})[p]) || [], ((st.home || {})[p]) || []).map(String));
  const found = new Map((((await env.DB.prepare("SELECT platform, group_id, COALESCE(found,0) AS found FROM member_sweeps WHERE member_id=?").bind(m.id).all().catch(() => ({ results: [] }))).results) || []).map((r) => [r.platform + "|" + r.group_id, +r.found || 0]));
  const out = [];
  for (const p of CONFIRM_SITES) {
    if (p === "facebook" && (((st.keep_watch || {}).facebook) || []).length >= FB_OWN_MAX) continue;
    const skip = seen(p);
    const rows = ((await env.DB.prepare("SELECT group_id, name, members, fit FROM member_groups WHERE member_id=? AND channel=? AND COALESCE(admin,0)=0 AND fit>=? ORDER BY imported_at DESC, fit DESC, members DESC LIMIT 80").bind(m.id, p, REVIEW_MIN[p]).all().catch(() => ({ results: [] }))).results) || [];
    for (const g of rows) if (!skip.has(s(g.group_id)) && !deadName(g.name)) out.push({ channel: p, label: SITE_LABEL[p], id: s(g.group_id), name: s(g.name) || s(g.group_id), members: +g.members || 0, fit: +g.fit, why: whyLine(g.fit, found.get(p + "|" + g.group_id) || 0) });
  }
  out.sort((a, b) => b.fit - a.fit || b.members - a.members);
  const groups = out.slice(0, REVIEW_MAX);
  return { due: groups.length > 0, groups };
}
// Pure: body = { add: [{channel,id}], skip: [{channel,id}], later: bool }.
export function applyReview(st0, body, nowIso = new Date().toISOString()) {
  const st = JSON.parse(JSON.stringify(st0 || {}));
  for (const k of ["watch", "keep_watch", "unwatch", "groups_reviewed"]) st[k] = st[k] || {};
  const list = (x) => (Array.isArray(x) ? x : []).filter((g) => g && CONFIRM_SITES.includes(s(g.channel)) && s(g.id)).slice(0, 50);
  if (!(body && body.later)) {
    for (const g of list(body && body.add)) {
      const p = s(g.channel), id = s(g.id);
      st.watch[p] = [...new Set(((st.watch[p]) || []).map(String).concat(id))];
      st.keep_watch[p] = [...new Set(((st.keep_watch[p]) || []).map(String).concat(id))];
      st.unwatch[p] = ((st.unwatch[p]) || []).map(String).filter((x) => x !== id);
      st.groups_reviewed[p] = [...new Set(((st.groups_reviewed[p]) || []).map(String).concat(id))].slice(-500);
    }
    for (const g of list(body && body.skip)) {
      const p = s(g.channel), id = s(g.id);
      st.unwatch[p] = [...new Set(((st.unwatch[p]) || []).map(String).concat(id))].slice(-500);
      st.watch[p] = ((st.watch[p]) || []).map(String).filter((x) => x !== id);
      st.groups_reviewed[p] = [...new Set(((st.groups_reviewed[p]) || []).map(String).concat(id))].slice(-500);
    }
  }
  st.groups_review_at = nowIso;
  return st;
}
export async function saveReview(env, m, st0, body) {
  const st = applyReview(st0, body);
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(st), new Date().toISOString()).run();
  const n = ((body && body.add) || []).length;
  return { ok: true, added: n, message: body && body.later ? "OK, we'll show you new groups next week." : n ? `${n === 1 ? "This group" : "These " + n + " groups"} will be added to your next run.` : "OK, none added." };
}
const escH = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function reviewDialog(rv) {
  if (!rv || !rv.due || !rv.groups.length) return "";
  const rows = rv.groups.map((g) => `<label class="mgr"><input type="checkbox" checked data-ch="${escH(g.channel)}" value="${escH(g.id)}"><span><span class="mgn">${escH(g.name)}</span><br><span class="mgw">${escH(g.label)}${g.members ? " · " + Number(g.members).toLocaleString("en-US") + " members" : ""} · ${escH(g.why)}</span></span></label>`).join("");
  return `<dialog id="mg-review" class="dlg mg"><h2>We found new groups for you</h2><p class="m">Groups you've joined where your customers may be asking questions. Chime In doesn't read them yet. Untick any you don't want. The ones you add are read from your next run, not today's list.</p><div class="mgl">${rows}</div><div class="mgbar"><button type="button" class="mgsave" id="mgr-add">Add all</button><button type="button" class="mgbtn2" id="mgr-later">Not now</button><span class="m mgmsg" id="mgr-msg" role="status"></span></div></dialog>`;
}
export const REVIEW_JS = `(function(){var d=document.getElementById('mg-review');if(!d||!d.showModal)return;var a=document.getElementById('mgr-add'),csrf=(document.getElementById('acct')||{}).dataset;csrf=csrf&&csrf.csrf;
function boxes(){return [].slice.call(d.querySelectorAll('input[type=checkbox]'));}
function label(){var all=boxes(),n=all.filter(function(b){return b.checked}).length;a.textContent=n===all.length?'Add all':n?'Add '+n+' group'+(n===1?'':'s'):'Add none';}
d.addEventListener('change',label);
function send(body){a.disabled=true;document.getElementById('mgr-later').disabled=true;fetch('/account/groups/review',{method:'POST',headers:{'content-type':'application/json','x-ci-csrf':csrf},body:JSON.stringify(body)}).then(function(r){return r.json()}).then(function(x){document.getElementById('mgr-msg').textContent=(x&&x.message)||'';setTimeout(function(){d.close();},2800);}).catch(function(){a.disabled=false;document.getElementById('mgr-later').disabled=false;document.getElementById('mgr-msg').textContent='Couldn\\u2019t save just now. Try again.';});}
a.addEventListener('click',function(){var add=[],skip=[];boxes().forEach(function(b){(b.checked?add:skip).push({channel:b.dataset.ch,id:b.value});});send({add:add,skip:skip});});
document.getElementById('mgr-later').addEventListener('click',function(){send({later:true});});
d.addEventListener('cancel',function(e){e.preventDefault();send({later:true});});
try{d.showModal();}catch(e){}})();`;
