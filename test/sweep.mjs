// App sweep end to end: plan → extension jobs → results → picked, drafted, checked items + per-channel summary.
const SRC = process.cwd() + "/src";
const { D1 } = await import(process.cwd() + "/test/d1.mjs");
const worker = (await import(SRC + "/index.js")).default;
const { startSweep } = await import(SRC + "/sweep.js");
const { handleWork } = await import(SRC + "/work.js");
const DB = new D1();
const env = { DB, BETA: "1", OWNER_EMAILS: "c@example.com", ANTHROPIC_API_KEY: "test" };
const ok = (n, c, x = "") => { console.log((c ? "PASS " : "FAIL ") + n + (x ? "  [" + x + "]" : "")); if (!c) process.exitCode = 1; };
await worker.fetch(new Request("https://t.test/privacy"), env);
await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m1','k1','c@example.com','owner',1,?)").bind(new Date().toISOString()).run();
await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m1',?,?)").bind(JSON.stringify({ timezone: "Europe/Rome" }), new Date().toISOString()).run();
await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m1','SOT','## §2 Themes\\n- Claude for small business\\n## §4 Voice\\nshort and plain',?)").bind(new Date().toISOString()).run();

// Haiku stand-in: JSON for page picks, a short reply for drafts, a score for the detector.
let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes("anthropic")) return realFetch(url, init);
  calls++;
  const b = JSON.parse(init.body);
  const sys = JSON.stringify(b.system);
  let text = "Ana, try the Projects tab first. What are you building?";
  if (/strict moderator/.test(sys)) text = "3|reads like a person";
  else if (/Answer with JSON only/.test(sys)) text = JSON.stringify({ posts_read: 7, dropped: { "promo": 4, "off-theme": 2 }, items: [{ post_title: "How do I use Claude for invoices?", post_author: "Mia Rossi", person: "Mia Rossi", kind: "comment", link: "L0", original: "How do I use Claude for invoices?", context: "2 comments", draft: "Mia, start with one invoice and ask it to pull the totals.", tag: "[adds: a method]", ai_risk: "low" }] });
  return new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } });
};

await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('d1','m1','h','Chrome','0.6.1',?,?)").bind(new Date().toISOString(), new Date().toISOString()).run();
await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state) VALUES ('d1','skool',1,'ready'),('d1','facebook',1,'ready'),('d1','instagram',0,'off')").run();
{
  const r0 = await startSweep(env, { id: "m1" }, { channels: ["instagram"], home: [], check_today: [{ platform: "instagram", id: "x", name: "x" }], feeds: [] }, { timezone: "Europe/Rome" });
  const d0 = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first()).content;
  ok("a switched-off channel isn't read and the run says so right away", r0.jobs === 0 && /Not read: Instagram\. It's switched off in your Chime In extension/.test(d0), d0.slice(-300));
  await DB.prepare("DELETE FROM member_notes WHERE member_id='m1' AND file='Drafts'").run();
}
const plan = { channels: ["skool", "facebook"], home: [{ platform: "skool", id: "tm", name: "Tech Mastery" }], check_today: [{ platform: "skool", id: "club", name: "Club", rules: { level: "help only" } }, { platform: "facebook", id: "fbg", name: "FB Group", url: "https://www.facebook.com/groups/fbg/" }], feeds: [] };
const run = await startSweep(env, { id: "m1" }, plan, { timezone: "Europe/Rome", dms: { skool: false, facebook: false } });
ok("run starts with one job per place", run.jobs === 3, JSON.stringify(run));
const m = { id: "m1" };
const take = async () => (await handleWork(env, new Request("https://t.test/ext/work"), m, {})).jobs;
const give = (id, out) => handleWork(env, new Request("https://t.test/ext/work", { method: "POST" }), m, { results: [{ id, ...out }] });

