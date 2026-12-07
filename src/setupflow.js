// ---------- Setup steps on the web, after Channels ----------
// 4. Daily run & safety (/setup/run): Claude plan, run days and time, the account-risk message. Caps keep their defaults (changed on /account).
// 3. Settings (/setup/run), 4. Targeting (/setup/focus), 5. Wait or go now (/setup/launch), then the app opens (/account). No Claude steps since 7 Dec 2026. Old /setup/claude and /setup/start links open the app.
// Everything here is saved to the same settings Claude and the settings page (/account) use, and stays editable there.

import { installShell, htmlResponse, header, isPhone, phoneNotice } from "./ext.js";
import { getSettings, cleanSettings, extStatus, todayPlan, nextRunText } from "./beta.js";
import { startSweep } from "./sweep.js";
import { PLATFORMS, LABEL, DEFAULT_CAPS, PLANS, csrfFor } from "./account.js";

const s = (v) => (v === undefined || v === null ? "" : String(v));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
// Opens the Claude desktop app, not claude.ai in the browser: the daily run must be created in the app so it is
// tied to this computer and can use Chrome (a task created in a browser chat runs in the cloud without Chrome).
const START_SETUP = "claude://claude.ai/new?q=" + encodeURIComponent("Start Chime In");
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PLAN_NOTE = { "Pro": "up to 40 items a day", "Max 5x": "up to 80 a day", "Max 20x": "up to 120 a day", "Team": "as Pro", "Enterprise": "as Pro", "Free": "run by hand only" };

const steps = (on) => `<div class="steps">${["Extension", "Channels", "Settings", "Targeting", "Wait or go now"].map((t, i) => i + 1 < on ? `<span class="done">✓ ${i + 1}. ${t}</span>` : i + 1 === on ? `<span class="on">${i + 1}. ${t}</span>` : `<span>${i + 1}. ${t}</span>`).join("")}</div>`;

const EXTRA_CSS = `<style>
.form{flex:999 1 520px;display:flex;flex-direction:column;gap:22px}
.box{border:1px solid var(--line);border-radius:16px;padding:20px 22px;display:flex;flex-direction:column;gap:12px}
.box h3{font-size:19px}
label.f{display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:600;color:var(--body)}
select,input[type=time],input[type=text],input[type=number]{font:inherit;font-size:16px;padding:10px 12px;border:1px solid #DDD5C9;border-radius:10px;background:#fff;color:var(--ink)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}
.days{display:flex;flex-wrap:wrap;gap:8px}.chip{display:flex;align-items:center;gap:6px;border:1px solid #DDD5C9;border-radius:999px;padding:6px 14px;font-size:15px;cursor:pointer}
.chip input,.ack input{accent-color:var(--acc);width:17px;height:17px}
.caps{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}.caps label{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:15px}.caps input{width:72px}
.risk{background:var(--soft);border-radius:14px;padding:18px 20px;font-size:15px;color:var(--body)}.risk ul{margin:8px 0;padding-left:20px}.risk li{margin:4px 0}
.ack{display:flex;gap:10px;align-items:flex-start;font-weight:600}
.two{margin:4px 0 0;padding-left:22px;display:flex;flex-direction:column;gap:18px;font-size:16px}.two li p{margin:0 0 8px}.btn.ghost{background:transparent;color:var(--acc);border:1.5px solid var(--acc)}
.promise{display:flex;gap:12px;align-items:center;background:#EAF6EE;border:1.5px solid #2E7D4F;color:#1E5C38;border-radius:14px;padding:14px 18px;font-size:17px;font-weight:700;max-width:640px}.promise .i{font-size:22px;line-height:1}
.err{background:#FDF0E7;color:#9A3412;border-radius:12px;padding:12px 16px;font-weight:600}
ol.big{line-height:1.7;padding-left:22px;margin:0}
.copy{border:1px solid #DDD5C9;background:#fff;border-radius:8px;padding:4px 10px;font:600 13px Inter,sans-serif;cursor:pointer;margin-left:6px}
</style>`;

