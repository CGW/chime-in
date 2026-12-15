// Server checks for the Chime In beta: the daily plan, the completeness check, newly joined groups,
// the extension's group reports and the rules check, run against the real Worker code on a local SQLite
// stand-in for D1. Nothing here touches Cloudflare or the live database.
//
// Run from the repo root (Node 22.5 or newer):
//   node --no-warnings --import ./test/register.mjs test/test.mjs
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";
import assert from "node:assert/strict";
import { checkVerdict } from "../src/beta.js";
import { runCompare, comparePage, COMPARE_MIGRATIONS } from "../src/compare.js";
import { parseDrafts } from "../src/account.js";
import { WORK_MIGRATIONS, queueJobs, handleWork, workCount, callWorkAdmin } from "../src/work.js";
const SRC = process.env.SRC || fileURLToPath(new URL("../src", import.meta.url));
const { D1 } = await import("./d1.mjs");
const worker = (await import(SRC + "/index.js")).default;
const { callBeta } = await import(SRC + "/beta.js");
const DB = new D1();
const env = { DB, BETA: "1", OWNER_EMAILS: "c@example.com", BETA_EMAILS: "" };
const origin = "https://chime-in-beta.test";
const ok = (name, cond, extra = "") => { console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : "")); if (!cond) process.exitCode = 1; };
const sha = async (x) => Array.from(new Uint8Array(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");

// 1. Schema: the real Worker applies every migration on first request.
const r0 = await worker.fetch(new Request(origin + "/privacy"), env);
ok("worker answers /privacy", r0.status === 200, "status " + r0.status);
const tables = (await DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map((r) => r.name);
ok("sweep_plans table created by migrations", tables.includes("sweep_plans"));
const priv = await r0.text();
ok("privacy page has the session-values wording", /never sends your login cookies/.test(priv) && /How often it runs/.test(priv));

// 2. A member with Christopher's real settings shape.
const m = { id: "mem1", key: "k1", email: "c@example.com", access: "owner", active: 1 };
await DB.prepare("INSERT INTO members (id,key,email,access,active,created) VALUES (?,?,?,?,1,?)").bind(m.id, m.key, m.email, m.access, new Date().toISOString()).run();
const skool = "skoolers ai-seo-with-julian-goldie-1553 chase-ai-community cliefnotes launchfree mastermind-success-club digital-products-academy-3815 ai-driven-business-summit make-money skool-scale-camp cc-strategic-ai trainer leads-4-services-3548 magneticmemberships empowered-ai-collective leads skool-boss-academy-6504 kings lounge classifieds skoolsummitstage admins email-marketing-skool virtual-event-growth-co-5088 communityaccelerator learn-ai-6341 communityhub the-skoolyard-8137 skool-100 build-a-skool-university-3460 the-empire-room-4163 skooligans the-visionary-vibe-8324 adaptlab thepromolounge summit-backstage-mastermind clubclaude bizdom-bots-academy-8093 the-vibe-marketing-lab the-burnout-proof-community-3555 skoollaunchlab community-profits-5030 summiters mete grow-my-skool-6938 skool-homeroom-6736 skool-nexus-7848 marketing-momentum-collective-7380 skool-made-simple-6151 engage the-aligned-business-academy-3659 compasscoaching".split(" ");
const settings = {
  channels: ["skool", "facebook", "instagram", "linkedin"], plan: "max5x", groups_per_run: 10, threads_per_group: 2, max_items: 30, setup: "complete", skool_per_run: 60,
  home: { instagram: ["@dreamtechbff"], linkedin: ["in/cgward"], skool: ["tech-mastery-for-entrepreneurs", "skoolgrades-5195"] },
  watch: { facebook: ["claudeaicommunity", "1499731707484113", "extraordinarycoaches", "beaconfidententrepreneur", "coursecreatorincubator", "2122446471370185", "1178048806362845", "burnouttoallout", "140933585952905"],
    instagram: ["@claudeai", "@skool", "#claudeai", "#aiforbusiness", "#womeninbusiness", "#skoolcommunity", "#onlinecoach"],
    linkedin: ["company/anthropicresearch", "#claude", "#aiforbusiness", "#womenentrepreneurs", "#solopreneur"], skool },
  dms: { facebook: true, instagram: true, linkedin: true, skool: true }, drafting: "mixed", discovery: "weekly", timezone: "Europe/Rome", push: true,
};
ok("52 Skool groups in the test watch list", skool.length === 52);
await DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?)").bind(m.id, JSON.stringify(settings), "x").run();
// Imported groups: every watched Skool group plus 30 more joined ones, and 364 Facebook groups.
const ins = (ch, id, name, url) => DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,imported_at) VALUES (?,?,?,?,?,?,?)").bind(m.id, ch, id, name, url, 100, "x").run();
for (const id of skool.concat(settings.home.skool)) await ins("skool", id, "Name of " + id, "https://www.skool.com/" + id);
for (let i = 0; i < 30; i++) await ins("skool", "other-" + i, "Other " + i, "https://www.skool.com/other-" + i);
const fbAll = settings.watch.facebook.concat(Array.from({ length: 355 }, (_, i) => "fbgroup" + i));
for (const id of fbAll) await ins("facebook", id, "FB " + id, "https://www.facebook.com/groups/" + id + "/");
// A connected browser: all four ready, Instagram signed in as the personal account.
const tok = "cx_" + "a".repeat(40);
await DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES (?,?,?,?,?,?,?)").bind("dev1", m.id, await sha(tok), "chrome", "0.4.0", "x", "x").run();
for (const [c, acct, hid] of [["skool", "Christopher Ward", ""], ["facebook", "Christopher", ""], ["instagram", "christophergrantward · 100 followers", "@christophergrantward"], ["linkedin", "Christopher Grant Ward", "in/cgward"]])
  await DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state,checked_at,account,home_id) VALUES (?,?,1,'ready',?,?,?)").bind("dev1", c, "x", acct, hid).run();
