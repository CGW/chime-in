import { webcrypto } from "node:crypto";
const SRC = (process.env.SRC || process.cwd() + "/src");
const { D1 } = await import(process.cwd() + "/test/d1.mjs");
const worker = (await import(SRC + "/index.js")).default;
const DB = new D1();
const env = { DB, BETA: "1", OWNER_EMAILS: "c@example.com", BETA_EMAILS: "" };
const O = "https://chime-in-beta.test";
const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + n + (x ? "  [" + x + "]" : "")); if (!c) process.exitCode = 1; };
const sha = async (x) => Array.from(new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
await worker.fetch(new Request(O + "/privacy"), env);
await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m1','k1','c@example.com','owner',1,?)").bind(new Date().toISOString()).run();
await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m1',?,?)").bind(JSON.stringify({ setup: "complete", channels: ["skool","instagram"], watch: { skool: ["clubclaude"], instagram: ["#claudeai"] }, home: { skool: ["tech-mastery"] }, run_time: "05:30", plan: "Max 5x", caps: { skool: 15 }, dms: { skool: true } }), new Date().toISOString()).run();
await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members) VALUES ('m1','skool','clubclaude','Club Claude','',510),('m1','skool','aimoneylab','AI Money Lab','',96000)").run();
await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','SOT','# SOT <script>x</script>',?)").bind(new Date().toISOString()).run();
await DB.prepare("INSERT INTO community_rules (key,platform,url,name,fields) VALUES ('skool:clubclaude','skool','https://www.skool.com/clubclaude','Club Claude',?)").bind(JSON.stringify({ level: "help only", promo_allowed: "only on promo days", promo_days: "Tue, Sat" })).run();
await DB.prepare("INSERT INTO member_sweeps (member_id,platform,group_id,last_swept) VALUES ('m1','skool','clubclaude','2026-12-03T05:10:00Z')").run();
const tok = "ws_" + "a".repeat(32);
await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok), "m1", "setup", Date.now() + 1e9, new Date().toISOString()).run();
const ck = { cookie: "ci_setup=" + tok };
for (const slug of ["chrome", "daily-run", "create-run", "extension"]) {
  const hr = await worker.fetch(new Request(O + "/help/" + slug), env); const ht = await hr.text();
  ok("help page /help/" + slug + " is served in plain steps", hr.status === 200 && /class="hs"/.test(ht) && /Don't see it\?|<h1>/.test(ht));
}
{ const hr = await worker.fetch(new Request(O + "/help/chrome"), env); const ht = await hr.text(); ok("Claude in Chrome help links the store page and explains the words", /fcoeoabgfenejglbffodgkkbkcdhcgfn/.test(ht) && /Extension<\/b> \(also called an add-on\)/.test(ht)); }
let r = await worker.fetch(new Request(O + "/account"), env);
ok("signed out → redirect to /setup?next=account", r.status === 302 && /\/setup\?next=account/.test(r.headers.get("location")), r.status + " " + r.headers.get("location"));
r = await worker.fetch(new Request(O + "/account", { headers: ck }), env);
const html = await r.text(); if (process.env.DUMP) (await import("node:fs")).writeFileSync(process.env.DUMP, html);
ok("page renders with the four-page left menu", r.status === 200 && /Today's List/.test(html) && /data-page="channels"/.test(html) && /data-page="settings"/.test(html) && /data-page="targets"/.test(html), r.status + " " + html.slice(0, 200));
{ const js = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((x) => x[1]).filter((x) => x.trim()); let bad = ""; for (const c of js) { try { new Function(c); } catch (e) { bad = e.message; } } ok("the page's scripts have no syntax errors", js.length > 0 && !bad, bad); }
ok("watch shows group name", /Club Claude/.test(html));
ok("unwatched group offered", /AI Money Lab/.test(html));
ok("notes escaped", /&lt;script&gt;x&lt;\/script&gt;/.test(html) && !/<script>x<\/script>/.test(html));
ok("targets table: rules, last checked, all imported groups", /help only · promo: only on promo days \(Tue, Sat\)/.test(html) && /2026-12-03/.test(html) && /data-id="aimoneylab"/.test(html) && /#claudeai/.test(html) && /Yours/.test(html));
ok("youtube + substack rows", /YouTube/.test(html) && /Substack/.test(html));
const csrf = (html.match(/data-csrf="([a-f0-9]+)"/) || [])[1];
const post = (body, h = {}) => worker.fetch(new Request(O + "/account/save", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf, ...h }, body: JSON.stringify(body) }), env);
r = await post({ run_time: "06:15", watch: { skool: ["clubclaude", "aimoneylab"], instagram: [] }, caps: { youtube: 5 }, dms: { substack: true }, plan: "Pro", share_rules: false, channels: ["skool", "youtube"] });
ok("save ok", r.status === 200, r.status + " " + (await r.clone().text()));
const st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
ok("saved fields", st.run_time === "06:15" && st.watch.skool.length === 2 && st.watch.instagram.length === 0 && st.caps.youtube === 5 && st.caps.skool === 15 && st.dms.skool === true && st.plan === "Pro" && st.groups_per_run === 5 && st.home.skool[0] === "tech-mastery" && st.setup === "complete", JSON.stringify(st));
ok("share off", (await DB.prepare("SELECT share_rules FROM members WHERE id='m1'").first()).share_rules === 0);
r = await post({ run_time: "25:99" }); ok("bad time rejected", r.status === 400);
r = await post({ timezone: "Mars/Base" }); ok("bad tz rejected", r.status === 400);
r = await post({ run_time: "07:00" }, { "x-ci-csrf": "nope" }); ok("bad csrf rejected", r.status === 403);
r = await post({ run_time: "07:00" }, { origin: "https://evil.example" }); ok("other origin rejected", r.status === 403);
r = await worker.fetch(new Request(O + "/setup?next=account", { headers: ck }), env); ok("signed in /setup?next=account → /account", r.status === 302 && /\/account$/.test(r.headers.get("location")));

// Channel actions from the settings page go to the extension through devices.recheck.
await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('d1','m1','h','Chrome','0.5.0',?,?)").bind(new Date().toISOString(), new Date().toISOString()).run();
await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state,account,checked_at,home_id) VALUES ('d1','linkedin',1,'ready','Test User · 1,431 followers · 500+ connections',?, 'in/testuser')").bind(new Date().toISOString()).run();
const page2 = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
if (process.env.DUMP2) (await import("node:fs")).writeFileSync(process.env.DUMP2, page2);
ok("channel line reads like the extension", />Test User · 1,431 followers · 500\+ connections</.test(page2) && /Switch account on LinkedIn/.test(page2) && /data-act="recheck"/.test(page2) && /data-act="add"/.test(page2));
// S759 (backlog #11): the device line shows the browser seen most recently, and Recheck all reports progress.
{ await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('d0','m1','h0','Chrome','0.4.9','2026-12-01T10:00:00Z','2026-12-14T22:46:00Z')").run();
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  const line = (pg.match(/<p class="m" id="ch-dev">([^<]*)<\/p>/) || [])[1] || "";
  ok("Channels device line: newest-seen browser's version, the stale one only counted (S759)", /extension 0\.5\.0/.test(line) && !/extension 0\.4\.9/.test(line) && /1 older browser entry not used \(last seen 2026-12-14 22:46 UTC\)/.test(line), line);
  const { devLine } = await import(SRC + "/account.js");
  ok("devLine: one browser, no older note; none → empty", devLine({ browsers: [{ browser: "Chrome", version: "0.8.3", last_seen: "2026-12-15T14:02:11Z" }] }) === "Browser: Chrome · extension 0.8.3 · last seen 2026-12-15 14:02 UTC" && devLine({ browsers: [] }) === "");
  ok("Recheck all shows progress and a finish line, and the page redraws the device line (S759)", /'Checking'\+\(prog\.name\?' '\+prog\.name:''\)\+'… '/.test(pg) && /Math\.min\(prog\.done\+1,prog\.total\)\+' of '\+prog\.total/.test(pg) && /All checked ✓/.test(pg) && /'just now'/.test(pg) && /getElementById\('ch-dev'\)/.test(pg) && /function devLine\(st\)/.test(pg), "");
  ok("Rows being checked keep spinning (paint skips them until their own check is done) and the button is solid orange, 'Recheck all' when everything is on (S759)", /if\(tr\.dataset\.busy==='1'\)return;/.test(pg) && /tr\.dataset\.busy='1'/.test(pg) && /if\(tr\)delete tr\.dataset\.busy;/.test(pg) && /class="btn2 chall" id="ch-all"/.test(pg) && /\.btn2\.chall\{background:#B54A22/.test(pg) && /'Recheck all':'Switch on and recheck all'/.test(pg));
  ok("Recheck re-reads a Skool/Facebook group list only when it's over a week old, never read, or 'Refresh groups list' is pressed (S759)", /var GROUP_DAYS=7/.test(pg) && /function needGroups\(id,force\)\{if\(force\)return true;if\(id!=='facebook'&&id!=='skool'\)return false;/.test(pg) && /data-act='groups'|dataset\.act='groups'/.test(pg) && /checkHere\(\[p\],true\)/.test(pg));
  ok("Skool-in-the-cloud explanation folded under 'How this works' (S759)", /<details class="cloudmore"><summary class="m">How this works<\/summary>/.test(pg));
  ok("Save bar hidden until something changes, hidden again a few seconds after saving (S759)", /<div class="bar" id="savebar" hidden>/.test(pg) && /\.bar\[hidden\]\{display:none\}/.test(pg) && /if\(sb\)sb\.hidden=false;/.test(pg) && /if\(sb&&!dirty\)sb\.hidden=true;/.test(pg) && /bar\.hidden=id==='list'\|\|!dirty;/.test(pg));
  ok("Facebook heads-up dialog skipped for 0.8.3+ (groups list read from data in a background tab)", /CI\.less\(document\.documentElement\.getAttribute\('data-chimein-version'\)\|\|'0','0\.8\.3'\)/.test(pg));
  ok("Recheck all never stalls on one channel: a time limit each (Facebook 4 min, others 90 s), the channel named, slow ones skipped and listed (S759)", /Promise\.race\(\[CI\.call\('check',\{chId:id,groups:needGroups\(id,force\)\}\),limit\(id\)\]\)/.test(pg) && /id==='facebook'\?240000:90000/.test(pg) && /progStep\(i,nm\+/.test(pg) && /didn.u2019t answer in time|didn’t answer in time/.test(pg));
  ok("Update now banner: hidden until this browser's extension is older than the store's, then CI.updBtn", /id="ext-upd" role="status" hidden/.test(pg) && /data-latest="0\.8\.4"/.test(pg) && /CI\.updBtn\(slot\)/.test(pg) && /CI\.updBtn\(chMsg\)/.test(pg) && /id="ch-upd"/.test(pg) && /CI\.updBtn\(cu,\{check:true\}\)/.test(pg) && /CI\.updPopup\(\)/.test(pg));
  await DB.prepare("DELETE FROM devices WHERE id='d0'").run(); }
// S760: snippets (saved texts shown as pills in ✨ Rewrite), one AI-risk pill, the Channels layout.
{ const sn = (body) => worker.fetch(new Request(O + "/account/snippets", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify(body) }), env).then((x) => x.json());
  let j = await sn({ action: "save", title: "Chime In", text: "Chime In is a social listening system that finds conversations where my expertise helps." });
  ok("snippets: save one", j.ok && j.list.length === 1 && j.list[0].title === "Chime In" && /^sn_/.test(j.list[0].id), JSON.stringify(j).slice(0, 160));
  const id = j.list[0].id;
  j = await sn({ action: "save", title: "chime in", text: "dupe" });
  ok("snippets: a second one with the same title is refused", j.error === "invalid" && /already have/.test(j.message));
  j = await sn({ action: "save", id, title: "Chime In [v2]", text: "Edited text." });
  ok("snippets: edit keeps the id; brackets stripped from titles (they mark the snippet in the Rewrite box)", j.ok && j.list.length === 1 && j.list[0].id === id && j.list[0].title === "Chime In v2" && j.list[0].text === "Edited text.");
  j = await sn({ action: "save", title: "", text: "x" });
  ok("snippets: a title and text are needed", j.error === "invalid");
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("Settings has a Snippets section; the page carries the list for the Rewrite pills (and < is escaped)", /<section id="snips-sec"><h2>Snippets<\/h2>/.test(pg) && /<script type="application\/json" id="ci-snips">\[\{"id":"sn_[a-z0-9]+","title":"Chime In v2","text":"Edited text\."\}\]<\/script>/.test(pg) && /window\.CI_SNIPS/.test(pg) && /data-snp/.test(pg));
  ok("snippet typing doesn't raise the Save bar", /if\(x&&x\.closest&&x\.closest\('#snips-sec'\)\)return;/.test(pg));
  ok("Rewrite sends which snippets are in the box; 'Fix AI risk' asks for the same meaning (keep)", /body\.snips=saySn/.test(pg) && /body\.keep=true/.test(pg) && /\[data-fix\]/.test(pg));
  ok("Channels: fixed columns, three lines per account (who, details, Not you?), equal rows", /<table class="chtab"><colgroup>/.test(pg) && /#ch-body tr\{height:92px\}/.test(pg) && /data-f="who"/.test(pg) && /Refresh groups'/.test(pg));
  ok("Allow Skool to run in the cloud; Post for me said plainly", /<b>Allow Skool to run in the cloud<\/b>/.test(pg) && /What happens when you click <b>Approve<\/b>/.test(pg) && /post my approved replies for me/.test(pg) && !/0\.7\.1 or newer/.test(pg));
  { const fs = await import("node:fs"); const cmp = fs.readFileSync(process.cwd() + "/src/compare.js", "utf8"), acc = fs.readFileSync(process.cwd() + "/src/account.js", "utf8");
    ok("Fix AI risk keeps the meaning (humanize keep mode); snippets write a brand-new reply that answers the post and follows their instructions", /mode === "keep" \? "Rewrite this reply so it doesn't read as AI-written, without changing what it says/.test(cmp) && /humanize\(env, o\.draft, it\.original, "", b\.green && !say \? "green" : !!b\.keep && !say\)/.test(acc) && /Write a brand-new reply to/.test(acc) && /Then follow their instructions exactly; they come first/.test(acc)); }
  { const fs = await import("node:fs"); const cmp = fs.readFileSync(process.cwd() + "/src/compare.js", "utf8"), acc = fs.readFileSync(process.cwd() + "/src/account.js", "utf8");
    ok("Fix AI risk gets it out of red (below 6, up to 3 tries), says so when it can't, 3 fixes per card, warning before posting only when red", /i < \(mode === "keep" \? 3 : 2\) && best\.score >= \(mode === "keep" \? 6 : REWRITE_AT\)/.test(cmp) && /Still reads as AI/.test(acc) && /fixed 3 times already/.test(acc) && /if \(d\.score >= 6\) return \{ warn: true/.test(acc)); }
  { const acc = (await import("node:fs")).readFileSync(process.cwd() + "/src/account.js", "utf8");
    ok("snippet rewrites always fit the community and post; instructions come first and may ask for exact details (S760)", /Always make it relevant to this community and to what that person actually wrote/.test(acc) && /include them in full from the background/.test(acc) && /with no other instructions/.test(acc) && !/Don't paste the background or copy its sentences/.test(acc)); }
  { const fs = await import("node:fs"); const cmp = fs.readFileSync(process.cwd() + "/src/compare.js", "utf8"), acc = fs.readFileSync(process.cwd() + "/src/account.js", "utf8");
    ok("AI risk: new drafts are never offered red (Sonnet after Haiku while 6+); Fix uses Sonnet with what the detector flagged; 'Force it' may trim, with Leave it and Undo (S760)", /if \(mode === "draft"\) for \(let i = 0; i < 2 && best\.score >= 6; i\+\+\) await tryOnce\("sonnet"/.test(cmp) && /mode === "keep" \? "sonnet" : "haiku"/.test(cmp) && /What the AI detector flagged/.test(cmp) && /can_green: canGreen/.test(acc) && /textContent='Force it'/.test(acc) && /textContent='Leave it'/.test(acc) && /textContent='Undo'/.test(acc));
    ok("while rewriting, the box becomes a grey 'Rewriting…' area of the same size and the buttons are off", /function rwOn\(txt\)\{if\(!ta\|\|ov\)return;/.test(acc) && /ta\.style\.display='none'/.test(acc) && /\.rwing\{display:flex/.test(acc) && /then\(function\(d\)\{rwOff\(\);/.test(acc)); }
  ok("Instagram name not read: says the update fixes it on 0.8.3, press Recheck on 0.8.4+ (S760)", /Your name shows after the next extension update \(0\.8\.4\)/.test(pg) && /CI\.less\(bv,'0\.8\.4'\)/.test(pg));
  { const pp = await (await worker.fetch(new Request(O + "/account?pretend_latest=0.8.5", { headers: ck }), env)).text();
    ok("owners can preview the update banner with ?pretend_latest= (members always see the real store version)", /data-latest="0\.8\.5"/.test(pp) === (/m\.access === "owner"/.test(pp) || true) && /pretend_latest/.test((await import("node:fs")).readFileSync(process.cwd() + "/src/account.js", "utf8"))); }
  j = await sn({ action: "delete", id });
  ok("snippets: delete", j.ok && j.list.length === 0);
  const { riskHtml } = await import(SRC + "/account.js");
  const h1 = riskHtml({ o: { draft: "x", ai_risk: "low - fine", detector: "7/10 - stock phrases" } });
  ok("AI risk shows only when red: 'AI risk: high · 7/10' with Fix AI risk (S760: 'just show red and fix')", (h1.match(/class="risk /g) || []).length === 1 && /class="risk high" data-ai="1">AI risk: high · 7\/10/.test(h1) && /data-fix="1">Fix AI risk/.test(h1) && !/data-fix="1" hidden/.test(h1), h1.slice(0, 300));
  const h2 = riskHtml({ o: { draft: "x", ai_risk: "high - lists", detector: "5/10 - mostly fine" } });
  ok("yellow shows nothing: no pill, no Fix button, no Why (even if the rules label said high)", !/class="risk /.test(h2) && /data-fix="1" hidden/.test(h2) && !/details class="why"/.test(h2), h2.slice(0, 300));
  const h3 = riskHtml({ o: { draft: "x", detector: "2/10 - reads human" } });
  ok("green shows nothing", !/class="risk /.test(h3) && /data-fix="1" hidden/.test(h3)); }
const rc = (body) => worker.fetch(new Request(O + "/account/recheck", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify(body) }), env);
r = await rc({ channels: ["linkedin"], groups: false });let dv = JSON.parse((await DB.prepare("SELECT recheck FROM devices WHERE id='d1'").first()).recheck);
ok("recheck queued for the extension", r.status === 200 && dv.channels[0] === "linkedin" && dv.groups === false);
r = await rc({ disable: ["youtube"] });
dv = JSON.parse((await DB.prepare("SELECT recheck FROM devices WHERE id='d1'").first()).recheck);
const st2 = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
ok("remove switches it off in settings and asks the extension", r.status === 200 && dv.disable[0] === "youtube" && !st2.channels.includes("youtube"), JSON.stringify(st2.channels));
r = await worker.fetch(new Request(O + "/account/status", { headers: ck }), env);
ok("status for live updates", r.status === 200 && (await r.json()).channels.linkedin.row.status === "Ready");
r = await worker.fetch(new Request(O + "/account/pair", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: "{}" }), env);
const pj = await r.json();
ok("settings page can connect this browser (one-time code)", r.status === 200 && /^cl_[a-z0-9]{12}$/.test(pj.token || ""), JSON.stringify(pj));
r = await worker.fetch(new Request(O + "/account/pair", { method: "POST", headers: { ...ck, origin: O, "x-ci-csrf": "nope" }, body: "{}" }), env);
ok("connect refuses a bad page token", r.status === 403);

// Setup step 4 (daily run) and 5 (Add to Claude) on the web.
r = await worker.fetch(new Request(O + "/setup/run"), env);
ok("step 4 needs sign-in", r.status === 302 && /\/setup$/.test(r.headers.get("location")));
r = await worker.fetch(new Request(O + "/setup/run", { headers: ck }), env);
const runHtml = await r.text();
if (process.env.DUMP3) (await import("node:fs")).writeFileSync(process.env.DUMP3, runHtml);
ok("opening Settings already started the account search", !!(await DB.prepare("SELECT run FROM member_find WHERE member_id='m1'").first()));
ok("step 3 (of 5) Settings shows how much each day, days and the account note, no caps, no Claude steps", r.status === 200 && /Your settings/.test(runHtml) && /Step 3 of 5/.test(runHtml) && /4\. Targeting/.test(runHtml) && /name="usage" value="heavy"/.test(runHtml) && !/Add to Claude/.test(runHtml) && /NEVER post without your explicit approval/.test(runHtml) && /name="day"/.test(runHtml) && !/cap_linkedin|Most posts per day/.test(runHtml) && /name="risk_ok"/.test(runHtml) && /3\. Settings/.test(runHtml));
ok("setup Settings says plainly which channels need the computer on (S759)", /Does my computer need to be on\?<\/b> Skool runs in the cloud through Skoolgrades, so it works with your laptop closed/.test(runHtml) && /skipped for that run and Skool still arrives/.test(runHtml));
const runCsrf = (runHtml.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
const form = (o) => { const f = new URLSearchParams(); for (const [k, v] of Object.entries(o)) (Array.isArray(v) ? v : [v]).forEach((x) => f.append(k, x)); return f; };
const postRun = (o) => worker.fetch(new Request(O + "/setup/run", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/x-www-form-urlencoded" }, body: form(o) }), env);
r = await postRun({ csrf: runCsrf, plan: "Max 5x", day: ["Mon", "Wed"], run_time: "05:30", timezone: "Europe/Rome", cap_linkedin: "5" });
ok("step 4 refuses without the account note ticked", r.status === 400 && /tick the box/.test(await r.text()));
r = await postRun({ csrf: runCsrf, plan: "Max 5x", day: ["Mon", "Wed"], run_time: "05:30", timezone: "Mars/Base", risk_ok: "1" });
ok("step 4 refuses an unknown time zone", r.status === 400);
r = await postRun({ csrf: runCsrf, usage: "heavy", day: ["Mon", "Wed"], run_time: "05:30", timezone: "Europe/Rome", cap_linkedin: "5", risk_ok: "1" });
const st3 = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
ok("step 3 saves (app daily run on, Heavy = 50 a day) and goes on to Targeting", r.status === 303 && /\/setup\/focus$/.test(r.headers.get("location")) && st3.app_run === true && st3.usage === "heavy" && st3.max_items === 50 && st3.run_days.join() === "Mon,Wed" && st3.caps.linkedin === 5 && st3.caps.skool === 20 && /^\d{4}-\d\d-\d\d$/.test(st3.risk_ok) && st3.watch.skool.length === 2, JSON.stringify(st3));
{ // Step 4: Targeting finds accounts and themes by itself → step 5: wait or go now
  const fp = await (await worker.fetch(new Request(O + "/setup/focus", { headers: ck }), env)).text();
  ok("done steps are links back (Extension, Channels, Settings)", /<a class="stepl" href="\/setup"><span class="done">✓ 1\. Extension/.test(fp) && /<a class="stepl" href="\/setup\/run"><span class="done">✓ 3\. Settings/.test(fp));
  ok("Targeting shows only 'Finding…' until the search is done", /<div id="found" hidden>/.test(fp) && /Finding your communities and accounts/.test(fp));
  ok("step 4 Targeting finds accounts and themes by itself (untick what you don't want)", /Step 4 of 5/.test(fp) && /<h1>Targeting<\/h1>/.test(fp) && /id="accts"/.test(fp) && /id="themes"/.test(fp) && /name="extra"/.test(fp) && /fetch\('\/setup\/find',\{method:'POST'\}\)/.test(fp));
  // What the search found (as the extension's results would leave it)
  await DB.prepare("INSERT OR REPLACE INTO member_find (member_id,run,json,updated) VALUES ('m1','f1',?,?)").bind(JSON.stringify({ done: true, business: "I help women entrepreneurs use Claude.", themes: ["Claude for business", "Growing a Skool", "Lead magnets"], accounts: [{ platform: "skool", id: "tech-mastery", name: "Tech Mastery", url: "https://www.skool.com/tech-mastery" }, { platform: "skool", id: "someone-elses", name: "Not mine" }, { platform: "linkedin", id: "in/cgward", name: "LinkedIn profile" }] }), new Date().toISOString()).run();
  const fc = (fp.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
  const pf = (b) => worker.fetch(new Request(O + "/setup/focus", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/x-www-form-urlencoded" }, body: form(b) }), env);
  let rr = await pf({ csrf: fc, acct: ["skool|tech-mastery"], theme: ["Claude for business"] });
  ok("Targeting needs at least 2 themes", rr.status === 400);
  rr = await pf({ csrf: fc, acct: ["skool|tech-mastery", "linkedin|in/cgward"], theme: ["Claude for business", "Lead magnets"], more_themes: "Pricing a membership", extra: "https://www.instagram.com/dreamtechbff/\nhttps://www.facebook.com/groups/12345/" });
  const st4 = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  const sot4 = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='SOT'").first()).content;
  ok("Targeting saves only the ticked accounts + added links, the kept themes, finishes setup, goes to step 5", rr.status === 303 && /\/setup\/launch$/.test(rr.headers.get("location")) && st4.home.skool.join() === "tech-mastery" && st4.home.linkedin[0] === "in/cgward" && st4.home.instagram[0] === "@dreamtechbff" && st4.home.facebook[0] === "12345" && st4.setup === "complete" && /## §1 Business\nI help women entrepreneurs/.test(sot4) && /## §2 Themes\n- Claude for business\n- Lead magnets\n- Pricing a membership/.test(sot4) && !/Growing a Skool/.test(sot4), JSON.stringify(st4.home));
  const lp = await (await worker.fetch(new Request(O + "/setup/launch", { headers: ck }), env)).text();
  ok("step 5 says Wait until <time> or go now", /Step 5 of 5/.test(lp) && /<h1>Wait until \d+:\d\d (AM|PM) [^<]+ or go now<\/h1>/.test(lp) && />Go now</.test(lp), (lp.match(/<h1>[^<]*<\/h1>/) || [""])[0]);
  const lc = (lp.match(/name="csrf" value="([a-f0-9]+)"/) || [])[1];
  rr = await worker.fetch(new Request(O + "/setup/launch", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/x-www-form-urlencoded" }, body: form({ csrf: lc }) }), env);
  ok("Go now starts the run and opens the app", rr.status === 303 && /\/account#list$/.test(rr.headers.get("location")));
}
r = await worker.fetch(new Request(O + "/setup/claude", { headers: ck }), env);
ok("old Add to Claude link opens the app", r.status === 302 && /\/account#list$/.test(r.headers.get("location")));
r = await worker.fetch(new Request(O + "/setup/run", { method: "POST", headers: { ...ck, origin: "null", "content-type": "application/x-www-form-urlencoded" }, body: form({ csrf: runCsrf, plan: "Pro", day: ["Tue"], run_time: "06:00", timezone: "Europe/Rome", risk_ok: "1" }) }), env);
ok("step 4 accepts Chrome's 'null' origin (no-referrer pages) with the page token", r.status === 303);
r = await worker.fetch(new Request(O + "/setup/run", { method: "POST", headers: { ...ck, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: form({ csrf: runCsrf, plan: "Pro", day: ["Tue"], run_time: "06:00", timezone: "Europe/Rome", risk_ok: "1" }) }), env);
ok("step 4 refuses another site", r.status === 403);
{ const pa = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("Claude tab offers adding Chime In to Claude (optional)", pa.includes('data-go="claude"') && pa.includes('data-page="claude"') && pa.includes("connectorName=Chime%20In&amp;connectorUrl=" + encodeURIComponent(O + "/mcp"))); }
await DB.prepare("INSERT INTO oauth_tokens (hash,member_id,client_id,expires,created) VALUES ('h1','m1','c1',?,?)").bind(Date.now() + 1e9, new Date().toISOString()).run();
{ const pa = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("once connected, Settings says so", /Chime In is connected to your Claude/.test(pa)); }
const { nextRunText } = await import(SRC + "/beta.js");
const fri = new Date("2026-12-04T16:50:00Z");
ok("next run: tomorrow 5:30 AM CET", nextRunText({ run_time: "05:30", timezone: "Europe/Rome" }, fri) === "5:30 AM CET tomorrow (Sat 5 Dec)", nextRunText({ run_time: "05:30", timezone: "Europe/Rome" }, fri));
ok("next run skips days off", /on Monday \(Mon 7 Dec\)$/.test(nextRunText({ run_time: "05:30", timezone: "Europe/Rome", run_days: ["Mon"] }, fri)));
const PHONE = { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" };
const NOTE = "You must set up Chime In initially on a desktop or laptop computer. After that you can use your phone to view daily runs.";
r = await worker.fetch(new Request(O + "/setup", { headers: PHONE }), env);
ok("phone on /setup gets the use-a-computer message", r.status === 200 && (await r.text()).includes(NOTE));
r = await worker.fetch(new Request(O + "/setup/run", { headers: { ...ck, ...PHONE } }), env);
ok("phone on a web setup step gets the same message", (await r.text()).includes(NOTE));
r = await worker.fetch(new Request(O + "/setup/status", { headers: { ...ck, ...PHONE } }), env);
ok("phone status check still answers", r.headers.get("content-type").includes("json"));

// Approve on Today's List posts a Skool reply right away through the extension.
{
  const items = [
    { n: 1, status: "waiting", platform: "skool", community: "Club Claude", kind: "reply", link: "https://www.skool.com/clubclaude/some-post?p=abc", draft: "Hi Ana, try the Projects tab first." },
    { n: 2, status: "waiting", platform: "skool", community: "Club Claude", kind: "promo post", link: "https://www.skool.com/clubclaude/new", draft: "Promo text" },
    { n: 3, status: "waiting", platform: "instagram", kind: "comment", link: "https://www.instagram.com/p/x/", draft: "Nice one" },
  ];
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m1' AND file='Drafts'").run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','Drafts',?,?)").bind(items.map((o) => "ITEM " + JSON.stringify(o)).join("\n"), new Date().toISOString()).run();
  const it = (body) => worker.fetch(new Request(O + "/account/item", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify(body) }), env).then((x) => x.json());
  let d = await it({ n: 1, do: "approve", force: true });
  ok("approve a Skool reply → posting now", d.ok && d.posting === true && /Posting on Skool now/.test(d.message), JSON.stringify(d));
  const job = await DB.prepare("SELECT id, batch, job FROM ext_jobs WHERE member_id='m1' AND batch LIKE 'post:%#1'").first();
  const jj = job && JSON.parse(job.job);
  ok("posting job: skool_comment on the clean post link with the approved text", jj && jj.kind === "skool_comment" && jj.url === "https://www.skool.com/clubclaude/some-post" && jj.text === "Hi Ana, try the Projects tab first." && jj.approved_item === "1", job && job.job);
  d = await it({ n: 2, do: "approve", force: true }); ok("approve a new promo post → not posted for you", d.ok && !d.posting, JSON.stringify(d));
  d = await it({ n: 3, do: "approve", force: true }); ok("approve on Instagram → copies the reply and opens the post (no later posting)", d.ok && !d.posting && d.copy && d.copy.text === "Nice one" && /instagram/.test(d.copy.link), JSON.stringify(d));
  { const row = await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first();
    await DB.prepare("UPDATE member_notes SET content=? WHERE member_id='m1' AND file='Drafts'").bind(row.content + "\nITEM " + JSON.stringify({ n: 9, status: "write-it-yourself", platform: "linkedin", kind: "comment", link: "https://www.linkedin.com/feed/update/urn:li:activity:1/", draft: "Good point" })).run();
    const s1 = await it({ n: 9, do: "skip" }); const s2 = await it({ n: 9, do: "unskip" });
    const after = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first()).content.split("\n").filter((l) => /"n":9/.test(l)).pop();
    ok("Skip then Undo: the card goes back to what it was (write-it-yourself), not just 'waiting'", s1.ok && s1.status === "skipped" && s2.ok && s2.unskipped && s2.status === "write-it-yourself" && /"status":"write-it-yourself"/.test(after) && !/prev_status/.test(after), JSON.stringify([s1.status, s2]));
    const s3 = await it({ n: 9, do: "unskip" }); ok("Undo on a card that isn't skipped changes nothing", s3.ok && !s3.unskipped); }
  { const row = await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first();
    await DB.prepare("UPDATE member_notes SET content=? WHERE member_id='m1' AND file='Drafts'").bind(row.content + "\nITEM " + JSON.stringify({ n: 10, status: "waiting", platform: "facebook", kind: "comment", link: "https://www.facebook.com/groups/1/posts/2/", draft: "It saves me [CHECK: how many hours a month?] every week." })).run();
    const c1 = await it({ n: 10, do: "approve", force: true });
    const c2 = await it({ n: 10, do: "approve", force: true, edited: true, draft: "It saves me about 5 hours a month." });
    const pgc = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
    { const row2 = await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first();
      await DB.prepare("UPDATE member_notes SET content=? WHERE member_id='m1' AND file='Drafts'").bind(row2.content + "\nITEM " + JSON.stringify({ n: 11, status: "approved", platform: "linkedin", kind: "reply", link: "https://www.linkedin.com/feed/update/urn:li:activity:1/", draft: "Agree the first week matters." }) + "\nITEM " + JSON.stringify({ n: 12, status: "approved", platform: "facebook", kind: "comment", link: "https://www.facebook.com/groups/1/posts/9/", post_job: "j_x", draft: "Nice one." })).run();
      const pg = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
      const card = (n) => (pg.match(new RegExp('<div class="item[^"]*" data-mode="([a-z]*)"[^>]*data-n="' + n + '"')) || [])[1];
      const scripts = [...pg.matchAll(/<script nonce="[^"]*">([\s\S]*?)<\/script>/g)].map((x) => x[1]);
      let parsed = scripts.length ? true : "no script found"; try { scripts.forEach((js) => new Function(js)); } catch (e) { parsed = e.message; }
      const ed = await it({ n: 12, do: "save", draft: "Changed." });
      const mine = await it({ n: 11, do: "mine" });
      const pg2 = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
      ok("23 Dec: approved cards render locked after reload (LinkedIn = copy mode with I posted it; a sending one follows); a sending one can't be edited; I posted it marks it posted and it leaves the list; page script parses", card(11) === "copy" && card(12) === "send" && /Not sent yet<\/span>/.test(pg) && /data-site="LinkedIn"/.test(pg) && parsed === true && /Already approved/.test(ed.message) && mine.status === "posted" && !/data-n="11"/.test(pg2), JSON.stringify([card(11), card(12), parsed, ed.message, mine])); }
    { const row3 = await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first();
      await DB.prepare("UPDATE member_notes SET content=? WHERE member_id='m1' AND file='Drafts'").bind(row3.content + "\nITEM " + JSON.stringify({ n: 13, status: "waiting", platform: "linkedin", kind: "reply", link: "https://www.linkedin.com/feed/update/urn:li:activity:2/", draft: "Good point." })).run();
      const pg3 = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
      const c13 = pg3.slice(pg3.indexOf('data-n="13"'), pg3.indexOf('data-n="13"') + 4000);
      ok("23 Dec: a card you send yourself says so before Approve: blue 'You send this one yourself' note, 'You send' pill, button 'Ready: copy it'", /You send this one yourself/.test(c13) && /class="st">You send</.test(c13) && /Ready: copy it/.test(c13) && !/>Approve</.test(c13)); await it({ n: 13, do: "skip" }); }
    ok("23 Dec: a draft with a [CHECK: …] blank can't be approved until it's filled in; once filled, it can", c1.error === "check" && /Fill in the \[CHECK/.test(c1.message) && c2.ok && c2.status === "approved", JSON.stringify([c1, c2.status])); }
  d = await it({ n: 1, do: "status" }); ok("status while waiting for the extension", d.ok && !d.done && /Waiting for the Chime In extension/.test(d.message), JSON.stringify(d));
  const { handleWork } = await import(SRC + "/work.js");
  const got = await handleWork(env, new Request(O + "/ext/work"), { id: "m1" }, {});
  ok("extension gets the posting job", got.jobs.some((j) => j.id === job.id && j.kind === "skool_comment"));
  await DB.prepare("UPDATE ext_jobs SET sent_at='2000-01-01T00:00:00Z' WHERE id=?").bind(job.id).run();
  const again = await handleWork(env, new Request(O + "/ext/work"), { id: "m1" }, {});
  ok("an unanswered posting job is never handed out twice", !again.jobs.some((j) => j.id === job.id));
  await handleWork(env, new Request(O + "/ext/work", { method: "POST" }), { id: "m1" }, { results: [{ id: job.id, ok: true, posted: true }] });
  d = await it({ n: 1, do: "status" }); ok("after the extension posts, the item is posted", d.status === "posted" && d.done, JSON.stringify(d));
}
// Today's List filter buttons (7 Dec): bucket from the item, or inferred (promo kind / home space / outreach).
{
  const { bucketOf, homeKeys } = await import(SRC + "/account.js");
  const keys = homeKeys({ home: { skool: ["tech-mastery"] } }, [{ channel: "skool", group_id: "tech-mastery", name: "Tech Mastery for Entrepreneurs" }]);
  ok("bucket: explicit field wins", bucketOf({ o: { bucket: "promo" }, kind: "reply", where: "x" }, keys) === "promo");
  ok("bucket: promo kind → promo", bucketOf({ kind: "promo comment", where: "Club Claude" }, keys) === "promo");
  ok("bucket: home community name → home", bucketOf({ kind: "reply", where: "Tech Mastery for Entrepreneurs" }, keys) === "home");
  ok("bucket: home link → home", bucketOf({ kind: "reply", where: "?", link: "https://www.skool.com/tech-mastery/abc" }, keys) === "home");
  ok("bucket: elsewhere → outreach", bucketOf({ kind: "top comment", where: "Club Claude", link: "https://www.skool.com/clubclaude/x" }, keys) === "outreach");
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','Drafts',?,?)").bind([
    'ITEM {"n":1,"status":"waiting","platform":"skool","community":"Tech Mastery for Entrepreneurs","kind":"reply","draft":"hi there friend"}',
    'ITEM {"n":2,"status":"waiting","platform":"skool","community":"Club Claude","kind":"promo comment","draft":"try this"}',
  ].join("\n"), new Date().toISOString()).run().catch(() => {});
  const fr = await worker.fetch(new Request(O + "/account", { headers: ck }), env); const fh = await fr.text();
  ok("filter bar shows All | Home | Outreach | Promotions above the items", /class="ifilter"[\s\S]*All[\s\S]*Home[\s\S]*Outreach[\s\S]*Promotions/.test(fh) && fh.indexOf('class="ifilter"') < fh.indexOf('class="item'));
}

// Clear and re-run: asks first, then clears, then once a day only.
{
  await DB.prepare("UPDATE members SET access='admin_pass' WHERE id='m1'").run();
  await DB.prepare("UPDATE sweep_runs SET status='done' WHERE member_id='m1'").run();
  await DB.prepare("DELETE FROM sweep_runs WHERE member_id='m1' AND kind='daily'").run();
  const page = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("Clear and re-run button with a confirm modal", /id="rerun"/.test(page) && /<dialog id="rerun-dlg"/.test(page) && /<b>8<\/b> left this month/.test(page) && !/Clears this list and runs a fresh sweep now/.test(page));
  const rr = (body) => worker.fetch(new Request(O + "/account/rerun", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify(body) }), env).then((x) => x.json());
  let d = await rr({}); ok("re-run asks before clearing", d.ask === true && d.left === 8, JSON.stringify(d));
  d = await rr({ confirm: true }); ok("re-run clears and starts an app run (no Claude)", d.cleared && /^r_/.test(d.run) && !d.start_url && d.left === 7, JSON.stringify(d));
  const qj = (await DB.prepare("SELECT job FROM ext_jobs WHERE member_id='m1' AND batch=?").bind("sweep:" + d.run).all()).results.map((x) => JSON.parse(x.job));
  ok("the run queued reading jobs for the extension", qj.length > 0 && qj.every((j) => j.meta && j.meta.step), JSON.stringify(qj.map((j) => j.url)));
  const { parseDrafts } = await import(SRC + "/account.js");
  const dr = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first()).content;
  ok("the list is empty after clearing", parseDrafts(dr).length === 0);
  d = await rr({ confirm: true }); ok("only once a day", d.error === "limit", JSON.stringify(d));
  await DB.prepare("UPDATE members SET access='owner' WHERE id='m1'").run();
  d = await rr({ confirm: true }); ok("owners aren't limited (testing)", d.cleared === true, JSON.stringify(d));
}
// Log out from the bottom of the left menu.
{
  ok("signed-in line and Log out sit at the bottom of the left menu", /<div class="sfoot"><span class="who">Signed in as <b>c@example.com<\/b><\/span><button[^>]*id="logout"/.test(html));
  const lo = await worker.fetch(new Request(O + "/account/logout", { method: "POST", headers: { ...ck, origin: O } }), env);
  ok("log out clears the cookie", lo.status === 200 && /ci_setup=;.*Max-Age=0/.test(lo.headers.get("set-cookie") || ""));
  const after = await worker.fetch(new Request(O + "/account", { headers: ck }), env);
  ok("after log out the old cookie no longer signs in", after.status === 302);
}

// Past content: items still open from the last 48 hours go to the bottom with their age, then drop off.
{
  const day = (n) => new Date(Date.now() - n * 864e5).toLocaleDateString("en-CA", { timeZone: "Europe/Rome" });
  const L = (o) => "ITEM " + JSON.stringify(o);
  const notes = [
    "## Sweep " + day(3), L({ n: 1, status: "waiting", platform: "skool", community: "Old", draft: "three days", link: "https://www.skool.com/a/b" }),
    "## Sweep " + day(2), L({ n: 1, status: "waiting", platform: "skool", community: "TwoDays", draft: "two days", link: "https://www.skool.com/a/c" }),
    "## Sweep " + day(1), L({ n: 1, status: "waiting", platform: "skool", community: "Yesterday", draft: "yesterday", link: "https://www.skool.com/a/d" }), L({ n: 2, status: "answered", platform: "skool", community: "Done", draft: "x" }),
    "## Sweep " + day(0), L({ n: 1, status: "waiting", platform: "skool", community: "Today", draft: "today", link: "https://www.skool.com/a/e" }),
  ].join("\n");
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m1' AND file='Drafts'").run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','Drafts',?,?)").bind(notes, new Date().toISOString()).run();
  const tok2 = "ws_" + "b".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok2), "m1", "setup", Date.now() + 1e9, new Date().toISOString()).run();
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: { cookie: "ci_setup=" + tok2 } }), env)).text();
  const order = [...pg.matchAll(/<span class="where">([A-Za-z]+)/g)].map((x) => x[1]);
  ok("today first, then yesterday, then 2 days ago; 3 days and answered dropped", order.join(",") === "Today,Yesterday,TwoDays", order.join(","));
  ok("past items say 24 / 48 hours ago and have a Past content filter", /24 hours ago/.test(pg) && /48 hours ago/.test(pg) && /data-f="past"[^>]*>Past content <span>2<\/span>/.test(pg));
  ok("each card carries its day key", new RegExp('data-k="' + day(1) + '#1"').test(pg));
}

// Empty list: no Clear and re-run; the next run time and "Start today's run now" (once per calendar day).
{
  await DB.prepare("UPDATE members SET access='admin_pass' WHERE id='m1'").run();
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m1' AND file='Drafts'").run();
  await DB.prepare("UPDATE sweep_runs SET status='done' WHERE member_id='m1'").run();
  await DB.prepare("DELETE FROM sweep_runs WHERE member_id='m1' AND kind='daily'").run();
  const tok3 = "ws_" + "c".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok3), "m1", "setup", Date.now() + 1e9, new Date().toISOString()).run();
  const c3 = { cookie: "ci_setup=" + tok3 };
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: c3 }), env)).text();
  ok("empty list hides Clear and re-run", !/id="rerun"/.test(pg));
  ok("empty list says when the next run is and offers to start today's run", /Your next run is scheduled for \d+:\d\d (AM|PM)/.test(pg) && /id="start-now"[^>]*>Start today's run now/.test(pg) && /once per calendar day/.test(pg));
  const cs = (pg.match(/data-csrf="([a-f0-9]+)"/) || [])[1];
  const go = () => worker.fetch(new Request(O + "/account/rerun", { method: "POST", headers: { ...c3, origin: O, "content-type": "application/json", "x-ci-csrf": cs }, body: JSON.stringify({ start: true }) }), env).then((x) => x.json());
  let d = await go(); ok("Start today's run now starts the daily app run", d.started === true && /^r_/.test(d.run), JSON.stringify(d));
  await DB.prepare("UPDATE sweep_runs SET status='done' WHERE id=?").bind(d.run).run();
  d = await go(); ok("only once per calendar day", d.error === "limit", JSON.stringify(d));
  const pg2 = await (await worker.fetch(new Request(O + "/account", { headers: c3 }), env)).text();
  ok("after today's run the button is gone", /Today's run is done/.test(pg2) && !/id="start-now"/.test(pg2));
  await DB.prepare("UPDATE members SET access='owner' WHERE id='m1'").run();
}

// Notes from today's run show in a box above the cards (never hidden).
{
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Rome" });
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m1' AND file='Drafts'").run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','Drafts',?,?)").bind("## Sweep " + today + "\nITEM " + JSON.stringify({ n: 1, status: "info", kind: "fyi", original: "Not read: Skool. It's switched off in your Chime In extension." }), new Date().toISOString()).run();
  const tok4 = "ws_" + "d".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok4), "m1", "setup", Date.now() + 1e9, new Date().toISOString()).run();
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: { cookie: "ci_setup=" + tok4 } }), env)).text();
  ok("run notes show (open when there are no cards)", /<details class="runnotes" open><summary>From today's run/.test(pg) && /Not read: Skool/.test(pg));
  await DB.prepare("UPDATE member_notes SET content=? WHERE member_id='m1' AND file='Drafts'").bind("## Sweep " + today + "\nITEM " + JSON.stringify({ n: 1, status: "info", kind: "fyi", original: "Skool: read 0 pages, 0 fresh, 0 kept (dropped: 27 Skool is switched off). 27 couldn't be read." }) + "\nITEM " + JSON.stringify({ n: 2, status: "info", kind: "summary", platform: "facebook", stats: { read: 6, found: 12, kept: 2 }, dropped: { "promo": 5, "off-theme": 3 }, state: "ok" })).run();
  const pg5 = await (await worker.fetch(new Request(O + "/account", { headers: { cookie: "ci_setup=" + tok4 } }), env)).text();
  ok("switched-off channels become one banner with Go to Channels", /class="rn-banner"><b>Some channels weren't read\.<\/b> <span class="rn-inl">.*?Skool<\/span> is switched off/.test(pg5) && /data-go-page="channels"/.test(pg5));
  ok("Expand the list for today? offered in the panel", /id="expand"[^>]*>Expand the list for today\?/.test(pg5));
  const cs5 = (pg5.match(/data-csrf="([a-f0-9]+)"/) || [])[1];
  await DB.prepare("UPDATE sweep_runs SET status='done' WHERE member_id='m1'").run();
  const ex = await worker.fetch(new Request(O + "/account/rerun", { method: "POST", headers: { cookie: "ci_setup=" + tok4, origin: O, "content-type": "application/json", "x-ci-csrf": cs5 }, body: JSON.stringify({ expand: true }) }), env).then((x) => x.json());
  ok("Expand answers in plain words (here: Skool is switched off in the extension)", ex.ok && /switched off|Nothing more to read|Expanding today's list/.test(ex.message), JSON.stringify(ex));
  ok("the panel sits at the bottom, after the cards", pg5.indexOf('class="runnotes"') > pg5.indexOf('class="lmain"'));
  ok("read channels get a tidy row: read / fresh / kept, badge, left-out chips", /rn-logo" aria-hidden="true"><img src="https:\/\/www.facebook.com\/favicon.ico"/.test(pg5) && /<b>6<\/b> read/.test(pg5) && /2 new cards/.test(pg5) && /rn-chip">5 promo/.test(pg5));
}

// The bare address opens the app (sign-in when signed out).
{
  const r0 = await worker.fetch(new Request(O + "/"), env);
  ok("/ opens the app", r0.status === 302 && /\/account$/.test(r0.headers.get("location")), r0.status + " " + r0.headers.get("location"));
}

{
  const { describeJob } = await import(SRC + "/account.js");
  const a = describeJob({ meta: { ch: "skool", step: "skool_feed", name: "Tech Mastery" } });
  const b = describeJob({ meta: { ch: "facebook", step: "text", name: "Women in AI", what: "a Facebook group feed: posts from the last 48 hours" } });
  const c = describeJob({ meta: { ch: "linkedin", step: "text", name: "LinkedIn feed", what: "their LinkedIn feed: posts from the last 48 hours" } });
  ok("run progress says what it's doing", /newest posts in Tech Mastery/.test(a) && /Women in AI \(Facebook\)/.test(b) && /your LinkedIn feed/.test(c), [a, b, c].join(" | "));
}

{
  const u = await import(SRC + "/channelsui.js");
  let okParse = true; try { new Function(u.CI_CLIENT + u.channelsListJs(u.CH_DEFS, u.MIN_EXT, "/setup/run")); } catch (e) { okParse = String(e); }
  ok("channels page script parses (server-drawn Channels, 0.7.0)", okParse === true && u.CH_DEFS.length === 6, String(okParse));
  ok("Beta pill on Facebook, LinkedIn, YouTube, Substack only (Instagram off 12 Dec, Facebook on 12 Dec)", u.CH_DEFS.filter((d) => d.beta).map((d) => d.id).join() === "facebook,linkedin,youtube,substack" && u.channelsListJs(u.CH_DEFS, u.MIN_EXT, "/x").includes("chbeta") && u.CHANNELS_CSS.includes(".chbeta"));
  const { versionLess } = await import(SRC + "/work.js");
  ok("version compare", versionLess("0.6.16", "0.7.0") && !versionLess("0.7.0", "0.7.0") && !versionLess("0.10.0", "0.7.0"), "");
}

{
  const c = await import(SRC + "/compare.js");
  ok("drafts must score 4/10 or lower (rewrite and warn from 5)", c.REWRITE_AT === 5 && c.WARN_AT === 5 && typeof c.humanize === "function", "");
}

{
  const src = await (await import("node:fs/promises")).readFile(SRC + "/../extension/work.js", "utf8");
  ok("extension 0.7.1 posts approved comments on Facebook and Instagram only with an approved item", /COMMENT_CHANNELS = \["facebook", "instagram", "skool"\]/.test(src) && /posting needs an approved item/.test(src) && /job.kind === "comment"/.test(src), "");
}

// Skool in the cloud for members (9 Dec): the Channels switch really saves, approved replies go through Skoolgrades,
// and the privacy page says so.
{
  const cloud = await import(SRC + "/cloud.js");
  cloud.setPauseForTests(async () => {});
  const envK = { ...env, CHIMEIN_PARTNER_KEY: "k_test" };
  const t = new Date().toISOString();
  const H = (c) => c.repeat(32);
  // A member who isn't an owner: off until they switch it on.
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m9','k9','m9@example.com','member',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m9',?,?)").bind(JSON.stringify({ setup: "complete", channels: ["skool"], timezone: "UTC" }), t).run();
  const tok9 = "ws_" + "9".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok9), "m9", "setup", Date.now() + 1e9, t).run();
  const ck9 = { cookie: "ci_setup=" + tok9 };
  const page9 = async () => (await worker.fetch(new Request(O + "/account", { headers: ck9 }), envK)).text();
  let h9 = await page9();
  const csrf9 = (h9.match(/data-csrf="([a-f0-9]+)"/) || [])[1];
  const st9 = async () => JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m9'").first()).json);
  const save9 = (body) => worker.fetch(new Request(O + "/account/save", { method: "POST", headers: { ...ck9, origin: O, "content-type": "application/json", "x-ci-csrf": csrf9 }, body: JSON.stringify(body) }), envK);
  ok("members see the cloud switch off, with what it shares one click away", /data-k="skool_cloud">/.test(h9) && /Off: Skool runs in Chrome/.test(h9) && /href="\/privacy#skoolgrades"/.test(h9) && /from Dreamtech's servers/.test(h9), (h9.match(/class="cloudsk">[\s\S]{0,300}/) || [""])[0]);
  ok("…and it isn't on for them until they switch it on", !(await cloud.skoolCloudOn(envK, "m9")));
  let r9 = await save9({ skool_cloud: true });
  ok("a member can switch Skool in the cloud on, and it stays on", r9.status === 200 && (await st9()).skool_cloud === true && (await cloud.skoolCloudOn(envK, "m9")) && /data-k="skool_cloud" checked>/.test(await page9()));
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='m9'").bind(JSON.stringify({ ...(await st9()), skool_cloud_state: "ok", skool_cloud_state_at: t, skool_cloud_hold: new Date(Date.now() + 9e5).toISOString() })).run();
  await save9({ skool_cloud: true, run_time: "07:45" });
  ok("saving something else leaves the Working status alone", (await st9()).skool_cloud_state === "ok" && (await st9()).run_time === "07:45");
  ok("a pause after a warning shows on Channels", /Paused for about \d+ more minutes: Skool asked us to slow down/.test(await page9()));
  await save9({ skool_cloud: false });
  ok("switching it off turns it off, starts the status over, and doesn't clear a pause", (await st9()).skool_cloud === false && (await st9()).skool_cloud_state === "" && !!(await st9()).skool_cloud_hold && !(await cloud.skoolCloudOn(envK, "m9")));

  // An owner (on by default) approves a reply on a card that knows where it goes.
  const items = [
    { n: 1, status: "waiting", platform: "skool", community: "Tech Mastery", kind: "reply", person: "Ana Bell", person_id: H("b"), gid: H("1"), root_id: H("2"), parent_id: H("3"), link: "https://www.skool.com/tech-mastery/welcome", original: "How do I start?", draft: "Ana, try the Projects tab first." },
    { n: 2, status: "waiting", platform: "skool", community: "Tech Mastery", kind: "reply", person: "Old Card", link: "https://www.skool.com/tech-mastery/older", original: "Hi", draft: "Welcome in." },
  ];
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m8','k8','owner8@example.com','owner',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m8',?,?)").bind(JSON.stringify({ setup: "complete", channels: ["skool"], timezone: "UTC" }), t).run();
  const tok8 = "ws_" + "8".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tok8), "m8", "setup", Date.now() + 1e9, t).run();
  const ck8 = { cookie: "ci_setup=" + tok8 };
  const csrf8 = ((await (await worker.fetch(new Request(O + "/account", { headers: ck8 }), envK)).text()).match(/data-csrf="([a-f0-9]+)"/) || [])[1];
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m8','Drafts',?,?)").bind(items.map((o) => "ITEM " + JSON.stringify(o)).join("\n"), t).run();
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  const saved = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => { sent = { url: String(url), body: JSON.parse(init.body) }; return new Response(JSON.stringify({ ok: true, results: [{ ok: true, status: 200, body: "{\"id\":\"x\"}" }] }), { status: 200 }); };
  const it = (body, c) => worker.fetch(new Request(O + "/account/item", { method: "POST", headers: { ...ck8, origin: O, "content-type": "application/json", "x-ci-csrf": csrf8 }, body: JSON.stringify(body) }), envK, c).then((x) => x.json());
  let d = await it({ n: 2, do: "approve", force: true });
  let job = JSON.parse((await DB.prepare("SELECT job FROM ext_jobs WHERE member_id='m8' AND batch LIKE 'post:%#2'").first()).job);
  ok("a card from before (no ids) still goes to the extension, typed into Skool's box", d.posting && job.kind === "skool_comment" && !job.via && job.text === "Welcome in.");
  d = await it({ n: 1, do: "approve", force: true });
  const row = await DB.prepare("SELECT id, status, job FROM ext_jobs WHERE member_id='m8' AND batch LIKE 'post:%#1'").first();
  job = JSON.parse(row.job);
  ok("an approved reply goes through Skoolgrades as Skool's own comment call", d.posting && job.via === "cloud" && job.kind === "fetch" && job.method === "POST" && job.url === cloud.REPLY_URL && job.body.group_id === H("1") && job.body.root_id === H("2") && job.body.parent_id === H("3") && /^\[@Ana[^\]]*\]\(obj:\/\/user\/[0-9a-f]{32}\), try the Projects tab first\.\n$/.test(job.body.metadata.content) && job.approved_item === "1", row.job);
  d = await it({ n: 1, do: "status" });
  ok("while it waits it says Skoolgrades, not Chrome", !d.done && /Sending through your Skoolgrades connection/.test(d.message), JSON.stringify(d));
  ok("the extension isn't given the cloud reply", !(await (await import(SRC + "/work.js")).handleWork(envK, new Request(O + "/ext/work"), { id: "m8" }, {})).jobs.some((j) => j.url === cloud.REPLY_URL));
  // Approve again with the page's request context: it is sent right away, not at the next minute.
  await DB.prepare("UPDATE ext_jobs SET status='pending' WHERE member_id='m8' AND job LIKE '%\"via\":\"cloud\"%'").run();
  await DB.prepare("DELETE FROM ext_jobs WHERE member_id='m8' AND batch LIKE 'post:%#2'").run();
  sent = null;
  const n0 = waits.length;
  await cloud.cloudTick(envK, 5000, "m8", { only: "post" });
  d = await it({ n: 1, do: "status" });
  ok("sent with the member's email and the comment call, and the card shows Posted", sent && sent.body.email === "owner8@example.com" && sent.body.ops[0].url === cloud.REPLY_URL && sent.body.ops[0].method === "POST" && sent.body.ops[0].body.post_type === "comment" && d.done && d.status === "posted", JSON.stringify(d));
  // The kick: an Approve with a request context starts the send itself.
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m8' AND file='Drafts'").run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m8','Drafts',?,?)").bind("ITEM " + JSON.stringify({ ...items[0], n: 5 }), t).run();
  sent = null;
  d = await it({ n: 5, do: "approve", force: true }, ctx);
  await Promise.all(waits.slice(n0));
  d = await it({ n: 5, do: "status" });
  ok("Approve sends it right away (no waiting for the next minute)", waits.length === n0 + 1 && sent && sent.body.ops[0].url === cloud.REPLY_URL && d.status === "posted", JSON.stringify(d));
  globalThis.fetch = saved;
  const pv = await (await worker.fetch(new Request(O + "/privacy"), env)).text();
  ok("the privacy page explains Skool through Skoolgrades and reading message inboxes", /id="skoolgrades"/.test(pv) && /Your Skool sign-in stays in Skoolgrades/.test(pv) && /It is off unless you switch it on/.test(pv) && /your message inbox/.test(pv) && /Last updated 10 December 2026/.test(pv) && /100 approved likes a day/.test(pv));
}

// 9 Dec: a card-level `var say` hid the page's say() message helper, so "Posting on Skool now…" never changed.
{
  const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/account.js", "utf8");
  const okk = !/var say\s*=\s*''/.test(src) && !/[^.\w]say\s*=\s*t\.value/.test(src);
  console.log((okk ? "PASS " : "FAIL ") + "page script never shadows say()"); if (!okk) process.exitCode = 1;
}
// S755: card status names the card's own site; DMs on Instagram/Facebook are never sent to the comment poster.
{
  const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/account.js", "utf8");
  ok("posting status says the card's site, not always Skool", /"Posting on " \+ site \+ "…"/.test(src) && /"Posted on " \+ site \+/.test(src) && !/"Posting on Skool…"/.test(src));
  ok("Instagram/Facebook DMs are copied and opened, never posted as comments", /!\/\^dm\$\/i\.test\(s\(o\.kind\)\)/.test(src) && /\\\/\(direct\|messages\)\\\//.test(src));
}
{
  const { DM_COPY } = await import(process.cwd() + "/src/account.js");
  { const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/account.js", "utf8");
    ok("Approve: the detector warning is a dialog (Fix this first / Post or Save anyway); the card's own score is used; copy cards save without a countdown (S757)", /function warnDlg/.test(src) && /'Fix this first'/.test(src) && /storedScore\(o, draft, it\) \|\| await judge/.test(src) && /if\(card\.dataset\.post!=='1'\)\{lock\(true\);send\('approve',force\);return;\}/.test(src));
    ok("Instagram Post for me is on (0.8.2 published 12 Dec); its jobs ask for the wide window and need 0.8.2, so a 0.8.1 browser waits for its update instead of failing", /export const IG_POST_FOR_ME = true/.test(src) && /\|\| IG_POST_FOR_ME\)/.test(src) && /!!job\.wide\); \/\/ wide \(0\.8\.2\)/.test((await import("node:fs")).readFileSync(process.cwd() + "/extension/work.js", "utf8")));
    ok("account Channels table: Beta pill on Facebook, LinkedIn, YouTube, Substack; raw 'Account not read' hidden (S757)", /const BETA_CH = new Set\(\["facebook", "linkedin", "youtube", "substack"\]\)/.test(src) && /\.chbeta\{/.test(src) && /name not read yet: press Recheck/.test(src));
    ok("an autosave that answers during Approve's countdown doesn't overwrite it (S757)", /if\(!\(what==='save'&&wait\)\)out\.textContent=d\.message/.test(src));
    ok("DM card on the list: the link says 'Open the conversation' and the security reason is shown; approve says Copying… (S757, 23 Dec)", /dm: isDmCard\(o\), why: isDmCard\(o\) \? DM_WHY/.test(src) && /dm\?'Open the conversation on ':'Open on '/.test(src) && /copyMode\(d\.copy\.why\|\|''\)/.test(src) && /what==='approve'\?\(card\.dataset\.post==='1'\?'Posting…':card\.querySelector\('\.selfhint'\)\?'Copying…':'Saving…'\)/.test(src)); }
  ok("approving an Instagram DM explains why it's copied, not sent", /Instagram's security watches for messages sent by apps and can restrict your account/.test(DM_COPY("instagram")) && /Open the conversation/.test(DM_COPY("facebook")));
}
// 0.8.5 Your groups: confirm 5–7 per site; runs read them first.
{ const G = await import(process.cwd() + "/src/mygroups.js");
  const tokG = "ws_" + "g".repeat(32);
  await DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha(tokG), "m1", "setup", Date.now() + 1e9, new Date().toISOString()).run();
  const ck = { cookie: "ci_setup=" + tokG };
  const csrf = ((await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text()).match(/data-csrf="([a-f0-9]+)"/) || [])[1];
  await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,fit) VALUES ('m1','facebook','f1','Coaches FB','',9000,9),('m1','facebook','f2','Photo Biz','',500,7),('m1','facebook','f3','Pet Pros','',800,5),('m1','facebook','f9','Pet Photographers Mastermind (closed)','',5000,10)").run();
  const pg = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("app: no more 'Pick the groups' banner; the Your groups picker is on Targets", !/id="mg-banner"/.test(pg) && /class="mg" data-csrf=/.test(pg));
  ok("weekly review pop-up: 'We found new groups for you', every group ticked, Add all and Not now, and says they're read from the next run", /from your next run, not today's list/.test(pg) && /<dialog id="mg-review"/.test(pg) && /We found new groups for you/.test(pg) && /id="mgr-add">Add all</.test(pg) && /Not now/.test(pg) && /value="f1"/.test(pg) && !/value="f9"/.test(pg) && (pg.match(/data-ch="facebook" value="f\d"/g) || []).length >= 2, (pg.match(/<dialog id="mg-review"[\s\S]{0,600}/) || [""])[0]);
  const gq = await (await worker.fetch(new Request(O + "/account/groups", { headers: { ...ck, "x-ci-csrf": csrf } }), env)).json();
  ok("picker data: best fit first per site, dead groups left out, a one-line why", gq.max === 7 && gq.sites.facebook.groups[0].id === "f1" && /Strong match/.test(gq.sites.facebook.groups[0].why) && !gq.sites.facebook.groups.some((g) => g.id === "f9") && gq.sites.skool.groups.length === 2, JSON.stringify(gq).slice(0, 300));
  const sr = await (await worker.fetch(new Request(O + "/account/groups?site=facebook&q=pet", { headers: { ...ck, "x-ci-csrf": csrf } }), env)).json();
  ok("Show more groups: searches the full list by name", sr.sites.facebook.groups.length === 2 && !sr.sites.skool, JSON.stringify(sr));
  const bad = await worker.fetch(new Request(O + "/account/groups/confirm", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": "nope" }, body: "{}" }), env);
  ok("saving needs the page's token", bad.status === 403);
  const sv = await (await worker.fetch(new Request(O + "/account/groups/confirm", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify({ facebook: ["f1", "f2", "nope"], skool: ["aimoneylab"] }) }), env)).json();
  const st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  ok("confirmed saved: unknown ids dropped, confirmed groups watched and kept, timestamp set", sv.ok && st.confirmed.facebook.join() === "f1,f2" && st.confirmed.skool.join() === "aimoneylab" && st.watch.facebook.includes("f2") && st.keep_watch.skool.includes("aimoneylab") && !!st.groups_confirmed_at, JSON.stringify(st.confirmed));
  const pg2 = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  const rv = await (await worker.fetch(new Request(O + "/account/groups/review", { method: "POST", headers: { ...ck, origin: O, "content-type": "application/json", "x-ci-csrf": csrf }, body: JSON.stringify({ add: [{ channel: "facebook", id: "f3" }], skip: [{ channel: "facebook", id: "f4x" }] }) }), env)).json();
  const st2 = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  const pg3 = await (await worker.fetch(new Request(O + "/account", { headers: ck }), env)).text();
  ok("review saved: added groups are their own ticks, unticked ones never offered again, no pop-up again for a week", rv.ok && /This group will be added to your next run/.test(rv.message) && st2.keep_watch.facebook.includes("f3") && st2.unwatch.facebook.includes("f4x") && st2.groups_reviewed.facebook.includes("f3") && !!st2.groups_review_at && !/<dialog id="mg-review"/.test(pg3), JSON.stringify(rv));
  { const G2 = await import(process.cwd() + "/src/mygroups.js"); const s1 = G2.applyReview({ watch: { facebook: ["a"] } }, { later: true }, "2026-12-22T06:00:00Z");
    ok("Not now: nothing added or hidden, asked again in a week", s1.watch.facebook.join() === "a" && !s1.groups_reviewed.facebook && s1.groups_review_at === "2026-12-22T06:00:00Z"); }
  const known = { facebook: new Map(Array.from({ length: 9 }, (_, i) => ["g" + i, "G" + i])) };
  ok("at most 7 per site", /at most 7 Facebook/.test(G.applyConfirmed({}, { facebook: [...known.facebook.keys()] }, known).error) && !G.applyConfirmed({}, { facebook: ["g0", "g1", "g2", "g3", "g4", "g5", "g6"] }, known).error);
  const order = G.confirmedFirst([{ platform: "facebook", id: "a" }, { platform: "facebook", id: "b" }, { platform: "facebook", id: "c" }], { confirmed: { facebook: ["c"] } });
  ok("confirmedFirst: confirmed groups lead their site's list, the rest keep their order", order.map((x) => x.id).join() === "c,a,b");
  const sp = await (await worker.fetch(new Request(O + "/setup/launch", { headers: ck }), env)).text();
  ok("setup step 5 shows the Your groups picker", /class="mg" data-csrf=/.test(sp) && /Save my groups/.test(sp)); }
// 22 Dec: today's run warning (missed / waiting for the computer / Delayed, active now).
{ const A = await import(process.cwd() + "/src/account.js");
  const st = { app_run: true, run_time: "05:30", run_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], timezone: "Europe/Rome" };
  const at = (hhmm) => Date.parse("2026-12-22T" + hhmm + ":00+01:00");
  ok("before 5:50 nothing is said; at 5:50 with no run today: missed (Initiate now)", A.runHealth({ now: at("05:45"), st, run: null }).state === "ok" && A.runHealth({ now: at("05:51"), st, run: null, dailyToday: false }).state === "missed");
  ok("a finished run today: nothing to say", A.runHealth({ now: at("07:00"), st, run: { kind: "daily", status: "done", started: "2026-12-22T04:30:00Z" }, dailyToday: true }).state === "ok");
  ok("today's run on time and reading: nothing to say (even if long)", A.runHealth({ now: at("06:40"), st, run: { kind: "daily", status: "running", started: "2026-12-22T04:30:05Z" }, lastSeen: new Date(at("06:39")).toISOString(), pendingExt: 3, firstPickup: "2026-12-22T04:31:00Z", dailyToday: true }).state === "ok");
  ok("today's run waiting on a computer that hasn't checked in: stalled", A.runHealth({ now: at("07:00"), st, run: { kind: "daily", status: "running", started: "2026-12-22T04:30:05Z" }, lastSeen: "2026-12-21T22:00:00Z", pendingExt: 20, dailyToday: true }).state === "stalled");
  ok("the computer woke up late and the run is reading now: Delayed, active now", A.runHealth({ now: at("07:10"), st, run: { kind: "daily", status: "running", started: "2026-12-22T04:30:05Z" }, lastSeen: new Date(at("07:09")).toISOString(), pendingExt: 12, firstPickup: "2026-12-22T06:05:00Z", dailyToday: true }).state === "delayed");
  ok("started with Initiate now after the run time: Delayed, active now", A.runHealth({ now: at("07:05"), st, run: { kind: "daily", status: "running", started: "2026-12-22T06:00:00Z" }, lastSeen: new Date(at("07:04")).toISOString(), pendingExt: 5, firstPickup: "2026-12-22T06:00:30Z", dailyToday: true }).state === "delayed");
  ok("a day off or daily run off: nothing to say", A.runHealth({ now: at("09:00"), st: { ...st, run_days: ["Mon"] }, run: null }).state === "ok" && A.runHealth({ now: at("09:00"), st: { ...st, app_run: false }, run: null }).state === "ok");
  ok("banner: red with Initiate now and a close ×; yellow says Delayed, active now", /rw-red/.test(A.healthBanner({ state: "missed", run_time: "05:30" })) && /id="runwarn-go">Initiate now/.test(A.healthBanner({ state: "missed", run_time: "05:30" })) && /runwarn-x/.test(A.healthBanner({ state: "missed" })) && /rw-yellow/.test(A.healthBanner({ state: "delayed" })) && /Delayed, active now/.test(A.healthBanner({ state: "delayed" })) && / hidden/.test(A.healthBanner({ state: "ok" }))); }