// Same-site check. These pages send no referrer, so Chrome reports a form's origin as "null"; that's fine
// because every write also needs the page's own token. A different site's origin is refused.
const sameOrigin = (request, url) => { const o = request.headers.get("origin"); return !o || o === "null" || o === url.origin; };
export async function handleSetupFlow(request, env, url, path, m) {
  if (!m) return Response.redirect(url.origin + "/setup", 302);
  if (request.method === "GET" && path !== "/setup/status" && isPhone(request)) return phoneNotice(url.origin, m.email);
  if (path === "/setup/focus" && request.method === "POST") return saveFocus(request, env, url, m);
  if (path === "/setup/focus") return focusPage(env, url, m, "");
  if (path === "/setup/suggest" && request.method === "POST") return suggestThemes(request, env, url, m);
  if (path === "/setup/run" && request.method === "POST") return saveRun(request, env, url, m);
  if (path === "/setup/run") return runPage(env, url, m, "");
  // 7 Dec 2026: Chime In runs in the app, with no Claude steps. Old links to them open the app.
  if (path === "/setup/claude" || path === "/setup/start") return Response.redirect(url.origin + "/account#list", 302);
  if (path === "/setup/launch" && request.method === "POST") return launchNow(request, env, url, m);
  if (path === "/setup/launch") return launchPage(env, url, m);
  if (path === "/setup/status") {
    // Has this member's Claude connected yet? (Claude gets a token when they approve.)
    return new Response(JSON.stringify({ connected: await claudeConnected(env, m) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  return new Response("Not found", { status: 404 });
}

async function runPage(env, url, m, error, typed) {
  const { settings: st } = await getSettings(env, m.id);
  const ext = await extStatus(env, m);
  const v = typed || {};
  const on = PLATFORMS.filter((p) => (ext.channels[p] || {}).enabled);
  const caps = { ...DEFAULT_CAPS, ...(st.caps || {}), ...(v.caps || {}) };
  const plan = v.plan || (PLANS[st.plan] ? st.plan : "Pro");
  const days = v.run_days || (Array.isArray(st.run_days) && st.run_days.length ? st.run_days : DAYS);
  const time = v.run_time || st.run_time || "05:30";
  const tz = v.timezone || st.timezone || "";
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(3)}
<main>
<form class="form" method="post" action="/setup/run">
<input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}">
<div class="eye">Step 3 of 5</div>
<h1>Your settings</h1>
<p class="big">When Chime In looks for conversations, and how much it may post. You can change all of this later on your settings page.</p>
<p class="promise" role="note"><span class="i" aria-hidden="true">🔒</span><span>Chime In will NEVER post without your explicit approval.</span></p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<div class="box"><h3>How much each day</h3>
<p class="m">How many conversations Chime In finds for you each day. You can change this any time.</p>
<div class="days">${[["light", "Light", "up to 15 a day"], ["medium", "Medium", "up to 30 a day"], ["heavy", "Heavy", "up to 50 a day"]].map(([k, l, d]) => `<label class="chip"><input type="radio" name="usage" value="${k}"${(v.usage || st.usage || "medium") === k ? " checked" : ""}> <b>${l}</b>&nbsp;${d}</label>`).join("")}</div></div>
<div class="box"><h3>When it runs</h3>
<div class="days">${DAYS.map((d) => `<label class="chip"><input type="checkbox" name="day" value="${d}"${days.map((x) => s(x).slice(0, 3).toLowerCase()).includes(d.toLowerCase()) ? " checked" : ""}> ${d}</label>`).join("")}</div>
<div class="grid2"><label class="f">Start time<input type="time" name="run_time" value="${esc(time)}" required></label>
<label class="f">Time zone<input type="text" name="timezone" id="tz" value="${esc(tz)}" placeholder="Europe/Rome" required></label></div>
<p class="m">Early morning works best: your list is ready when you start your day. Your computer needs to be on and awake at that time, with Chrome open: your Chime In extension does the reading.</p></div>
<div class="box"><h3>A quick, honest word about your accounts</h3>
<div class="risk"><p>Facebook, Instagram, LinkedIn, YouTube, Substack and Skool all watch for automated activity. If a platform thinks an account is acting like a bot, it can temporarily block you from commenting or messaging, remove posts, or in rare cases restrict the account. Big communities also remove posts that look AI-written. Here's how Chime In keeps that risk low:</p>
<ul><li><b>Nothing goes out without your yes.</b> You see the exact text first.</li>
<li><b>It works in your own browser, like you would:</b> one page at a time, at a human pace, minutes apart.</li>
<li><b>Daily caps per site</b>, low by default. You can lower them any time on your settings page.</li>
<li><b>It never joins groups, follows people or starts DMs.</b> It only replies to people who wrote to you first.</li>
<li><b>It reads and follows each community's rules</b> and only promotes where and when they allow.</li>
<li><b>It writes from your own words</b> and checks every draft for things that sound like AI.</li>
<li><b>It stops at the first warning</b> (a rate limit, "action blocked" or a CAPTCHA) and tells you.</li></ul></div>
<label class="ack"><input type="checkbox" name="risk_ok" value="1" required${st.risk_ok ? " checked" : ""}> I understand, and my accounts are my responsibility.</label></div>
<div class="row"><button class="btn" type="submit">Save and continue</button></div>
</form>
<aside><h3 style="font-size:20px">What happens next</h3>
<div class="st"><span class="n">4</span><div><p>Targeting</p><p>Your own communities and the themes you help with.</p></div></div>
<div class="st"><span class="n">5</span><div><p>Wait or go now</p><p>Your first run happens at your run time, or start it right away.</p></div></div></aside>
</main>${EXTRA_CSS}`;
  // Fill in the time zone from this browser if none is saved.
  const js = `(function(){var t=document.getElementById('tz');if(t&&!t.value){try{t.value=Intl.DateTimeFormat().resolvedOptions().timeZone||'';}catch(e){}}})();`;
  return htmlResponse(installShell("Your daily run · Chime In", body, nonce, js), nonce, error ? 400 : 200);
}

async function saveRun(request, env, url, m) {
  if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 });
  const f = await request.formData();
  if (s(f.get("csrf")) !== (await csrfFor(m._setupTok))) return Response.redirect(url.origin + "/setup/run", 303);
  const plan = PLANS[s(f.get("plan"))] ? s(f.get("plan")) : "Pro";
  const usage = ["light", "medium", "heavy"].includes(s(f.get("usage"))) ? s(f.get("usage")) : "medium";
  const run_days = DAYS.filter((d) => f.getAll("day").includes(d));
  const run_time = s(f.get("run_time"));
  const timezone = s(f.get("timezone")).trim();
  const caps = {};
  for (const p of PLATFORMS) { const v = f.get("cap_" + p); if (v !== null && v !== "") caps[p] = Math.max(0, Math.min(50, Math.round(Number(v)) || 0)); }
  const typed = { plan, run_days, run_time, timezone, caps, usage };
  let tzOk = true; try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { tzOk = false; }
  if (!run_days.length) return runPage(env, url, m, "Pick at least one day.", typed);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(run_time)) return runPage(env, url, m, "Start time must look like 05:30.", typed);
  if (!timezone || !tzOk) return runPage(env, url, m, "That time zone isn't recognised. Use a name like Europe/Rome or America/New_York.", typed);
  if (!f.get("risk_ok")) return runPage(env, url, m, "Please read the note about your accounts and tick the box.", typed);
  const { settings: cur } = await getSettings(env, m.id);
  const p = PLANS[plan];
  const clean = cleanSettings({ plan, groups_per_run: p.groups_per_run, threads_per_group: p.threads_per_group, max_items: p.max_items, run_days, run_time, timezone, caps, push: cur.push === false ? false : true, risk_ok: new Date().toISOString().slice(0, 10) });
  const USE = { light: { max: 15, caps: { skool: 6, facebook: 4, linkedin: 3, instagram: 3, youtube: 3, substack: 3 } }, medium: { max: 30, caps: { skool: 12, facebook: 8, linkedin: 6, instagram: 6, youtube: 5, substack: 5 } }, heavy: { max: 50, caps: { skool: 20, facebook: 12, linkedin: 10, instagram: 10, youtube: 8, substack: 8 } } }[usage];
  // The daily run happens in the app (extension + Chime In), started by Chime In's timer at the run time.
  const next = { ...cur, ...clean, usage, max_items: USE.max, caps: { ...(cur.caps || {}), ...USE.caps, ...caps }, app_run: true };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  return Response.redirect(url.origin + "/setup/focus", 303);
}

async function claudePage(env, url, m) {
  const nonce = rand(16);
  const mcp = url.origin + "/mcp";
  // Claude's own link that opens "Add custom connector" with the name and address filled in
  // (https://claude.com/docs/connectors/building/directory-vs-custom), so the connector is called "Chime In".
  const addLink = "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=" + encodeURIComponent("Chime In") + "&connectorUrl=" + encodeURIComponent(mcp);
  const body = `${header(m.email)}
${steps(5)}
<main>
<section class="lead"><div class="eye">Step 5 of 6</div>
<h1>Add Chime In to Claude</h1>
<p class="big">One custom connector, so Claude can find conversations and draft replies for you.</p>
<div class="row"><a class="btn" href="${esc(addLink)}" target="_blank" rel="noopener">Add Chime In to Claude</a></div>
<p class="m" id="waiting" style="max-width:560px">Click <b>Add</b>, then <b>Connect</b> and approve. This page moves on by itself once Claude is connected. Don't see Connect? It's under Customize → Connectors → Chime In.</p>

<p class="m">Change anything later on <a href="/account">your settings page</a>.</p></section>
<aside><h3 style="font-size:20px">Done so far</h3>
<div class="st"><span class="n">✓</span><div><p>Extension and channels</p><p>Connected in this browser.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Your daily run</p><p>Plan, times, caps and the account note are saved.</p></div></div></aside>
</main>${EXTRA_CSS}`;
  const js = `(function(){
function done(){location.href='/setup/start';}
var n=0;function poll(){fetch('/setup/status').then(function(r){return r.json()}).then(function(j){if(j.connected)done();else if(++n<400)setTimeout(poll,3000);}).catch(function(){if(++n<400)setTimeout(poll,5000);});}poll();
})();
(function(){var b=document.getElementById('cp');if(b)b.addEventListener('click',function(){navigator.clipboard.writeText(document.getElementById('mcp').textContent).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1500)})});})();`;
  return htmlResponse(installShell("Add Chime In to Claude", body, nonce, js), nonce);
}

async function claudeConnected(env, m) {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE member_id=?").bind(m.id).first();
  return !!(row && row.n);
}

// Step 6: Claude is connected. One button: a new Claude chat with "Start Chime In" typed in.
async function startPage(env, url, m) {
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(6)}
<main>
<section class="lead"><div class="eye">Step 6 of 6</div>
<h1>You're ready</h1>
<p class="ok" style="align-self:flex-start">✓ Chime In is connected to Claude</p>
<p class="big">Two quick things in Claude, and you're done. Your first run then finds where to listen and learns how you write.</p>
<p class="promise" role="note"><span class="i" aria-hidden="true">🔒</span><span>Chime In will NEVER post without your explicit approval.</span></p>
<ol class="two">
<li><p><b>Let Chime In work while you sleep.</b> Your morning run can't stop to ask you. In Claude's connector settings, click <b>Chime In</b>, and set its tools to <b>Always allow</b>.</p>
<p><a class="btn ghost" href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">Open connector settings</a></p></li>
<li><p><b>Start Chime In in the Claude app.</b> Claude sets up your daily run for you. It must be the Claude app on this computer, not claude.ai in your browser, so your daily run can use Chrome.</p>
<div class="row"><a class="btn" href="${START_SETUP}">Open the Claude app</a></div>
<p class="m">Chrome may ask "Open Claude?": click <b>Open</b>. Nothing happened? <a href="https://claude.ai/download" target="_blank" rel="noopener">Download the Claude app</a>, sign in, then click the button again.</p></li>
</ol>
<p class="m" style="max-width:560px"><b>Claude will ask for your OK a few times</b> (to create your daily run, and to open your sites in Chrome during your first run). Click <b>Allow</b> or <b>Always allow</b> each time. It only asks during setup.</p>
<p class="m" style="max-width:560px">Opens a new chat in the app with <b>Start Chime In</b> typed in: press Enter. Tip: choose <b>Sonnet</b> in the model menu first. It uses much less of your Claude allowance.</p>
<p class="m">Change anything later on <a href="/account">your settings page</a>.</p></section>
<aside><h3 style="font-size:20px">Done so far</h3>
<div class="st"><span class="n">✓</span><div><p>Extension and channels</p><p>Connected in this browser.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Your daily run</p><p>Plan, times, caps and the account note are saved.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Chime In in Claude</p><p>Connected.</p></div></div></aside>
</main>${EXTRA_CSS}`;
  return htmlResponse(installShell("Start Chime In", body, nonce, ""), nonce);
}