// Rules on file, as the shared book has them (classifieds any day; hub and backstage written as "daily").
const rule = (key, platform, url, fields) => DB.prepare("INSERT INTO community_rules (key,platform,url,name,fields,source_quote,first_seen,last_verified,updated) VALUES (?,?,?,?,?,?,?,?,?)").bind(key, platform, url, "n", JSON.stringify(fields), "quote", "x", "x", "x").run();
await rule("skool:classifieds", "skool", "https://www.skool.com/classifieds", { level: "can promote", promo_allowed: "yes", promo_format: "own post", links_allowed: "only in promo", mention_own_community: "yes" }); // no promo_days on file, as production had it
await rule("skool:lounge", "skool", "https://www.skool.com/lounge", { level: "help only", promo_allowed: "no" });
await rule("skool:skooligans", "skool", "https://www.skool.com/skooligans", { level: "can promote", promo_allowed: "only in promo thread", links_allowed: "only in promo" });
await rule("skool:engage", "skool", "https://www.skool.com/engage", { level: "can promote", promo_allowed: "only on promo days" });
await rule("skool:communityhub", "skool", "https://www.skool.com/communityhub", { level: "can promote", promo_allowed: "yes", promo_days: "daily", links_allowed: "only in promo", mention_own_community: "yes" });
await rule("skool:thepromolounge", "skool", "https://www.skool.com/thepromolounge", { level: "can promote", promo_allowed: "only on promo days", promo_days: "Tue, Sat", links_allowed: "only in promo" });
await rule("skool:skoolers", "skool", "https://www.skool.com/skoolers", { level: "write-it-yourself", promo_allowed: "no", links_allowed: "no", ai_policy: "bans AI-written posts", other_rules: "" });

