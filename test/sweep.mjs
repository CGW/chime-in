// App sweep end to end: plan → extension jobs → results → picked, drafted, checked items + per-channel summary.
const SRC = process.cwd() + "/src";
const { D1 } = await import(process.cwd() + "/test/d1.mjs");
const worker = (await import(SRC + "/index.js")).default;
const { startSweep } = await import(SRC + "/sweep.js");
const { handleWork } = await import(SRC + "/work.js");
const DB = new D1();
const env = { DB, BETA: "1", OWNER_EMAILS: "c@example.com", ANTHROPIC_API_KEY: "test" };
const s0 = (x) => (x == null ? "" : String(x));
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
  else if (/checking a card on their list/.test(sys)) text = /Welcome!!/.test(JSON.stringify(b.messages)) ? JSON.stringify({ decision: "remove", why: "a welcome meant for the post author" }) : JSON.stringify({ decision: "keep", why: "asked them" });
  else if (/You are also the judge/.test(sys)) { const n = (JSON.stringify(b.messages).match(/\\n\d+\. /g) || []).length; text = JSON.stringify({ replies: Array.from({ length: Math.min(3, n) }, (_, i) => ({ option: i + 1, why: "asked them directly", draft: "Ana, try the Projects tab first. What are you building?" })) }); }
  else if (/Answer with JSON only/.test(sys)) text = JSON.stringify({ posts_read: 7, dropped: { "promo": 4, "off-theme": 2 }, items: [{ post_title: "How do I use Claude for invoices?", post_author: "Mia Rossi", person: "Mia Rossi", kind: "comment", link: "L0", original: "How do I use Claude for invoices?", post_days: 3, item_days: 2, context: "2 comments", draft: "Mia, start with one invoice and ask it to pull the totals.", tag: "[adds: a method]", ai_risk: "low" }, { post_title: "Old question", post_author: "Ann Old", person: "Ann Old", kind: "comment", link: "L0", post_days: 20, item_days: 1, original: "Anyone?", draft: "Hi" }, { post_title: "Undated", post_author: "Bo", person: "Bo", kind: "comment", link: "", original: "Help?", draft: "Hi" }] });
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
ok("when the last result is in, one summary per channel", info.some((t) => /^Skool: read \d+ pages?/.test(t)) && info.some((t) => /^Facebook: read 1 page, 7 fresh, 1 kept \(dropped: 4 promo, 2 off-theme, 1 (older than 14 days, 1 no date shown, so its age can.t be checked|couldn't get the post's own link, 1 older than 14 days)\)/.test(t)), info.join(" || "));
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
  { const before = (await DB.prepare("SELECT COUNT(*) n FROM ext_jobs WHERE member_id='m1'").first()).n;
    await work.queueJobs(env2, "m1", [
      { kind: "comment", url: "https://www.facebook.com/groups/1/posts/2/", text: "It saves me [CHECK: hours?] a week." },
      { kind: "fetch", url: "https://api2.skool.com/posts?follow=false", method: "POST", body: { metadata: { content: "about [ check how many ] hours" } } },
      { kind: "comment", url: "https://www.facebook.com/groups/1/posts/3/", text: "It saves me about 5 hours a week." }], "post:2030-01-02#9");
    const added = (await DB.prepare("SELECT job FROM ext_jobs WHERE member_id='m1'").all()).results.slice(before).map((r) => JSON.parse(r.job));
    ok("23 Dec: a reply still holding a [CHECK …] blank is never queued to send (text or Skool body); a filled one is", added.length === 1 && /about 5 hours/.test(added[0].text), JSON.stringify(added.map((x) => x.text || x.url)));
    await DB.prepare("DELETE FROM ext_jobs WHERE member_id='m1' AND job LIKE '%posts/3/%'").run(); }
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

