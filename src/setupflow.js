// ---------- Setup steps on the web, after Channels ----------
// 4. Daily run & safety (/setup/run): Claude plan, run days and time, the account-risk message. Caps keep their defaults (changed on /account).
// 3. Settings (/setup/run), 4. Targeting (/setup/focus), 5. Wait or go now (/setup/launch), then the app opens (/account). No Claude steps since 7 Dec 2026. Old /setup/claude and /setup/start links open the app.
// Everything here is saved to the same settings Claude and the settings page (/account) use, and stays editable there.

import { installShell, htmlResponse, header, isPhone, phoneNotice } from "./ext.js";
import { getSettings, cleanSettings, extStatus, todayPlan, nextRunText } from "./beta.js";
import { startSweep, COMPUTER_RULE } from "./sweep.js";
import { myGroupsBox, MYGROUPS_JS, MYGROUPS_CSS } from "./mygroups.js";
import { startFind, startFindOnce, findStatus, accountFromUrl } from "./findme.js";
import { PLATFORMS, LABEL, DEFAULT_CAPS, PLANS, csrfFor, USAGE_CHOICE } from "./account.js";
import { CH_DEFS, MIN_EXT, CI_CLIENT, channelsListJs, CHANNELS_CSS, FB_DIALOG } from "./channelsui.js";

const s = (v) => (v === undefined || v === null ? "" : String(v));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
// Opens the Claude desktop app, not claude.ai in the browser: the daily run must be created in the app so it is
// tied to this computer and can use Chrome (a task created in a browser chat runs in the cloud without Chrome).
const START_SETUP = "claude://claude.ai/new?q=" + encodeURIComponent("Start Chime In");
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PLAN_NOTE = { "Pro": "up to 40 items a day", "Max 5x": "up to 80 a day", "Max 20x": "up to 120 a day", "Team": "as Pro", "Enterprise": "as Pro", "Free": "run by hand only" };

// Done steps are links, so you can go back to any of them (1 and 2 reopen the extension's channel setup).
const STEP_PATHS = ["/setup", "/setup/channels?setup=1", "/setup/run", "/setup/focus", "/setup/launch"];
const steps = (on) => `<div class="steps">${["Extension", "Channels", "Settings", "Targeting", "Wait or go now"].map((t, i) => i + 1 < on ? `<a class="stepl" href="${STEP_PATHS[i]}"><span class="done">✓ ${i + 1}. ${t}</span></a>` : i + 1 === on ? `<span class="on">${i + 1}. ${t}</span>` : `<span>${i + 1}. ${t}</span>`).join("")}</div>`;