// 3. The plan.
DB.count = 0;
const plan = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
const q = DB.count;
ok("plan is ready", plan.ready === true);
ok("plan uses few database queries", q <= 12, q + " queries (was about 80 with one per group)");
const sk = plan.check_today.filter((g) => g.platform === "skool"), ot = plan.check_today.filter((g) => g.platform !== "skool");
ok("all 52 Skool groups are in today's plan", sk.length === 52, sk.length + " Skool");
ok("every Facebook group, every Instagram account (up to 60) and LinkedIn by rotation", ot.filter((g) => g.platform === "facebook").length === 9 && ot.filter((g) => g.platform === "instagram").length === 7 && ot.filter((g) => g.platform === "linkedin").length === 5, ot.map((g) => g.platform[0]).join(""));
ok("other platforms are mixed", new Set(ot.map((g) => g.platform)).size === 3);
const by = Object.fromEntries(plan.check_today.map((g) => [g.id, g]));
ok("classifieds (promo allowed, no days on file) is a promo today", by.classifieds.promo_today === true);
ok("a no-promo group is not", by.lounge.promo_today === false);
ok("promo-thread group with no day limit is", by.skooligans.promo_today === true);
ok("'only on promo days' with no days on file is not", by.engage.promo_today === false);
ok("communityhub ('daily') is a promo today", by.communityhub.promo_today === true);
const dayNow = new Date().toLocaleDateString("en-US", { timeZone: "Europe/Rome", weekday: "short" }).toLowerCase();
ok("promo lounge only on Tue/Sat", by.thepromolounge.promo_today === ["tue", "sat"].includes(dayNow), "today " + dayNow);
ok("skoolers is never a promo", by.skoolers.promo_today === false && by.skoolers.rules.level === "write-it-yourself");
ok("empty rule fields are dropped", !("other_rules" in by.skoolers.rules));
ok("groups without rules say unknown", by.cliefnotes.rules === "unknown");
ok("promo groups sort first", plan.check_today[0].promo_today === true);
ok("promo_today summary lists them", plan.promo_today.some((g) => g.id === "classifieds") && plan.promo_today.some((g) => g.id === "communityhub"));
ok("home has 2 Skool + Instagram + LinkedIn", plan.home.length === 4);
ok("DMs on all four", plan.dms.length === 4);
ok("feeds on Instagram and LinkedIn", JSON.stringify(plan.feeds) === '["instagram","linkedin"]', JSON.stringify(plan.feeds));
ok("wrong Instagram account is flagged", plan.wrong_account.length === 1 && plan.wrong_account[0].platform === "instagram" && plan.wrong_account[0].expected === "@dreamtechbff", JSON.stringify(plan.wrong_account));
ok("LinkedIn account is not flagged", !plan.wrong_account.some((w) => w.platform === "linkedin"));
ok("first run offers no new groups (baseline)", plan.new_groups.length === 0);
const size = JSON.stringify(plan).length;
ok("plan stays a reasonable size", size < 40000, size + " characters");

// 4. Done: nothing covered yet.
let d = await callBeta(env, origin, m, "chimein_today", { action: "done", checked: [] });
ok("done with nothing covered is not complete", d.complete === false && d.missing.length === 4 + 4 + 2 + 73, d.missing.length + " missing");

// 5. Done with messy spellings, a whole-channel skip, and two skips "because of time".
const others = ot.map((g) => g);
const fbTwo = others.filter((g) => g.platform === "facebook").slice(0, 2);
const checked = sk.map((g, i) => i % 3 === 0 ? { platform: "Skool", id: "https://www.skool.com/" + g.id + "?p=1" } : i % 3 === 1 ? { platform: "skool", id: g.name } : { platform: "skool", id: g.id.toUpperCase() })
  .concat(others.filter((g) => g.platform === "linkedin").map((g) => ({ platform: "LinkedIn", id: g.id.replace(/^company\//, "") })))
  .concat(others.filter((g) => g.platform === "facebook" && !fbTwo.includes(g)).map((g) => ({ platform: "FB", id: "https://www.facebook.com/groups/" + g.id + "/" })));
d = await callBeta(env, origin, m, "chimein_today", { action: "done", checked, dms: ["Skool DMs", "linkedin", "Facebook"], feeds: ["LinkedIn feed"], home: ["skool", "linkedin:in/cgward"],
  skipped: [{ platform: "instagram", id: "", reason: "signed in as @christophergrantward, Switch accounts did not list @dreamtechbff" }].concat(fbTwo.map((g) => ({ platform: "facebook", id: g.id, reason: "because of time" }))) });
ok("loosely spelled ids all match", d.covered.groups.startsWith(String(52 + others.filter((g) => g.platform !== "instagram").length - 2) + " of"), d.covered.groups);
ok("only the two time-skipped groups are missing", d.complete === false && d.missing.length === 2 && d.missing.every((x) => x.startsWith("group facebook")), JSON.stringify(d.missing));
ok("'because of time' is rejected as a reason", (d.not_accepted || []).length === 2);
ok("Instagram skip with a real reason covers its groups, DMs and home", !d.missing.some((x) => /instagram/.test(x)));

// 6. Third call with the same gap: it must end, and say what wasn't covered.
d = await callBeta(env, origin, m, "chimein_today", { action: "done", checked, dms: ["skool", "linkedin", "facebook"], feeds: ["linkedin"], home: ["skool", "linkedin"], skipped: [{ platform: "instagram", reason: "wrong account" }] });
ok("third call never loops: list is sent with a not-covered line", d.complete === true && d.not_covered.length === 2, JSON.stringify(d.not_covered));
const coveredBefore = d.covered.groups;
d = await callBeta(env, origin, m, "chimein_today", { action: "done", checked: [], dms: ["skool"] });
ok("a later done call listing only what's left keeps earlier coverage", d.covered.groups === coveredBefore, d.covered.groups + " vs " + coveredBefore);

// 7. Rotation recorded under the plan's own ids.
const sw = (await DB.prepare("SELECT platform, group_id FROM member_sweeps WHERE member_id=?").bind(m.id).all()).results;
ok("sweeps recorded under plan ids", sw.filter((r) => r.platform === "skool").length === 52 && sw.every((r) => !/^https?:|^Name of|[A-Z]/.test(r.group_id)), sw.length + " rows");
const plan2 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
const ot2 = plan2.check_today.filter((g) => g.platform !== "skool");
ok("next plan moves on to groups not yet read", ot2.filter((g) => g.last_checked_by_you === null).length >= 9, ot2.filter((g) => g.last_checked_by_you === null).length + " never-read of 10");
ok("Skool groups carry their last-read time", plan2.check_today.filter((g) => g.platform === "skool").every((g) => g.last_checked_by_you));

// 7b. S738: without an explicit skool_per_run the plan reads 25 Skool groups a run and rotates; order and limits.
ok("order: home, replies elsewhere, DMs and feeds before outside groups", plan.order[0].startsWith("A home") && plan.order.indexOf("C2 feeds") < plan.order.findIndex((x) => x.startsWith("C outside")));
ok("places are found for every empty channel in the same run", Array.isArray(plan.find_places) && plan.find_places_later.length === 0);
ok("old plan default (30 on Max 5x) moves up to 80", plan.max_items === 80, String(plan.max_items));
{
  const cur = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first()).json);
  const st25 = { ...cur }; delete st25.skool_per_run;
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(st25), m.id).run();
  await DB.prepare("DELETE FROM member_sweeps WHERE member_id=?").bind(m.id).run();
  const a = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
  const skA = a.check_today.filter((g) => g.platform === "skool");
  ok("25 Skool groups a run by default", skA.length === 25, skA.length + "");
  await callBeta(env, origin, m, "chimein_today", { action: "done", checked: skA.map((g) => ({ platform: "skool", id: g.id })) });
  const b = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
  const seenA = new Set(skA.filter((g) => !g.promo_today).map((g) => g.id));
  const again = b.check_today.filter((g) => g.platform === "skool" && !g.promo_today && seenA.has(g.id)).length;
  ok("next run rotates to Skool groups not read yet", again === 0, again + " re-read");
  const own = { ...st25, max_items: 45 };
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(own), m.id).run();
  const c = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
  ok("a list size they chose themselves is kept", c.max_items === 45, String(c.max_items));
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(cur), m.id).run();
}