// Counts match the list (8 Dec, Christopher: "the email says 123 cards but I only have 30"). Nothing is drafted
// that can't go on today's list, and the run notes and the "list is ready" email count what is really on it.
{
  const t = new Date().toISOString();
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m3','k3','m3@example.com','member',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m3',?,?)").bind(JSON.stringify({ timezone: "UTC" }), t).run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m3','SOT','## §2 Themes\n- Claude for small business\n## §4 Voice\nshort and plain',?)").bind(t).run();
  await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('d3','m3','h3','Chrome','0.7.1',?,?)").bind(t, t).run();
  await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state) VALUES ('d3','skool',1,'ready')").run();
  // Today's list already has 28 of the 30 Skool cards a day allows.
  const old = Array.from({ length: 28 }, (_, i) => "ITEM " + JSON.stringify({ n: i + 1, found: t.slice(0, 16), platform: "skool", community: "Club", kind: "comment", person: "P" + i, link: "https://www.skool.com/club/old-" + i, original: "q", draft: "d", status: "waiting" }));
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m3','Drafts',?,?)").bind("# Drafts\n## Sweep " + t.slice(0, 10) + " (earlier run)\n" + old.join("\n"), t).run();
  const saved = globalThis.fetch;
  let drafts = 0, mail = null;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("resend.com")) { mail = JSON.parse(init.body); return new Response("{}", { status: 200 }); }
    const sys = JSON.stringify(JSON.parse(init.body).system);
    let text = "Try the Projects tab first.";
    if (/strict moderator/.test(sys)) text = "3|reads like a person";
    else if (/You curate/.test(sys)) text = Array.from({ length: 20 }, (_, i) => i + 11).join(","); // keeps the newest 20 of the 30
    else { drafts++; if (/You are also the judge/.test(sys)) text = JSON.stringify({ replies: [{ option: 1, why: "asked them", draft: "Try the Projects tab first." }] }); }
    return new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
  };
  const env3 = { ...env, RESEND_API_KEY: "re_test" };
  const m3 = { id: "m3", email: "m3@example.com" };
  const take3 = async () => (await handleWork(env3, new Request("https://t.test/ext/work"), m3, {})).jobs;
  const give3 = (id, out) => handleWork(env3, new Request("https://t.test/ext/work", { method: "POST" }), m3, { results: [{ id, ...out }] });
  const hex = (c) => c.repeat(32);
  const feed = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { currentGroup: { id: hex("9") }, self: { id: "ME3" }, postTrees: ["a", "b", "c", "d"].map((c) => ({ post: { id: hex(c), name: "post-" + c, createdAt: iso(3), userId: "U" + c, user: { firstName: "Ann", lastName: c.toUpperCase() }, metadata: { title: "Question " + c, content: "How do I start?", comments: 0 } } })) } } })}</script></html>`;
  const plan3 = { channels: ["skool"], home: [], check_today: [{ platform: "skool", id: "club", name: "Club", rules: "help only" }], feeds: [] };
  const st3 = { timezone: "UTC", dms: { skool: false } };
  const run1 = await startSweep(env3, m3, plan3, st3);
  for (const j of await take3()) await give3(j.id, { ok: true, status: 200, body: feed });
  for (const j of await take3()) await give3(j.id, { ok: true, status: 200, body: JSON.stringify({ post_tree: { children: [] } }) });
  const read = async () => (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m3' AND file='Drafts'").first()).content.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
  let all = await read();
  const mine = all.filter((x) => x.run === run1.id && x.status !== "info");
  ok("four posts worth answering, room for two: only two are drafted", drafts === 2 && mine.length === 2, `drafts ${drafts}, cards ${mine.length}`);
  const note1 = all.find((x) => x.run === run1.id && x.kind === "summary");
  ok("run notes count what's on the list, and say the list was full", note1 && note1.stats.kept === 2 && note1.dropped["today's list was already full"] === 2 && /4 fresh, 2 kept/.test(note1.original), note1 && note1.original);
  ok("the run email says plainly which channels need the computer on (S759)", mail && /Skool works anytime \(it runs in the cloud, even with your laptop closed\)/.test(mail.text) && /Chrome open/.test(mail.html) && !/couldn't be read this time/.test(mail.text), mail && mail.text.slice(-260));
  ok("the run email says when the extension is behind the store, with the Update now step (S759)", mail && /Your Chime In extension is 0\.7\.1; the newest is 0\.8\.4\. Open Chime In on your computer and click Update now/.test(mail.text), mail && mail.text.slice(-300));
  ok("22 Dec: list-ready email has a green 'See 2 results' button", mail && /background:#16A34A[^>]*>See 2 results</.test(mail.html) && /See 2 results: https/.test(mail.text), mail && mail.html.slice(-500));
  ok("the email counts the cards on the list, not the drafts", mail && /: 2 new cards$/.test(mail.subject) && /there are 20 on today's list/.test(mail.text), mail && mail.subject + " / " + mail.text.slice(0, 220));
  ok("the group still gets credit for all four", (await DB.prepare("SELECT found FROM member_sweeps WHERE member_id='m3' AND group_id='club'").first()).found === 4);
  // The same threads the next run: already on the list, so nothing is drafted again.
  const before = drafts; mail = null;
  const run2 = await startSweep(env3, m3, plan3, st3);
  for (const j of await take3()) await give3(j.id, { ok: true, status: 200, body: feed });
  for (const j of await take3()) await give3(j.id, { ok: true, status: 200, body: JSON.stringify({ post_tree: { children: [] } }) });
  all = await read();
  const note2 = all.find((x) => x.run === run2.id && x.kind === "summary");
  ok("a card already on the list isn't drafted twice", drafts === before && note2 && note2.dropped["already on your list"] === 2 && note2.stats.kept === 0, `drafts ${drafts - before} ` + (note2 && note2.original));
  ok("a run they started with nothing new says so in its email", mail && /nothing new this time/.test(mail.subject), mail && mail.subject);
  globalThis.fetch = saved;
}

// Cards know where an approved Skool reply goes (9 Dec): the group, the post, and what it sits under.
{
  const cards = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m1' AND file='Drafts'").first()).content.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
  const van = cards.find((x) => x.person === "Vanessa C" && x.kind === "reply");
  const ana = cards.find((x) => x.person === "Ana B" && x.kind === "comment");
  ok("a reply card carries the comment it answers and who wrote it; a comment card carries the post", van && van.gid === "g1" && van.root_id === "p1" && van.parent_id === "c1" && van.person_id === "U9" && ana && ana.root_id === "p2" && ana.parent_id === "p2" && ana.person_id === "U2", JSON.stringify([van && [van.gid, van.root_id, van.parent_id, van.person_id], ana && [ana.root_id, ana.parent_id]]));
}

// Skool in the cloud, part 2 (9 Dec): approved replies, a human pace, stopping at the first warning, and never
// sending a message twice.
{
  const cloud = await import(SRC + "/cloud.js");
  const work = await import(SRC + "/work.js");
  const envC = { ...env, CHIMEIN_PARTNER_KEY: "k_test" };
  const t = new Date().toISOString();
  const H = (c) => c.repeat(32);
  for (const id of ["c1", "c2"]) {
    await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES (?,?,?,'member',1,?)").bind(id, "k" + id, id + "@example.com", t).run();
    await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?)").bind(id, JSON.stringify({ timezone: "UTC", skool_cloud: true }), t).run();
  }
  const stOf = async (id) => JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(id).first()).json);
  const rowsOf = async (id) => (await DB.prepare("SELECT id, status, job, result, tries FROM ext_jobs WHERE member_id=? ORDER BY created, id").bind(id).all()).results.map((r) => ({ ...r, j: JSON.parse(r.job) }));
  const clear = () => DB.prepare("DELETE FROM ext_jobs WHERE member_id IN ('c1','c2')").run();
  const saved = globalThis.fetch;
  let pauses = 0; cloud.setPauseForTests(async () => { pauses++; });
  const feedUrl = (n) => "https://www.skool.com/group-" + n;

  // The words of an approved reply: under someone's comment their name becomes a real mention; nothing else changes.
  const who = { threaded: true, person: "Ana Bell", person_id: H("b") };
  const men = "[@Ana Bell](obj://user/" + H("b") + ")";
  ok("reply text: a leading name becomes the mention, else the mention goes in front", cloud.replyContent("Ana, try the Projects tab.", who) === men + ", try the Projects tab." && cloud.replyContent("@Ana Bell thanks!", who) === men + " thanks!" && cloud.replyContent("Good point.", who) === men + " Good point." && cloud.replyContent("Anabel said the same.", who) === men + " Anabel said the same." && cloud.replyContent("Ana, hi", { ...who, threaded: false }) === "Ana, hi");
  const card = { n: 7, gid: H("1"), root_id: H("2"), parent_id: H("3"), person: "Ana Bell", person_id: H("b") };
  const rj = cloud.replyJob(card, "Ana, try it.", "https://www.skool.com/club/post");
  const rj2 = cloud.replyJob({ ...card, n: 8, parent_id: H("2") }, "Try it.", "https://www.skool.com/club/post");
  ok("reply job: Skool's own comment call, under the comment (or on the post), the exact approved text, with the extension's way kept as the fallback", rj.url === cloud.REPLY_URL && rj.method === "POST" && rj.body.post_type === "comment" && rj.body.group_id === H("1") && rj.body.root_id === H("2") && rj.body.parent_id === H("3") && rj.body.metadata.content === men + ", try it.\n" && rj.body.metadata.action === 0 && rj.meta.fallback.kind === "skool_comment" && rj.meta.fallback.text === "Ana, try it." && rj2.body.parent_id === H("2") && rj2.body.metadata.content === men + " Try it.\n" && cloud.replyJob({ n: 9, gid: "", root_id: H("2") }, "x", "u") === null, JSON.stringify(rj.body));
  ok("reply job options: the person is always tagged (9 Dec); not under the comment when threading is off", cloud.replyJob(card, "Ana, try it.", "u", { mention: false }).body.metadata.content === "Ana, try it.\n" && cloud.replyJob(card, "Ana, try it.", "u", { thread: false }).body.parent_id === H("2") && cloud.MENTION_REPLIES === true);

  // A human pace: two calls a request, a pause between requests, one member at a time.
  await work.queueJobs(envC, "c1", [1, 2, 3, 4, 5].map((n) => ({ kind: "fetch", url: feedUrl(n) })), "sweep:r_pace");
  let reqs = [];
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); reqs.push(b.ops.length); return new Response(JSON.stringify({ ok: true, results: b.ops.map(() => ({ ok: true, status: 200, body: "<html></html>" })) }), { status: 200 }); };
  let n = await cloud.cloudTick(envC, 20000);
  ok("a slow pace: 5 reads go out one per request, with a pause between each", n === 5 && reqs.join("+") === "1+1+1+1+1" && pauses === 4, reqs.join("+") + " pauses " + pauses);
  ok("the Channels status becomes Working", (await stOf("c1")).skool_cloud_state === "ok");
  await clear();

  // The first warning from Skool stops everything for that member for 30 minutes; what wasn't done waits and is tried again.
  await work.queueJobs(envC, "c1", [1, 2, 3, 4].map((n) => ({ kind: "fetch", url: feedUrl(n) })), "sweep:r_warn");
  await work.queueJobs(envC, "c2", [{ kind: "fetch", url: feedUrl(9) }], "sweep:r_other");
  reqs = [];
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); reqs.push(b.email); return new Response(JSON.stringify(b.email === "c1@example.com" ? { ok: true, results: [{ ok: false, status: 429, error: "throttled" }, { ok: false, status: null, error: "skipped" }] } : { ok: true, results: [{ ok: true, status: 200, body: "<html></html>" }] }), { status: 200 }); };
  await cloud.cloudTick(envC, 20000);
  let rows = await rowsOf("c1");
  ok("a 'too many requests' from Skool: one request, then no more calls for that member", reqs.filter((e) => e === "c1@example.com").length === 1 && (await cloud.cloudHold(envC, "c1")) > Date.now() + 29 * 60000, reqs.join(","));
  ok("…their jobs wait for the cloud (not handed to the extension), and others carry on", rows.length === 4 && rows.every((r) => r.status === "pending" && r.j.via === "cloud") && (await rowsOf("c2"))[0].status === "done" && (await work.handleWork(envC, new Request("https://t.test/ext/work"), { id: "c1" }, {})).jobs.length === 0, rows.map((r) => r.status + ":" + r.j.via).join(" "));
  reqs = []; await cloud.cloudTick(envC, 5000);
  ok("…and nothing is sent while the pause lasts", reqs.length === 0);
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='c1'").bind(JSON.stringify({ ...(await stOf("c1")), skool_cloud_hold: new Date(Date.now() - 1000).toISOString() })).run();
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); return new Response(JSON.stringify({ ok: true, results: b.ops.map(() => ({ ok: true, status: 200, body: "<html></html>" })) }), { status: 200 }); };
  n = await cloud.cloudTick(envC, 20000);
  ok("after the pause it carries on by itself", n === 4 && (await rowsOf("c1")).every((r) => r.status === "done"));
  await clear();

  // Over Skoolgrades' daily limit: an approved reply goes to the extension the way it always did (typed into Skool's box).
  await work.queueJobs(envC, "c1", [rj], "post:2030-01-02#7");
  ok("an approved reply is a cloud job", (await rowsOf("c1"))[0].j.via === "cloud" && (await rowsOf("c1"))[0].j.url === cloud.REPLY_URL);
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, results: [{ ok: false, status: null, error: "daily_cap" }] }), { status: 200 });
  await cloud.cloudTick(envC, 5000);
  rows = await rowsOf("c1");
  ok("over the daily cloud limit: the reply goes to the extension as typing into Skool's comment box", rows[0].status === "pending" && !rows[0].j.via && rows[0].j.kind === "skool_comment" && rows[0].j.url === "https://www.skool.com/club/post" && rows[0].j.text === "Ana, try it." && rows[0].j.approved_item === "7" && rows[0].j.cloud_failed === "daily_cap", rows[0].job);
  await clear();

  // The shared key is wrong or Skoolgrades is down: that's on us, not the member. No "connect Skool" message; the
  // extension does everyone's Skool for a few minutes.
  await work.queueJobs(envC, "c1", [{ kind: "fetch", url: feedUrl(1) }], "sweep:r_key");
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, reason: "unauthorized" }), { status: 401 });
  await cloud.cloudTick(envC, 5000);
  rows = await rowsOf("c1");
  ok("a wrong shared key doesn't tell members to connect Skool; the extension takes over for a while", (await stOf("c1")).skool_cloud_state === "ok" && rows[0].status === "pending" && !rows[0].j.via && !(await cloud.skoolCloudOn(envC, "c1")) && !(await cloud.skoolCloudOn(envC, "c2")), JSON.stringify(await stOf("c1")));
  await DB.prepare("DELETE FROM app_flags WHERE key='skool_cloud_down_until'").run();
  ok("…and comes back by itself", await cloud.skoolCloudOn(envC, "c1"));
  await clear();

  // A request that fails halfway: a message that may have gone out is never sent again; a like is safe to repeat.
  await work.queueJobs(envC, "c1", [
    { kind: "fetch", method: "POST", url: "https://api2.skool.com/channels/" + H("c") + "/messages", body: { content: "Hi", attachments: [], video_ids: [] }, approved_item: "3" },
    { kind: "fetch", method: "PUT", url: "https://api2.skool.com/posts/" + H("d") + "/vote", body: { old: "", new: "up" }, approved_item: "4" },
  ], "post:2030-01-02#3");
  globalThis.fetch = async () => { throw new Error("socket hang up"); };
  await cloud.cloudTick(envC, 5000);
  rows = await rowsOf("c1");
  const dm = rows.find((r) => /channels/.test(r.j.url)), like = rows.find((r) => /vote/.test(r.j.url));
  ok("a request that fails halfway: the message is marked to check, not sent again; the like goes to the extension", dm.status === "failed" && /check on Skool before sending it again/.test(dm.result) && like.status === "pending" && !like.j.via, dm.status + " " + like.status);
  await DB.prepare("DELETE FROM app_flags WHERE key='skool_cloud_down_until'").run();
  await clear();

  // Same for an approved reply: never typed in again by the extension after a request that may have posted it.
  // And when Skoolgrades can't be used, everything still waiting for the cloud goes to the extension at once.
  await work.queueJobs(envC, "c1", [rj], "post:2030-01-02#7");
  await work.queueJobs(envC, "c2", [1, 2, 3].map((n) => ({ kind: "fetch", url: feedUrl(n) })), "sweep:r_down");
  globalThis.fetch = async () => new Response("upstream timed out", { status: 504 });
  await cloud.cloudTick(envC, 5000, "c1");
  rows = await rowsOf("c1");
  ok("a reply that may have been posted is marked to check, never sent a second time", rows[0].status === "failed" && /check on Skool before sending it again/.test(rows[0].result), rows[0].status + " " + rows[0].result);
  ok("Skoolgrades not answering: everyone's waiting Skool jobs go to the extension", (await rowsOf("c2")).every((r) => r.status === "pending" && !r.j.via && r.j.cloud_failed === "http 504"), JSON.stringify((await rowsOf("c2")).map((r) => r.j.via || r.j.cloud_failed)));
  await DB.prepare("DELETE FROM app_flags WHERE key='skool_cloud_down_until'").run();
  await clear();

  // A request that never came back leaves jobs "sent": reads are tried again after 5 minutes, a message is marked to check.
  await work.queueJobs(envC, "c1", [{ kind: "fetch", url: feedUrl(1) }, { kind: "fetch", method: "POST", url: "https://api2.skool.com/channels/" + H("c") + "/messages", body: { content: "Hi" }, approved_item: "5" }], "post:2030-01-02#5");
  await DB.prepare("UPDATE ext_jobs SET status='sent', sent_at=?, tries=1 WHERE member_id='c1'").bind(new Date(Date.now() - 6 * 60000).toISOString()).run();
  reqs = [];
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); reqs.push(b.ops.map((o) => o.method).join(",")); return new Response(JSON.stringify({ ok: true, results: b.ops.map(() => ({ ok: true, status: 200, body: "<html></html>" })) }), { status: 200 }); };
  await cloud.cloudTick(envC, 5000);
  rows = await rowsOf("c1");
  ok("stuck calls: the read is done again, the message isn't", reqs.join("|") === "GET" && rows.find((r) => r.j.method === "GET").status === "done" && rows.find((r) => r.j.method === "POST").status === "failed", reqs.join("|"));
  await clear();

  // Switched off after jobs were queued: the extension gets them.
  await work.queueJobs(envC, "c1", [{ kind: "fetch", url: feedUrl(1) }], "sweep:r_off");
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id='c1'").bind(JSON.stringify({ ...(await stOf("c1")), skool_cloud: false })).run();
  reqs = []; await cloud.cloudTick(envC, 5000);
  rows = await rowsOf("c1");
  ok("switched off: queued Skool jobs go to the extension and nothing more is sent through Skoolgrades", reqs.length === 0 && rows[0].status === "pending" && !rows[0].j.via && (await work.handleWork(envC, new Request("https://t.test/ext/work"), { id: "c1" }, {})).jobs.length === 1);
  await clear();
  globalThis.fetch = saved;
}

// 8 Dec (Christopher): comments plainly meant for someone else are not cards.
{
  const { waitingOn, plainMentions } = await import(SRC + "/sweep.js");
  const ME = "a".repeat(32), TOSCA = "b".repeat(32), VAN = "c".repeat(32), KATE = "d".repeat(32);
  const t = (h) => new Date(Date.now() - h * 36e5).toISOString();
  const c = (id, uid, who, text, depth = 0, top = "") => ({ id, uid, who, text, at: t(3), depth, top: depth ? top : id, parent: depth ? top : "" });
  // Tosca's post "Welcome, Summit Friends!": Kate's "Welcome!!" is for Tosca, not Christopher.
  let r = waitingOn([c("k1", KATE, "Kate DuBois", "Welcome!!")], { author_id: TOSCA }, ME);
  ok("comment on someone else's post (Kate's 'Welcome!!' on Tosca's post) is not a card", r.keep.length === 0 && r.dropped["talking to someone else"] === 1);
  // Tosca's post: Tosca thanks Vanessa with an @mention.
  r = waitingOn([c("v1", VAN, "Vanessa Choi", "Great session"), c("t1", TOSCA, "Tosca Fasso", `[@Vanessa Choi](obj://user/${VAN}) Thank you for hosting and doing such a fantastic job!`, 1, "v1")], { author_id: TOSCA }, ME);
  ok("an @mention of someone else (Tosca thanking Vanessa) is not a card", r.keep.length === 0);
  // His own post: a top-level comment is his to answer; a reply between two others under someone else's comment isn't.
  r = waitingOn([c("q1", KATE, "Kate DuBois", "How do I start?"), c("q2", VAN, "Vanessa Choi", "Same question here", 1, "q1")], { author_id: ME }, ME);
  ok("on their own post: top-level comment kept, others' side-exchange dropped", r.keep.map((x) => x.id).join() === "q1");
  // Someone's post, but the comment @mentions him: his.
  r = waitingOn([c("m1", KATE, "Kate DuBois", `[@Christopher Ward](obj://user/${ME}) what do you think?`)], { author_id: TOSCA }, ME);
  ok("an @mention of them on someone else's post is a card", r.keep.length === 1);
  // A reply under his own comment on someone else's post: his.
  r = waitingOn([c("h1", ME, "Christopher Ward", "Try the builder"), c("h2", KATE, "Kate DuBois", "Thanks, will do!", 1, "h1")], { author_id: TOSCA }, ME);
  ok("a reply under their own comment is a card", r.keep.map((x) => x.id).join() === "h2");
  ok("cards show @Name, not Skool's mention code", plainMentions(`[@Vanessa Choi](obj://user/${VAN}) Thank you`) === "@Vanessa Choi Thank you");
}