const iso = (h) => new Date(Date.now() - h * 36e5).toISOString();
const page = (posts) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { currentGroup: { id: "g1" }, self: { id: "ME" }, postTrees: posts.map((p) => ({ post: p })) } } })}</script></html>`;
let jobs = await take();
for (const j of jobs) {
  if (j.url === "https://www.skool.com/tm") await give(j.id, { ok: true, status: 200, body: page([{ id: "p1", name: "welcome", createdAt: iso(20), userId: "ME", user: { firstName: "Chris", lastName: "W" }, metadata: { title: "Welcome", content: "Say hi", comments: 2, lastComment: Date.now() * 1e6 } }]) });
  else if (j.url === "https://www.skool.com/club") await give(j.id, { ok: true, status: 200, body: page([{ id: "p2", name: "help-claude", createdAt: iso(5), userId: "U2", user: { firstName: "Ana", lastName: "B" }, metadata: { title: "Help with Claude", content: "How do I start?", comments: 0 } }, { id: "p3", name: "old", createdAt: iso(24 * 20), userId: "U3", user: { firstName: "Old" }, metadata: { title: "Old", content: "x", comments: 1 } }]) });
  else await give(j.id, { ok: true, status: 200, body: JSON.stringify({ url: j.url, text: "Mia Rossi · 2h · How do I use Claude for invoices? ".repeat(20), links: [["https://www.facebook.com/groups/fbg/posts/123/", "2h"]] }) });
}
jobs = await take();
ok("fresh Skool threads get a comments read; the 20-day-old outside post doesn't (14-day limit)", jobs.length === 2 && jobs.every((j) => /api2\.skool\.com\/posts\/p[12]\/comments/.test(j.url)), jobs.map((j) => j.url).join(" "));
for (const j of jobs) {
  if (/p1/.test(j.url)) await give(j.id, { ok: true, status: 200, body: JSON.stringify({ post_tree: { children: [
    { post: { id: "c1", user_id: "U9", user: { first_name: "Vanessa", last_name: "C" }, metadata: { content: "Thanks for having me!" }, created_at: iso(3) } },
    { post: { id: "c2", user_id: "U8", user: { first_name: "Bob", last_name: "D" }, metadata: { content: "Hi all" }, created_at: iso(4) }, children: [{ post: { id: "c3", user_id: "ME", parent_id: "c2", metadata: { content: "Welcome Bob" }, created_at: iso(2) } }] },
  ] } }) });
  else await give(j.id, { ok: true, status: 200, body: JSON.stringify({ post_tree: { children: [] } }) });
}
const dr = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first()).content;
const items = dr.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
const w = items.filter((x) => x.status === "waiting");
ok("home: Vanessa waiting gets a reply; Bob (answered) doesn't", w.some((x) => x.person === "Vanessa C" && x.kind === "reply") && !w.some((x) => x.person === "Bob D"), JSON.stringify(w.map((x) => x.person)));
ok("outside Skool post gets a comment draft with the post link", w.some((x) => x.person === "Ana B" && x.link === "https://www.skool.com/club/help-claude"));
ok("Facebook: Haiku picked a post from the page text, with its permalink", w.some((x) => x.platform === "facebook" && x.link === "https://www.facebook.com/groups/fbg/posts/123/"));
ok("every draft has a detector score and a found time", w.filter((x) => x.kind !== "likes").every((x) => /^\d+\/10/.test(x.detector) && /T\d\d:\d\d/.test(x.found)));
const info = items.filter((x) => x.status === "info").map((x) => x.original);
ok("when the last result is in, one summary per channel", info.some((t) => /^Skool: read \d+ pages?/.test(t)) && info.some((t) => /^Facebook: read 1 page, 7 fresh, 1 kept \(dropped: 4 promo, 2 off-theme\)/.test(t)), info.join(" || "));
const r = await DB.prepare("SELECT status FROM sweep_runs WHERE id=?").bind(run.id).first();
ok("run marked done", r.status === "done");
ok("Haiku calls stay small", calls <= 12, String(calls));

// The daily timer starts the app run at the member's run time, once a day, only when app_run is on.
{
  const { dailySweeps } = await import(SRC + "/sweep.js");
  const at = new Date();
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='m1'").bind(JSON.stringify({ timezone: "Europe/Rome", run_time: "00:00", app_run: false, setup: "complete", channels: ["skool"] })).run();
  ok("app_run off: no daily run", (await dailySweeps(env, at)).length === 0);
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='m1'").bind(JSON.stringify({ timezone: "Europe/Rome", run_time: "23:59", app_run: true, setup: "complete", channels: ["skool"] })).run();
  ok("before the run time: nothing yet", (await dailySweeps(env, at)).length === 0);
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='m1'").bind(JSON.stringify({ timezone: "Europe/Rome", run_time: "00:00", app_run: true, setup: "complete", channels: ["skool"], home: { skool: ["tm"] } })).run();
  const a = await dailySweeps(env, at);
  ok("at the run time: the daily app run starts", a.length === 1, JSON.stringify(a));
  ok("only once that day", (await dailySweeps(env, new Date())).length === 0);
}

// Setup's automatic Targeting: Skool page + profile, Facebook "Groups you manage", LinkedIn /in/me.
{
  const { startFind, findStatus } = await import(SRC + "/findme.js");
  await DB.prepare("CREATE TABLE IF NOT EXISTS member_find (member_id TEXT PRIMARY KEY, run TEXT, json TEXT DEFAULT '{}', updated TEXT)").run().catch(() => {});
  await DB.prepare("UPDATE device_channels SET enabled=1 WHERE device_id='d1'").run();
  await DB.prepare("INSERT OR REPLACE INTO device_channels (device_id,channel,enabled,state) VALUES ('d1','linkedin',1,'ready')").run();
  const f = await startFind(env, { id: "m1" });
  let jobs = (await handleWork(env, new Request("https://t.test/ext/work"), { id: "m1" }, {})).jobs.filter((j) => j.meta && /^(skool_self|fb_groups|li_me)$/.test(j.meta.step));
  ok("find reads only their own spaces, quickly (Skool first, no Facebook/LinkedIn windows)", jobs.length === 1 && jobs[0].meta.step === "skool_self" && jobs[0].fast === true, jobs.map((j) => j.url).join(" "));
  const nd = (pp) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: pp } })}</script>`;
  for (const j of jobs) {
    if (j.meta.step === "skool_self") await give(j.id, { ok: true, body: nd({ self: { id: "ME", name: "chris-1", allGroups: [{ id: "g1", name: "tech-mastery", metadata: { displayName: "Tech Mastery", owner: JSON.stringify({ id: "ME" }), totalMembers: 792, description: "Claude for entrepreneurs" } }, { id: "g2", name: "other", metadata: { displayName: "Other", owner: "X" } }] } }) });
    if (j.meta.step === "fb_groups") await give(j.id, { ok: true, body: JSON.stringify({ text: "Groups you manage\nPatente Club\nGroups you've joined\nRandom Group", links: [["https://www.facebook.com/groups/patenteclub/", "Patente Club"], ["https://www.facebook.com/groups/random/", "Random Group"]] }) });
    if (j.meta.step === "li_me") await give(j.id, { ok: true, body: JSON.stringify({ url: "https://www.linkedin.com/in/cgward/", text: "Christopher Ward. Founder of Skoolgrades. I teach solopreneurs Claude." }) });
  }
  jobs = (await handleWork(env, new Request("https://t.test/ext/work"), { id: "m1" }, {})).jobs.filter((j) => j.meta && j.meta.step === "skool_profile");
  ok("then the Skool profile is read", jobs.length === 1 && /skool\.com\/@chris-1$/.test(jobs[0].url));
  await give(jobs[0].id, { ok: true, body: nd({ self: { id: "ME", name: "chris-1" }, currentUser: { id: "ME", metadata: { bio: "Founder of Skoolgrades", linkYoutube: "https://www.youtube.com/@DreamTechBFF", linkInstagram: "" }, profileData: { groupsCreatedByUser: [{ id: "g3", name: "skoolgrades-5195", metadata: { displayName: "Skoolgrades", totalMembers: 109 } }] } } }) });
  const st = await findStatus(env, { id: "m1" });
  const ids = (st.accounts || []).map((a) => a.platform + ":" + a.id);
  ok("found: owned Skool groups (not others), YouTube from the Skool profile", ids.includes("skool:tech-mastery") && ids.includes("skool:skoolgrades-5195") && !ids.includes("skool:other") && ids.includes("youtube:@DreamTechBFF"), ids.join(" "));
  ok("done right after the Skool read (the profile is a bonus, not waited for)", st.done === true && Array.isArray(st.themes), JSON.stringify({ done: st.done, themes: st.themes, err: st.themes_error }));
}