// 7c. S738: the job queue. next hands out one job at a time until finished.
{
  await DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run();
  let r = await callBeta(env, origin, m, "chimein_today", { action: "next" });
  ok("next with no plan builds today's jobs and hands out job 1", r.job === 1 && r.of > 10 && r.kind === "prep" && /recheck/.test(r.do), JSON.stringify({ job: r.job, of: r.of, kind: r.kind }));
  const total = r.of; const kinds = new Set(); const texts = [];
  let again = await callBeta(env, origin, m, "chimein_today", { action: "next" });
  ok("next without a job number repeats the current job", again.job === 1);
  let bad = await callBeta(env, origin, m, "chimein_today", { action: "next", job: 1, result: "failed", reason: "the run got too long" });
  ok("'too long' is refused and the same job comes back", bad.job === 1 && /not a reason/.test(bad.not_accepted || ""), JSON.stringify(bad.not_accepted));
  let guard = 0, failedOne = false;
  while (!r.finished && guard++ < 200) {
    kinds.add(r.kind); texts.push(r.do);
    ok("job " + r.job + " (" + r.kind + ") has instructions and a counter", r.do.length > 200 && /more job\(s\) after this one/.test(r.then) && !/undefined/.test(r.do), r.title);
    if (r.kind === "feed" && r.platform === "instagram") {
      const thin = await callBeta(env, origin, m, "chimein_today", { action: "next", job: r.job, result: "done", items: 1, seen: 10 });
      ok("a feed read of 10 posts is refused (30 needed)", thin.job === r.job && /at least 30/.test(thin.not_accepted || ""), thin.not_accepted);
      const zero = await callBeta(env, origin, m, "chimein_today", { action: "next", job: r.job, result: "done", items: 0, seen: 35 });
      ok("nothing kept without closest misses is refused", zero.job === r.job && /closest/.test(zero.not_accepted || ""), zero.not_accepted);
      r = await callBeta(env, origin, m, "chimein_today", { action: "next", job: r.job, result: "done", items: 0, seen: 35, closest: "@anna (https://instagram.com/p/x): a launch post, nothing to add; @bob: 120 comments, too busy" });
      continue;
    }
    const fail = !failedOne && r.kind === "dms";
    if (fail) failedOne = true;
    r = await callBeta(env, origin, m, "chimein_today", fail ? { action: "next", job: r.job, result: "failed", reason: "Skool chat page didn't load after a reload", items: 0 } : { action: "next", job: r.job, result: "done", items: 1, seen: 40 });
  }
  ok("all jobs handed out, then finished", r.finished === true && guard === total, guard + " of " + total);
  ok("job order: prep, home, replies, DMs, feeds, groups, promos", ["prep", "home", "replies", "dms", "feed", "groups", "promo"].every((k) => kinds.has(k)));
  ok("finish gives the list instructions and names the failed job", /never shortened to a title/.test(r.instruction) && /NOT covered/.test(r.instruction) && r.not_covered.length === 1, (r.not_covered || []).join());
  ok("items are counted", r.items_saved === total - 2, String(r.items_saved));
  ok("channel report shows each channel with posts read and closest misses", /Instagram feed: 35 read, 0 kept\. Closest: @anna/.test(r.channel_report) && /DMs on \w+: not done/.test(r.channel_report) && /Channels today/.test(r.instruction), r.channel_report.slice(0, 300));
  const all = texts.join("\n");
  ok("job texts carry the method (engagement sweep, likes, duplication, A2, feeds, promos)", /engagement sweep/.test(all) && /Likes: N likes across M posts/.test(all) && /supportive interjection/.test(all) && /notifications/.test(all) && /Following feed/.test(all) && /SOT §3/.test(all));
  const st0 = await callBeta(env, origin, m, "chimein_start", {});
  ok("daily start is the short job loop, not the whole sweep", /ONE JOB AT A TIME/.test(st0.now) && !/### 3. Sweep, in this order/.test(st0.now), st0.now.length + " chars");
  const after = await callBeta(env, origin, m, "chimein_today", { action: "next" });
  ok("next after finishing keeps saying finished", after.finished === true);
  await DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run();
}

// 7d. Instagram import: once, then today's account jobs follow right after it.
{
  await DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run();
  { const c0 = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first()).json); delete c0.ig_imported; await DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(c0), m.id).run(); }
  let r = await callBeta(env, origin, m, "chimein_today", { action: "next" });
  let guard = 0;
  while (!r.finished && r.kind !== "import" && guard++ < 100) r = await callBeta(env, origin, m, "chimein_today", { action: "next", job: r.job, result: "done", items: 1, seen: 40 });
  ok("an Instagram import job is handed out when it hasn't been done", r.kind === "import" && /last 14 days/.test(r.do), JSON.stringify({k: r.kind, t: r.title, f: r.finished, na: r.not_accepted, g: guard}));
  const cur = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first()).json);
  cur.watch.instagram = cur.watch.instagram.concat(["@newone", "@newtwo"]);
  await DB.prepare("UPDATE member_settings SET json=? WHERE member_id=?").bind(JSON.stringify(cur), m.id).run();
  const nx = await callBeta(env, origin, m, "chimein_today", { action: "next", job: r.job, result: "done", items: 2, seen: 120 });
  ok("after the import, the new accounts are scanned next (last 48 hours)", nx.kind === "accounts" && /@newone/.test(nx.title) && /48 hours/.test(nx.do), nx.title);
  const after = JSON.parse((await DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first()).json);
  ok("the import is marked done so it isn't repeated", !!after.ig_imported);
  const noSeen = await callBeta(env, origin, m, "chimein_today", { action: "next", job: nx.job, result: "done", items: 0 });
  ok("an accounts job without seen is refused", noSeen.job === nx.job && /seen/.test(noSeen.not_accepted || ""));
  await DB.prepare("DELETE FROM sweep_plans WHERE member_id=?").bind(m.id).run();
}