// 8 Dec: the member's team (community admins, Skool sp_data role 2) counts as "us" in their own community.
{
  const { waitingOn, isAdmin } = await import(SRC + "/sweep.js");
  const ME = "a".repeat(32), TOSCA = "b".repeat(32), SHA = "e".repeat(32);
  const t = (h) => new Date(Date.now() - h * 36e5).toISOString();
  ok("Skool admin marker read from sp_data", isAdmin({ user: { metadata: { sp_data: '{"role":2}' } } }) && !isAdmin({ user: { metadata: { sp_data: '{"role":4}' } } }));
  const flat = [
    { id: "s1", uid: SHA, who: "Sha'mya Jones", text: "How do I start?", at: t(5), depth: 0, top: "s1" },
    { id: "s2", uid: TOSCA, admin: true, who: "Tosca Fasso", text: "Post it in the community!", at: t(4), depth: 1, top: "s1", parent: "s1" },
    { id: "s3", uid: TOSCA, admin: true, who: "Tosca Fasso", text: "Welcome all", at: t(3), depth: 0, top: "s3" },
  ];
  const r = waitingOn(flat, { author_id: ME }, ME);
  ok("on their own post: a question the team already answered and the team's own comment are not cards", r.keep.length === 0, JSON.stringify(r.dropped));
}

// 8 Dec: recheck the cards already on a list, in place.
{
  const { recheckCards } = await import(SRC + "/sweep.js");
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m9','k9','k@example.com','member',1,?)").bind(new Date().toISOString()).run();
  const it = (n, person, original) => "ITEM " + JSON.stringify({ n, status: "waiting", platform: "skool", kind: "reply", community: "TM", bucket: "home", post_title: "Welcome", post_author: "Tosca F", person, original, draft: "Thanks!" });
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m9','Drafts',?,?)").bind(["# Drafts", it(1, "Kate D", "Welcome!!"), it(2, "Janay T", "ooo this looks fun")].join("\n"), new Date().toISOString()).run();
  const r = await recheckCards(env, "m9");
  const after = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m9' AND file='Drafts'").first()).content.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
  ok("recheck: a welcome meant for someone else comes off the list; a real one stays", r.removed === 1 && r.kept === 1 && after[0].status === "superseded" && after[1].status === "waiting", JSON.stringify(r));
}
// 9 Dec: a Facebook group with nothing from the last 14 days makes room for the next one.
{
  const src = (await import("node:fs")).readFileSync(new URL("../src/sweep.js", import.meta.url), "utf8");
  ok("stale Facebook groups are marked dead after one read", /fresh_posts/.test(src) && /add\.stale/.test(src) && /reads=MAX\(COALESCE\(reads,0\),\?\), found=0/.test(src));
}

// ---------- The one freshness rule (src/fresh.js): every card, every path ----------
{
  const F = await import(SRC + "/fresh.js");
  const now = Date.parse("2026-12-09T12:00:00Z");
  ok("fresh: rule is 14 days", F.FRESH_DAYS === 14);
  ok("fresh: post from 26 Nov is fine on 9 Dec (13 days)", !F.tooOld({ kind: "comment", post_date: "2026-11-26", event_at: "2026-11-26T11:34:00Z" }, now));
  ok("fresh: post from 22 Nov is too old on 9 Dec", F.tooOld({ kind: "comment", post_date: "2026-11-22" }, now));
  ok("fresh: a new comment on an old post is still too old", F.tooOld({ kind: "comment", post_date: "2026-11-01", event_at: "2026-12-08T10:00:00Z" }, now));
  ok("fresh: an old comment on a new post is too old", F.tooOld({ kind: "reply", post_date: "2026-12-08", event_at: "2026-11-10T10:00:00Z" }, now));
  ok("fresh: old DM is too old", F.tooOld({ kind: "DM", post_date: "2026-11-20", event_at: "2026-11-20T09:00:00Z" }, now));
  ok("fresh: notes, Likes and promo posts are exempt", !F.tooOld({ status: "info", post_date: "2020-01-01" }, now) && !F.tooOld({ kind: "likes", post_date: "2020-01-01" }, now) && !F.tooOld({ kind: "promo post" }, now, true));
  ok("fresh: no date is allowed only where the date is known by code", !F.tooOld({ kind: "comment" }, now) && F.tooOld({ kind: "comment" }, now, true));
  // Saving: a stale card handed straight to the list is refused, whatever path made it.
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('mf','kf','f@example.com','owner',1,?)").bind(new Date().toISOString()).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('mf',?,?)").bind(JSON.stringify({ timezone: "Europe/Rome" }), new Date().toISOString()).run();
  const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const S = await import(SRC + "/sweep.js");
  if (S.__saveItemsForTest) {
    const out = await S.__saveItemsForTest(env, "mf", { timezone: "Europe/Rome" }, [
      { platform: "skool", kind: "comment", person: "New", link: "https://x/1", post_date: day(2).slice(0, 10), event_at: day(1) },
      { platform: "skool", kind: "comment", person: "Stale", link: "https://x/2", post_date: day(20).slice(0, 10), event_at: day(1) },
    ]);
    const drafts = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='mf' AND file='Drafts'").first() || {}).content || "";
    ok("fresh: saveItems keeps the fresh card and refuses the stale one", out.saved === 1 && out.old === 1 && /"New"/.test(drafts) && !/"Stale"/.test(drafts), JSON.stringify(out));
  } else ok("fresh: saveItems test hook exists", false);
}

// A switched-on Facebook with no joined-groups list (10 Dec, Kate): the run notes say why nothing was read there,
// instead of "check you're signed in", and the extension is asked to read the group list again.
{
  const t = new Date().toISOString();
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('mg','kg','g@example.com','member',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('mg',?,?)").bind(JSON.stringify({ timezone: "UTC" }), t).run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('mg','SOT','## §2 Themes\\n- Claude for small business',?)").bind(t).run();
  await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('dg','mg','hg','Chrome','0.7.1',?,?)").bind(t, t).run();
  await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state) VALUES ('dg','skool',1,'ready')").run();
  await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state) VALUES ('dg','facebook',1,'ready')").run();
  await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,imported_at,admin,about) VALUES ('mg','skool','club','Club','',10,?,0,'')").bind(t).run();
  const S = await import(SRC + "/sweep.js");
  ok("groupless: Facebook with no groups is found, Skool with groups isn't", JSON.stringify(await S.groupless(env, "mg", ["skool", "facebook", "instagram"])) === '["facebook"]');
  const mg = { id: "mg", email: "g@example.com" };
  const run = await startSweep(env, mg, { channels: ["skool", "facebook"], home: [], check_today: [{ platform: "skool", id: "club", name: "Club", rules: "help only" }], feeds: [] }, { timezone: "UTC", dms: { skool: false, facebook: false } });
  const dev = await DB.prepare("SELECT recheck FROM devices WHERE id='dg'").first();
  const rq = JSON.parse(dev.recheck || "{}");
  ok("the extension is asked to re-read the Facebook group list", rq.groups === true && JSON.stringify(rq.channels) === '["facebook"]', dev.recheck);
  ok("a recheck already waiting isn't replaced", (await S.askGroupList(env, "mg", ["skool"])) === false && (await DB.prepare("SELECT recheck FROM devices WHERE id='dg'").first()).recheck === dev.recheck);
  const take = async () => (await handleWork(env, new Request("https://t.test/ext/work"), mg, {})).jobs;
  const give = (id, out) => handleWork(env, new Request("https://t.test/ext/work", { method: "POST" }), mg, { results: [{ id, ...out }] });
  for (let i = 0; i < 4; i++) { const js = await take(); if (!js.length) break; for (const j of js) await give(j.id, { ok: true, status: 200, body: "<html></html>" }); }
  const items = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='mg' AND file='Drafts'").first()).content.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
  const fb = items.find((x) => x.run === run.id && x.kind === "summary" && x.platform === "facebook");
  ok("Facebook's run note says it has no group list, not 'check you're signed in'", fb && /doesn't have the list of Facebook groups/.test(fb.original) && !/signed in there/.test(fb.original) && /Recheck next to Facebook/.test(fb.advice), fb && fb.original);
}

// A daily run with no cards still emails, and says why per channel (10 Dec, Christopher: "Yes").
{
  const mg = { id: "mg", email: "g@example.com" };
  const envR = { ...env, RESEND_API_KEY: "re_test" };
  const inner = globalThis.fetch; let mail = null;
  globalThis.fetch = async (url, init) => { if (String(url).includes("resend.com")) { mail = JSON.parse(init.body); return new Response("{}", { status: 200 }); } return inner(url, init); };
  await DB.prepare("UPDATE devices SET recheck='' WHERE id='dg'").run();
  await startSweep(envR, mg, { channels: ["skool", "facebook"], home: [], check_today: [{ platform: "skool", id: "club", name: "Club", rules: "help only" }], feeds: [] }, { timezone: "UTC", dms: { skool: false, facebook: false } }, "daily");
  const take = async () => (await handleWork(envR, new Request("https://t.test/ext/work"), mg, {})).jobs;
  const give = (id, out) => handleWork(envR, new Request("https://t.test/ext/work", { method: "POST" }), mg, { results: [{ id, ...out }] });
  for (let i = 0; i < 4; i++) { const js = await take(); if (!js.length) break; for (const j of js) await give(j.id, { ok: true, status: 200, body: "<html></html>" }); }
  ok("an empty daily run emails, with each channel's reason", mail && /nothing new this time/.test(mail.subject) && /Facebook: read 0 pages/.test(mail.text) && /Skool: read/.test(mail.text) && /<li>/.test(mail.html), mail ? mail.subject + " / " + mail.text.slice(0, 300) : "no email");
  globalThis.fetch = inner;
}

// The picker skips groups whose names say they're over (10 Dec, Ina).
{
  const { deadName } = await import(SRC + "/groupfit.js");
  ok("dead group names are never auto-picked", deadName("Pet Photographers Mastermind (closed)") && deadName("2023 Pet Photographers Conference") && !deadName("Beginners Photography Group") && !deadName(`Email Summit ${new Date().getFullYear()}`));
}

// Facebook ages from link text (10 Dec, Ina: posts dropped as "no date shown" while the link said "3d").
{
  const { ageDays } = await import(SRC + "/sweep.js");
  ok("ageDays reads short ages", ageDays("3d") === 3 && ageDays("2w") === 14 && ageDays("48m") < 0.05 && ageDays("5h") < 0.3 && ageDays("3mo") === 90 && ageDays("Yesterday") === 1 && ageDays("Like") === null && ageDays("Pet group") === null);
}
{
  const { ageDays, fbNewest } = await import(SRC + "/sweep.js");
  ok("ageDays reads long ages", ageDays("7 minutes ago") < 0.01 && ageDays("3 days ago") === 3 && ageDays("a week ago") === 7 && ageDays("2 hours ago") < 0.1);
  ok("fbNewest builds a newest-first group link", fbNewest("https://www.facebook.com/groups/abc/") === "https://www.facebook.com/groups/abc/?sorting_setting=CHRONOLOGICAL" && fbNewest("https://www.facebook.com/groups/abc/posts/1/") === "https://www.facebook.com/groups/abc/posts/1/" && fbNewest("https://www.facebook.com/groups/abc/?sorting_setting=RECENT_ACTIVITY").endsWith("RECENT_ACTIVITY"));
}

