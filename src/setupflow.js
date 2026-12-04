// ---------- Setup steps on the web, after Channels ----------
// 4. Daily run & safety (/setup/run): Claude plan, run days and time, caps, the account-risk message.
// 5. Add to Claude (/setup/claude). Then 6 happens in Claude ("Set up Chime In"), where Claude uses what it
// already knows about the member (memory, projects, past chats) for business, themes and voice.
// Everything here is saved to the same settings Claude and the settings page (/account) use, and stays editable there.

import { installShell, htmlResponse, header } from "./ext.js";
import { getSettings, cleanSettings, extStatus } from "./beta.js";
import { PLATFORMS, LABEL, DEFAULT_CAPS, PLANS, csrfFor } from "./account.js";

const s = (v) => (v === undefined || v === null ? "" : String(v));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
const START_SETUP = "https://claude.ai/new?q=" + encodeURIComponent("Set up Chime In");
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PLAN_NOTE = { "Pro": "up to 15 replies a day", "Max 5x": "up to 30 a day", "Max 20x": "up to 60 a day", "Team": "as Pro", "Enterprise": "as Pro", "Free": "run by hand only" };

const steps = (on) => `<div class="steps">${["Sign in", "Install", "Channels", "Daily run", "Add to Claude", "Set up Chime In"].map((t, i) => i + 1 < on ? `<span class="done">✓ ${i + 1}. ${t}</span>` : i + 1 === on ? `<span class="on">${i + 1}. ${t}</span>` : `<span>${i + 1}. ${t}</span>`).join("")}</div>`;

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
.err{background:#FDF0E7;color:#9A3412;border-radius:12px;padding:12px 16px;font-weight:600}
ol.big{line-height:1.7;padding-left:22px;margin:0}
.copy{border:1px solid #DDD5C9;background:#fff;border-radius:8px;padding:4px 10px;font:600 13px Inter,sans-serif;cursor:pointer;margin-left:6px}
</style>`;

// Same-site check. These pages send no referrer, so Chrome reports a form's origin as "null"; that's fine
// because every write also needs the page's own token. A different site's origin is refused.
const sameOrigin = (request, url) => { const o = request.headers.get("origin"); return !o || o === "null" || o === url.origin; };
export async function handleSetupFlow(request, env, url, path, m) {
  if (!m) return Response.redirect(url.origin + "/setup", 302);
  if (path === "/setup/run" && request.method === "POST") return saveRun(request, env, url, m);
  if (path === "/setup/run") return runPage(env, url, m, "");
  if (path === "/setup/claude") return claudePage(env, url, m);
  if (path === "/setup/status") {
    // Has this member's Claude connected yet? (Claude gets a token when they approve.)
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE member_id=?").bind(m.id).first();
    return new Response(JSON.stringify({ connected: !!(row && row.n) }), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  return new Response("Not found", { status: 404 });
}

async function runPage(env, url, m, error, typed) {
  const { settings: st } = await getSettings(env, m.id);
  const ext = await extStatus(env, m);
  const v = typed || {};
  const on = PLATFORMS.filter((p) => (ext.channels[p] || {}).enabled);
  const shownCaps = on.length ? on : PLATFORMS.slice(0, 4);
  const caps = { ...DEFAULT_CAPS, ...(st.caps || {}), ...(v.caps || {}) };
  const plan = v.plan || (PLANS[st.plan] ? st.plan : "Pro");
  const days = v.run_days || (Array.isArray(st.run_days) && st.run_days.length ? st.run_days : DAYS);
  const time = v.run_time || st.run_time || "05:30";
  const tz = v.timezone || st.timezone || "";
  const nonce = rand(16);
  const body = `${header(m.email)}
${steps(4)}
<main>
<form class="form" method="post" action="/setup/run">
<input type="hidden" name="csrf" value="${esc(await csrfFor(m._setupTok))}">
<div class="eye">Step 4 of 6</div>
<h1>Your daily run</h1>
<p class="big">When Chime In looks for conversations, and how much it may post. You can change all of this later on your settings page.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<div class="box"><h3>Your Claude plan</h3>
<p class="m">It sets how many replies Chime In drafts for you each day. Not sure? It's in Claude under Settings → Billing.</p>
<label class="f">Plan<select name="plan">${Object.keys(PLANS).map((p) => `<option value="${esc(p)}"${p === plan ? " selected" : ""}>${esc(p)} (${esc(PLAN_NOTE[p] || "")})</option>`).join("")}</select></label></div>
<div class="box"><h3>When it runs</h3>
<div class="days">${DAYS.map((d) => `<label class="chip"><input type="checkbox" name="day" value="${d}"${days.map((x) => s(x).slice(0, 3).toLowerCase()).includes(d.toLowerCase()) ? " checked" : ""}> ${d}</label>`).join("")}</div>
<div class="grid2"><label class="f">Start time<input type="time" name="run_time" value="${esc(time)}" required></label>
<label class="f">Time zone<input type="text" name="timezone" id="tz" value="${esc(tz)}" placeholder="Europe/Rome" required></label></div>
<p class="m">Early morning works best: your list is ready when you start your day. Your computer needs to be on and awake at that time, with Chrome open.</p></div>
<div class="box"><h3>Most posts per day, per site</h3>
<p class="m">Chime In never posts without your OK. These caps are an extra limit on top. Keep them low for your first two weeks.</p>
<div class="caps">${shownCaps.map((p) => `<label>${esc(LABEL[p])}<input type="number" name="cap_${p}" min="0" max="50" value="${esc(caps[p])}"></label>`).join("")}</div></div>
<div class="box"><h3>A quick, honest word about your accounts</h3>
<div class="risk"><p>Facebook, Instagram, LinkedIn, YouTube, Substack and Skool all watch for automated activity. If a platform thinks an account is acting like a bot, it can temporarily block you from commenting or messaging, remove posts, or in rare cases restrict the account. Big communities also remove posts that look AI-written. Here's how Chime In keeps that risk low:</p>
<ul><li><b>Nothing goes out without your yes.</b> You see the exact text first.</li>
<li><b>It works in your own browser, like you would:</b> one page at a time, at a human pace, minutes apart.</li>
<li><b>Daily caps per site</b> (above), which you can lower any time.</li>
<li><b>It never joins groups, follows people or starts DMs.</b> It only replies to people who wrote to you first.</li>
<li><b>It reads and follows each community's rules</b> and only promotes where and when they allow.</li>
<li><b>It writes from your own words</b> and checks every draft for things that sound like AI.</li>
<li><b>It stops at the first warning</b> (a rate limit, "action blocked" or a CAPTCHA) and tells you.</li></ul></div>
<label class="ack"><input type="checkbox" name="risk_ok" value="1" required${st.risk_ok ? " checked" : ""}> I understand, and my accounts are my responsibility.</label></div>
<div class="row"><button class="btn" type="submit">Save and continue</button><a class="m" href="/account">Settings page</a></div>
</form>
<aside><h3 style="font-size:20px">What happens next</h3>
<div class="st"><span class="n">5</span><div><p>Add Chime In to Claude</p><p>One custom connector in Claude's settings.</p></div></div>
<div class="st"><span class="n">6</span><div><p>Set up Chime In</p><p>Claude uses what it already knows about your business, so it's just a few quick confirmations.</p></div></div></aside>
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
  const run_days = DAYS.filter((d) => f.getAll("day").includes(d));
  const run_time = s(f.get("run_time"));
  const timezone = s(f.get("timezone")).trim();
  const caps = {};
  for (const p of PLATFORMS) { const v = f.get("cap_" + p); if (v !== null && v !== "") caps[p] = Math.max(0, Math.min(50, Math.round(Number(v)) || 0)); }
  const typed = { plan, run_days, run_time, timezone, caps };
  let tzOk = true; try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { tzOk = false; }
  if (!run_days.length) return runPage(env, url, m, "Pick at least one day.", typed);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(run_time)) return runPage(env, url, m, "Start time must look like 05:30.", typed);
  if (!timezone || !tzOk) return runPage(env, url, m, "That time zone isn't recognised. Use a name like Europe/Rome or America/New_York.", typed);
  if (!f.get("risk_ok")) return runPage(env, url, m, "Please read the note about your accounts and tick the box.", typed);
  const { settings: cur } = await getSettings(env, m.id);
  const p = PLANS[plan];
  const clean = cleanSettings({ plan, groups_per_run: p.groups_per_run, threads_per_group: p.threads_per_group, max_items: p.max_items, run_days, run_time, timezone, caps, push: cur.push === false ? false : true, risk_ok: new Date().toISOString().slice(0, 10) });
  const next = { ...cur, ...clean, caps: { ...(cur.caps || {}), ...caps } };
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  return Response.redirect(url.origin + "/setup/claude", 303);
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
<p class="m" style="max-width:560px">Claude opens with the name and address filled in: click <b>Add</b>, then <b>Connect</b>. If it opens empty, paste this address: <code id="mcp">${esc(mcp)}</code><button class="copy" type="button" id="cp">Copy</button></p>
<div class="box" id="nextbox"><h3 id="nexth">Then: set up Chime In in Claude</h3>
<p id="nextp" class="m" style="max-width:560px">Waiting for Claude to connect… Click <b>Add</b>, then <b>Connect</b> and approve. Don't see Connect? It's under Customize → Connectors → Chime In.</p>
<div class="row"><a class="btn" id="startbtn" href="${START_SETUP}" target="_blank" rel="noopener" hidden>Start setup in Claude</a></div>
<p class="m">Tip: choose <b>Sonnet</b> in the model menu before you send. It uses much less of your Claude allowance.</p></div>

<p class="m">Change anything later on <a href="/account">your settings page</a>.</p></section>
<aside><h3 style="font-size:20px">Done so far</h3>
<div class="st"><span class="n">✓</span><div><p>Extension and channels</p><p>Connected in this browser.</p></div></div>
<div class="st"><span class="n">✓</span><div><p>Your daily run</p><p>Plan, times, caps and the account note are saved.</p></div></div></aside>
</main>${EXTRA_CSS}`;
  const js = `(function(){
function done(){document.getElementById('nexth').textContent='\u2713 Chime In is connected to Claude';document.getElementById('nextp').textContent='One last step: start a new chat in Claude and say Set up Chime In. Claude uses what it already knows about your business, so it is a few quick confirmations.';document.getElementById('startbtn').hidden=false;}
var n=0;function poll(){fetch('/setup/status').then(function(r){return r.json()}).then(function(j){if(j.connected)done();else if(++n<400)setTimeout(poll,3000);}).catch(function(){if(++n<400)setTimeout(poll,5000);});}poll();
})();
(function(){var b=document.getElementById('cp');if(b)b.addEventListener('click',function(){navigator.clipboard.writeText(document.getElementById('mcp').textContent).then(function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1500)})});})();`;
  return htmlResponse(installShell("Add Chime In to Claude", body, nonce, js), nonce);
}
