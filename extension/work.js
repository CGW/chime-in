// Chime In extension 0.6.0: reading pages for the Chime In server, and posting on Skool what you approved.
//
// The extension stays thin. It never decides what to read or what to say: the Chime In server sends small
// jobs ("fetch this page", "open this page and send back its text", "post this approved reply on Skool"),
// the extension does them in your own browser with your own sign-ins, and sends back the result.
// The server reads the pages, so when a site changes its pages the fix is on the server, not here.
//
// Limits, enforced here whatever the server asks:
// - Only on sites you switched on in Chime In (and that Chrome gave permission for). Never anywhere else.
// - Writing (anything but reading) only for a reply you approved in Chime In: on Skool, and since 0.7.1 on Facebook
//   and Instagram (only if you switched "Post for me" on for that site). It types the reply into the site's own
//   comment box and submits it, the same as by hand, and never posts the same reply twice.
// - One job at a time, 2 to 5 seconds apart, at most 25 jobs a round. Any "too many requests" or server error
//   from a site stops all work on that site for 30 minutes.
// - Pages it opens are opened in the background (Facebook: a small window in the corner, because Facebook only
//   loads posts in a visible window) and closed when done.
// - You can pause it any time from the Chime In button in Chrome's toolbar.

import { CHANNELS, harvestInTab } from "./channels.js";

const MAX_JOBS = 25;
const MAX_BYTES = 1_500_000;
const WRITE_ORIGINS = ["https://api2.skool.com", "https://www.skool.com"];

const get = (k) => chrome.storage.local.get(k);
const set = (o) => chrome.storage.local.set(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = () => 2000 + Math.floor(Math.random() * 3000);

function channelFor(url) {
  let host;
  try { host = new URL(url).origin; } catch { return null; }
  return CHANNELS.find((c) => c.origins.some((o) => o.replace("/*", "") === host)) || null;
}

// The site must be one of the member's switched-on channels, with Chrome's permission granted.
async function allowed(url, channels) {
  const ch = channelFor(url);
  if (!ch) return { ok: false, why: "not a Chime In site" };
  const st = channels[ch.id];
  if (!st || !st.enabled) return { ok: false, why: ch.label + " is switched off" };
  const has = await chrome.permissions.contains({ origins: ch.origins }).catch(() => false);
  if (!has) return { ok: false, why: "no permission for " + ch.label };
  return { ok: true, ch };
}

// A header value "{{cookie:NAME}}" is filled with that site's own cookie (for example LinkedIn's JSESSIONID or
// Instagram's csrftoken), the same anti-forgery value the site's own pages send. It only ever goes back to that
// same site, never to Chime In.
async function fillCookie(v, origin) {
  const m = v.match(/^\{\{cookie:([A-Za-z0-9_.-]+)\}\}$/);
  if (!m) return v;
  const c = await chrome.cookies.get({ url: origin, name: m[1] }).catch(() => null);
  return c ? String(c.value).replace(/^"|"$/g, "") : "";
}

async function doFetch(job, ch) {
  const method = String(job.method || "GET").toUpperCase();
  const origin = new URL(job.url).origin;
  if (method !== "GET") {
    if (!WRITE_ORIGINS.includes(origin)) return { ok: false, error: "posting is only allowed on Skool" };
    if (!job.approved_item) return { ok: false, error: "posting needs an approved item" };
  }
  const headers = {};
  for (const [k, v] of Object.entries(job.headers || {})) {
    if (!/^(accept|content-type|csrf-token|x-[a-z0-9-]+)$/i.test(k)) continue;
    headers[k] = await fillCookie(String(v), origin);
  }
  const r = await fetch(job.url, { method, headers, credentials: "include", body: method === "GET" ? undefined : typeof job.body === "string" ? job.body : JSON.stringify(job.body || {}) });
  let text = await r.text();
  const cut = text.length > (job.max || MAX_BYTES);
  if (cut) text = text.slice(0, job.max || MAX_BYTES);
  return { ok: r.ok, status: r.status, url: r.url, body: text, cut, channel: ch.id };
}

// Runs inside the opened page (self-contained). Scrolls a little to load more, then returns the page text,
// the page's embedded data blocks, and, if asked, the HTML. The server picks out the posts.
async function readPage(opts) {
  const o = opts || {};
  for (let i = 0; i < (o.scrolls || 0); i++) {
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 1200));
  }
  if (o.wait) await new Promise((r) => setTimeout(r, Math.min(o.wait, 8000)));
  const data = [];
  document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"], script#__NEXT_DATA__').forEach((s) => { if (s.textContent && s.textContent.length < 800000) data.push(s.textContent); });
  const main = document.querySelector('[role="main"]') || document.body;
  return {
    url: location.href,
    title: document.title,
    text: (main.innerText || "").slice(0, 400000),
    data: data.slice(0, 40),
    html: o.html ? document.documentElement.outerHTML.slice(0, 1200000) : "",
    links: o.links ? Array.from(main.querySelectorAll("a[href]")).slice(0, 2000).map((a) => [a.href, (a.innerText || "").slice(0, 200)]) : [],
    // 0.7.0: the server can name exactly what to pull ({name: {sel, attr}}), so a site change is fixed on the
    // server: e.g. {groups: {sel: "a[href*='/groups/']", attr: "href"}}. Read-only: text or attributes.
    picked: (() => {
      const out = {};
      for (const [k, v] of Object.entries(o.pick || {}).slice(0, 20)) {
        try { out[k] = Array.from(document.querySelectorAll(String(v.sel || ""))).slice(0, 3000).map((el) => (v.attr ? el.getAttribute(String(v.attr)) || "" : (el.innerText || "").slice(0, 500))); } catch (e) { out[k] = []; }
      }
      return out;
    })(),
  };
}