// S755, extension 0.8.0 (EXT-BACKLOG #8): Facebook groups read newest first, posts collected while scrolling.
{
  const S = await import(SRC + "/sweep.js");
  ok("verAtLeast compares versions", S.verAtLeast("0.8.0", "0.8.0") && S.verAtLeast("0.10.1", "0.8.0") && !S.verAtLeast("0.7.1", "0.8.0") && !S.verAtLeast("", "0.8.0"));
  const p = { channels: ["facebook"], home: [], check_today: [{ platform: "facebook", id: "g1", name: "G1", url: "https://www.facebook.com/groups/g1/" }], feeds: [] };
  const newJ = S.sweepJobs({ ...p, fb_posts: true }, {})[0], oldJ = S.sweepJobs(p, {})[0];
  ok("0.8.0+: a Facebook group job is newest first and asks for posts", /sorting_setting=CHRONOLOGICAL/.test(newJ.url) && newJ.posts && newJ.posts.stop_days === S.FB_POSTS.stop_days && newJ.max_ms <= 120000 && newJ.visible, JSON.stringify(newJ));
  ok("older extensions keep the old Facebook job (no posts, Most relevant)", !/sorting_setting/.test(oldJ.url) && !oldJ.posts && oldJ.scrolls === 4, JSON.stringify(oldJ));
  const add = { dropped: {} };
  const fp = S.fromPosts({ posts: [{ text: "How do I find my first clients?", link: "https://www.facebook.com/groups/g1/posts/11/?__cft__[0]=x", age: "3d" }, { text: "Old pricing thread", link: "https://www.facebook.com/groups/g1/posts/12/", age: "3w" }, { text: "Undated post with words", link: "", age: "" }, { text: "Same link again", link: "https://www.facebook.com/groups/g1/posts/11/", age: "3d" }] }, add);
  ok("fromPosts: L numbers and ages from each post's own link, old posts left out before the AI", fp.links.length === 1 && /^\[L0\] https:\/\/www\.facebook\.com\/groups\/g1\/posts\/11\/ 3d$/.test(fp.links[0]) && /=== POST \[L0\] · age: 3d ===/.test(fp.text) && !/Old pricing/.test(fp.text) && /Undated post/.test(fp.text) && add.dropped["older than 14 days"] === 1 && fp.linkAge.get("https://www.facebook.com/groups/g1/posts/11/") === 3, JSON.stringify({ links: fp.links, add }));
  { const t = Math.floor(Date.now() / 1000) - 5 * 3600; const a2 = { dropped: {} };
    const f2 = S.fromPosts({ posts: [{ id: "9", time: t, author: "Kelly", cc: 8, text: "This or that for consultants?", link: "https://www.facebook.com/groups/1/posts/9/", age: "" }] }, a2);
    ok("fromPosts (0.8.3): exact time from Facebook's data becomes the age; author and comment count in the post line", /=== POST \[L0\] · age: 5h · by Kelly · 8 comments ===/.test(f2.text) && Math.abs(f2.linkAge.get("https://www.facebook.com/groups/1/posts/9/") - 5 / 24) < 0.01, f2.text.slice(0, 120)); }
  { const j = S.sweepJobs({ channels: ["facebook"], fb_posts: true, fb_data: true, check_today: [{ platform: "facebook", id: "1499731707484113", name: "G", url: "https://www.facebook.com/groups/1499731707484113" }] }, {});
    const j0 = S.sweepJobs({ channels: ["facebook"], fb_posts: true, check_today: [{ platform: "facebook", id: "g", name: "G", url: "https://www.facebook.com/groups/g" }] }, {});
    ok("Facebook data jobs (0.8.3): background read with the group's number and a screen-reader fallback; off without the flag", j[0].fbdata && j[0].fbdata.group_id === "1499731707484113" && j[0].fbdata.stop_days && !j[0].visible && j[0].posts && j[0].min_version === "0.8.3" && !j0[0].fbdata && j0[0].visible, JSON.stringify(j[0]).slice(0, 200));
    ok("FB_DATA_ALL is on (S759): every member on 0.8.3+ reads Facebook groups from Facebook's data", S.FB_DATA_ALL === true); }
  ok("fromPosts: per-group counts for the run log", add.group && add.group.total === 4 && add.group.old === 1 && add.group.undated === 0 && add.group.inferred === 1, JSON.stringify(add.group));
  ok("fromPosts: no posts → the page text is used as before", S.fromPosts({ text: "x" }, { dropped: {} }) === null && S.fromPosts({ posts: [] }, { dropped: {} }) === null);

  // End to end: a 0.8.0 browser, one Facebook group, posts come back → newest-first job, card from the post's link.
  const t = new Date().toISOString();
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('m80','k80','p80@example.com','owner',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('m80',?,?)").bind(JSON.stringify({ timezone: "UTC" }), t).run();
  await DB.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('m80','SOT','## §2 Themes\\n- Claude for small business',?)").bind(t).run();
  await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES ('d80','m80','h80','Chrome','0.8.0',?,?)").bind(t, t).run();
  await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state) VALUES ('d80','facebook',1,'ready')").run();
  await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,imported_at) VALUES ('m80','facebook','g1','G1','https://www.facebook.com/groups/g1/',100,?)").bind(t).run();
  const m80 = { id: "m80", email: "p80@example.com" };
  let seenMsg = "";
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (String(url).includes("anthropic") && /Answer with JSON only/.test(JSON.stringify(JSON.parse(init.body).system))) seenMsg = JSON.stringify(JSON.parse(init.body).messages); return inner(url, init); };
  const r80 = await startSweep(env, m80, p, { timezone: "UTC", dms: { facebook: false } });
  const take = async (v) => (await handleWork(env, new Request("https://t.test/ext/work", { headers: { "x-ci-version": v } }), m80, {})).jobs;
  const give = (id, out) => handleWork(env, new Request("https://t.test/ext/work", { method: "POST" }), m80, { results: [{ id, ...out }] });
  ok("an older browser on the same account doesn't take the newest-first job", (await take("0.7.1")).length === 0);
  const js = await take("0.8.0");
  ok("a 0.8.0 browser gets the newest-first Facebook job", js.length === 1 && /CHRONOLOGICAL/.test(js[0].url) && js[0].posts && js[0].posts.feed, js.map((j) => j.url).join(" "));
  const posts = [{ text: "Mia Rossi\nHow do I use Claude for invoices? I run a small bakery and spend hours on this every week.", link: "https://www.facebook.com/groups/g1/posts/777/?__cft__[0]=abc", age: "2d" }, ...Array.from({ length: 4 }, (_, i) => ({ text: "Older post number " + i + " with some words in it", link: "https://www.facebook.com/groups/g1/posts/" + (800 + i) + "/", age: (3 + i) + "w" }))];
  await give(js[0].id, { ok: true, status: 200, body: JSON.stringify({ url: js[0].url, text: "scrambled page text ".repeat(30), links: [], posts }) });
  globalThis.fetch = inner;
  ok("the reader got the posts one by one with their ages, not the page text", /=== POST \[L0\] · age: 2d ===/.test(seenMsg) && /How this page was read: post by post/.test(seenMsg) && !/scrambled page text/.test(seenMsg) && !/Older post number/.test(seenMsg), seenMsg.slice(0, 400));
  const its = (await DB.prepare("SELECT content FROM member_notes WHERE member_id='m80' AND file='Drafts'").first()).content.split("\n").filter((l) => l.startsWith("ITEM ")).map((l) => JSON.parse(l.slice(5)));
  ok("the card links to the post it came from (L0)", its.some((x) => x.platform === "facebook" && x.status === "waiting" && x.link === "https://www.facebook.com/groups/g1/posts/777/"), JSON.stringify(its.map((x) => [x.status, x.link])));
  const runRow = await DB.prepare("SELECT stats FROM sweep_runs WHERE id=?").bind(r80.id).first();
  const g = (JSON.parse(runRow.stats).ch.facebook.groups || [])[0];
  ok("the run log has posts found per group, old and undated counts", g && g.name === "G1" && g.total === 5 && g.old === 4 && g.undated === 0, JSON.stringify(g));
}

// EXT-BACKLOG #7: the run note quotes the extension's last group-list error.
{
  const S = await import(SRC + "/sweep.js");
  ok("the no-group-list note quotes what the extension said", /last try said: "Couldn't read your groups list \(facebook: no groups found\)"/.test(S.NO_GROUPS("facebook", "Couldn't read your groups list (facebook: no groups found)")) && !/last try/.test(S.NO_GROUPS("facebook")));
}