// 7e. Draft comparison (owner test): three drafts per thread, each with both AI-risk signals and a cost.
{
  for (const q of COMPARE_MIGRATIONS) await DB.prepare(q).run();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    const isJudge = /strict moderator/.test(body.system[0].text);
    const text = isJudge ? "3|short and specific" : body.model.includes("sonnet") ? "Ina, that split between hobbyists and pros is the smart part." : "Ina, love this — it's a game-changer, great question!";
    return new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 40 } }), { status: 200 });
  };
  const env2 = { ...env, ANTHROPIC_API_KEY: "test" };
  const r = await runCompare(env2, m, { label: "t", threads: [{ platform: "skool", community: "TM", author: "Ina", original: "Different email paths for hobbyists and pros." }] });
  globalThis.fetch = realFetch;
  ok("compare drafts three ways, rewrites a flagged Haiku draft, and scores all three", r.threads === 1 && r.errors === 0 && calls === 7 && r.cost_usd.haiku > 0 && r.avg_ai_detector_score_1_to_10.sonnet === 3, JSON.stringify(r));
  const html = await comparePage(env2, r.url.split("/").pop());
  ok("compare page shows every draft with rules AI-risk and the detector score, blind until revealed", (html.match(/AI-risk \(rules\)/g) || []).length === 3 && (html.match(/AI detector: 3\/10/g) || []).length === 3 && /Show which is which/.test(html));
}

