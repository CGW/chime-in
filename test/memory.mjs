// Reply memory (src/memory.js): who has it, saving, voice examples, the repeat check and the test numbers.
import { D1 } from "./d1.mjs";
import { MEMORY_MIGRATIONS, memoryOn, rememberReply, similarReplies, voiceBlock, sharedRun, repeatOf, memoryStats, EXAMPLE_CHARS } from "../src/memory.js";
const ok = (name, cond, extra = "") => { console.log((cond ? "PASS " : "FAIL ") + name + (extra ? "  [" + extra + "]" : "")); if (!cond) process.exitCode = 1; };
const DB = new D1();
for (const q of [
  "CREATE TABLE members (id TEXT PRIMARY KEY, access TEXT)",
  "CREATE TABLE member_settings (member_id TEXT PRIMARY KEY, json TEXT)",
  "CREATE TABLE app_flags (key TEXT PRIMARY KEY, value TEXT)",
  ...MEMORY_MIGRATIONS,
]) await DB.prepare(q).run();
await DB.prepare("INSERT INTO members VALUES ('own','owner'),('mem','member'),('off','owner')").run();
await DB.prepare("INSERT INTO member_settings VALUES ('off', ?)").bind(JSON.stringify({ reply_memory: false })).run();
const env = () => ({ DB });

ok("on for an owner by default", await memoryOn(env(), "own"));
ok("off for a member until the flag", !(await memoryOn(env(), "mem")));
ok("owner can switch it off", !(await memoryOn(env(), "off")));
await DB.prepare("INSERT INTO app_flags VALUES ('reply_memory_all','1')").run();
ok("on for members once reply_memory_all = 1", await memoryOn(env(), "mem"));
await DB.prepare("DELETE FROM app_flags").run();

const card = (o) => ({ platform: "skool", community: "Skool Scale Camp", link: "https://www.skool.com/x/p1", original: "How do you price a Skool community when you're starting out?", ...o });
ok("saves an approved reply", await rememberReply(env(), "own", card({ draft: "Start low and raise it every 50 members, people respect that more than a discount.", first_draft: "Great question! Pricing is key.", edited: true, mem: 0 })));
ok("same reply twice is saved once", !(await rememberReply(env(), "own", card({ draft: "Start low and raise it every 50 members, people respect that more than a discount." }))));
ok("nothing saved for a member without it", !(await rememberReply(env(), "mem", card({ draft: "hello there" }))));
await rememberReply(env(), "own", card({ link: "https://www.skool.com/y/p2", community: "Other", original: "Best camera for pet photos?", draft: "A used Sony a6400 does fine, the lens matters more.", mem: 2 }));
const row = await DB.prepare("SELECT * FROM reply_memory WHERE member_id='own' AND edited=1").first();
ok("first draft and edited kept", row && row.draft === "Great question! Pricing is key." && row.edited === 1);

const near = await similarReplies(env(), "own", { platform: "skool", community: "Skool Scale Camp", text: "What should I charge for my new Skool community?" });
ok("closest reply comes first", near.length >= 1 && /raise it every 50/.test(near[0].final));
ok("voice block caps length", voiceBlock([{ final: "x".repeat(900), edited: 1 }]).includes("x".repeat(EXAMPLE_CHARS - 1) + "…") && !voiceBlock([{ final: "x".repeat(900) }]).includes("x".repeat(EXAMPLE_CHARS + 1)));
ok("no block with no examples", voiceBlock([]) === "");

ok("shared run of 5 words found", sharedRun("Honestly, raise it every 50 members and see", ["Start low and raise it every 50 members"]) === "raise it every 50 members");
ok("4 shared words aren't a repeat", sharedRun("you raise it every month", ["raise it every 50 members"]) === "");
ok("repeat check reads their memory", (await repeatOf(env(), "own", "I'd raise it every 50 members, simple")) === "raise it every 50 members");

const st = await memoryStats(env(), "own");
ok("stats count approvals and edits", st.stored === 2 && st.all.approved === 2 && st.all.unedited === 1 && st.with_examples.approved === 1);