// With the communities they run already known (extension 0.6.13+), Targeting is ready in the same request.
{
  const { startFind, findStatus } = await import(SRC + "/findme.js");
  await DB.prepare("INSERT OR REPLACE INTO member_groups (member_id,channel,group_id,name,url,members,imported_at,admin,about) VALUES ('m1','skool','tech-mastery','Tech Mastery','https://www.skool.com/tech-mastery',792,?,1,'Build an AI-powered marketing system in 30 days')").bind(new Date().toISOString()).run();
  const t0 = Date.now();
  await startFind(env, { id: "m1" });
  const st = await findStatus(env, { id: "m1" });
  ok("instant: done in the same request with the community they run", st.done === true && (st.accounts || []).some((a) => a.id === "tech-mastery") && Date.now() - t0 < 5000, JSON.stringify({ done: st.done, n: (st.accounts || []).length }));
}

// A bonus read (Instagram bio) landing after the search finished must not undo it.
{
  const { startFind, findResult, findStatus } = await import(SRC + "/findme.js");
  await startFind(env, { id: "m1" });
  const st0 = await findStatus(env, { id: "m1" });
  await findResult(env, { id: "m1" }, { batch: "find:" + st0.run, job: JSON.stringify({ meta: { step: "ig_me", extra: true } }) }, { ok: true, body: JSON.stringify({ text: "bio here" }) });
  const st = await findStatus(env, { id: "m1" });
  ok("late Instagram bio keeps the search finished", st.done === true && st.sources.instagram === "bio here", JSON.stringify({ done: st.done, ig: st.sources && st.sources.instagram }));
}