// Extension 0.8.0 source checks (#7, #8, #9).
{
  const fs = await import("node:fs");
  const ext = (f) => fs.readFileSync(process.cwd() + "/extension/" + f, "utf8");
  const require_src = (await import("node:fs")).readFileSync(SRC + "/sweep.js", "utf8"); const bg = ext("background.js"), wk = ext("work.js"), chs = ext("channels.js"), man = JSON.parse(ext("manifest.json"));
  ok("manifest is 0.8.5", man.version === "0.8.5");
  ok("0.8.3: Facebook groups list from Facebook's own data in a background tab (with last visits), old reader as fallback with one retry when the page moves", /async function readFbGroups\(o\)/.test(chs) && /GroupsCometAllJoinedGroupsSectionPaginationQuery\.graphql/.test(chs) && /harvestInTab\(URL0, readFbGroups, 150000, false, "MAIN"/.test(chs) && /groups\/joins\//.test(chs) && /last_visit/.test(chs) && /Frame with ID\|was removed/.test(chs) && /Facebook data: " \+ why0/.test(chs) && !/scrollBy|scrollTo|\.click\(\)/.test(chs.slice(chs.indexOf("async function readFbGroups"), chs.indexOf("async function facebookGroups"))));
  ok("0.8.3: Messenger's inbox is tried in a background tab first, the window only if it came back empty", require_src.includes('root: "body", ...(p === "facebook" ? { try_hidden: "/t/" }') && /j\.try_hidden = true/.test(require_src) && /o\.root === "body" \? document\.body/.test(wk) && /if \(job\.try_hidden && \(visible || job\.no_window\)\)/.test(wk) && /harvestInTab\(job\.url, readPage, maxMs, false, "ISOLATED", args/.test(wk));
  ok("0.8.3: a page Facebook reloads or redirects just after opening is read again (up to twice) instead of lost", /Frame with ID\|was removed\|No frame with id/.test(chs) && /attempt >= 2/.test(chs) && /chrome\.tabs\.get\(tab\.id\)/.test(chs));
  ok("0.8.3: Instagram read from its own data in a background tab (profile: newest posts with comment counts; post: comments from the page's data), window only as fallback", /async function readIgData\(o\)/.test(wk) && /PolarisProfilePostsQuery\.graphql/.test(wk) && /harvestInTab\(job\.url, readIgData, maxMs, false, "MAIN"/.test(wk) && require_src.includes('igdata: { mode: "profile"') && require_src.includes('igdata: { mode: "post" }') && !/scrollBy|\.click\(\)/.test(wk.slice(wk.indexOf("async function readIgData"), wk.indexOf("async function readFbData"))));
  ok("0.8.3: background tabs are muted, videos paused, picture-in-picture blocked (a Facebook Live floated onto the screen, 14 Dec)", /function quietMedia\(\)/.test(chs) && /muted: true/.test(chs) && /disablePictureInPicture = true/.test(chs) && /requestPictureInPicture = function/.test(chs));
  { const jn = (await import(SRC + "/sweep.js")).sweepJobs({ channels: ["facebook", "instagram"], fb_posts: true, fb_data: true, no_window: true, check_today: [{ platform: "facebook", id: "1", name: "G", url: "https://www.facebook.com/groups/1" }, { platform: "instagram", id: "@a", name: "A", url: "https://www.instagram.com/a/" }] }, {});
    ok("0.8.3: no window for reads: every read job says no_window, Facebook groups lose the window fallback, the extension skips instead of opening one", jn.every((j) => j.kind !== "page" || j.no_window) && !jn[0].posts && /&& !job\.no_window;/.test(wk) && /couldn't read this page without a window/.test(wk) && /setInterval\(q, 2000\)/.test(chs) && !/new MutationObserver\(q\)/.test(chs)); }
  ok("0.8.3: Facebook groups read from Facebook's own data in a background tab (page world), falling back to the screen reader with the reason", /async function readFbData\(o\)/.test(wk) && /withHiddenTab\(job\.url, Math\.max\(maxMs, 150000\), \(tabId, until\) => fbStepped\(tabId, until, job\.fbdata\)\)/.test(wk) && /async function fbStep\(o\)/.test(wk) && /op: "collect"/.test(wk) && /export async function withHiddenTab/.test(chs) && /fetchQuery\(env, q, vars\(cursor\)/.test(wk) && /sortingSetting: "CHRONOLOGICAL"/.test(wk) && /fell_back: true/.test(wk) && /firstText\(o2, 0, true\) || firstText\(o2, 0, false\)/.test(wk) && /j\.path\[j\.path\.length - 1\] === "group_feed"/.test(wk) && /XMLHttpRequest\.prototype\.open = oo/.test(wk) && !/scrollBy|\.click\(\)/.test(wk.slice(wk.indexOf("async function readFbData"), wk.indexOf("// Runs inside a Skool post page"))));
  ok("#9: up to 2,000 joined groups are sent", /groups\.slice\(0, 2000\)/.test(bg) && !/slice\(0, 500\)/.test(bg) && /max: 2000/.test(chs));
  ok("#9: the group-list reader stops on its own budget inside the 240 s limit", /Date\.now\(\) - t0 < budget/.test(chs) && /FB_GROUPS_MS - 25000/.test(chs));
  ok("#7: a failed group-list read is reported (groups_error), a good one clears it", /extra\.groups_error = \{ \[id\]: groupsError \}/.test(bg) && /groupsError = "";/.test(bg));
  ok("#7: the old 'add them in Claude' advice is gone", !/add them in Claude/.test(bg) && /Targets → Add a community/.test(bg));
  ok("#8: readPage collects posts while scrolling, with link and age", /const collect = \(\) =>/.test(wk) && /posts\.push\(p\)/.test(wk) && /posts: posts\.slice\(0, 80\)/.test(wk) && /window\.scrollBy/.test(wk));
  { const rp = wk.slice(wk.indexOf("async function readPage"), wk.indexOf("async function postSkoolComment"));
    ok("#8: the only click while reading is See more (expands text)", (rp.match(/\.click\(\)/g) || []).length === 1 && /see more\|altro/.test(rp)); }
  ok("0.8.1: Skool/API reads give up after 45 s, server calls after 30 s, stuck rounds restart after 6 min", /ctl\.abort\(\), job\.timeout_ms \|\| 45000/.test(wk) && /ctl\.abort\(\), body === undefined \? 30000 : 120000/.test(bg) && /Date\.now\(\) - beat < 6 \* 60 \* 1000/.test(bg) && /lastWork && lastWork\.at/.test(bg));
}
{
  const S = await import(SRC + "/sweep.js");
  const add = { dropped: {} };
  const fp = S.fromPosts({ posts: [{ text: "Pinned rules post", link: "https://www.facebook.com/groups/g/posts/1/", age: "" }, { text: "A", link: "https://www.facebook.com/groups/g/posts/2/", age: "5h" }, { text: "B no date", link: "https://www.facebook.com/groups/g/posts/3/", age: "" }, { text: "C", link: "https://www.facebook.com/groups/g/posts/4/", age: "2d" }, { text: "D no date at the end", link: "https://www.facebook.com/groups/g/posts/5/", age: "" }] }, add);
  ok("newest first: an undated post between two dated ones gets the older one's age as a bound; pinned top and tail stay undated", fp.linkAge.get("https://www.facebook.com/groups/g/posts/3/") === 2 && /POST \[L2\] · age: ≤2d/.test(fp.text) && !fp.linkAge.has("https://www.facebook.com/groups/g/posts/1/") && !fp.linkAge.has("https://www.facebook.com/groups/g/posts/5/") && add.group.inferred === 1 && add.group.undated === 2, JSON.stringify(add.group));
}
{
  const S = await import(SRC + "/sweep.js");
  const now = Date.parse("2026-12-10T12:00:00Z");
  ok("dateDays reads Facebook's date tooltip", Math.round(S.dateDays("Thursday, December 10, 2026 at 8:35 AM", now) * 24) <= 4 && Math.round(S.dateDays("December 3 at 4:10 PM", now)) === 7 && S.dateDays("Like", now) === null && Math.round(S.dateDays("Monday, December 15 at 9:00 AM", now)) > 300);
  const add = { dropped: {} };
  const fp = S.fromPosts({ posts: [{ text: "Scrambled date, tooltip read", link: "https://www.facebook.com/groups/g/posts/9/", age: "", date: new Date(Date.now() - 2 * 864e5).toDateString().replace(/^(\w+) (\w+) (\d+) (\d+)$/, "Monday, $2 $3, $4 at 9:00 AM") }] }, add);
  ok("a post with only a tooltip date gets an age", fp.linkAge.get("https://www.facebook.com/groups/g/posts/9/") >= 1 && add.group.undated === 0, JSON.stringify([...fp.linkAge]));
}
// S755: card times come from the post's exact link age, not the AI's rounded days.
{
  const src = (await import("node:fs")).readFileSync(SRC + "/sweep.js", "utf8");
  ok("card times: link age wins for the post itself; ages may be fractions of a day", /x\.post_days = isFinite\(ai\) \? Math\.max\(ai, la\) : la;/.test(src) && /if \(self \|\| /.test(src) && /fractions for hours \(15h = 0\.6\)/.test(src));
}
// S755: Instagram pages are read in a visible window (a background tab gave only raw page code).
{
  const S = await import(SRC + "/sweep.js");
  const js = S.sweepJobs({ channels: ["instagram"], home: [{ platform: "instagram", id: "@me" }], check_today: [{ platform: "instagram", id: "@them", name: "them" }], feeds: [] }, { dms: { instagram: true } });
  ok("Instagram profile, post and inbox reads are visible", js.length === 3 && js.every((j) => j.visible === true), JSON.stringify(js.map((j) => [j.url, j.visible])));
}

// 0.8.1: embedded page data only on request, and oversize reads drop data/html/links before text (Instagram, S755).
{
  const fs = await import("node:fs");
  const wk = fs.readFileSync(process.cwd() + "/extension/work.js", "utf8");
  ok("0.8.1: page data blocks only when asked; oversize reads keep the text", /if \(o\.data\) document\.querySelectorAll/.test(wk) && /for \(const k of \["data", "html", "links"\]\)/.test(wk) && /data: !!job\.data/.test(wk));
  ok("server passes the data flag through", /data: !!j\.data/.test(fs.readFileSync(process.cwd() + "/src/work.js", "utf8")));
}

// 0.8.1 (EXT-BACKLOG #1): Facebook replies go under the comment, tagged.
{
  const fs = await import("node:fs");
  const wk = fs.readFileSync(process.cwd() + "/extension/work.js", "utf8"), acc = fs.readFileSync(process.cwd() + "/src/account.js", "utf8"), wj = fs.readFileSync(process.cwd() + "/src/work.js", "utf8");
  ok("Facebook reply: finds 'Comment by <name>', clicks its Reply, types after Facebook's tag, falls back to @-suggestion", /startsWith\("comment by " \+ nm\)/.test(wk) && /replyBtn\.click\(\)/.test(wk) && /"@" \+ rt\.name\.split\(" "\)\[0\]/.test(wk) && /role="listbox"\] \[role="option"\]/.test(wk));
  ok("server sends reply_to for Facebook comment replies (not the post's own author) and passes it to the extension; the note reaches the card", /reply_to: replyTo/.test(acc) && /reply_to: j\.reply_to/.test(wj) && /s\(r\.note\)\.slice\(0, 200\)/.test(wj));
}
{
  // S757: Instagram post pages in a wide window (desktop layout shows comments and the whole caption).
  const fs = await import("node:fs");
  const sw = fs.readFileSync(process.cwd() + "/src/sweep.js", "utf8"), wk = fs.readFileSync(process.cwd() + "/extension/work.js", "utf8"), wj = fs.readFileSync(process.cwd() + "/src/work.js", "utf8");
  ok("Instagram post pages are read in a wide window; the job keeps wide; the extension honours it", /visible: true, (no_window: true, )?try_hidden: true, wide: true/.test(sw) && /wide: j\.wide \? true/.test(wj) && /!!job\.wide\)/.test(wk));
}
{
  // S757: Substack in the cloud.
  const ss = await import(SRC + "/sscloud.js");
  const fs2 = await import("node:fs");
  const sw = await import(SRC + "/sweep.js");
  const work = await import(SRC + "/work.js");
  ok("Substack addresses: publication base, @handle, substack.com itself", ss.ssBase("https://jane.substack.com/p/x") === "https://jane.substack.com" && ss.ssBase("https://janedoe.com/") === "https://janedoe.com" && ss.ssBase("https://substack.com/@jane") === "" && ss.ssHandle("https://substack.com/@jane") === "jane" && ss.ssHandle("@jane") === "jane");
  const a = ss.ssStart("https://jane.substack.com/", { ch: "substack" }, { kind: "page", url: "https://jane.substack.com/" });
  const b = ss.ssStart("https://substack.com/@jane", { ch: "substack" }, { kind: "page", url: "https://substack.com/@jane" });
  const c = ss.ssStart("https://janedoe.com/", { ch: "substack" }, { kind: "page", url: "https://janedoe.com/" });
  ok("first cloud read: archive for a publication, profile for a writer; own domains get no extension fallback", a.via === "ss" && /\/api\/v1\/archive\?sort=new&limit=12$/.test(a.url) && a.meta.step === "ss_archive" && a.fallback && b.meta.step === "ss_profile" && /public_profile$/.test(b.url) && c.fallback === undefined);
  ok("profile → publication (subdomain or custom domain)", ss.ssPubOf({ primaryPublication: { subdomain: "jane" } }) === "https://jane.substack.com" && ss.ssPubOf({ primaryPublication: { subdomain: "jane", custom_domain: "janedoe.com" } }) === "https://janedoe.com");
  const T = Date.parse("2026-12-11T12:00:00Z"), D = (d) => new Date(T - d * 86400000).toISOString();
  const pk = sw.ssPick([{ id: 1, post_date: D(2), comment_count: 3 }, { id: 2, post_date: D(5), comment_count: 0 }, { id: 3, post_date: D(30), comment_count: 9 }], true, T);
  ok("archive: only posts from the last 14 days; on their own, only posts with comments", pk.fresh.length === 2 && pk.pick.map((p) => p.id).join() === "1" && sw.ssPick([{ id: 2, post_date: D(5) }], false, T).pick.length === 1);
  ok("archive: the newsletter's own name is found in the bylines", sw.ssPubName([{ publication_id: 7, publishedBylines: [{ publicationUsers: [{ publication: { id: 9, name: "Other" } }, { publication: { id: 7, name: "AI and Capital" } }] }] }]) === "AI and Capital" && sw.ssPubName([{ publishedBylines: [] }]) === "");
  { const src = fs2.readFileSync(process.cwd() + "/src/sweep.js", "utf8"); ok("Substack picker: conversations first, a question only for the writer is the weakest", /A question addressed only to the writer/.test(src)); }
  const pg = sw.ssPage({ title: "Pricing", author: "Jane", link: "https://jane.substack.com/p/pricing", date: D(2), text: "Body", comments: 2 }, [{ id: 11, name: "Ana", body: "How do I price?", date: D(1), children: [{ id: 12, name: "Jane", body: "Good q", date: D(0.5), children: [] }] }], T);
  ok("post page: the post, then each comment with its own link and age; the writer's replies are marked", pg.length === 3 && pg[0].age === "2d" && pg[1].link === "https://jane.substack.com/p/pricing/comment/11" && /COMMENT by Ana on "Pricing" · 1 reply below/.test(pg[1].text) && /Jane \(the post's writer\) \(replying to Ana\)/.test(pg[2].text) && pg[2].age === "12h");
  // The extension never takes Substack cloud reads; the tick reads them; a refusal hands the read to the extension.
  const DBs = DB, envS = env;
  await DBs.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('s1','ks','s@example.com','owner',1,?)").bind(new Date().toISOString()).run();
  const ids = await work.queueJobs(envS, "s1", [a, ss.ssStart("https://other.substack.com/", { ch: "substack" }, { kind: "page", url: "https://other.substack.com/", meta: { ch: "substack", step: "text" } })], "test:ss");
  const j0 = JSON.parse((await DBs.prepare("SELECT job FROM ext_jobs WHERE id=?").bind(ids[0]).first()).job);
  ok("queued with via:ss and its fallback kept", j0.via === "ss" && j0.fallback && j0.fallback.url === "https://jane.substack.com/");
  ss.setSsPauseForTests(async () => {});
  const seen = [];
  const keep = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push(String(url)); if (String(url).includes("other.substack.com")) return new Response("<html>Just a moment</html>", { status: 403 }); return new Response("[]", { status: 200 }); };
  const n = await ss.ssTick(envS, 5000, "s1");
  globalThis.fetch = keep;
  const r0 = await DBs.prepare("SELECT status FROM ext_jobs WHERE id=?").bind(ids[0]).first();
  const r1 = await DBs.prepare("SELECT status, job FROM ext_jobs WHERE id=?").bind(ids[1]).first();
  const j1 = JSON.parse(r1.job);
  // 429: tried again at the next tick (3 tries), then handed on.
  const [id429] = await work.queueJobs(envS, "s1", [ss.ssStart("https://busy.substack.com/", { ch: "substack" }, { kind: "page", url: "https://busy.substack.com/", meta: { ch: "substack", step: "text" } })], "test:ss429");
  globalThis.fetch = async () => new Response("slow down", { status: 429 });
  const st429 = [];
  for (let k = 0; k < 3; k++) { await ss.ssTick(envS, 5000, "s1"); const rr = await DBs.prepare("SELECT status, job FROM ext_jobs WHERE id=?").bind(id429).first(); st429.push(rr.status + (JSON.parse(rr.job).via ? ":ss" : ":ext")); }
  globalThis.fetch = keep;
  ok("tick: 'too many requests' waits for the next tick, twice, then goes to the extension", st429.join() === "pending:ss,pending:ss,pending:ext", st429.join());
  ok("tick: reads Substack from our server; a refusal (403) goes to the extension as a page read", n === 1 && r0.status === "done" && r1.status === "pending" && !j1.via && j1.kind === "page" && /^Substack answered 403/.test(j1.cloud_failed) && seen.length === 2, `${n} ${r0.status} ${r1.status} ${JSON.stringify(j1).slice(0, 120)}`);
}
{
  const fs = await import("node:fs");
  const sw = fs.readFileSync(process.cwd() + "/src/sweep.js", "utf8"), acc = fs.readFileSync(process.cwd() + "/src/account.js", "utf8");
  ok("owner test runs don't email the member (S757)", /if \(!stats\.quiet\) await readyEmail/.test(sw) && /startSweep\(env, mm2, plan, st, "rerun", \{ quiet: true \}\)/.test(acc));
}
{
  // S757: one click to the exact post, comment or conversation.
  const sw = await import(SRC + "/sweep.js");
  const a = sw.cardUrl("https://www.linkedin.com/feed/?highlightedUpdateUrn=urn%3Ali%3Aactivity%3A7400000000000000000&highlightedUpdateType=COMMENTED_ON_YOUR_UPDATE&showCommentBox=true");
  const b = sw.cardUrl("https://www.linkedin.com/feed/update/urn:li:activity:74/?commentUrn=urn%3Ali%3Acomment%3A(activity%3A74%2C99)&dashCommentUrn=x&trk=y");
  const c = sw.cardUrl("https://www.facebook.com/groups/1/posts/2/?comment_id=3&__cft__[0]=zz");
  const d = sw.cardUrl("https://www.instagram.com/p/AbC/?img_index=1");
  ok("card links: LinkedIn notification → the post itself; comment and Facebook comment ids kept; tracking dropped", a === "https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000000/" && /\/feed\/update\/urn:li:activity:74\/\?commentUrn=urn%3Ali%3Acomment%3A\(activity%3A74%2C99\)$/.test(b) && c === "https://www.facebook.com/groups/1/posts/2/?comment_id=3" && d === "https://www.instagram.com/p/AbC/", [a, b, c, d].join(" "));
}
{
  const fs = await import("node:fs");
  ok("Facebook card without the post's own link isn't made (S757: it opened the group feed)", /couldn't get the post's own link/.test(fs.readFileSync(process.cwd() + "/src/sweep.js", "utf8")));
}
{
  const fs = await import("node:fs");
  ok("Instagram posting types into the comment box that has the focus (Instagram swaps the box when clicked) (S757)", /Instagram swaps its comment box/.test(fs.readFileSync(process.cwd() + "/extension/work.js", "utf8")));
}

// S759, extension 0.8.4: the Facebook groups list never opens a window; Instagram account from the page's data (#15).
{ const fs = await import("node:fs");
  const chs = fs.readFileSync(process.cwd() + "/extension/channels.js", "utf8");
  const fg = chs.slice(chs.indexOf("async function facebookGroups"), chs.indexOf("export function waitForLoad"));
  ok("0.8.4: facebookGroups never opens a window (every harvestInTab is a background tab) and retries the data reader once when the page moves", fg.length > 200 && !/harvestInTab\([^)]*,\s*true\s*,/.test(fg) && (fg.match(/harvestInTab\(URL0, \w+, \w+, false,/g) || []).length === 2 && /moved\(e\)\) \{ await new Promise/.test(fg) && /without opening a window/.test(fg), "");
  ok("0.8.4: only posting opens a window now", (chs + fs.readFileSync(process.cwd() + "/extension/work.js", "utf8")).split(/harvestInTab\(/).slice(1).filter((x) => /^[^;]*?,\s*\d+,\s*true\s*,/.test(x)).every((x) => /postSkoolComment|postComment/.test(x.slice(0, 40))));
  ok("0.8.4 (#15): Instagram account read from the page's own data (PolarisViewer / ds_user_id) in a background tab on the home page", /ds_user_id=\(\\d\+\)/.test(chs) && /script\[type="application\/json"\]/.test(chs) && /harvestInTab\("https:\/\/www\.instagram\.com\/", read, 30000, false, "MAIN"\)/.test(chs));
  const bg = fs.readFileSync(process.cwd() + "/extension/background.js", "utf8");
  ok("0.8.4: the partial-list message no longer asks to keep a Facebook window open", !/leave the Facebook window open/.test(bg)); }
// S759: updating the extension without removing it ("there's no update button… you have to remove it and add it again").
{ const fs = await import("node:fs");
  const bg = fs.readFileSync(process.cwd() + "/extension/background.js", "utf8"), br = fs.readFileSync(process.cwd() + "/extension/bridge.js", "utf8");
  ok("0.8.4: 'Update now' asks Chrome for the store version and installs it (requestUpdateCheck → onUpdateAvailable → reload)", /case "updateNow": return updateNow\(\)/.test(bg) && /chrome\.runtime\.requestUpdateCheck\(\)/.test(bg) && /chrome\.runtime\.onUpdateAvailable\.addListener/.test(bg) && /chrome\.runtime\.reload\(\)/.test(bg) && /"updateNow"\]\)/.test(br));
  ok("0.8.4: updates itself when the server says the store is newer (at most hourly), and installs between reading rounds", /res\.latest\) autoUpdate/.test(bg) && /60 \* 60 \* 1000/.test(bg) && /if \(!working\) setTimeout\(\(\) => chrome\.runtime\.reload\(\)/.test(bg) && /if \(updateWaiting\) setTimeout/.test(bg));
  const C = await import(SRC + "/channelsui.js");
  ok("LATEST_EXT is the published store version; the one-click button needs 0.8.4", C.LATEST_EXT === "0.8.4" && C.UPDATE_BTN_EXT === "0.8.4" && /function updBtn\(wrap,opts\)/.test(C.CI_CLIENT) && /var LATEST='0\.8\.4',UPD='0\.8\.4'/.test(C.CI_CLIENT) && /if\(less\(v,UPD\)\)/.test(C.CI_CLIENT) && /call\('updateNow'\)/.test(C.CI_CLIENT) && /Close every Chrome window, then open Chrome again/.test(C.CI_CLIENT) && !/reload arrow/.test(fs.readFileSync(process.cwd() + "/src/channelsui.js", "utf8")));
  ok("nothing tells members to use the reload arrow or the store page to update", !/reload arrow on Chime In/.test(fs.readFileSync(process.cwd() + "/src/account.js", "utf8")) && !/update it from the Chrome Web Store/.test(fs.readFileSync(process.cwd() + "/src/channelsui.js", "utf8"))); }
// S759: YouTube reads Studio's comments list (all videos and Shorts, unanswered, newest first, one page).
{ const S = await import(SRC + "/sweep.js");
  const old = S.sweepJobs({ channels: ["youtube"], home: [{ platform: "youtube", id: "@DreamTechBFF", name: "Dreamtech" }], check_today: [], feeds: [] }, {});
  ok("YouTube: extensions without Studio access keep opening the channel's videos (0.8.3 refused studio.youtube.com, S759 test)", old.length === 1 && /youtube\.com\/@DreamTechBFF\/videos$/.test(old[0].url) && old[0].meta.step === "yt_videos");
  const j = S.sweepJobs({ channels: ["youtube"], yt_studio: true, home: [{ platform: "youtube", id: "@DreamTechBFF", name: "Dreamtech" }], check_today: [], feeds: [] }, {});
  const f = JSON.parse(decodeURIComponent(new URL(S.YT_STUDIO_COMMENTS).searchParams.get("filter")));
  ok("0.8.5 YouTube home: one Studio data read (Studio's own address + filter sent as data: unanswered, newest, videos/Shorts/posts, newest 50), no page text, no scrolling, only for 0.8.5+", j.length === 1 && j[0].url === "https://studio.youtube.com/" && !j[0].scrolls && !j[0].wait && j[0].min_version === "0.8.5" && j[0].meta.step === "yt_studio" && j[0].ytdata.path === "/youtubei/v1/comment/get_comments" && j[0].ytdata.max === 50 && j[0].ytdata.fields.commentsFilter.commentCategoryIn.values[0] === "COMMENT_CATEGORY_NOT_ENGAGED" && j[0].ytdata.fields.commentsFilter.parentEntityContentTypeIn.values.includes("PARENT_ENTITY_CONTENT_TYPE_SHORT") && j[0].ytdata.fields.sortBy === undefined && j[0].ytdata.fields.commentsFilter.sortBy === "SORT_BY_NEWEST" && f.find((x) => x.name === "SORT_BY").value === "SORT_BY_NEWEST", JSON.stringify(j[0]).slice(0, 300)); }
{ const { keyOf, YT_STUDIO_COMMENTS } = await import(SRC + "/sweep.js");
  const a1 = { link: YT_STUDIO_COMMENTS, person: "@ann", post_title: "Video A", original: "How do I start?" }, a2 = { ...a1, post_title: "Short B" }, a3 = { ...a1 };
  ok("YouTube Studio cards: the same person on two videos makes two cards; the same comment twice is one (S759)", keyOf(a1) !== keyOf(a2) && keyOf(a1) === keyOf(a3) && keyOf({ link: "https://x.com/p/1", person: "Ann" }) === "https://x.com/p/1|ann"); }
{ const fs = await import("node:fs"); const rd = (f) => fs.readFileSync(process.cwd() + "/extension/" + f, "utf8");
  const man = JSON.parse(rd("manifest.json"));
  ok("0.8.4: YouTube Studio is an optional site (asked with YouTube's Allow), not an install-time permission", man.optional_host_permissions.includes("https://studio.youtube.com/*") && !man.host_permissions.some((h) => /youtube/.test(h)) && /youtube: \["https:\/\/www\.youtube\.com\/\*", "https:\/\/studio\.youtube\.com\/\*"\]/.test(rd("allow.js")));
  ok("0.8.4: Studio kept apart from YouTube's own origins (members who allowed YouTube before stay on), with its own check and a clear way to allow it", /extra: \["https:\/\/studio\.youtube\.com\/\*"\]/.test(rd("channels.js")) && /c\.origins\.concat\(c\.extra \|\| \[\]\)/.test(rd("work.js")) && /Studio: on the Channels page switch/.test(rd("work.js")) && /def\.origins\.concat\(def\.extra \|\| \[\]\)/.test(rd("background.js"))); }
{ const { runVersion } = await import(SRC + "/sweep.js");
  ok("runVersion: two browsers on (Ina: 0.8.2 checked in last, 0.8.3 four minutes before) → plan for 0.8.3", runVersion([{ version: "0.8.2", last_seen: "2026-12-15T18:30:00Z" }, { version: "0.8.3", last_seen: "2026-12-15T18:26:00Z" }]) === "0.8.3");
  { const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/sweep.js", "utf8"); ok("a run planned for 0.8.3+ sends every read to a 0.8.3+ browser (min_version), and plans by runVersion", /const extVer = runVersion\(ext\.browsers\)/.test(src) && /if \(verAtLeast\(extVer, "0\.8\.3"\)\) for \(const j of jobs\) if \(!j\.via/.test(src)); }
  ok("runVersion: a browser not seen for over an hour doesn't count; none → empty", runVersion([{ version: "0.8.2", last_seen: "2026-12-15T18:30:00Z" }, { version: "0.8.4", last_seen: "2026-12-14T10:00:00Z" }]) === "0.8.2" && runVersion([]) === ""); }
{ const C = await import(SRC + "/channelsui.js");
  ok("Update pop-up (once per visit, Update now / Later) and an always-there 'Check for updates' that says when you're on the newest (S759)", /function updPopup\(\)\{updDone\(\);if\(!behind\(\)\)return/.test(C.CI_CLIENT) && /sessionStorage\.setItem\('ci-upd-later'/.test(C.CI_CLIENT) && /'Check for updates'/.test(C.CI_CLIENT) && /You have the newest version/.test(C.CI_CLIENT) && /'How to update'/.test(C.CI_CLIENT) && /CI\.updPopup\(\)/.test(C.channelsListJs(C.CH_DEFS, C.MIN_EXT, "/x"))); }
{ const C = await import(SRC + "/channelsui.js");
  ok("the update button follows the page's newest version (owner preview), and a green 'updated' bar shows after the reload (S760)", /function latest\(\)\{var a=document\.getElementById\('acct'\);return \(a&&a\.dataset\.latest\)\|\|LATEST;\}/.test(C.CI_CLIENT) && /less\(v,latest\(\)\)/.test(C.CI_CLIENT) && /sessionStorage\.setItem\('ci-updated'/.test(C.CI_CLIENT) && /Chime In updated to/.test(C.CI_CLIENT)); }
// S759: the computer-on rule, and which channels a sleeping computer skipped.
{ const S = await import(SRC + "/sweep.js");
  ok("COMPUTER_RULE: Skool cloud with the laptop closed; the other sites need the computer on, Chrome open, extension signed in", /Skool runs in the cloud through Skoolgrades/.test(S.COMPUTER_RULE) && /laptop closed/.test(S.COMPUTER_RULE) && /Facebook, Messenger, Instagram, LinkedIn and YouTube need your computer on, Chrome open/.test(S.COMPUTER_RULE) && /skipped for that run and Skool still arrives/.test(S.COMPUTER_RULE));
  const a = S.asleepChannels({ skool_cloud: true, ch: { skool: { read: 0, dropped: {} }, substack: { read: 0, dropped: {} }, facebook: { read: 0, dropped: {} }, instagram: { read: 0, dropped: { "switched off in your Chime In extension": 1 } }, linkedin: { read: 3, dropped: {} } } });
  ok("asleepChannels: extension channels with nothing read (not switched off); cloud Skool and Substack never", a.join() === "facebook", a.join());
  ok("asleepChannels: Skool without the cloud counts as an extension channel", S.asleepChannels({ ch: { skool: { read: 0, dropped: {} } } }).join() === "skool");
  const n = S.computerNote(["facebook", "linkedin"]);
  ok("computerNote names the skipped sites and the rule", /^Facebook and LinkedIn couldn't be read this time: was your computer asleep or Chrome closed\?/.test(n) && /Skool works anytime/.test(n), n); }
// 20 Dec (Christopher): DM cards only when the other person wrote last, checked in code against the inbox text.
{ const S = await import(SRC + "/sweep.js");
  const li = "Open the options list in your conversation with Me and Marcus Hansen\nCaraline Pellatt\nDec 16\nDec 16\n\nSunograph • Atlas of Suno songs\n\n. Press return to go to conversation details\nOpen the options list in your conversation\nSamantha Elizabeth\nDec 15\nDec 15\n\nSamantha: Hey Christopher! Our prices are customized.\n\n. Press return to go to conversation details\nMarco Rossi\nDec 14\n\nYou: Thanks Marco\n";
  const fb = "Chats\nTosca, Charlie\nCharlie: What ever works\n \n·\n22h\nDonna Kacmar\nYou: That's great!\n \n·\nFollow up?\nJutt Need\nUnread message:\n \n·\n2d\nSyed Sami\nUnread message:\nReacted \n to your message\n \n·\n3d\nMary Judge\n \n·\n4d\n \n·\nReply?\nActive now\nRaffa Coach\nI always suffer a bit in winter.\n \n·\n4d\nNavjot Dhaliwal\nYou: Ciao Navjot";
  const who = (ch, t, p) => S.lastSender(ch, t, p, "Christopher Grant Ward");
  ok("LinkedIn: a link the user shared (no name in front) is the user's, not a message waiting on them", who("linkedin", li, "Caraline Pellatt") === "me");
  ok("LinkedIn: 'Samantha: …' is theirs; 'You: …' is the user's", who("linkedin", li, "Samantha Elizabeth") === "them" && who("linkedin", li, "Marco Rossi") === "me");
  ok("Messenger: 'You: …' is the user's; plain text and 'Charlie: …' are theirs", who("facebook", fb, "Donna Kacmar") === "me" && who("facebook", fb, "Navjot Dhaliwal") === "me" && who("facebook", fb, "Raffa Coach") === "them" && who("facebook", fb, "Tosca, Charlie") === "them");
  ok("Messenger: a reaction to the user's message isn't a message waiting on them", who("facebook", fb, "Syed Sami") === "me");
  ok("Messenger: an empty row doesn't borrow the next person's preview (can't tell → AI's call)", who("facebook", fb, "Mary Judge") === "");
  ok("Messenger: 'Unread message:' with no words is theirs (shown as something the inbox doesn't preview)", who("facebook", fb, "Jutt Need") === "them");
  const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/sweep.js", "utf8");
  ok("dmInbox drops conversations the user wrote last ('you wrote last') before making cards", /lastSender\(meta\.ch, text, x\.person, myName\)/.test(src) && /"you wrote last"/.test(src) && /inbox doesn't preview/.test(src)); }
// 20 Dec (Christopher): when the computer is off, email once that day: computer awake, Chrome open, signed in.
{ const S = await import(SRC + "/sweep.js");
  const e = S.offlineEmail("run", true);
  ok("offline email: the three checks, numbered, and that the run picks up when Chrome is back", e.subject === "Chime In couldn't run today" && /1\. Your computer is on and not asleep\.\n2\. Google Chrome is open\.\n3\. You're signed in to all your social media sites/.test(e.text) && /picks up where it left off/.test(e.text) && /Skool runs in the cloud/.test(e.text), e.text);
  ok("offline email for approved replies says they're waiting", /wasn't able to send the replies you approved/.test(S.offlineEmail("post", false).text) && !/Skool runs in the cloud/.test(S.offlineEmail("post", true).text));
  const t0 = new Date(Date.now() - 45 * 60e3).toISOString(), old = new Date(Date.now() - 60 * 60e3).toISOString();
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('off1','ko','off@example.com','member',1,?)").bind(t0).run();
  await DB.prepare("INSERT INTO sweep_runs (id,member_id,started,status,stats,kind) VALUES ('roff','off1',?,'running','{}','daily')").bind(t0).run();
  await DB.prepare("INSERT INTO ext_jobs (id,member_id,batch,job,status,created) VALUES ('joff','off1','sweep:roff','{\"kind\":\"page\",\"url\":\"https://www.facebook.com/\"}','pending',?)").bind(t0).run();
  await DB.prepare("INSERT INTO devices (id,member_id,token_hash,last_seen) VALUES ('doff','off1','hoff',?)").bind(old).run();
  const sentMail = []; const f0 = globalThis.fetch; globalThis.fetch = async (u, i) => { if (String(u).includes("resend")) { sentMail.push(JSON.parse(i.body)); return new Response("{}"); } return f0(u, i); };
  const env2 = { ...env, RESEND_API_KEY: "x" };
  const a = await S.offlineAlerts(env2);
  const b = await S.offlineAlerts(env2);
  { const om = sentMail.find((x) => x.to[0] === "off@example.com"); ok("22 Dec: 'couldn't run today' email has a red 'Open Chime In' button to Today's List (where Initiate now is)", om && /background:#DC2626[^>]*>Open Chime In</.test(om.html) && /\/account#list/.test(om.html), om && om.html.slice(-400)); }
  ok("offline alert: run work waiting 30+ min, no browser for 20+ min → one email, not two the same day", a.includes("off1") && !b.includes("off1") && sentMail.filter((x) => x.to[0] === "off@example.com").length === 1);
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('off2','ko2','on@example.com','member',1,?)").bind(t0).run();
  await DB.prepare("INSERT INTO ext_jobs (id,member_id,batch,job,status,created) VALUES ('joff2','off2','post:x','{\"kind\":\"comment\"}','pending',?)").bind(t0).run();
  await DB.prepare("INSERT INTO devices (id,member_id,token_hash,last_seen) VALUES ('doff2','off2','hoff2',?)").bind(new Date().toISOString()).run();
  ok("offline alert: no email while a browser is checking in (it's busy, not off)", !(await S.offlineAlerts(env2)).includes("off2"));
  globalThis.fetch = f0; }
// 20 Dec (Christopher): a site that asks us to slow down → pause, then half (then a quarter), email the new numbers.
{ const T = await import(SRC + "/throttle.js");
  ok("throttle: 429, Facebook's block page, Instagram's 'try again later', a data-reader rate-limit error are warnings", !!T.throttleSign("facebook", { status: 429 }) && !!T.throttleSign("facebook", { body: JSON.stringify({ text: "You're Temporarily Blocked\nIt looks like you were misusing this feature by going too fast." }) }) && !!T.throttleSign("instagram", { body: JSON.stringify({ text: "Try Again Later\nWe limit how often you can do certain things on Instagram to protect our community." }) }) && !!T.throttleSign("facebook", { body: JSON.stringify({ text: "x".repeat(3000), fbdata: { ok: false, error: "Rate limit exceeded" } }) }));
  ok("throttle: a long feed where someone writes 'try again later' is not a warning", !T.throttleSign("instagram", { body: JSON.stringify({ text: "Great post! I'll try again later with the new settings. " + "x".repeat(3000) }) }) && !T.throttleSign("facebook", { status: 200, body: JSON.stringify({ text: "a normal group feed" }) }));
  const st = {}; const t0 = Date.parse("2026-12-20T08:00:00Z");
  const e1 = T.bump(st, "facebook", "Facebook answered 429", t0);
  ok("throttle: first warning → level 1, paused 12 hours; a second warning during the pause doesn't email again", e1.level === 1 && e1.until === "2026-12-20T20:00:00.000Z" && T.bump(st, "facebook", "again", t0 + 3600e3) === null);
  ok("throttle: posting for you is 0 while paused, then 5 a day on Facebook (was 10), 2 on Instagram (was 5)", T.postsPerDay(st, "facebook", t0 + 3600e3) === 0 && T.postsPerDay(st, "facebook", t0 + 13 * 3600e3) === 5 && T.scaled(5, 0.5) === 2);
  const e2 = T.bump(st, "facebook", "again", t0 + 13 * 3600e3);
  ok("throttle: a warning after the pause → level 2 (a quarter), paused 24 hours", e2.level === 2 && T.postsPerDay(st, "facebook", t0 + 38 * 3600e3) === 2);
  ok("throttle: 7 quiet days → back up one level", T.levelOf(st, "facebook", t0 + 13 * 3600e3 + 8 * 864e5).level === 1);
  const jobs = [{ kind: "page", url: "https://www.facebook.com/me", meta: { ch: "facebook", home: true } }].concat(Array.from({ length: 8 }, (_, i) => ({ kind: "page", url: "https://www.facebook.com/groups/" + i, scrolls: 4, fbdata: { pause: [2500, 4500], max: 40 }, meta: { ch: "facebook", home: false } })), [{ kind: "fetch", url: "https://www.skool.com/x", meta: { ch: "skool" } }]);
  const one = { throttle: { facebook: { level: 1, at: new Date(t0).toISOString(), until: new Date(t0 + 12 * 3600e3).toISOString() } } };
  const held = T.slowJobs(jobs, one, t0 + 3600e3);
  ok("throttle: while paused, that site reads nothing; other sites carry on", held.jobs.length === 1 && held.jobs[0].meta.ch === "skool" && !!held.held.facebook);
  const slow = T.slowJobs(jobs, one, t0 + 13 * 3600e3);
  const fbj = slow.jobs.filter((j) => j.meta.ch === "facebook");
  ok("throttle: after the pause, own page always + half the groups (4 of 8), half the scrolling, twice the pause", fbj.length === 5 && fbj[0].meta.home && slow.cut.facebook.to === 4 && fbj[1].scrolls === 2 && fbj[1].fbdata.pause[0] === 5000 && fbj[1].fbdata.max === 20);
  const mail = T.slowEmail("facebook", e1, { reads: 8, tz: "Europe/Rome" });
  ok("throttle email: says the site asked to slow down, the pause, and the new numbers beside the old", /^Chime In slowed down on Facebook$/.test(mail.subject) && /Facebook asked us to slow down/.test(mail.text) && /Facebook places read each run: 4 \(was 8\)/.test(mail.text) && /replies posted for you each day: 5 \(was 10\)/.test(mail.text) && /about 7 seconds \(was about 3.5 seconds\)/.test(mail.text) && /steps back up by itself/.test(mail.text), mail.text);
  const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/work.js", "utf8");
  ok("throttle: every result is checked; a paused site's jobs wait", /noteThrottle\(env, m, row, r, chOf\)/.test(src) && /held\.has\(c\)/.test(src)); }
{ const { saveResult } = await import(SRC + "/work.js");
  const t = new Date().toISOString();
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('thr1','kt','thr@example.com','member',1,?)").bind(t).run();
  await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('thr1',?,?)").bind(JSON.stringify({ timezone: "Europe/Rome" }), t).run();
  await DB.prepare("INSERT INTO sweep_runs (id,member_id,started,status,stats,kind) VALUES ('rthr','thr1',?,'running',?,'daily')").bind(t, JSON.stringify({ ch: { facebook: { read: 0, failed: 0, found: 0, kept: 0, dropped: {} } } })).run();
  for (const i of [1, 2, 3]) await DB.prepare("INSERT INTO ext_jobs (id,member_id,batch,job,status,created) VALUES (?,?,?,?,?,?)").bind("jt" + i, "thr1", "sweep:rthr", JSON.stringify({ kind: "page", url: "https://www.facebook.com/groups/" + i, meta: { ch: "facebook", home: false, step: "text" } }), i === 1 ? "sent" : "pending", t).run();
  const mails = []; const f0 = globalThis.fetch; globalThis.fetch = async (u, i) => { if (String(u).includes("resend")) { mails.push(JSON.parse(i.body)); return new Response("{}"); } return f0(u, i); };
  const env3 = { ...env, RESEND_API_KEY: "x" };
  await saveResult(env3, { id: "thr1" }, { id: "jt1", ok: false, status: 429, error: "Facebook answered 429" });
  const st = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id='thr1'").first()).json);
  const left = (await DB.prepare("SELECT COUNT(*) AS n FROM ext_jobs WHERE batch='sweep:rthr' AND status IN ('pending','sent')").first()).n;
  ok("throttle end to end: a 429 slows Facebook to level 1, stops this run's other Facebook reads, emails the new numbers (3 → 1 places)", st.throttle && st.throttle.facebook.level === 1 && left === 0 && mails.filter((x) => /slowed down/.test(x.subject)).length === 1 && /Facebook places read each run: 1 \(was 3\)/.test(mails.find((x) => /slowed down/.test(x.subject)).text) && !/asleep/.test((mails.find((x) => !/slowed down/.test(x.subject)) || { text: "" }).text), JSON.stringify({ st: st.throttle, left, n: mails.length }));
  globalThis.fetch = f0; }

// 0.8.5: YouTube Studio data reader (ytdata).
{ const S = await import(SRC + "/sweep.js");
  ok("linkKey: a YouTube comment link keeps v and lc (one card per comment); other links lose the query", S.linkKey("https://youtube.com/watch?v=abc&lc=Ugx1&pp=zz") === "https://www.youtube.com/watch?v=abc&lc=Ugx1" && S.linkKey("https://www.facebook.com/groups/1/posts/2/?comment_id=3") === "https://www.facebook.com/groups/1/posts/2/");
  const yd = { ok: true, comments: [
    { id: "Ug1", author: "@ann", text: "How do I start with Claude?", published: "3 days ago", video_id: "v1", video_title: "Claude for beginners", kind: "video", url: "https://www.youtube.com/watch?v=v1&lc=Ug1" },
    { id: "Ug2", author: "@bo", text: "Great short", published: "2 weeks ago", video_id: "v2", video_title: "Is AI replacing Canva?", kind: "short", url: "" },
    { id: "Ug3", author: "@cy", text: "Old one", published: "1 month ago", video_id: "v3", video_title: "Old", kind: "video", url: "https://www.youtube.com/watch?v=v3&lc=Ug3" },
    { id: "Ug4", author: "@me", text: "my own", published: "1 day ago", owner: true, url: "https://www.youtube.com/watch?v=v1&lc=Ug4" },
    { id: "Ug5", author: "@dee", text: "no time", published: "", url: "https://www.youtube.com/watch?v=v1&lc=Ug5" } ] };
  const yp = S.ytPosts(yd);
  ok("ytPosts: comments up to 14 days kept (\"2 weeks ago\" = 14), older or undated dropped, their own skipped; Studio's link used, else built from video + comment id; the video's title travels with the comment", yp.posts.length === 2 && yp.old === 2 && yp.posts[0].link === "https://www.youtube.com/watch?v=v1&lc=Ug1" && yp.posts[1].link === "https://www.youtube.com/watch?v=v2&lc=Ug2" && /their Short: "Is AI replacing Canva\?"/.test(yp.posts[1].text) && yp.posts[0].age === "3 days", JSON.stringify(yp).slice(0, 300));
  const DBy = DB; const envY = env;
  await DBy.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('my','ky','y@example.com','member',1,?)").bind(new Date().toISOString()).run();
  await DBy.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES ('my',?,?)").bind(JSON.stringify({ timezone: "Europe/Rome" }), new Date().toISOString()).run();
  await DBy.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES ('my','SOT','## §2 Themes\\n- Claude',?)").bind(new Date().toISOString()).run();
  await DBy.prepare("INSERT INTO sweep_runs (id, member_id, started, status, total, stats, kind) VALUES ('ryt','my',?,'running',2,?,'test')").bind(new Date().toISOString(), JSON.stringify({ ch: { youtube: { read: 0, failed: 0, found: 0, kept: 0, dropped: {} } } })).run();
  const m = { id: "my", email: "y@example.com", access: "member" };
  const jobRow = { batch: "sweep:ryt", job: JSON.stringify({ kind: "page", url: S.YT_STUDIO_COMMENTS, meta: { ch: "youtube", home: true, name: "Dreamtech", id: "@d", step: "yt_studio" } }) };
  await S.sweepResult(envY, m, jobRow, { ok: true, status: 200, body: JSON.stringify({ hidden: true, ytdata: yd }) });
  const drafts = s0((await DBy.prepare("SELECT content FROM member_notes WHERE member_id='my' AND file='Drafts'").first() || {}).content);
  const card = drafts.split("\n").filter((l) => /^ITEM /.test(l)).map((l) => JSON.parse(l.slice(5))).find((x) => x.platform === "youtube");
  ok("Studio result end to end: a fresh comment becomes a YouTube card that opens the video at that comment", !!card && /^https:\/\/www\.youtube\.com\/watch\?v=v1&lc=Ug1$/.test(card.link), drafts.slice(-400));
  await S.sweepResult(envY, m, jobRow, { ok: true, status: 200, body: JSON.stringify({ hidden: true, ytdata: { ok: false, error: "Studio answered 500" } }) });
  const st2 = JSON.parse((await DBy.prepare("SELECT stats FROM sweep_runs WHERE id='ryt'").first()).stats);
  ok("Studio read failed: the run notes say YouTube Studio couldn't be read and the next run tries again (no window)", Object.keys(st2.ch.youtube.dropped).some((k) => /YouTube Studio couldn't be read \(Studio answered 500\); the next run tries again/.test(k)), JSON.stringify(st2.ch.youtube));
  const T = await import(SRC + "/throttle.js");
  ok("Studio 'too many requests' counts as a YouTube warning", /YouTube/.test(T.throttleSign("youtube", { status: 200, body: JSON.stringify({ ytdata: { ok: false, error: "too many requests (429)" } }) })) && /YouTube/.test(T.throttleSign("youtube", { status: 429 }))); }
{ const fs = await import("node:fs"); const w = fs.readFileSync(process.cwd() + "/extension/work.js", "utf8"); const sw = fs.readFileSync(process.cwd() + "/src/work.js", "utf8");
  ok("0.8.5 extension: Studio read in a background tab only, from Studio's own /youtubei/v1/ data, sign-in built in the page, no window", /async function readYtStudio\(o\)/.test(w) && /harvestInTab\(job\.url, readYtStudio, maxMs, false, "MAIN"/.test(w) && /\^\\\/youtubei\\\/v1\\\//.test(w) && /SAPISIDHASH/.test(w) && /ytcfg\\\.set/.test(w) && JSON.parse(fs.readFileSync(process.cwd() + "/extension/manifest.json", "utf8")).version === "0.8.5");
  ok("server passes ytdata to the extension (Studio addresses only) and logs it in the run trace", /ytdata: j\.ytdata && typeof j\.ytdata === "object" && \/\^\\\/youtubei\\\/v1\\\/\/\.test/.test(sw) && /ytdata: pg\.ytdata \? \{ ok: !!pg\.ytdata\.ok/.test(sw)); }
// 0.8.5: Facebook notifications, one read per run before the groups.
{ const S = await import(SRC + "/sweep.js");
  const plan = { channels: ["facebook"], fb_notif: true, fb_data: true, home: [], check_today: [{ platform: "facebook", id: "111", name: "G1", url: "https://www.facebook.com/groups/111/" }], feeds: [] };
  const j = S.sweepJobs(plan, {});
  ok("notifications read once a run, before the groups, in a background tab (0.8.3+)", j[0].url === "https://www.facebook.com/notifications" && j[0].meta.step === "fb_notif" && j[0].min_version === "0.8.3" && j[1].meta.name === "G1" && j.filter((x) => x.meta.step === "fb_notif").length === 1);
  ok("no notifications read when the plan says not to (older extension, or switched off)", !S.sweepJobs({ ...plan, fb_notif: false }, {}).some((x) => x.meta.step === "fb_notif") && !S.sweepJobs({ ...plan, channels: ["skool"] }, {}).some((x) => x.meta.step === "fb_notif"));
  const L = [["https://www.facebook.com/groups/123/?post_id=456&comment_id=789&reply_comment_id=1011&notif_id=1&ref=notif", "Scotty Mitchell mentioned you in a comment in Italian Driving Test in English. 33m"], ["https://www.facebook.com/groups/123/?multi_permalinks=9&notif_id=1", "Unread Miles Carnahan likes your post in X: 1h"], ["https://www.facebook.com/groups/5/posts/6/?comment_id=7&notif_id=1", "Ann Lee replied to your comment in Coaches. 2d"], ["https://www.facebook.com/groups/5/?post_id=8&comment_id=9", "Bo Ray commented on a post in Seinfeldisms. 2h"], ["https://www.facebook.com/groups/5/?post_id=10&comment_id=11", "Cy Day mentioned you in a comment in Old Group. 3w"], ["https://www.facebook.com/events/birthdays/?notif_id=1", "Karla and 4 others have birthdays today. 1h"], ["https://www.facebook.com/groups/5/posts/6/?comment_id=7&notif_id=2", "Ann Lee replied to your comment in Coaches. 2d"]];
  const P = S.notifPicks(L);
  ok("notifPicks: replies and mentions on their own posts/comments kept; likes, birthdays, 'commented on a post in' and over-14-day ones dropped; duplicates once", P.picks.length === 2 && P.old === 1 && P.picks[0].person === "Scotty Mitchell" && P.picks[0].group === "Italian Driving Test in English" && P.picks[1].group === "Coaches", JSON.stringify(P));
  ok("notifLink: group notification → the post opened at that comment (tracking dropped)", P.picks[0].url === "https://www.facebook.com/groups/123/posts/456/?comment_id=789&reply_comment_id=1011" && S.notifLink("https://www.facebook.com/friends/requests/?profile_id=1") === "" && S.notifLink("https://evil.com/groups/1/posts/2/") === "");
  ok("notifPicks: at most 5 a run", S.notifPicks(Array.from({ length: 9 }, (_, i) => ["https://www.facebook.com/groups/5/posts/" + (100 + i) + "/?comment_id=" + i, "Ann Lee replied to your comment in Coaches. 1h"])).picks.length === 5);
  await DB.prepare("INSERT INTO sweep_runs (id, member_id, started, status, total, stats, kind) VALUES ('rfn','my',?,'running',1,?,'test')").bind(new Date().toISOString(), JSON.stringify({ ch: { facebook: { read: 0, failed: 0, found: 0, kept: 0, dropped: {} } } })).run();
  await S.sweepResult(env, { id: "my", email: "y@example.com", access: "member" }, { batch: "sweep:rfn", job: JSON.stringify({ kind: "page", url: S.FB_NOTIF_URL, meta: { ch: "facebook", home: true, name: "Facebook notifications", step: "fb_notif" } }) }, { ok: true, status: 200, body: JSON.stringify({ text: "Notifications ".repeat(30), links: L }) });
  const q = (await DB.prepare("SELECT job FROM ext_jobs WHERE batch='sweep:rfn'").all()).results.map((r) => JSON.parse(r.job));
  ok("notifications result: each kept one becomes one background-tab read of that post at the comment (never a window), even in a group not on their list", q.length === 2 && q.every((x) => x.no_window && x.try_hidden && x.meta.step === "text" && x.meta.notif) && q[0].url === "https://www.facebook.com/groups/123/posts/456/?comment_id=789&reply_comment_id=1011" && /Scotty Mitchell/.test(q[0].meta.what), JSON.stringify(q).slice(0, 300)); }
// 0.8.5 Your groups and the automatic picks.
{ const gf = await import(SRC + "/groupfit.js");
  await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES ('mg1','k_mg1_085','g085@example.com','member',1,?)").bind(new Date().toISOString()).run();
  const rows = Array.from({ length: 20 }, (_, i) => `('mg1','facebook','fb${i}','FB ${i}','',${1000 - i},${9 - (i % 4)})`).join(",");
  await DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,fit) VALUES " + rows).run();
  let st = { confirmed: { facebook: ["fb19", "fb18", "gone1"] }, confirmed_names: { facebook: { gone1: "Old Gone Group" } }, keep_watch: { facebook: ["gone1"] }, watch: { facebook: ["gone1"] } };
  st = await gf.autoPick(env, { id: "mg1" }, st);
  ok("autoPick: confirmed groups always watched, even low-fit ones; picks fill only the room left (15 a site)", st.watch.facebook.includes("fb19") && st.watch.facebook.includes("fb18") && st.watch.facebook.length <= 15 && st.auto_watch.facebook.length === 13, JSON.stringify(st.watch.facebook));
  ok("autoPick: a confirmed group gone from their list is unconfirmed and kept for the run email", !st.confirmed.facebook.includes("gone1") && st.confirmed_lost.length === 1 && st.confirmed_lost[0].name === "Old Gone Group" && !st.watch.facebook.includes("gone1")); }
// 21 Dec: LinkedIn's feed isn't read (empty in a background tab every run); notifications and messages still are.
{ const S = await import(SRC + "/sweep.js");
  const j = S.sweepJobs({ channels: ["linkedin"], home: [{ platform: "linkedin", id: "in/cgward" }], check_today: [], feeds: ["linkedin"] }, {});
  ok("LinkedIn: notifications and messages read, the feed not", j.some((x) => /linkedin\.com\/notifications/.test(x.url)) && j.some((x) => /linkedin\.com\/messaging/.test(x.url)) && !j.some((x) => /linkedin\.com\/feed\/$/.test(x.url)), JSON.stringify(j.map((x) => x.url))); }

// 23 Dec: the AI detector ignores [CHECK: …] blanks (they made Fix AI risk unable to get out of red).
{ const fs = await import("node:fs"); const c = fs.readFileSync(process.cwd() + "/src/compare.js", "utf8"); const a = fs.readFileSync(process.cwd() + "/src/account.js", "utf8");
  ok("detector told to ignore [CHECK: …] blanks; cards with one say to fill it in", /starts with CHECK \(like \[CHECK: how many hours\?\]\) is a blank the person fills in before posting: ignore it completely/.test(c) && /class="chkhint">Fill in the <b>\[CHECK/.test(a)); }

// 23 Dec: a send job holding a [CHECK …] blank is never queued (last guard in src/work.js), any case or spacing.
{ const fs = await import("node:fs"); const w = fs.readFileSync(process.cwd() + "/src/work.js", "utf8");
  const re = /\[\s*check\b/i;
  ok("send jobs with a [CHECK …] blank are dropped before queueing; matches [CHECK:, [check -, [ Check ]", /last guard\. Nothing that still holds a \[CHECK/.test(w) && re.test("x [CHECK: y]") && re.test("[check - y]") && re.test("[ Check ]") && !re.test("checklist [x]")); }