const EXTRA_CSS = `<style>
.steps{align-items:center}.steps a.stepl{display:flex;text-decoration:none;color:inherit}.steps a.stepl span{display:block;cursor:pointer}.steps a.stepl:hover span{filter:brightness(.96);text-decoration:underline}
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
export async function handleSetupFlow(request, env0, url, path, m) {
  if (!m) return handleSetupFlow2(request, env0, url, path, m);
  const { meterEnv, flushMeter } = await import("./compare.js");
  const env = meterEnv(env0, m.id);
  try { return await handleSetupFlow2(request, env, url, path, m); } finally { await flushMeter(env); }
}
async function handleSetupFlow2(request, env, url, path, m) {
  if (!m) return Response.redirect(url.origin + "/setup", 302);
  if (request.method === "GET" && path !== "/setup/status" && isPhone(request)) return phoneNotice(url.origin, m.email);
  // The extension in this browser isn't connected to them (new install, or reset): a one-time code to connect it.
  if (path === "/setup/pair" && request.method === "POST") {
    if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
    const { makeInstallLink } = await import("./ext.js");
    const link = await makeInstallLink(env, url.origin, m.id, false);
    return new Response(JSON.stringify({ token: new URL(link).searchParams.get("t") }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  if (path === "/setup/channels") return channelsPage(env, url, m);
  if (path === "/setup/focus" && request.method === "POST") return saveFocus(request, env, url, m);
  if (path === "/setup/focus") return focusPage(env, url, m, "");
  if (path === "/setup/suggest" && request.method === "POST") return suggestThemes(request, env, url, m);
  // Targeting's automatic search: start it (POST) and follow it (GET).
  if (path === "/setup/find" && request.method === "POST") { if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 }); return new Response(JSON.stringify(await startFindOnce(env, m, url.searchParams.get("force") === "1")), { headers: { "content-type": "application/json", "cache-control": "no-store" } }); }
  if (path === "/setup/find") return new Response(JSON.stringify(await findStatus(env, m)), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (path === "/setup/run" && request.method === "POST") return saveRun(request, env, url, m);
  // Channels are done: start finding their accounts and themes now, so Targeting is ready when they get there.
  if (path === "/setup/run") { await startFindOnce(env, m, false).catch(() => null); return runPage(env, url, m, ""); }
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

// 2. Channels (0.7.0): drawn here, not by the extension, so it changes with a deploy. The extension only
// draws the switch that asks Chrome for site access.
async function channelsPage(env, url, m) {
  // After setup, "Channels" (toolbar popup, extension links) is the Channels page of the app.
  if (url.searchParams.get("setup") !== "1") {
    const { settings: st } = await getSettings(env, m.id).catch(() => ({ settings: {} }));
    if (st.setup === "complete") return Response.redirect(url.origin + "/account#channels", 302);
  }
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(2)}
<main>
<section class="lead" id="ci-page" data-email="${esc(m.email)}">
<div class="eye">Step 2 of 5</div>
<h1>Where should Chime In listen?</h1>
<p class="big">Switch on the places you want to find conversations. Chrome asks once per site. Make sure you're signed in to each one in this browser.</p>
<div class="extbox" id="chl-ext" hidden></div>
<div class="chbar"><span id="chl-all"></span><span class="m" id="chl-msg" role="status"></span></div>
<div class="chl" id="chl"></div>
<p class="m">Chime In only posts what you approve, one at a time, at a human pace. You can switch any channel off here at any time.</p>
<div class="row"><button class="btn" id="chl-go" type="button" disabled>Switch on at least one channel</button><span class="m">You can add more later on your settings page.</span></div>
</section>
<aside><h3 style="font-size:20px">What happens next</h3>
<div class="st"><span class="n">3</span><div><p>Settings</p><p>When it runs.</p></div></div>
<div class="st"><span class="n">4</span><div><p>Targeting</p><p>Your own communities and the themes you help with.</p></div></div>
<div class="st"><span class="n">5</span><div><p>Wait or go now</p><p>Your first run happens at your run time, or start it right away.</p></div></div></aside>
</main>${FB_DIALOG}${EXTRA_CSS}${CHANNELS_CSS}`;
  const html = installShell("Channels · Chime In", body, nonce, CI_CLIENT + channelsListJs(CH_DEFS, MIN_EXT, "/setup/run"));
  return new Response(html, { headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src chrome-extension:; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  } });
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
<div class="box"${USAGE_CHOICE ? "" : " hidden"}><h3>How much each day</h3>
<p class="m">How many conversations Chime In finds for you each day. You can change this any time.</p>
<div class="days">${[["light", "Light", "up to 25/day"], ["medium", "Medium", "up to 50/day"], ["heavy", "Heavy", "up to 75/day"]].map(([k, l, d]) => `<label class="chip"><input type="radio" name="usage" value="${k}"${(v.usage || st.usage || "medium") === k ? " checked" : ""}> <b>${l}</b>&nbsp;${d}</label>`).join("")}</div></div>
<div class="box"><h3>When it runs</h3>
<div class="days">${DAYS.map((d) => `<label class="chip"><input type="checkbox" name="day" value="${d}"${days.map((x) => s(x).slice(0, 3).toLowerCase()).includes(d.toLowerCase()) ? " checked" : ""}> ${d}</label>`).join("")}</div>
<div class="grid2"><label class="f">Start time<input type="time" name="run_time" value="${esc(time)}" required></label>
<label class="f">Time zone<input type="text" name="timezone" id="tz" value="${esc(tz)}" placeholder="Europe/Rome" required></label></div>
<p class="m">Early morning works best: your list is ready when you start your day.</p><p class="m"><b>Does my computer need to be on?</b> ${esc(COMPUTER_RULE)}</p></div>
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
  // Wake the Chime In extension so it reads their own spaces for Targeting while they're on this page.
  return htmlResponse(installShell("Your settings · Chime In", body, nonce, js + ";try{window.dispatchEvent(new Event('chimein-work'));setTimeout(function(){window.dispatchEvent(new Event('chimein-work'));},2000);}catch(e){}"), nonce, error ? 400 : 200);
}