// Runs inside a Skool post page (self-contained): types the approved reply into Skool's own comment box and
// clicks COMMENT, the same as doing it by hand. Never posts twice: if the reply is already on the page it stops.
async function postSkoolComment(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (x) => String(x || "").replace(/\s+/g, " ").trim().toLowerCase();
  const text = String(o.text || "").trim();
  if (!text) return { posted: false, error: "empty reply" };
  const snip = norm(text).slice(0, 80);
  // 0.7.0: the server can send Skool's comment box and button if Skool changes them.
  const editors = () => Array.from(document.querySelectorAll(o.editor || ".ProseMirror.skool-editor"));
  let ed = null;
  for (let i = 0; i < 40 && !ed; i++) {
    const all = editors();
    ed = all.find((e) => /your comment/i.test(e.innerHTML)) || all[all.length - 1] || null;
    if (!ed) await sleep(500);
  }
  if (!ed) return { posted: false, error: /log ?in|sign ?in/i.test(document.body.innerText.slice(0, 3000)) ? "not signed in to Skool in this browser" : "couldn't find the comment box (post deleted or not a member?)" };
  if (norm(document.body.innerText).includes(snip)) return { posted: true, already: true };
  ed.scrollIntoView({ block: "center" });
  ed.focus(); ed.click();
  await sleep(500);
  const paras = text.split(/\n+/);
  paras.forEach((p, i) => { if (i) document.execCommand("insertParagraph"); document.execCommand("insertText", false, p); });
  await sleep(700);
  if (norm(ed.innerText) !== norm(paras.join(" "))) {
    document.execCommand("selectAll"); document.execCommand("delete");
    return { posted: false, error: "the text in the box didn't match the approved reply, so nothing was posted" };
  }
  const btnWord = String(o.button || "COMMENT").toUpperCase();
  const btn = Array.from(document.querySelectorAll("button")).find((b) => b.innerText.trim().toUpperCase() === btnWord && !b.disabled);
  if (!btn) return { posted: false, error: "no COMMENT button" };
  btn.click();
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const box = norm(ed.innerText);
    const page = norm(document.body.innerText);
    if (!box && page.includes(snip)) return { posted: true };
  }
  return { posted: false, error: "clicked COMMENT but couldn't see the reply appear; check the post before trying again" };
}

async function doSkoolComment(job, ch) {
  if (ch.id !== "skool") return { ok: false, error: "posting is only allowed on Skool" };
  if (!job.approved_item) return { ok: false, error: "posting needs an approved item" };
  // A small visible window: Skool's editor needs a focused page to accept typing.
  const res = await harvestInTab(job.url, postSkoolComment, 60000, true, "ISOLATED", [{ text: job.text, editor: job.editor || "", button: job.button || "" }]);
  const r = res && typeof res === "object" && !Array.isArray(res) ? res : { posted: false, error: "no answer from the page" };
  return { ok: !!r.posted, posted: !!r.posted, already: !!r.already, error: r.error || undefined, status: 200, url: job.url, channel: ch.id };
}