// Step 5: wait for the first daily run, or go now. Either way the Chime In app opens.
async function launchPage(env, url, m) {
  const { settings: st } = await getSettings(env, m.id);
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(5)}
<main>
<section class="lead"><div class="eye">Step 5 of 5</div>
<h1>Wait until ${esc(nextRunText(st).replace(/ \(.*\)$/, ""))} or go now</h1>
<p class="big">You're all set. Your first run is scheduled for <b>${esc(nextRunText(st))}</b>. Or go now: your Chime In extension reads your channels in Chrome, and your list fills in within about 10 to 20 minutes.</p>
<p class="promise" role="note"><span class="i" aria-hidden="true">🔒</span><span>Chime In will NEVER post without your explicit approval.</span></p>
<form method="post" action="/setup/launch" class="row"><input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}"><button class="btn" type="submit">Go now</button><a class="btn ghost" href="/account#list">Wait until ${esc(nextRunText(st).replace(/ \(.*\)$/, ""))}</a></form>
<p class="m">Keep Chrome open while it runs. You can change anything later on your Settings page.</p></section>
<aside><h3 style="font-size:20px">Done</h3>
<div class="st"><span class="n">✓</span><div><p>Extension</p><p>Connected in this browser.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Channels</p><p>Where Chime In listens.</p></div></div>