// 7f. Extension 0.6 job queue: queue, hand out, results, resend after 10 minutes.
{
  for (const q of WORK_MIGRATIONS) { try { await DB.prepare(q).run(); } catch (e) { /* ALTERs already applied */ } }
  await callWorkAdmin(env, m, { action: "queue", batch: "t1", jobs: [{ kind: "fetch", url: "https://www.skool.com/skoolers" }, { kind: "page", url: "https://www.facebook.com/groups/x/", scrolls: 3 }, { url: "http://bad" }] });
  ok("two valid jobs queued, the non-https one dropped", (await workCount(env, m.id)) === 2);
  const got = await handleWork(env, { method: "GET" }, m, {});
  ok("the extension gets both jobs, then none until they're answered", got.jobs.length === 2 && got.jobs[1].kind === "page" && (await handleWork(env, { method: "GET" }, m, {})).jobs.length === 0);
  await handleWork(env, { method: "POST" }, m, { results: [{ id: got.jobs[0].id, ok: true, status: 200, body: "<html>hi</html>" }, { id: got.jobs[1].id, ok: false, error: "Facebook is switched off" }] });
  const res = await callWorkAdmin(env, m, { action: "results", batch: "t1" });
  ok("results show done and failed with the reason", res.jobs.some((j) => j.status === "done" && j.bytes === 15) && res.jobs.some((j) => j.status === "failed" && /switched off/.test(j.error)));
  await callWorkAdmin(env, m, { action: "clear", batch: "t1" });
}

// 7g. Today's List reads the Drafts note: newest entry per number, only open items.
{
  const d = parseDrafts(`# Drafts\n1. waiting | Skool TM | reply Ana | https://www.skool.com/x | ORIGINAL: "hi there" | DRAFT: "Ana, nice." | AI-risk low\n2. posted | done\n3. waiting NEEDS YOU | Skool SG | reply Tracy | https://www.skool.com/y | ORIGINAL: "is it free?" | DRAFT: "Tracy, fair point." \n## Sweep\n1. approved | Skool TM | reply Ana | https://www.skool.com/x | ORIGINAL: "hi there" | DRAFT: "Ana, nice one."`);
  ok("Today's List: open items only, newest entry wins, draft and original read", d.length === 2 && d[0].status === "approved" && d[0].draft === "Ana, nice one." && d[0].original.startsWith('hi there') && d[1].n === 3, JSON.stringify(d.map((x) => [x.n, x.status, x.draft])));
}

// 8. Newly joined groups.
await ins("skool", "brand-new-group", "Brand New Group", "https://www.skool.com/brand-new-group");
let p3 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
ok("one newly joined group is offered", p3.new_groups.length === 1 && p3.new_groups[0].id === "brand-new-group");
await callBeta(env, origin, m, "chimein_today", { action: "done", checked: [] });
p3 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
ok("it is offered only once", p3.new_groups.length === 0);

// 9. The extension's group reports: a partial Facebook read must not wipe the list.
const post = (body) => worker.fetch(new Request(origin + "/ext/channels", { method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: JSON.stringify(body) }), env);
const fbCount = async () => (await DB.prepare("SELECT COUNT(*) AS n FROM member_groups WHERE member_id=? AND channel='facebook'").bind(m.id).first()).n;
const fbList = (n, extra = []) => fbAll.slice(0, n).map((id) => ({ id, name: "FB " + id, url: "https://www.facebook.com/groups/" + id + "/", members: 5 })).concat(extra);
{ const r0 = await post({ channels: {} }); const j0 = await r0.json(); ok("/ext/channels tells the extension the store's newest version (0.8.4+ updates itself)", j0.ok && j0.latest === (await import(process.cwd() + "/src/channelsui.js")).LATEST_EXT, JSON.stringify(j0).slice(0, 120)); }
let rr = await post({ channels: {}, groups: { facebook: fbList(30, [{ id: "newfb1", name: "New FB", url: "https://www.facebook.com/groups/newfb1/", members: 9 }]) } });
ok("extension report accepted", rr.status === 200, "status " + rr.status);
ok("partial read (31 of 364) keeps the full list and adds the new one", (await fbCount()) === 365, (await fbCount()) + " groups");
p3 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
ok("the one new Facebook group is offered", p3.new_groups.length === 1 && p3.new_groups[0].id === "newfb1");
rr = await post({ channels: {}, groups: { facebook: fbList(300) } });
ok("a near-full read (300) replaces the list", (await fbCount()) === 300, (await fbCount()) + " groups");
// A flood: 200 unknown groups at once is a first full read, not 200 new joins.
rr = await post({ channels: {}, groups: { facebook: fbList(300, Array.from({ length: 200 }, (_, i) => ({ id: "flood" + i, name: "Flood " + i, url: "https://www.facebook.com/groups/flood" + i + "/", members: 1 }))) } });
p3 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
ok("a jump of 200 groups is taken as the baseline, not offered", !p3.new_groups.some((g) => /^flood/.test(g.id)), p3.new_groups.length + " offered");
p3 = await callBeta(env, origin, m, "chimein_today", { action: "plan" });
ok("and stays quiet on the next plan", !p3.new_groups.some((g) => /^flood/.test(g.id)));