// 0.7.1: an approved comment on Facebook or Instagram (and Skool through the same path). Runs inside the post's
// page: finds the comment box with the selectors the server sends (so a site change is fixed on the server),
// types the approved text, submits, and checks it appeared. Never posts twice: stops if the text is already there.
async function postComment(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (x) => String(x || "").replace(/\s+/g, " ").trim().toLowerCase();
  const text = String(o.text || "").replace(/\s*\n+\s*/g, " ").trim();
  if (!text) return { posted: false, error: "empty reply" };
  const snip = norm(text).slice(0, 60);
  await sleep(1500);
  if (norm(document.body.innerText).includes(snip)) return { posted: true, already: true };
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  for (const sel of o.open || []) { const b = Array.from(document.querySelectorAll(sel)).find(visible); if (b) { b.click(); await sleep(800); break; } }
  let ed = null;
  for (let i = 0; i < 40 && !ed; i++) {
    for (const sel of o.editors || []) { const f = Array.from(document.querySelectorAll(sel)).filter(visible); if (f.length) { ed = f[0]; break; } }
    if (!ed) await sleep(500);
  }
  if (!ed) return { posted: false, error: /log ?in|sign ?in|accedi/i.test(document.body.innerText.slice(0, 3000)) ? "not signed in in this browser" : "couldn't find the comment box" };
  ed.scrollIntoView({ block: "center" });
  ed.focus(); ed.click();
  await sleep(500);
  document.execCommand("insertText", false, text);
  await sleep(700);
  const typed = norm(ed.value !== undefined && ed.tagName === "TEXTAREA" ? ed.value : ed.innerText);
  if (!typed.includes(norm(text).slice(0, 40))) {
    try { document.execCommand("selectAll"); document.execCommand("delete"); } catch (e) {}
    return { posted: false, error: "the text in the box didn't match the approved reply, so nothing was posted" };
  }
  if (o.submit === "enter") {
    for (const type of ["keydown", "keypress", "keyup"]) ed.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  } else {
    const words = (o.submit_text || ["Post"]).map((w) => w.toLowerCase());
    const scope = ed.closest("form") || ed.closest("section") || document;
    const btn = Array.from(scope.querySelectorAll('button, [role="button"]')).find((b) => words.includes((b.innerText || b.getAttribute("aria-label") || "").trim().toLowerCase()) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    if (!btn) return { posted: false, error: "no " + words[0] + " button" };
    btn.click();
  }
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    const box = norm(ed.isConnected ? (ed.tagName === "TEXTAREA" ? ed.value : ed.innerText) : "");
    if (!box.includes(snip.slice(0, 30)) && norm(document.body.innerText).includes(snip)) return { posted: true };
  }
  return { posted: false, error: "submitted but couldn't see the reply appear; check the post before trying again" };
}

const COMMENT_CHANNELS = ["facebook", "instagram", "skool"];
async function doComment(job, ch) {
  if (!COMMENT_CHANNELS.includes(ch.id)) return { ok: false, error: "posting isn't allowed on " + ch.label };
  if (!job.approved_item) return { ok: false, error: "posting needs an approved item" };
  const res = await harvestInTab(job.url, postComment, 60000, true, "ISOLATED", [{ text: job.text, editors: job.editors || [], open: job.open || [], submit: job.submit || "", submit_text: job.submit_text || [] }]);
  const r = res && typeof res === "object" && !Array.isArray(res) ? res : { posted: false, error: "no answer from the page" };
  return { ok: !!r.posted, posted: !!r.posted, already: !!r.already, error: r.error || undefined, status: 200, url: job.url, channel: ch.id };
}

async function doPage(job, ch) {
  // Facebook (and LinkedIn's feed) only load posts in a visible window; the server can ask for one per job.
  const visible = ch.id === "facebook" || !!job.visible;
  const res = await harvestInTab(job.url, readPage, Math.min(job.max_ms || 60000, 120000), visible, "ISOLATED", [{ scrolls: Math.min(job.scrolls || 0, 15), wait: job.wait || 0, html: !!job.html, links: !!job.links, pick: job.pick || null }], !!job.wide);
  const body = JSON.stringify(res || {});
  return { ok: true, status: 200, url: (res && res.url) || job.url, body: body.slice(0, MAX_BYTES), cut: body.length > MAX_BYTES, channel: ch.id };
}

// One round: get jobs, do them one at a time, send results back. Called from the background worker.
export async function workRound(call, channels) {
  const { paused, backoff = {} } = await get(["paused", "backoff"]);
  if (paused) return { done: 0, paused: true };
  let res;
  try { res = await call("/ext/work"); } catch { return { done: 0 }; }
  const jobs = Array.isArray(res && res.jobs) ? res.jobs.slice(0, MAX_JOBS) : [];
  let done = 0;
  for (const job of jobs) {
    const out = { id: job.id };
    try {
      const ok = await allowed(job.url, channels);
      if (!ok.ok) { out.ok = false; out.error = ok.why; }
      else if ((backoff[ok.ch.id] || 0) > Date.now()) { out.ok = false; out.error = "paused after a warning from " + ok.ch.label; }
      else {
        Object.assign(out, job.kind === "page" ? await doPage(job, ok.ch) : job.kind === "skool_comment" ? await doSkoolComment(job, ok.ch) : job.kind === "comment" ? await doComment(job, ok.ch) : await doFetch(job, ok.ch));
        if (out.status === 429 || out.status >= 500) { backoff[ok.ch.id] = Date.now() + 30 * 60 * 1000; await set({ backoff }); }
      }
    } catch (e) { out.ok = false; out.error = String((e && e.message) || e).slice(0, 200); }
    try { await call("/ext/work", { results: [out] }); } catch { /* the server re-sends unanswered jobs */ }
    done++;
    await set({ lastWork: { at: Date.now(), done, total: jobs.length } });
    // fast: a handful of quick reads the member is waiting for (setup's Targeting); no pause between them.
    if (!job.fast) await sleep(jitter());
  }
  return { done };
}
