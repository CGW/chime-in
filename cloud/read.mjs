// Chime In cloud reader (S756 pilot). Runs the extension's own readPage() (extension/work.js) in a
// Playwright Chrome, so the cloud and the extension share one reading code path.
// Read only: it opens pages and scrolls; it never clicks, types, likes, posts or messages.
// Usage: node cloud/read.mjs --signin <file.json> --profile <dir> --out <dir> [--fb <group,...>] [--ig] [--proxy http://user:pass@host:port]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i < 0 ? d : (process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : true); };

// The page script, taken straight from the extension so both read the same way.
export function readPageSource(workJs) {
  const a = workJs.indexOf("async function readPage(");
  const b = workJs.indexOf("\n}\n", a);
  if (a < 0 || b < 0) throw new Error("readPage not found in work.js");
  return workJs.slice(a, b + 2);
}
// Same as the server's FB_POSTS (src/sweep.js); kept in sync by a test.
export const FB_POSTS = { feed: '[role="feed"]', item: '[role="article"]', link: 'a[href*="/posts/"], a[href*="/permalink/"]', max: 40, steps: 30, pause: 1300, stop_days: 15 };
// Anything that isn't the feed: a sign-in check, "Was this you?", a block. Seen once = stop everything.
export function warningOf(url, title, text) {
  const u = String(url || ""), t = (String(title || "") + "\n" + String(text || "").slice(0, 6000)).toLowerCase();
  if (/\/checkpoint\b|\/login\b|\/accounts\/login|\/challenge\b|\/suspended|\/two_step_verification|\/auth_platform/.test(u)) return "page: " + u.slice(0, 120);
  const words = ["was this you", "confirm your identity", "confirm it's you", "we suspended", "your account has been locked", "temporarily blocked", "try again later", "suspicious activity", "unusual activity", "log in to facebook", "log into facebook", "enter the code", "security check", "accedi a facebook", "conferma la tua identità", "eri tu"];
  const hit = words.find((w) => t.includes(w));
  return hit ? "text: " + hit : "";
}
export const fbNewest = (u) => (/sorting_setting=/.test(u) ? u : u + (u.includes("?") ? "&" : "?") + "sorting_setting=CHRONOLOGICAL");
const groupUrl = (g) => (/^https?:/.test(g) ? g : "https://www.facebook.com/groups/" + g + "/");
const pause = (lo, hi) => new Promise((r) => setTimeout(r, lo + Math.random() * (hi - lo)));

async function main() {
  const { chromium } = await import("playwright");
  const signin = JSON.parse(readFileSync(arg("signin"), "utf8"));
  const out = arg("out", "./cloud-out"); mkdirSync(out, { recursive: true });
  const readPage = readPageSource(readFileSync(join(HERE, "../extension/work.js"), "utf8"));
  const groups = String(arg("fb", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const proxy = arg("proxy", "");
  const t0 = Date.now();
  const log = { started: new Date().toISOString(), proxy: proxy ? proxy.replace(/\/\/[^@]*@/, "//***@") : "none (this machine's own address)", pages: [], bytes: 0, blocked: 0, stopped: "" };
  const ctx = await chromium.launchPersistentContext(arg("profile", "./profile"), {
    channel: "chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled"],
    userAgent: signin.user_agent, locale: "en-US", timezoneId: "Europe/Rome", viewport: { width: 1280, height: 900 },
    ...(proxy ? { proxy: (() => { const p = new URL(proxy); return { server: p.protocol + "//" + p.host, username: decodeURIComponent(p.username), password: decodeURIComponent(p.password) }; })() } : {}),
  });
  await ctx.addCookies(signin.cookies.filter((c) => c.value));
  // Images, video and fonts blocked: text is all the reader needs.
  await ctx.route("**/*", (r) => (["image", "media", "font"].includes(r.request().resourceType()) ? (log.blocked++, r.abort()) : r.continue()));
  ctx.on("requestfinished", async (req) => { try { const s = await req.sizes(); log.bytes += s.responseBodySize + s.responseHeadersSize; } catch (e) {} });
  const page = ctx.pages()[0] || (await ctx.newPage());

  const visit = async (kind, url, opts) => {
    const rec = { kind, url, t: new Date().toISOString() };
    log.pages.push(rec);
    const b0 = log.bytes, s0 = Date.now();
    try { await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 }); } catch (e) { rec.error = e.message.slice(0, 200); }
    await pause(2500, 4000);
    const w0 = warningOf(page.url(), await page.title().catch(() => ""), await page.evaluate(() => document.body && document.body.innerText).catch(() => ""));
    if (w0) { rec.warning = w0; await page.screenshot({ path: join(out, kind + "-warning.png") }).catch(() => {}); return null; }
    const res = await page.evaluate(`(${readPage})(${JSON.stringify(opts)})`).catch((e) => ({ error: e.message.slice(0, 300) }));
    rec.final_url = page.url(); rec.title = res.title || ""; rec.seconds = Math.round((Date.now() - s0) / 1000); rec.mb = +((log.bytes - b0) / 1e6).toFixed(2);
    const w1 = warningOf(page.url(), res.title, res.text);
    if (w1) { rec.warning = w1; await page.screenshot({ path: join(out, kind + "-warning.png") }).catch(() => {}); return null; }
    await page.screenshot({ path: join(out, kind + ".png") }).catch(() => {});
    writeFileSync(join(out, kind + ".json"), JSON.stringify(res));
    return { rec, res };
  };

  for (const g of groups) {
    const r = await visit("fb-" + g.replace(/\W+/g, "_"), fbNewest(groupUrl(g)), { wait: 2500, links: true, posts: FB_POSTS, budget: 98000 });
    if (!r) { log.stopped = "Facebook showed something that isn't the feed: " + log.pages.at(-1).warning; break; }
    const p = r.res.posts || [];
    Object.assign(r.rec, { posts: p.length, dated: p.filter((x) => x.age || x.date).length, sample: p.slice(0, 3).map((x) => ({ age: x.age || x.date || "", text: x.text.slice(0, 90) })) });
    await pause(20000, 40000);
  }
  if (arg("ig", false) && !log.stopped) {
    const r = await visit("ig-home", "https://www.instagram.com/", { wait: 5000, scrolls: 2, links: true, pick: { articles: { sel: "article" }, postLinks: { sel: 'a[href*="/p/"]', attr: "href" } } });
    if (!r) log.stopped = "Instagram showed something that isn't the feed: " + log.pages.at(-1).warning;
    else Object.assign(r.rec, { main_text_chars: (r.res.text || "").length, articles: (r.res.picked.articles || []).length, post_links: new Set(r.res.picked.postLinks || []).size, script_blocks: (r.res.data || []).length, sample: (r.res.picked.articles || []).slice(0, 2).map((t) => t.slice(0, 120)) });
  }
  log.minutes = +((Date.now() - t0) / 60000).toFixed(1); log.mb = +(log.bytes / 1e6).toFixed(2);
  writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 1));
  console.log(JSON.stringify(log, null, 1));
  await ctx.close();
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error("ERR", e.message); process.exit(1); });