async function saveRun(request, env, url, m) {
  if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 });
  const f = await request.formData();
  if (s(f.get("csrf")) !== (await csrfFor(m._setupTok))) return Response.redirect(url.origin + "/setup/run", 303);
  const plan = PLANS[s(f.get("plan"))] ? s(f.get("plan")) : "Pro";
  const usage = USAGE_CHOICE && ["light", "medium", "heavy"].includes(s(f.get("usage"))) ? s(f.get("usage")) : "heavy";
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
${myGroupsBox(await csrfFor(m._setupTok), "setup")}
<form method="post" action="/setup/launch" class="row"><input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}"><button class="btn" type="submit">Go now</button><a class="btn ghost" href="/account#list">Wait until ${esc(nextRunText(st).replace(/ \(.*\)$/, ""))}</a></form>
<p class="m">Skool runs in the cloud, so it works even with your laptop closed. Facebook, Instagram, LinkedIn and YouTube are read in Chrome: keep your computer on and Chrome open while it runs. You can change anything later on your Settings page.</p></section>
<aside><h3 style="font-size:20px">Done</h3>
<div class="st"><span class="n">✓</span><div><p>Extension</p><p>Connected in this browser.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Channels</p><p>Where Chime In listens.</p></div></div>

<div class="st"><span class="n">✓</span><div><p>Settings</p><p>How much each day, days and time.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Targeting</p><p>Your own spaces and your themes.</p></div></div></aside>
</main>${EXTRA_CSS}<style>.btn.ghost{background:#fff;color:#1C1A17;border:1px solid #DDD5C9;margin-left:10px}${MYGROUPS_CSS}</style>`;
  return htmlResponse(installShell("Wait or go now · Chime In", body, nonce, MYGROUPS_JS), nonce);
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

// Step 4: Targeting. Chime In finds their own accounts and suggests their themes (src/findme.js); they untick
// what isn't theirs or isn't a fit, add any other pages they own, and save. Saved to settings.home and SOT §1/§2.
const PL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack", web: "Website" };
const TILE = { skool: ["Sk", "#F59E0B"], facebook: ["f", "#1877F2"], instagram: ["IG", "#DD2A7B"], linkedin: ["in", "#0A66C2"], youtube: ["YT", "#FF0000"], substack: ["Ss", "#FF6719"], web: ["www", "#6B645B"] };
async function focusPage(env, url, m, error) {
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(4)}
<main>
<form class="form" method="post" action="/setup/focus" id="tf">
<input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}">
<input type="hidden" name="business" id="biz" value="">
<div class="eye">Step 4 of 5</div>
<h1>Targeting</h1>
<p class="big" id="lead2" hidden>Here's what Chime In found. Untick anything that isn't yours or isn't a fit.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<div id="finding" class="box"><p class="big" style="margin:0"><span class="spin"></span> Finding your communities and accounts…</p></div>
<div id="found" hidden><p class="offnote" id="offnote" hidden><span></span> <a href="/setup">Go back to Channels</a> to switch them on, then come back here.</p><div class="box"><h3>Your accounts</h3><p class="m">Chime In checks these first every run: comments waiting for you, questions and mentions.</p>
<div id="accts" class="accts"><p class="m">Looking…</p></div>
<label class="f" style="margin-top:12px">Other pages you own <span class="m">(one link per line)</span><textarea name="extra" rows="3" placeholder="https://www.skool.com/your-community&#10;https://www.facebook.com/groups/your-group"></textarea></label></div>
<div class="box"><h3>Your themes</h3><p class="m">What Chime In looks for everywhere else. Untick what you don't want.</p>
<div id="themes" class="chips"><p class="m">Waiting for your accounts…</p></div>
<label class="f" style="margin-top:12px">Add a theme <span class="m">(optional, one per line)</span><textarea name="more_themes" rows="2"></textarea></label></div>
<div class="box"><h3>Your offers and promotions <span class="m">(optional)</span></h3><p class="m">What Chime In may suggest in your promos: describe them in a few words and/or paste links to their pages (one per line). Chime In reads the links and keeps the facts (what it is, who it's for, price, link) for your promo drafts.</p>
<textarea name="offers" rows="4" placeholder="Premium membership: weekly live calls, $49/month&#10;https://www.yoursite.com/offer"></textarea></div>
<div class="row"><button class="btn" type="submit" id="go">Save and continue</button></div></div>
</form>
<aside><h3 style="font-size:20px">Why this matters</h3>
<div class="st"><span class="n">1</span><div><p>Your spaces come first</p><p>Every run starts with the people waiting on you in your own communities.</p></div></div>
<div class="st"><span class="n">2</span><div><p>Themes keep it relevant</p><p>Chime In skips anything off your themes, so your list stays short and useful.</p></div></div>
<div class="st"><span class="n">3</span><div><p>Change it any time</p><p>On your Settings and Targets pages later.</p></div></div></aside>
</main>${EXTRA_CSS}<style>
.offnote{background:#FDF0E7;border:1px solid #F5D3BF;color:#7C2D12;border-radius:12px;padding:12px 14px;line-height:1.5}.offnote a{color:#7C2D12;font-weight:700}
.spin{display:inline-block;width:.9em;height:.9em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:sp .8s linear infinite;vertical-align:-.1em;margin-right:8px}@keyframes sp{to{transform:rotate(360deg)}}
.accts{display:flex;flex-direction:column;gap:8px}.acct{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #EFE9E0;border-radius:12px;background:#fff;cursor:pointer}.acct input{width:18px;height:18px;accent-color:#B54A22}
.tile{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:8px;color:#fff;font:800 12px Inter,sans-serif;flex:0 0 30px}.acct b{display:block}.acct .m{font-size:13px}
.chips{display:flex;flex-wrap:wrap;gap:8px}.tchip{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border:1px solid #E4DED4;border-radius:999px;background:#fff;font-size:15px;cursor:pointer}.tchip input{accent-color:#B54A22}
textarea{width:100%;box-sizing:border-box;font:inherit;font-size:15px;line-height:1.5;padding:10px 12px;border:1px solid #DDD5C9;border-radius:12px}</style>`;
  const TILES = JSON.stringify(TILE), PLS = JSON.stringify(PL);
  const js = `(function(){var T=${TILES},P=${PLS},accts=document.getElementById('accts'),th=document.getElementById('themes'),fd=document.getElementById('finding'),biz=document.getElementById('biz'),shown={},k=0;
function esc(x){var d=document.createElement('div');d.textContent=x==null?'':String(x);return d.innerHTML;}
function paint(d){var list=d.accounts||[];if(list.length){if(accts.querySelector('p'))accts.innerHTML='';list.forEach(function(a){var key=a.platform+'|'+a.id;if(shown[key])return;shown[key]=1;var t=T[a.platform]||['?','#999'];var l=document.createElement('label');l.className='acct';l.innerHTML='<input type="checkbox" name="acct" checked value="'+esc(key)+'"><span class="tile" style="background:'+t[1]+'">'+esc(t[0])+'</span><span><b>'+esc(a.name||a.id)+'</b><span class="m">'+esc(P[a.platform]||a.platform)+' · '+esc(a.url||a.id)+(a.members?' · '+Number(a.members).toLocaleString()+' members':'')+'</span></span>';accts.appendChild(l);});}
if(d.done){fd.hidden=true;document.getElementById('found').hidden=false;document.getElementById('lead2').hidden=false;var off=(d.channels_off||[]).map(function(c){return P[c]||c;});var on=document.getElementById('offnote');if(off.length&&on){on.hidden=false;on.querySelector('span').textContent=off.join(', ')+(off.length===1?' is':' are')+' switched off, so Chime In couldn\u2019t look there for your accounts.';}if(!list.length)accts.innerHTML='<p class="m">Nothing found automatically. Add your pages below.</p>';if(d.business)biz.value=d.business;
if(d.themes&&d.themes.length&&!th.dataset.done){th.dataset.done=1;th.innerHTML='';d.themes.forEach(function(x){var l=document.createElement('label');l.className='tchip';l.innerHTML='<input type="checkbox" name="theme" checked value="'+esc(x)+'"> '+esc(x);th.appendChild(l);});}
else if(!th.dataset.done){th.innerHTML='<p class="m">Couldn\\u2019t work out themes automatically. Add yours below.</p>';}}}
var runId=null;function poll(){fetch('/setup/find').then(function(r){return r.json()}).then(function(d){if(runId&&d.run!==runId&&!d.done){document.getElementById('found').hidden=true;fd.hidden=false;wake();}runId=d.run;paint(d);if(!d.done&&++k<90){if(k%4===0)wake();setTimeout(poll,1000);}else if(!d.done){fd.hidden=true;paint({accounts:d.accounts,done:true,business:d.business,themes:d.themes});}}).catch(function(){if(++k<70)setTimeout(poll,4000);});}
function wake(){try{window.dispatchEvent(new Event('chimein-work'));}catch(e){}}
(function(){var f=document.getElementById('tf'),b=document.getElementById('go');if(f&&b)f.addEventListener('submit',function(){var o=f.querySelector('textarea[name=offers]');b.disabled=true;b.innerHTML='<span class="spin"></span>'+(o&&o.value.trim()?'Saving and reading your offers…':'Saving…');});})();
fetch('/setup/find',{method:'POST'}).then(function(){wake();setTimeout(wake,1500);setTimeout(poll,1000);}).catch(function(){setTimeout(poll,1000);});})();`;
  return htmlResponse(installShell("Targeting · Chime In", body, nonce, js), nonce, error ? 400 : 200);
}
async function saveFocus(request, env, url, m) {
  if (!sameOrigin(request, url)) return new Response("Bad request", { status: 403 });
  const f = await request.formData();
  if (s(f.get("csrf")) !== (await csrfFor(m._setupTok))) return Response.redirect(url.origin + "/setup/focus", 303);
  const found = await findStatus(env, m);
  const byKey = new Map((found.accounts || []).map((a) => [a.platform + "|" + a.id, a]));
  const picked = f.getAll("acct").map((k) => byKey.get(s(k))).filter(Boolean);
  for (const line of s(f.get("extra")).split(/\n+/).map((x) => x.trim()).filter(Boolean).slice(0, 20)) { const a = accountFromUrl(line); if (a) picked.push(a); }
  const themes = f.getAll("theme").map((x) => s(x).trim()).concat(s(f.get("more_themes")).split(/\n+/).map((x) => x.replace(/^[-•*\d.)\s]+/, "").trim())).filter(Boolean).slice(0, 12);
  const business = s(f.get("business")).trim().slice(0, 600) || s(found.business);
  if (themes.length < 2) return focusPage(env, url, m, "Keep or add at least 2 themes, so Chime In knows what to look for.");
  const home = {};
  for (const a of picked) (home[a.platform] = home[a.platform] || []).includes(a.id) || home[a.platform].push(a.id);
  const { settings: cur } = await getSettings(env, m.id);
  const own_pages = picked.filter((a) => a.platform === "web").map((a) => a.url);
  const next = { ...cur, home: Object.fromEntries(Object.entries(home).filter(([p]) => p !== "web")), focus_done: true, setup: "complete", ...(own_pages.length ? { own_pages } : {}) };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  // SOT §1 Business and §2 Themes (replace those sections, keep the rest).
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
  let sot = s(row && row.content) || "# SOT\n";
  const put = (n, title, text) => { const r = new RegExp("## §" + n + "[^\\n]*\\n[\\s\\S]*?(?=\\n## |$)"); const blockTxt = `## §${n} ${title}\n${text}\n`; sot = r.test(sot) ? sot.replace(r, blockTxt) : sot.trimEnd() + "\n\n" + blockTxt; };
  if (business) put(1, "Business", business);
  put(2, "Themes", themes.map((x) => "- " + x).join("\n"));
  // §3 Offers: what they typed plus what Chime In read on the links they gave (optional).
  const offersIn = s(f.get("offers")).trim().slice(0, 4000);
  if (offersIn) {
    const offers = await readOffers(env, offersIn).catch(() => "");
    put(3, "Offers, facts and focus", (offers || offersIn) + `\n- (added in setup ${new Date().toISOString().slice(0, 10)})`);
    next.offers_input = offersIn;
    await env.DB.prepare("UPDATE member_settings SET json=?, updated=? WHERE member_id=?").bind(JSON.stringify(next), new Date().toISOString(), m.id).run();
  }
  if (row) await env.DB.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='SOT'").bind(sot, new Date().toISOString(), m.id).run();
  else await env.DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?)").bind(m.id, "SOT", sot, new Date().toISOString()).run();
  return Response.redirect(url.origin + "/setup/launch", 303);
}
// Their offers, from what they typed and the pages they linked (public pages, read by the server; up to 5 links,
// 6 seconds each). Haiku keeps only stated facts, as bullet lines for SOT §3.
export async function readOffers(env, input) {
  const urls = [...new Set((input.match(/https:\/\/[^\s<>"']+/g) || []).map((u) => u.replace(/[).,]+$/, "")))].slice(0, 5);
  const pages = [];
  for (const u of urls) {
    try {
      const ac = new AbortController(); const tm = setTimeout(() => ac.abort(), 6000);
      const r = await fetch(u, { signal: ac.signal, headers: { "user-agent": "Mozilla/5.0 (compatible; ChimeIn/1.0)" }, redirect: "follow" });
      clearTimeout(tm);
      const h = (await r.text()).slice(0, 400000);
      const title = (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
      const desc = (h.match(/<meta[^>]+(?:name|property)="(?:og:)?description"[^>]+content="([^"]*)"/i) || [])[1] || "";
      const body = h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
      pages.push(`PAGE ${u}\nTitle: ${title.trim()}\nDescription: ${desc}\nText: ${body.slice(0, 5000)}`);
    } catch (e) { pages.push(`PAGE ${u}\n(couldn't be read)`); }
  }
  if (!env.ANTHROPIC_API_KEY) return "";
  const { call } = await import("./compare.js");
  const out = await call(env, "haiku", "You turn a business owner's notes and their offer pages into a short list of offers they want promoted. One bullet per offer: '- <name>: <what it is>, for <who>. <price or 'free', only if stated>. Link: <url>'. Then up to 3 bullets of proof points or facts stated on the pages (numbers, results), each with its source link. Only facts that are written in the notes or pages; never guess prices or numbers. Plain text bullets only.", `THEIR NOTES:\n${input}\n\n${pages.join("\n\n")}`.slice(0, 24000));
  return s(out.text).trim().slice(0, 3000);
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