<div class="st"><span class="n">✓</span><div><p>Settings</p><p>How much each day, days and time.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Targeting</p><p>Your own spaces and your themes.</p></div></div></aside>
</main>${EXTRA_CSS}<style>.btn.ghost{background:#fff;color:#1C1A17;border:1px solid #DDD5C9;margin-left:10px}</style>`;
  return htmlResponse(installShell("Wait or go now · Chime In", body, nonce, ""), nonce);
}
async function launchNow(request, env, url, m) {
  if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 });
  const f = await request.formData();
  if (s(f.get("csrf")) !== (await csrfFor(m._setupTok))) return Response.redirect(url.origin + "/setup/launch", 303);
  const { settings: st } = await getSettings(env, m.id);
  const plan = await todayPlan(env, m, { action: "plan" }).catch(() => null);
  if (plan && plan.ready !== false) await startSweep(env, m, plan, st, "daily").catch(() => null);
  return Response.redirect(url.origin + "/account#list", 303);
}

// Step 4: Targeting. Which communities and accounts are yours (checked first every run) and the themes you
// can genuinely help with (what Chime In looks for). Saved to settings.home and SOT §1 and §2.
const HOME_TXT = { instagram: "Your Instagram handle", linkedin: "Your LinkedIn profile (in/your-name)", youtube: "Your YouTube channel (@handle)", substack: "Your Substack (name.substack.com)" };
async function focusPage(env, url, m, error, typed) {
  const { settings: st } = await getSettings(env, m.id);
  const ext = await extStatus(env, m);
  const v = typed || {};
  const home = v.home || st.home || {};
  const groups = (await env.DB.prepare("SELECT channel, group_id, name, members FROM member_groups WHERE member_id=? AND channel IN ('skool','facebook') ORDER BY channel, members DESC, name").bind(m.id).all()).results;
  const sot = s((await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first()) || {}.content);
  const sec = (h) => { const r = new RegExp("## §" + h + "[^\\n]*\\n([\\s\\S]*?)(?=\\n## |$)"); const mm = sot.match(r); return mm ? mm[1].trim() : ""; };
  const biz = v.business !== undefined ? v.business : sec("1").replace(/^-\s*/gm, "");
  const themes = v.themes !== undefined ? v.themes : sec("2").replace(/^-\s*/gm, "");
  const chip = (p, g) => `<label class="chip hc" data-s="${esc((g.name || g.group_id).toLowerCase())}"><input type="checkbox" name="home_${p}" value="${esc(g.group_id)}"${(home[p] || []).includes(g.group_id) ? " checked" : ""}> ${esc(g.name || g.group_id)}${g.members ? ` <span class="m">${Number(g.members).toLocaleString("en-US")}</span>` : ""}</label>`;
  const block = (p, label) => { const gs = groups.filter((g) => g.channel === p); if (!gs.length) return ""; const mine = gs.filter((g) => (home[p] || []).includes(g.group_id)); return `<div class="hb"><h4>${label} <span class="m">(${gs.length})</span></h4>${gs.length > 12 ? `<input type="search" class="hs" placeholder="Search your ${label} groups…">` : ""}<div class="chips">${mine.concat(gs.filter((g) => !mine.includes(g))).map((g) => chip(p, g)).join("")}</div></div>`; };
  const handles = ["instagram", "linkedin", "youtube", "substack"].filter((p) => (ext.channels[p] || {}).enabled || (home[p] || []).length).map((p) => `<label class="f">${HOME_TXT[p]}<input type="text" name="home_${p}" value="${esc(((home[p] || [])[0]) || (ext.channels[p] || {}).home_id || "")}"></label>`).join("");
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(4)}
<main>
<form class="form" method="post" action="/setup/focus">
<input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}">
<div class="eye">Step 4 of 5</div>
<h1>Targeting</h1>
<p class="big">Tell Chime In which spaces are yours and what you can help people with. It checks your own spaces first every run, and looks for conversations about your themes everywhere else.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<div class="box"><h3>Your business</h3><p class="m">One or two sentences: what you do and who you help.</p>
<textarea name="business" rows="3" id="biz" placeholder="I help women entrepreneurs use Claude for real business work, without being technical.">${esc(biz)}</textarea></div>
<div class="box"><h3>Your themes</h3><p class="m">5 to 8 topics you can genuinely help with, one per line. Chime In only drafts replies on these.</p>
<textarea name="themes" rows="7" id="themes" placeholder="Using Claude for everyday business work&#10;Growing a Skool community&#10;Lead magnets that turn into sales">${esc(themes)}</textarea>
<p><button type="button" class="chipbtn" id="suggest">Suggest themes from my business</button> <span class="m" id="sugmsg"></span></p></div>
<div class="box"><h3>Your own spaces</h3><p class="m">Tick the communities and groups you run or own. Chime In checks these first every run: comments waiting for you, questions and mentions.</p>
${block("skool", "Skool") + block("facebook", "Facebook") || `<p class="m">No groups found yet. Your Skool and Facebook groups appear here once those channels are checked.</p>`}
${handles ? `<div class="grid2">${handles}</div>` : ""}</div>
<div class="row"><button class="btn" type="submit">Save and continue</button></div>
</form>
<aside><h3 style="font-size:20px">Why this matters</h3>
<div class="st"><span class="n">1</span><div><p>Your spaces come first</p><p>Every run starts with the people waiting on you in your own communities.</p></div></div>
<div class="st"><span class="n">2</span><div><p>Themes keep it relevant</p><p>Chime In skips anything off your themes, so your list stays short and useful.</p></div></div>
<div class="st"><span class="n">3</span><div><p>Change it any time</p><p>All of this is on your Settings and Targets pages later.</p></div></div></aside>
</main>${EXTRA_CSS}<style>textarea{width:100%;box-sizing:border-box;font:inherit;font-size:16px;line-height:1.5;padding:12px 14px;border:1px solid #DDD5C9;border-radius:12px}.hb{margin:14px 0}.hb h4{margin:0 0 8px;font-size:16px}.hs{width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid #DDD5C9;border-radius:10px;margin-bottom:10px;font:inherit}.chips{display:flex;flex-wrap:wrap;gap:8px;max-height:260px;overflow:auto}.chip.hc{font-size:14px}.chip.hc .m{font-size:12px}.chipbtn{background:#fff;border:1px solid #DDD5C9;border-radius:999px;padding:7px 14px;font:600 14px Inter,sans-serif;cursor:pointer}</style>`;
  const js = `(function(){[].slice.call(document.querySelectorAll('.hs')).forEach(function(i){i.addEventListener('input',function(){var q=i.value.toLowerCase();[].slice.call(i.parentNode.querySelectorAll('.hc')).forEach(function(c){c.hidden=q&&c.dataset.s.indexOf(q)<0&&!c.querySelector('input').checked;});});});
var b=document.getElementById('suggest'),msg=document.getElementById('sugmsg');if(b)b.addEventListener('click',function(){var biz=document.getElementById('biz').value.trim();if(!biz){msg.textContent='Write a sentence about your business first.';return;}b.disabled=true;msg.textContent='Thinking…';
fetch('/setup/suggest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({business:biz,csrf:document.querySelector('input[name=csrf]').value})}).then(function(r){return r.json()}).then(function(d){b.disabled=false;if(d.themes&&d.themes.length){var ta=document.getElementById('themes');ta.value=(ta.value.trim()?ta.value.trim()+'\\n':'')+d.themes.join('\\n');msg.textContent='Added. Keep the ones that fit and delete the rest.';}else msg.textContent=d.message||'No suggestions this time.';}).catch(function(){b.disabled=false;msg.textContent='Something went wrong. Try again.';});});})();`;
  return htmlResponse(installShell("Targeting · Chime In", body, nonce, js), nonce, error ? 400 : 200);
}
async function saveFocus(request, env, url, m) {
  if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 });
  const f = await request.formData();
  if (s(f.get("csrf")) !== (await csrfFor(m._setupTok))) return Response.redirect(url.origin + "/setup/focus", 303);
  const business = s(f.get("business")).trim().slice(0, 600);
  const themes = s(f.get("themes")).split(/\n+/).map((x) => x.replace(/^[-•*\d.)\s]+/, "").trim()).filter(Boolean).slice(0, 12);
  const home = {};
  for (const p of ["skool", "facebook"]) { const ids = f.getAll("home_" + p).map((x) => s(x).trim()).filter(Boolean); if (ids.length) home[p] = ids.slice(0, 20); }
  for (const p of ["instagram", "linkedin", "youtube", "substack"]) { const h = s(f.get("home_" + p)).trim().replace(/^https?:\/\/(www\.)?[^/]+\//, "").replace(/\/$/, ""); if (h) home[p] = [p === "instagram" && !h.startsWith("@") ? "@" + h : h]; }
  const typed = { business, themes: themes.join("\n"), home };
  if (!business) return focusPage(env, url, m, "Write a sentence or two about your business.", typed);
  if (themes.length < 3) return focusPage(env, url, m, "Add at least 3 themes, one per line.", typed);
  const { settings: cur } = await getSettings(env, m.id);
  const next = { ...cur, home: { ...(cur.home || {}), ...home }, focus_done: true, setup: "complete" };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  // SOT §1 Business and §2 Themes (replace those sections, keep the rest).
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
  let sot = s(row && row.content) || "# SOT\n";
  const put = (n, title, text) => { const r = new RegExp("## §" + n + "[^\\n]*\\n[\\s\\S]*?(?=\\n## |$)"); const blockTxt = `## §${n} ${title}\n${text}\n`; sot = r.test(sot) ? sot.replace(r, blockTxt) : sot.trimEnd() + "\n\n" + blockTxt; };
  put(1, "Business", business);
  put(2, "Themes", themes.map((x) => "- " + x).join("\n"));
  if (row) await env.DB.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='SOT'").bind(sot, new Date().toISOString(), m.id).run();
  else await env.DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?)").bind(m.id, "SOT", sot, new Date().toISOString()).run();
  return Response.redirect(url.origin + "/setup/launch", 303);
}
// "Suggest themes from my business": Haiku, 6 short themes.
async function suggestThemes(request, env, url, m) {
  const J = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (!sameOrigin(request, url)) return J({ message: "Not allowed." });
  let b = {}; try { b = await request.json(); } catch {}
  if (s(b.csrf) !== (await csrfFor(m._setupTok))) return J({ message: "Reload the page and try again." });
  if (!env.ANTHROPIC_API_KEY) return J({ message: "Suggestions aren't switched on yet." });
  const { call } = await import("./compare.js");
  try {
    const r = await call(env, "haiku", "You suggest the topics a business owner can genuinely help people with in online communities. Answer with 6 short topics, one per line, each 3 to 8 plain words, no numbering, no punctuation at the end, nothing else.", "Business: " + s(b.business).slice(0, 600));
    return J({ themes: r.text.split(/\n+/).map((x) => x.replace(/^[-•*\d.)\s]+/, "").trim()).filter(Boolean).slice(0, 8) });
  } catch (e) { return J({ message: "Couldn't get suggestions right now." }); }
}