// 9b. EXT-BACKLOG #7 (extension 0.8.0): a failed group-list read reaches the server and shows on Channels.
{
  const { extStatus } = await import(process.cwd() + "/src/beta.js");
  const { stateLine } = await import(process.cwd() + "/src/account.js");
  rr = await post({ channels: { facebook: { enabled: true, state: "ready", account: "Chris" } }, groups_error: { facebook: "Couldn't read your groups list (facebook: no groups found (the page showed no groups))." } });
  let es = await extStatus(env, m);
  ok("#7: the group-list error is stored per browser", rr.status === 200 && /no groups found/.test(es.channels.facebook.groups_error || "") && !!es.channels.facebook.groups_error_at, JSON.stringify(es.channels.facebook));
  const sl = stateLine(es.channels.facebook);
  ok("#7: Channels shows it as a warning", sl.cls === "warn" && /Couldn't read your groups list/.test(sl.text), JSON.stringify(sl));
  rr = await post({ channels: { facebook: { enabled: true, state: "ready", account: "Chris" } }, groups_error: { facebook: "" } });
  es = await extStatus(env, m);
  ok("#7: a good read clears it", !es.channels.facebook.groups_error && stateLine(es.channels.facebook).cls === "ok", JSON.stringify(es.channels.facebook));
  rr = await post({ channels: { facebook: { enabled: true, state: "ready", account: "Chris" } } });
  ok("#7: old extensions (no groups_error) still report fine", rr.status === 200);
}

// 10. Rules check on a promo: allowed where rules are on file, blocked where they aren't.
const promoText = "Sharing how we cut our weekly admin in half with a simple welcome flow. Details: https://www.skool.com/tech-mastery-for-entrepreneurs";
let c1 = await callBeta(env, origin, m, "chimein_check_draft", { text: promoText, platform: "skool", community_url: "https://www.skool.com/communityhub", kind: "promo post" });
ok("promo in Community Hub passes the rules check when rules are on file", c1.rules && c1.rules.verdict === "ok", JSON.stringify(c1.rules && c1.rules.problems));
let c2 = await callBeta(env, origin, m, "chimein_check_draft", { text: promoText, platform: "skool", community_url: "https://www.skool.com/summit-backstage-mastermind", kind: "promo post" });
ok("promo in Backstage is BLOCKED while it has no rules on file", c2.rules && c2.rules.verdict === "blocked" && c2.do_not_post === true, JSON.stringify(c2.rules && c2.rules.problems));

// 11. What the daily run is handed.
const st = await callBeta(env, origin, m, "chimein_step", { part: "daily" });
const text = JSON.stringify(st);
for (const [label, re] of JSON.parse(process.env.MARKERS || '[["engagement sweep","engagement sweep"],["likes as one item","Likes: N likes across M posts"],["duplication check","supportive interjection"],["promo rules","promo_today"],["full item template","never shortened to a title"],["funnel line","why a group produced nothing"],["no time-based skips","There is no time limit"],["wrong account","wrong_account"],["new groups heading","New: You joined these since last sweep"],["account check before posting","never post as another account"]]')) ok("daily instructions include: " + label, new RegExp(re).test(text));
console.log(process.exitCode ? "\nSOME TESTS FAILED" : "\nALL TESTS PASSED");

// 12. A daily re-read of an unchanged list writes almost nothing.
{
  const cur = (await DB.prepare("SELECT group_id AS id, name, url, members FROM member_groups WHERE member_id=? AND channel='facebook'").bind(m.id).all()).results;
  DB.count = 0;
  const r = await post({ channels: {}, groups: { facebook: cur.map((g) => ({ ...g, members: g.members + 1 })) } });
  ok("re-reading an unchanged list of " + cur.length + " groups costs a handful of statements", r.status === 200 && DB.count <= 8, DB.count + " statements (was " + (cur.length + 2) + ")");
  ok("and the list is intact", (await fbCount()) === cur.length);
}
// 12b. S759 (#18): Facebook's last-visit time from the groups list is stored; small moves cost no writes.
{
  const cur = (await DB.prepare("SELECT group_id AS id, name, url, members FROM member_groups WHERE member_id=? AND channel='facebook'").bind(m.id).all()).results;
  const t = 1765800000;
  let r = await post({ channels: {}, groups: { facebook: cur.map((g, i) => ({ ...g, ...(i < 3 ? { last_visit: t - i * 86400 * 3 } : {}) })) } });
  const lv = (await DB.prepare("SELECT last_visit FROM member_groups WHERE member_id=? AND channel='facebook' AND group_id=?").bind(m.id, cur[1].id).first()).last_visit;
  ok("last_visit from the Facebook groups list is stored (Unix seconds)", r.status === 200 && lv === t - 86400 * 3, String(lv));
  DB.count = 0;
  r = await post({ channels: {}, groups: { facebook: cur.map((g, i) => ({ ...g, ...(i < 3 ? { last_visit: t - i * 86400 * 3 + 600 } : {}) })) } });
  ok("a last_visit that moved less than a day writes nothing new", r.status === 200 && DB.count <= 8, DB.count + " statements");
  r = await post({ channels: {}, groups: { facebook: cur } });
  const lv2 = (await DB.prepare("SELECT last_visit FROM member_groups WHERE member_id=? AND channel='facebook' AND group_id=?").bind(m.id, cur[1].id).first()).last_visit;
  ok("a list without last_visit (old reader) keeps the stored one", lv2 === t - 86400 * 3, String(lv2));
}
{ const { extStatus } = await import(process.cwd() + "/src/beta.js");
  const es = await extStatus(env, m);
  ok("a group list sent by the extension stamps groups_read_at (Recheck re-reads it weekly, S759)", !!(es.channels.facebook && es.channels.facebook.groups_read_at), JSON.stringify(es.channels.facebook).slice(0, 200)); }
{ const src = (await import("node:fs")).readFileSync(process.cwd() + "/src/groupfit.js", "utf8");
  ok("group picks use last_visit only as a tie-breaker, nothing skipped for not being visited (S759)", /ORDER BY fit DESC, last_visit DESC, members DESC/.test(src) && !/visitedLongAgo|last_visit<\?/.test(src)); }
// 13. Size of what a daily run is handed at the start.
{
  const st2 = await callBeta(env, origin, m, "chimein_start", {});
  const n = JSON.stringify(st2).length;
  ok("start payload size", n < 60000, n + " characters, roughly " + Math.round(n / 4000) + "k tokens");
}
// 14. Check run: setup starts the daily run once; that run only checks Chrome and reports.
{
  const set = (s) => callBeta(env, origin, m, "chimein_my_setup", { action: "save", settings: s });
  await set({ check_pending: "start" });
  let st3 = await callBeta(env, origin, m, "chimein_start", {});
  ok("check run: start gives the check instructions, not the sweep", st3.mode === "check" && /CHECK RUN/.test(st3.now) && !st3.core);
  const saved = await set({ check_result: { chrome: "ok", extension: "connected", signed_out: ["facebook"] } });
  ok("check run: result comes back as a plain message", saved.check_ok === true && /daily run works/.test(saved.message) && /Facebook/.test(saved.message), saved.message);
  const c = await callBeta(env, origin, m, "chimein_my_setup", { action: "check" });
  ok("check run: setup sees the result", c.status === "done" && c.ok === true);
  st3 = await callBeta(env, origin, m, "chimein_start", {});
  ok("check run: the next run is a normal sweep", st3.mode === "daily");
  await set({ check_pending: "start" });
  const bad = await set({ check_result: { chrome: "no_tools", extension: "connected" } });
  ok("a passing check offers run it now", /run it now/.test(checkVerdict({ chrome: "ok", extension: "connected", signed_out: [] }, {}, "https://x").message));
ok("check run: no Chrome tools says to fix it in the app", bad.check_ok === false && /help\/create-run/.test(bad.message) && /Claude app/.test(bad.message));
}
console.log(process.exitCode ? "\nSOME TESTS FAILED (see above)" : "\nALL TESTS PASSED (second block)");