// DMs, likes and promos in app runs (7 Dec).
{
  const { sweepJobs } = await import(SRC + "/sweep.js");
  const js = sweepJobs({ channels: ["skool", "instagram", "linkedin"], home: [], check_today: [], feeds: [] }, {});
  ok("DMs are read: Skool messages by data, Instagram and LinkedIn inboxes", js.some((j) => j.meta.step === "skool_dms") && js.filter((j) => j.meta.step === "dm_inbox").length === 2, js.map((j) => j.meta.step).join(","));
  const js2 = sweepJobs({ channels: ["skool"], home: [], check_today: [], feeds: [] }, { dms: { skool: false } });
  ok("DMs switched off for a channel aren't read", !js2.some((j) => j.meta.step === "skool_dms"));
}

{
  const src = await (await import("node:fs/promises")).readFile(SRC + "/sweep.js", "utf8");
  ok("Skool comments are read with limit=25 (50 gets a 400 from Skool)", src.includes("&limit=25&pinned=true") && !src.includes("&limit=50&pinned=true"));
}

{
  const sw = await import(SRC + "/sweep.js");
  ok("monthly allowance is 2,000 cards", sw.MONTHLY_ITEMS === 2000 && typeof sw.usageThisMonth === "function");
}

// Groups picked for you (8 Dec): Skool and Facebook scored, AI ticks fits and unticks the rest, their own ticks win,
// dead picks swapped, daily list re-read.
{
  const gf = await import(SRC + "/groupfit.js");
  const t = new Date().toISOString();
  for (let i = 1; i <= 14; i++) await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,imported_at) VALUES ('m1','facebook',?,?,?,?,?)").bind("g" + i, (i <= 11 ? "Claude for small business owners " : "Rome bikes for sale ") + i, "https://www.facebook.com/groups/g" + i + "/", 1000 - i, t).run();
  for (const [id, name] of [["claude-builders", "Claude builders"], ["knitting-circle", "Knitting circle"]]) await DB.prepare("INSERT OR REPLACE INTO member_groups (member_id,channel,group_id,name,url,members,imported_at) VALUES ('m1','skool',?,?,?,50,?)").bind(id, name, "https://www.skool.com/" + id, t).run();
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); const msg = b.messages[0].content;
    const lines = msg.split("GROUPS:\n")[1].split("\n").map((l) => { const m = l.match(/^(\d+)\. (.*)/); return m ? m[1] + "|" + (/Claude/.test(m[2]) ? 8 : 1) : ""; }).filter(Boolean);
    return new Response(JSON.stringify({ content: [{ type: "text", text: lines.join("\n") }], usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
  };
  const n = await gf.scoreGroups(env, { id: "m1" });
  globalThis.fetch = saved;
  ok("new Skool and Facebook groups are scored once", n >= 16 && (await gf.scoreGroups(env, { id: "m1" })) === 0, String(n));
  let st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  st.watch = { ...(st.watch || {}), skool: ["knitting-circle"], facebook: ["g13", "#claude"] };
  st = await gf.autoPick(env, { id: "m1" }, st);
  ok("Facebook: up to 15 on-theme groups ticked, off-theme unticked, typed ids kept", st.watch.facebook.filter((x) => x[0] === "g").length === 11 && st.watch.facebook.every((id) => id === "#claude" || +id.slice(1) <= 11), st.watch.facebook.join(","));
  ok("Skool: on-theme ticked, off-theme unticked", st.watch.skool.includes("claude-builders") && !st.watch.skool.includes("knitting-circle"), st.watch.skool.join(","));
  const next = { ...st, watch: { ...st.watch, facebook: st.watch.facebook.filter((id) => id !== "g1").concat("g13") } };
  gf.rememberUnticks(st, next);
  await DB.prepare("INSERT INTO member_sweeps (member_id,platform,group_id,last_swept,reads,found) VALUES ('m1','facebook','g2',?,3,0)").bind(t).run();
  st = await gf.autoPick(env, { id: "m1" }, next);
  ok("their untick stays off, their tick stays on, a pick with no cards in 3 reads is swapped", !st.watch.facebook.includes("g1") && st.watch.facebook.includes("g13") && !st.watch.facebook.includes("g2") && st.watch.facebook.includes("g11"), st.watch.facebook.join(","));
  ok("daily group-list re-read: not before an hour ahead of the run", !(await gf.dailyGroupRecheck(env, "m1", st, "2030-01-02", 7 * 60, 9 * 60)));
  await DB.prepare("UPDATE devices SET recheck='' WHERE id='d1'").run();
  const asked = await gf.dailyGroupRecheck(env, "m1", st, "2030-01-02", 8 * 60 + 5, 9 * 60);
  const dev = await DB.prepare("SELECT recheck, groups_req FROM devices WHERE id='d1'").first();
  ok("daily group-list re-read asks the extension for Skool and Facebook lists, once a day", asked && /"groups":true/.test(dev.recheck) && /facebook/.test(dev.recheck) && /skool/.test(dev.recheck) && dev.groups_req === "2030-01-02", dev.recheck);
  await DB.prepare("UPDATE devices SET recheck='' WHERE id='d1'").run();
  ok("…and not twice the same day", !(await gf.dailyGroupRecheck(env, "m1", st, "2030-01-02", 8 * 60 + 20, 9 * 60)));
}

// "Ask Chime In" makes changes (8 Dec): rule, theme, setting, group untick — applied by the server, reported honestly.
{
  const { chatAction } = await import(SRC + "/chatdo.js");
  const acct = await import(SRC + "/beta.js");
  const saved = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ answer: "Done, I've set that up.", actions: [
    { do: "add_rule", text: "Never reply to posts about crypto." },
    { do: "add_theme", text: "AI for coaches" },
    { do: "set", key: "run_time", value: "07:00" },
    { do: "set", key: "caps.facebook", value: 8 },
    { do: "untick_group", platform: "skool", name: "Claude builders" },
    { do: "set", key: "run_time", value: "lunchtime" },
  ] }) }], usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
  const askClaude = async (env, model, sys, msg) => { const r = await fetch("x"); const j = await r.json(); return { text: j.content[0].text }; };
  const r = await chatAction(env, { id: "m1" }, { q: "never reply to crypto posts, run at 7, stop reading Claude builders" }, { getSettings: acct.getSettings, askClaude, itemAction: async () => ({ ok: true }), parseDrafts: () => [] });
  globalThis.fetch = saved;
  const sot = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='SOT'").first()).content;
  const st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  ok("chat adds a rule to §6 Your rules and a theme to §2", /## §6 Your rules\n- Never reply to posts about crypto\./.test(sot) && /AI for coaches/.test(sot), sot.slice(-200));
  ok("chat changes settings and unticks a group (stays off)", st.run_time === "07:00" && st.caps.facebook === 8 && !st.watch.skool.includes("claude-builders") && st.unwatch.skool.includes("claude-builders"));
  ok("bad values are refused and reported, not claimed", r.done.some((x) => /Couldn't change run_time/.test(x)) && r.done.length === 6, r.done.join(" / "));
  const { system } = await import(SRC + "/compare.js");
  ok("their rules reach the drafting prompt", /THEIR OWN RULES[\s\S]*crypto/.test(system(sot)));
}

// Skool in the cloud (8 Dec): Skool jobs go through Skoolgrades, never to the extension; no session → back to the extension.
{
  const cloud = await import(SRC + "/cloud.js");
  const work = await import(SRC + "/work.js");
  const env2 = { ...env, CHIMEIN_PARTNER_KEY: "k_test" };
  const st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='m1'").first()).json);
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='m1'").bind(JSON.stringify({ ...st, skool_cloud: true, skool_cloud_state: "" })).run();
  await DB.prepare("DELETE FROM ext_jobs WHERE member_id='m1'").run();
  const ids = await work.queueJobs(env2, "m1", [
    { kind: "fetch", url: "https://api2.skool.com/posts/" + "a".repeat(32) + "/vote", method: "PUT", body: JSON.stringify({ old: "", new: "up" }) },
    { kind: "fetch", url: "https://www.facebook.com/groups/123/" },
  ], "post:2030-01-02#1");
  const jobs = (await DB.prepare("SELECT id, job FROM ext_jobs WHERE member_id='m1'").all()).results.map((r) => ({ id: r.id, j: JSON.parse(r.job) }));
  ok("Skool calls are marked for the cloud, Facebook isn't", jobs.find((x) => /skool/.test(x.j.url)).j.via === "cloud" && !jobs.find((x) => /facebook/.test(x.j.url)).j.via);
  const m = await DB.prepare("SELECT * FROM members WHERE id='m1'").first();
  const handed = await work.handleWork(env2, { method: "GET", headers: { get: () => "0.7.1" } }, m, {}, null);
  ok("the extension never gets cloud jobs", handed.jobs.length === 1 && /facebook/.test(handed.jobs[0].url), JSON.stringify(handed.jobs.map((x) => x.url)));
  const saved = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => { sent = { url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ ok: true, results: [{ ok: true, status: 200, body: "{}" }] }), { status: 200 }); };
  const n = await cloud.cloudTick(env2, 5000, "m1");
  const row = await DB.prepare("SELECT status FROM ext_jobs WHERE id=?").bind(jobs.find((x) => /skool/.test(x.j.url)).id).first();
  ok("cloudTick sends it to Skoolgrades with the key and the member's email, and stores the result", n === 1 && sent.url === cloud.PARTNER_URL && sent.auth === "Bearer k_test" && sent.body.email === m.email && sent.body.ops[0].method === "PUT" && sent.body.ops[0].body.new === "up" && row.status === "done", JSON.stringify(sent));
  await work.queueJobs(env2, "m1", [{ kind: "fetch", url: "https://api2.skool.com/self/chat-channels?offset=0&limit=30&last=true&unread-only=false" }], "sweep:r_cloudtest");
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, reason: "no_session" }), { status: 200 });
  await cloud.cloudTick(env2, 5000, "m1");
  globalThis.fetch = saved;
  const back = await DB.prepare("SELECT status, job FROM ext_jobs WHERE member_id='m1' AND batch='sweep:r_cloudtest'").first();
  ok("no Skoolgrades session: the job goes back to the extension, and cloud pauses for that member", back.status === "pending" && !JSON.parse(back.job).via && !(await cloud.skoolCloudOn(env2, "m1")), back.job);
}
