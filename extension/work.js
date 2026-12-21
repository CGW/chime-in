// Chime In extension 0.8.3 (header from 0.6.0): reading pages for the Chime In server, and posting on Skool what you approved.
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

import { CHANNELS, harvestInTab, withHiddenTab } from "./channels.js";

// 0.8.3: drive fbStep from here, batch by batch, with the pause between batches kept in the extension.
async function fbStepped(tabId, until, opts) {
  const pause = Array.isArray(opts.pause) ? opts.pause : [2500, 4500];
  const ex = async (arg, ms) => {
    const r = await Promise.race([
      chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: fbStep, args: [arg] }).then((x) => (x && x[0] && x[0].result) || { error: "no answer" }),
      new Promise((res) => setTimeout(() => res({ error: "no answer in " + Math.round(ms / 1000) + " s", slow: true }), ms)),
    ]);
    return r;
  };
  const moved = (e) => /Frame with ID|was removed|No frame with id|Execution context was destroyed/i.test(String((e && e.message) || e));
  let init = null;
  for (let t = 0; t < 3; t++) {
    try { init = await ex({ op: "init", group_id: opts.group_id || "", stop_days: opts.stop_days, max: opts.max }, 25000); } catch (e) { if (!moved(e)) throw e; init = { error: String(e.message || e), moved: true }; }
    if (init && init.ok) break;
    if (!(init && init.moved)) break;
    await new Promise((r) => setTimeout(r, 3000)); // the page reloaded itself: read it again once it settles
  }
  if (!init || !init.ok) return { fbdata: { ok: false, error: (init && init.error) || "no answer" } };
  let stopped = "";
  for (let i = 0; i < 30 && Date.now() < until - 20000; i++) {
    let r;
    try { r = await ex({ op: "page" }, Math.min(30000, until - Date.now() - 15000)); } catch (e) { stopped = String((e && e.message) || e).slice(0, 120); break; }
    if (r.lost) { stopped = "the page reloaded"; break; }
    if (r.error) { stopped = r.error; break; }
    if (r.done) break;
    await new Promise((res) => setTimeout(res, pause[0] + Math.random() * Math.max(0, pause[1] - pause[0])));
  }
  let out = null;
  try { out = await ex({ op: "collect" }, 15000); } catch (e) { out = { fbdata: { ok: false, error: String((e && e.message) || e).slice(0, 200) } }; }
  if (out && out.fbdata && stopped) out.fbdata.stopped = stopped;
  return out || { fbdata: { ok: false, error: "no answer" } };
}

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
  return CHANNELS.find((c) => c.origins.concat(c.extra || []).some((o) => o.replace("/*", "") === host)) || null;
}

// The site must be one of the member's switched-on channels, with Chrome's permission granted.
async function allowed(url, channels) {
  const ch = channelFor(url);
  if (!ch) return { ok: false, why: "not a Chime In site" };
  const st = channels[ch.id];
  if (!st || !st.enabled) return { ok: false, why: ch.label + " is switched off" };
  const has = await chrome.permissions.contains({ origins: ch.origins }).catch(() => false);
  if (!has) return { ok: false, why: "no permission for " + ch.label };
  // 0.8.4: an extra site of the channel (YouTube Studio) needs its own Allow; members who switched YouTube on before
  // 0.8.4 give it by switching YouTube off and on again.
  const extra = (ch.extra || []).find((o) => { try { return o.replace("/*", "") === new URL(url).origin; } catch { return false; } });
  if (extra && !(await chrome.permissions.contains({ origins: [extra] }).catch(() => false))) return { ok: false, why: "no permission for " + ch.label + " Studio: on the Channels page switch " + ch.label + " off and on again and click Allow" };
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
  // 0.8.1: a request that never answers (Skool on a heavy day, S755) used to block every read behind it. Give up after
  // 45 s; the read is reported as failed and the rest carry on.
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), job.timeout_ms || 45000);
  let r, text;
  try {
    r = await fetch(job.url, { method, headers, credentials: "include", signal: ctl.signal, body: method === "GET" ? undefined : typeof job.body === "string" ? job.body : JSON.stringify(job.body || {}) });
    text = await r.text();
  } catch (e) {
    return { ok: false, error: ctl.signal.aborted ? "no answer from " + ch.label + " in 45 seconds" : String((e && e.message) || e).slice(0, 200), channel: ch.id };
  } finally { clearTimeout(t); }
  const cut = text.length > (job.max || MAX_BYTES);
  if (cut) text = text.slice(0, job.max || MAX_BYTES);
  return { ok: r.ok, status: r.status, url: r.url, body: text, cut, channel: ch.id };
}

// Runs inside the opened page (self-contained). Scrolls a little to load more, then returns the page text,
// the page's embedded data blocks, and, if asked, the HTML. The server picks out the posts.
// 0.8.0: with o.posts (Facebook groups), posts are collected WHILE scrolling, one screen at a time: Facebook's
// feed drops posts scrolled past, so reading the page once at the end only saw the last few. Each post comes back
// as {text, link, age}: its permalink and that link's own text, which is the post's age ("3d", "48m"); Facebook
// scrambles the date inside the post text. The server names the selectors, so a site change is fixed there.
async function readPage(opts) {
  const o = opts || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const P = o.posts && typeof o.posts === "object" ? o.posts : null;
  const posts = [];
  if (P) {
    const t0 = Date.now();
    const budget = Math.min(Math.max(+o.budget || 90000, 10000), 110000);
    const itemSel = String(P.item || '[role="article"]');
    const linkSel = String(P.link || 'a[href*="/posts/"], a[href*="/permalink/"]');
    const maxPosts = Math.min(+P.max || 40, 80);
    const steps = Math.min(+P.steps || 30, 60);
    const ageRe = /^(just now|now|yesterday|\d+\s*(s|m|h|d|w|y|mo|min|mins|hr|hrs|day|days|wk|wks|week|weeks|month|months|yr|yrs|year|years)( ago)?)$/i;
    const days = (t) => {
      const x = String(t || "").trim().toLowerCase().replace(/\s+ago$/, "");
      if (/^(just now|now)$/.test(x)) return 0;
      if (x === "yesterday") return 1;
      const m = /^(\d+)\s*([a-z]+)$/.exec(x);
      if (!m) return null;
      const n = +m[1], u = m[2];
      return u === "m" || /^min/.test(u) || /^s/.test(u) ? 0 : /^h/.test(u) ? n / 24 : /^d/.test(u) ? n : /^w/.test(u) ? n * 7 : /^mo/.test(u) ? n * 30 : /^y/.test(u) ? n * 365 : null;
    };
    const byKey = new Map();
    let oldRun = 0, still = 0;
    const keyOf = (el, text) => {
      for (const a of el.querySelectorAll('a[href*="/posts/"], a[href*="/permalink/"]')) {
        const m = /\/(?:posts|permalink)\/(\d+)/.exec(a.href || "");
        if (m && !/comment_id=/.test(a.href)) return "id:" + m[1];
      }
      const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 25).slice(0, 15);
      const longest = lines.sort((a, b) => b.length - a.length)[0] || text;
      return "tx:" + longest.replace(/\s+/g, " ").slice(0, 150);
    };
    const collect = () => {
      let nodes = [];
      try { const feed = document.querySelector(String(P.feed || '[role="feed"]')); if (feed) nodes = Array.from(feed.children); } catch (e) {}
      if (!nodes.length) { try { nodes = Array.from(document.querySelectorAll(itemSel)).filter((el) => !(el.parentElement && el.parentElement.closest(itemSel))); } catch (e) {} }
      let added = 0;
      for (const el of nodes) {
        // 0.8.1: open "See more" so long posts and comments aren't cut off (it only expands text on the page). The
        // longer text is picked up on the next pass (a post seen again keeps its longest text).
        if (P.see_more !== false) {
          for (const b of el.querySelectorAll('div[role="button"], span[role="button"]')) {
            const bt = (b.innerText || "").trim();
            if (bt.length < 20 && /^(see more|altro|mostra altro|voir plus|ver más|mehr anzeigen)…?$/i.test(bt) && !b.dataset.ciOpened) {
              b.dataset.ciOpened = "1";
              try { b.click(); } catch (e) {}
            }
          }
        }
        const text = (el.innerText || "").trim();
        if (text.length < 40) continue;
        // Facebook fills a post's date link only when the mouse is over it: nudge short age-like links (read only).
        for (const a of el.querySelectorAll("a")) {
          const t = (a.innerText || a.getAttribute("aria-label") || "").trim();
          if (t.length < 20 && ageRe.test(t) && !/\/(posts|permalink)\//.test(a.getAttribute("href") || "")) {
            try { a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); a.dispatchEvent(new FocusEvent("focus")); } catch (e) {}
          }
        }
        let link = "", age = "";
        let anchors = [];
        try { anchors = Array.from(el.querySelectorAll(linkSel)); } catch (e) {}
        const own = anchors.filter((a) => !/comment_id=/.test(a.href || ""));
        for (const a of own.length ? own : anchors) {
          const t = (a.innerText || a.getAttribute("aria-label") || "").trim();
          if (!link) link = a.href || "";
          if (t && t.length < 40 && ageRe.test(t)) { link = a.href || link; age = t; break; }
        }
        // Some groups scramble the date link's own text and give it no address until hovered (S755). Remember its
        // date link; hoverDates() below hovers it (read only, no click) and reads the date from Facebook's tooltip.
        let cand = null;
        if (!age) {
          cand = anchors.concat(Array.from(el.querySelectorAll('a[role="link"]'))).find((a) => {
            const h = a.getAttribute("href") || "";
            const t = (a.innerText || "").trim();
            // The post's date link: its address starts with "?" (or "#") until hovered, or is the post's own link.
            // Its text can be empty until Facebook draws it, so only overly long text rules a link out.
            return !/comment_id=/.test(h) && (/^[?#]/.test(h) || /\/(posts|permalink)/.test(h)) && t.length < 60 && a.getBoundingClientRect().height > 0;
          }) || null;
        }
        const key = keyOf(el, text);
        const prev = byKey.get(key);
        if (prev) {
          // Seen before: keep the longer text, and fill in a link or age that wasn't there yet.
          if (text.length > prev.text.length) prev.text = text.slice(0, 4000);
          if (!prev.link && link) prev.link = link.slice(0, 400);
          if (!prev.age && age) prev.age = age;
          if (!prev.age && !prev.date && cand) hoverQ.push({ p: prev, cand });
          continue;
        }
        const p = { text: text.slice(0, 4000), link: link.slice(0, 400), age };
        byKey.set(key, p);
        posts.push(p);
        if (!age && cand) hoverQ.push({ p, cand });
        added++;
        const d = days(age);
        oldRun = d != null && P.stop_days && d > +P.stop_days ? oldRun + 1 : d != null ? 0 : oldRun;
      }
      return added;
    };
    // "Thursday, December 10, 2026 at 8:35 AM" (or without the year) → days ago; null if it isn't a date.
    const dateDays = (t) => {
      const x = String(t || "").replace(/^[A-Za-z]+day,\s*/, "").replace(/\s+at\s+/i, " ").trim();
      const y = new Date().getFullYear();
      let ms = Date.parse(/\b\d{4}\b/.test(x) ? x : x.replace(/^([A-Za-z]+ \d{1,2})\b/, "$1, " + y));
      if (ms > Date.now() + 864e5 && !/\b\d{4}\b/.test(x)) ms = Date.parse(x.replace(/^([A-Za-z]+ \d{1,2})\b/, "$1, " + (y - 1)));
      return isNaN(ms) || !/\d/.test(x) ? null : Math.max(0, (Date.now() - ms) / 864e5);
    };
    const hoverQ = [];
    let hovers = 0;
    const hoverDates = async () => {
      while (hoverQ.length) {
        const { p, cand } = hoverQ.shift();
        if (p.age || p.date || hovers >= +(P.hovers || 45) || Date.now() - t0 > budget - 6000 || !cand.isConnected) continue;
        hovers++;
        try {
          const before = new Set(Array.from(document.querySelectorAll('[role="tooltip"]')).map((t) => t.innerText));
          const r = cand.getBoundingClientRect(), at = { bubbles: true, clientX: r.x + 4, clientY: r.y + 4 };
          for (const t of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) cand.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, at));
          let tip = "";
          for (let k = 0; k < 8 && !tip; k++) {
            await sleep(150);
            const tips = Array.from(document.querySelectorAll('[role="tooltip"]')).map((t) => (t.innerText || "").trim()).filter((t) => t && /\d/.test(t) && t.length < 80);
            tip = tips.find((t) => !before.has(t)) || "";
          }
          for (const t of ["pointerout", "pointerleave", "mouseout", "mouseleave"]) cand.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, { bubbles: true }));
          // Focus (without scrolling) makes Facebook fill in the post's own address; then let go of it.
          if (!/\/(posts|permalink)/.test(cand.href || "")) {
            cand.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
            try { cand.focus({ preventScroll: true }); } catch (e) {}
            await sleep(250);
            try { cand.blur(); } catch (e) {}
          }
          const h = cand.href || "";
          if (!p.link && /\/(posts|permalink)/.test(h) && !/comment_id=/.test(h)) p.link = h.slice(0, 400);
          if (tip && dateDays(tip) != null) {
            p.date = tip.slice(0, 80);
            const d = dateDays(tip);
            oldRun = P.stop_days && d > +P.stop_days ? oldRun + 1 : 0;
          }
        } catch (e) {}
      }
    };
    if (o.wait) await sleep(Math.min(o.wait, 8000));
    collect();
    await hoverDates();
    for (let i = 0; i < steps && posts.length < maxPosts && Date.now() - t0 < budget; i++) {
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await sleep(+P.pause || 1300);
      const n = collect();
      await hoverDates();
      still = n ? 0 : still + 1;
      // Newest first: a few older-than-wanted posts in a row means the rest are older too (pinned posts sit on top).
      if (P.stop_days && oldRun >= 4) break;
      if (still >= 5) break;
    }
    // One last pass for date links filled in by the nudge above.
    await sleep(600);
    collect();
    await hoverDates();
  } else {
    for (let i = 0; i < (o.scrolls || 0); i++) {
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(1200);
    }
    if (o.wait) await sleep(Math.min(o.wait, 8000));
  }
  // 0.8.1: the page's embedded data blocks only when the server asks (o.data). Instagram embeds megabytes of them, and
  // Chrome returns the fields sorted by name (data before text), so a read cut at the size limit lost the page text.
  const data = [];
  if (o.data) document.querySelectorAll('script[type="application/json"], script[type="application/ld+json"], script#__NEXT_DATA__').forEach((s) => { if (s.textContent && s.textContent.length < 800000) data.push(s.textContent); });
  // 0.8.3: the server can name the part of the page to read (o.root). Messenger's inbox keeps its conversations in a
  // side panel, outside the main area, so it came back empty (14 Dec).
  let main = null;
  if (o.root) { try { main = o.root === "body" ? document.body : document.querySelector(String(o.root)); } catch (e) {} }
  main = main || document.querySelector('[role="main"]') || document.body;
  return {
    url: location.href,
    title: document.title,
    text: (main.innerText || "").slice(0, 400000),
    data: data.slice(0, 40),
    html: o.html ? document.documentElement.outerHTML.slice(0, 1200000) : "",
    links: o.links ? Array.from(main.querySelectorAll("a[href]")).slice(0, 2000).map((a) => [a.href, (a.innerText || "").slice(0, 200)]) : [],
    ...(P ? { posts: posts.slice(0, 80) } : {}),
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

// 0.8.3: Facebook groups read from Facebook's own data, in a background tab, without scrolling. Runs in the page's
// own world (self-contained). It asks Facebook's page for "the next posts" through the page's own "load more" code
// (the same request scrolling sends, with Facebook's own tokens), newest first, a few seconds apart, and reads each
// post's id, exact time, author, full text, permalink and comment count from Facebook's answer. Read only: nothing
// is clicked, typed or scrolled. If Facebook's page doesn't offer that code (a Facebook change), it says why and the
// extension falls back to reading the screen in the small window, as before.
// 0.8.3: Instagram read from its own data, in a background tab (Instagram doesn't build its page in a tab that isn't
// on screen, so the screen reader needed a window). Runs in the page's own world. Read only.
// - profile: Instagram's own "posts" request for that account (newest first, exact times, comment counts).
// - post: the post and its comments from the data Instagram sends with the page.
// ytdata (0.8.5): YouTube Studio's comments list from Studio's own data, in a background tab. Studio only draws the
// list in a visible tab (0.8.4 test), so the extension asks Studio's own server for it the way the Studio page does:
// same address, same sign-in (the creator's own, built inside the page from Studio's cookie, never sent anywhere
// else), one request, no scrolling or clicks. The server sends the address and the filter as plain data (job.ytdata),
// so if Studio changes them it's a server fix, not a new extension version. Only Studio's own /youtubei/v1/ addresses.
async function readYtStudio(o) {
  const out = { url: location.href, title: document.title, text: "", links: [], ytdata: { ok: false, comments: [] } };
  const fail = (why) => { out.ytdata.error = String(why).slice(0, 300); return out; };
  const path = String((o && o.path) || "/youtubei/v1/comment/get_comments");
  if (!/^\/youtubei\/v1\/[a-z_\/]+$/.test(path)) return fail("not a Studio data address");
  let cfg = null;
  for (let i = 0; i < 16; i++) { cfg = window.ytcfg && (window.ytcfg.data_ || (window.ytcfg.get && { INNERTUBE_API_KEY: window.ytcfg.get("INNERTUBE_API_KEY"), INNERTUBE_CONTEXT: window.ytcfg.get("INNERTUBE_CONTEXT"), CHANNEL_ID: window.ytcfg.get("CHANNEL_ID"), SESSION_INDEX: window.ytcfg.get("SESSION_INDEX"), INNERTUBE_CLIENT_VERSION: window.ytcfg.get("INNERTUBE_CLIENT_VERSION"), INNERTUBE_CONTEXT_CLIENT_NAME: window.ytcfg.get("INNERTUBE_CONTEXT_CLIENT_NAME") })); if (cfg && cfg.INNERTUBE_API_KEY && cfg.INNERTUBE_CONTEXT) break; await new Promise((r) => setTimeout(r, 500)); }
  // 0.8.5 test (21 Dec): in a background tab Studio can stop on its "Oops" page before setting ytcfg. Studio's home
  // page source carries the same settings (ytcfg.set({...})), so read them from there.
  let src = "page";
  if (!cfg || !cfg.INNERTUBE_API_KEY || !cfg.INNERTUBE_CONTEXT) {
    try {
      const html = await (await fetch(location.origin + "/", { credentials: "include" })).text();
      const got = {}; const re = /ytcfg\.set\(\s*(\{[\s\S]*?\})\s*\)\s*;/g; let mm;
      while ((mm = re.exec(html))) { try { Object.assign(got, JSON.parse(mm[1])); } catch { /* not plain JSON */ } }
      if (got.INNERTUBE_API_KEY && got.INNERTUBE_CONTEXT) { cfg = got; src = "source"; }
      else if (/accounts\.google\.com|ServiceLogin/.test(html.slice(0, 20000))) return fail("not signed in to YouTube");
    } catch (e) { /* falls through */ }
  }
  if (!cfg || !cfg.INNERTUBE_API_KEY || !cfg.INNERTUBE_CONTEXT) return fail(/accounts\.google\.com|ServiceLogin/.test(location.href) ? "not signed in to YouTube" : "Studio's page settings weren't there (" + document.title.slice(0, 40) + ")");
  const chan = String(cfg.CHANNEL_ID || ((location.pathname.match(/\/channel\/(UC[\w-]+)/) || [])[1]) || "");
  if (!/^UC[\w-]{10,}$/.test(chan)) return fail("no YouTube channel on this account");
  const ck = {}; for (const x of document.cookie.split("; ")) { const i = x.indexOf("="); if (i > 0) ck[x.slice(0, i)] = x.slice(i + 1); }
  const sap = ck.SAPISID || ck["__Secure-3PAPISID"];
  if (!sap) return fail("not signed in to YouTube");
  const sha1 = async (s) => [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ts = Math.floor(Date.now() / 1000);
  const h = async (k, v) => k + " " + ts + "_" + await sha1(ts + " " + v + " " + location.origin);
  const auth = [await h("SAPISIDHASH", sap)];
  if (ck["__Secure-1PAPISID"]) auth.push(await h("SAPISID1PHASH", ck["__Secure-1PAPISID"]));
  if (ck["__Secure-3PAPISID"]) auth.push(await h("SAPISID3PHASH", ck["__Secure-3PAPISID"]));
  const ctx = JSON.parse(JSON.stringify(cfg.INNERTUBE_CONTEXT));
  ctx.user = { ...(ctx.user || {}), delegationContext: { externalChannelId: chan, roleType: { channelRoleType: "CREATOR_CHANNEL_ROLE_TYPE_OWNER" } } };
  const fields = (o && o.fields && typeof o.fields === "object") ? JSON.parse(JSON.stringify(o.fields)) : {};
  const body = { context: ctx, ...fields, channelId: chan };
  let res, txt = "";
  try {
    res = await fetch(path + "?alt=json&key=" + encodeURIComponent(cfg.INNERTUBE_API_KEY), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "Authorization": auth.join(" "), "X-Origin": location.origin, "X-Goog-AuthUser": String(cfg.SESSION_INDEX || "0"), "X-YouTube-Client-Name": String(cfg.INNERTUBE_CONTEXT_CLIENT_NAME || 62), "X-YouTube-Client-Version": String(cfg.INNERTUBE_CLIENT_VERSION || "") }, body: JSON.stringify(body) });
    txt = await res.text();
  } catch (e) { return fail("Studio didn't answer: " + ((e && e.message) || e)); }
  if (res.status === 429) return fail("too many requests (429)");
  if (!res.ok) return fail("Studio answered " + res.status + ": " + txt.slice(0, 120).replace(/\s+/g, " "));
  let j; try { j = JSON.parse(txt); } catch { return fail("Studio's answer wasn't readable"); }
  // Threads anywhere in the answer (Studio's layout moves); only each thread's top comment, never its replies.
  const threads = [];
  (function walk(x, d) { if (!x || typeof x !== "object" || d > 14 || threads.length > 200) return; if (Array.isArray(x)) { for (const y of x) walk(y, d + 1); return; } if (x.commentThreadRenderer) { threads.push(x.commentThreadRenderer); return; } for (const k in x) walk(x[k], d + 1); })(j, 0);
  const txtOf = (t) => t ? (t.simpleText != null ? String(t.simpleText) : Array.isArray(t.runs) ? t.runs.map((r) => r.text || "").join("") : "") : "";
  const max = Math.max(1, Math.min(+((o && o.max) || 50), 100));
  for (const th of threads.slice(0, max)) {
    const c = th.comment && (th.comment.commentRenderer || Object.values(th.comment)[0]);
    if (!c || !c.commentId) continue;
    const vt = (c.videoThumbnail && (c.videoThumbnail.commentVideoThumbnailRenderer || Object.values(c.videoThumbnail)[0])) || {};
    const ne = vt.viewCommentButton && vt.viewCommentButton.buttonRenderer && vt.viewCommentButton.buttonRenderer.navigationEndpoint;
    let url = (ne && ((ne.urlEndpoint && ne.urlEndpoint.url) || (ne.commandMetadata && ne.commandMetadata.webCommandMetadata && ne.commandMetadata.webCommandMetadata.url))) || "";
    let vid = "", kind = "video";
    try { const u = new URL(url, "https://www.youtube.com"); u.protocol = "https:"; if (u.hostname === "youtube.com") u.hostname = "www.youtube.com"; vid = u.searchParams.get("v") || ((u.pathname.match(/\/shorts\/([\w-]+)/) || [])[1]) || ""; kind = /\/shorts\//.test(u.pathname) ? "short" : /\/post\//.test(u.pathname) ? "post" : "video"; if (!u.searchParams.get("lc") && /\/watch/.test(u.pathname)) u.searchParams.set("lc", c.commentId); url = u.toString(); } catch { url = ""; }
    const author = txtOf(c.authorText);
    const rep = th.replies ? JSON.stringify(th.replies).split('"commentRenderer"').length - 1 : 0;
    out.ytdata.comments.push({ id: String(c.commentId), author, handle: /^@/.test(author) ? author : "", text: txtOf(c.contentText).slice(0, 3000), published: txtOf(c.publishedTimeText), video_id: vid, video_title: txtOf(vt.title).slice(0, 200), kind, replies: rep, url, owner: !!c.authorIsChannelOwner });
  }
  out.ytdata.ok = true;
  out.ytdata.threads = threads.length;
  out.ytdata.cfg = src;
  return out;
}

async function readIgData(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = { url: location.href, title: document.title, text: "", links: [], igdata: { ok: false } };
  const fail = (why) => { out.igdata.error = why; return out; };
  if (/\/accounts\/login|\/challenge/.test(location.pathname)) return fail("not signed in to Instagram");
  const now = Date.now() / 1000;
  const age = (t) => { const x = Math.max(0, now - t); return x < 3600 ? Math.max(1, Math.round(x / 60)) + "m" : x < 86400 ? Math.round(x / 3600) + "h" : Math.floor(x / 86400) + "d"; };
  const req = (n) => { try { return window.require(n); } catch (e) { return null; } };
  if (o.mode === "profile") {
    const user = String(o.username || (location.pathname.split("/").filter(Boolean)[0] || "")).replace(/^@/, "");
    if (!user) return fail("no account name");
    let rr = null, env = null, q = null;
    for (let i = 0; i < 40 && !(rr && env && q); i++) { rr = req("relay-runtime"); env = req("PolarisRelayEnvironment"); q = req("PolarisProfilePostsQuery.graphql"); if (!(rr && env && q)) await sleep(500); }
    if (!(rr && rr.fetchQuery && env && q)) return fail("Instagram's page didn't offer its posts code");
    const raw = [];
    const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send, of = window.fetch;
    XMLHttpRequest.prototype.open = function (m, u) { this.__ciu = u; return oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { if (String(this.__ciu || "").includes("graphql")) this.addEventListener("load", () => { try { raw.push(this.responseText); } catch (e) {} }); return os.apply(this, arguments); };
    window.fetch = async function (i) { const r = await of.apply(this, arguments); try { if (String((i && i.url) || i).includes("graphql")) r.clone().text().then((t) => raw.push(t)).catch(() => {}); } catch (e) {} return r; };
    try {
      await Promise.race([rr.fetchQuery(env, q, { data: { count: 12, include_reel_media_seen_timestamp: true, include_relationship_info: true, latest_besties_reel_media: true, latest_reel_media: true }, username: user, __relay_internal__pv__PolarisIsLoggedInrelayprovider: true }, { fetchPolicy: "network-only" }).toPromise(), new Promise((_, rej) => setTimeout(() => rej(new Error("no answer in 25 s")), 25000))]);
      await sleep(1200);
    } catch (e) { return fail("Instagram said no: " + String((e && e.message) || e).slice(0, 120)); }
    finally { XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os; window.fetch = of; }
    const posts = new Map();
    const walk = (x, d) => {
      if (!x || typeof x !== "object" || d > 60) return;
      if (Array.isArray(x)) { for (const y of x) walk(y, d + 1); return; }
      if (x.code && typeof x.taken_at === "number" && x.comment_count !== undefined && !posts.has(x.code)) {
        const owner = (x.user && x.user.username) || (x.owner && x.owner.username) || user;
        posts.set(x.code, { code: x.code, time: x.taken_at, cc: +x.comment_count || 0, reel: x.product_type === "clips" || x.media_type === 2, owner, caption: String((x.caption && x.caption.text) || "").slice(0, 300), pinned: !!(x.timeline_pinned_user_ids && x.timeline_pinned_user_ids.length) });
      }
      for (const k in x) walk(x[k], d + 1);
    };
    for (const chunk of raw) for (const line of chunk.split("\n")) { if (!line.trim()) continue; try { walk(JSON.parse(line), 0); } catch (e) {} }
    const list = Array.from(posts.values()).filter((p) => p.owner === user || !p.owner).sort((a, b) => b.time - a.time);
    if (!list.length) return fail("Instagram's answer had no posts");
    out.igdata = { ok: true, posts: list.map((p) => ({ ...p, url: "https://www.instagram.com/" + user + "/" + (p.reel ? "reel" : "p") + "/" + p.code + "/", age: age(p.time) })) };
    out.links = out.igdata.posts.map((p) => [p.url, p.age + " · " + p.cc + " comments · " + p.caption.slice(0, 80)]);
    out.text = out.igdata.posts.map((p) => "@" + p.owner + " · " + p.age + " · " + p.cc + " comments: " + p.caption).join("\n").slice(0, 20000);
    return out;
  }
  if (o.mode === "post") {
    // The post and its comments arrive with the page (no request of our own). Wait briefly for the data blocks.
    let media = null; const comments = new Map();
    for (let i = 0; i < 12 && !media; i++) {
      const walk = (x, d) => {
        if (!x || typeof x !== "object" || d > 70) return;
        if (Array.isArray(x)) { for (const y of x) walk(y, d + 1); return; }
        if (!media && x.code && typeof x.taken_at === "number" && (x.caption !== undefined || x.comment_count !== undefined)) media = x;
        if (x.pk && typeof x.text === "string" && typeof x.created_at === "number" && x.user && x.user.username && !comments.has(String(x.pk))) comments.set(String(x.pk), { user: x.user.username, text: x.text.slice(0, 1500), time: x.created_at, replies: +x.child_comment_count || 0 });
        for (const k in x) walk(x[k], d + 1);
      };
      document.querySelectorAll('script[type="application/json"]').forEach((sc) => { if (sc.textContent.length < 3000000) { try { walk(JSON.parse(sc.textContent), 0); } catch (e) {} } });
      if (!media) await sleep(500);
    }
    if (!media) return fail("Instagram's page data had no post");
    const owner = (media.user && media.user.username) || (media.owner && media.owner.username) || "";
    const cap = String((media.caption && media.caption.text) || "");
    const list = Array.from(comments.values()).filter((c) => c.text !== cap).sort((a, b) => a.time - b.time);
    if (+media.comment_count > 0 && !list.length) return fail("the post has " + media.comment_count + " comments but none came with the page");
    out.text = "POST by @" + owner + " · " + age(media.taken_at) + " ago · " + (+media.comment_count || 0) + " comments\n" + cap + "\n\nCOMMENTS (oldest first):\n" + list.map((c) => "@" + c.user + " · " + age(c.time) + " ago" + (c.replies ? " · " + c.replies + " replies" : "") + ": " + c.text).join("\n");
    out.links = [[location.href.replace(/\?.*$/, ""), age(media.taken_at)]];
    out.igdata = { ok: true, comments: list.length, owner };
    return out;
  }
  return fail("unknown mode");
}

// 0.8.3 (14 Dec): the same Facebook group reader, one step per call. Chrome rations how much a background tab may run,
// and on a heavy group the page's own timers were delayed so long that the whole read overran its limit and was lost.
// Now the extension paces the read (its timers aren't rationed) and keeps every batch as it arrives.
// op "init": find Facebook's load-more code and the group; "page": ask for one batch; "collect": hand back the posts.
async function fbStep(o) {
  const req = (n) => { try { return window.require(n); } catch (e) { return null; } };
  const QN = "GroupsCometFeedRegularStoriesPaginationQuery.graphql";
  if (o.op === "init") {
    if (/\/login|checkpoint/.test(location.pathname)) return { error: "not signed in to Facebook" };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let rr = null, env = null, q = null, asked = false;
    for (let i = 0; i < 30 && !(rr && env && q); i++) {
      rr = req("relay-runtime"); env = req("CometRelayEnvironment"); q = req(QN);
      if (!q && !asked && i >= 4) { asked = true; try { const bl = req("Bootloader"); if (bl && bl.loadModules) bl.loadModules([QN], () => {}, "ChimeIn"); } catch (e) {} }
      if (!(rr && env && q)) await sleep(500);
    }
    if (!(rr && rr.fetchQuery && env && q)) return { error: "Facebook's page didn't offer its load-more code (" + [rr ? "" : "relay", env ? "" : "env", q ? "" : "query", "tab " + document.visibilityState].filter(Boolean).join(", ") + ")" };
    let gid = /^\d+$/.test(String(o.group_id || "")) ? String(o.group_id) : "";
    if (!gid) { const m = /\/groups\/(\d+)/.exec(location.pathname); if (m) gid = m[1]; }
    if (!gid) for (const sc of document.querySelectorAll('script[type="application/json"]')) { const m = /"groupID":"(\d+)"/.exec(sc.textContent); if (m) { gid = m[1]; break; } }
    if (!gid) return { error: "couldn't find the group's number on the page" };
    const st = { rr, env, q, gid, raw: [], seen: 0, byId: new Map(), cursor: null, done: false, pages: 0, oldRun: 0, stopDays: +o.stop_days || 0, max: Math.min(+o.max || 40, 80) };
    st.oo = XMLHttpRequest.prototype.open; st.os = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__ciu = u; return st.oo.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () { if (String(this.__ciu || "").includes("/api/graphql")) this.addEventListener("load", () => { try { st.raw.push(this.responseText); } catch (e) {} }); return st.os.apply(this, arguments); };
    window.__ciFb = st;
    return { ok: true };
  }
  const st = window.__ciFb;
  if (!st) return { error: "lost", lost: true };
  const now = Date.now() / 1000;
  if (o.op === "page") {
    if (st.done) return { done: true, n: st.byId.size };
    const firstText = (x, d, own) => { if (!x || typeof x !== "object" || d > 40) return ""; if (x.message && typeof x.message.text === "string" && x.message.text) return x.message.text; for (const k in x) { if ((own && k === "attached_story") || k === "feedback" || k === "comments") continue; const t = firstText(x[k], d + 1, own); if (t) return t; } return ""; };
    const comments = (x, d) => { if (!x || typeof x !== "object" || d > 40) return -1; if (typeof x.total_comment_count === "number") return x.total_comment_count; if (x.comments && typeof x.comments.total_count === "number") return x.comments.total_count; if (x.comment_rendering_instance && x.comment_rendering_instance.comments && typeof x.comment_rendering_instance.comments.total_count === "number") return x.comment_rendering_instance.comments.total_count; let b = -1; for (const k in x) { if (k === "attached_story") continue; const n = comments(x[k], d + 1); if (n > b) b = n; } return b; };
    const walk = (x, d, inStory) => {
      if (!x || typeof x !== "object" || d > 80) return;
      if (Array.isArray(x)) { for (const y of x) walk(y, d + 1, inStory); return; }
      if (!inStory && x.__typename === "Story" && x.post_id && typeof x.creation_time === "number") {
        const p = st.byId.get(x.post_id) || { id: x.post_id };
        p.time = x.creation_time;
        const link = String(x.permalink_url || x.url || ""); if (/\/(posts|permalink)\//.test(link)) p.link = link.slice(0, 400);
        const a = Array.isArray(x.actors) && x.actors[0]; if (a && a.name) p.author = String(a.name).slice(0, 120);
        const t = firstText(x, 0, true) || firstText(x, 0, false); if (t && t.length > (p.text || "").length) p.text = t.slice(0, 4000);
        const c = comments(x, 0); if (c >= 0) p.cc = Math.max(p.cc || 0, c);
        st.byId.set(x.post_id, p);
        for (const k in x) if (k !== "attached_story") walk(x[k], d + 1, true);
        return;
      }
      for (const k in x) walk(x[k], d + 1, inStory);
    };
    const vars = { count: 3, cursor: st.cursor, feedLocation: "GROUP", feedType: "DISCUSSION", feedbackSource: 0, filterTopicId: null, focusCommentID: null, id: st.gid, privacySelectorRenderLocation: "COMET_STREAM", referringStoryRenderLocation: null, renderLocation: "group", scale: 2, sortingSetting: "CHRONOLOGICAL", stream_initial_count: 1, useDefaultActor: false, youthIntegrityHostID: st.gid };
    const before = st.raw.length;
    try { await st.rr.fetchQuery(st.env, st.q, vars, { fetchPolicy: "network-only" }).toPromise(); }
    catch (e) { st.done = true; return { error: "Facebook said no: " + String((e && e.message) || e).slice(0, 120), n: st.byId.size }; }
    // Facebook's answer can finish before our copy of it arrives: give it a moment.
    for (let w = 0; w < 10 && st.raw.length === before; w++) await new Promise((r) => setTimeout(r, 300));
    st.pages++;
    const n0 = st.byId.size;
    let next = null, more = false;
    for (const chunk of st.raw.slice(st.seen)) for (const line of chunk.split("\n")) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; }
      walk(j, 0, false);
      const d0 = j && j.data;
      const pi = (d0 && d0.node && d0.node.group_feed && d0.node.group_feed.page_info) || (Array.isArray(j && j.path) && j.path.includes("group_feed") && !j.path.includes("comments") && d0 && d0.page_info) || null;
      if (pi && pi.end_cursor) { next = pi.end_cursor; if (pi.has_next_page) more = true; }
    }
    st.seen = st.raw.length;
    for (const p of Array.from(st.byId.values()).slice(n0)) st.oldRun = st.stopDays && (now - p.time) / 86400 > st.stopDays ? st.oldRun + 1 : 0;
    if ((st.stopDays && st.oldRun >= 3) || !next || !more || next === st.cursor || st.byId.size >= st.max) st.done = true;
    st.cursor = next;
    return { n: st.byId.size, done: st.done, pages: st.pages };
  }
  if (o.op === "collect") {
    try { XMLHttpRequest.prototype.open = st.oo; XMLHttpRequest.prototype.send = st.os; } catch (e) {}
    const age = (t) => { const x = Math.max(0, now - t); return x < 3600 ? Math.max(1, Math.round(x / 60)) + "m" : x < 86400 ? Math.round(x / 3600) + "h" : Math.floor(x / 86400) + "d"; };
    const posts = Array.from(st.byId.values()).sort((a, b) => b.time - a.time).slice(0, 80).map((p) => ({ ...p, text: p.text || "", age: age(p.time) }));
    return { url: location.href, title: document.title, text: "", posts, fbdata: { ok: posts.length > 0, pages: st.pages, stepped: true, ...(posts.length ? {} : { error: "Facebook's answers had no posts (" + st.pages + " pages)" }) } };
  }
  return { error: "unknown step" };
}

async function readFbData(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const budget = Math.min(Math.max(+o.budget || 90000, 15000), 110000);
  const max = Math.min(+o.max || 40, 80);
  const stopDays = +o.stop_days || 0;
  const pause = Array.isArray(o.pause) ? o.pause : [2500, 4500];
  const out = { url: location.href, title: document.title, text: "", posts: [], fbdata: { ok: false, pages: 0 } };
  const fail = (why) => { out.fbdata.error = why; return out; };
  if (/\/login|checkpoint/.test(location.pathname)) return fail("not signed in to Facebook");
  const req = (n) => { try { return window.require(n); } catch (e) { return null; } };
  let rr = null, env = null, q = null;
  const QN = String(o.query || "GroupsCometFeedRegularStoriesPaginationQuery.graphql");
  let asked = false;
  for (let i = 0; i < 40 && !(rr && env && q); i++) {
    rr = req("relay-runtime"); env = req("CometRelayEnvironment"); q = req(QN);
    // A tab in the background isn't drawn, so Facebook may not have loaded this code yet: ask its own loader for it.
    if (!q && !asked && i >= 4) { asked = true; try { const bl = req("Bootloader"); if (bl && bl.loadModules) bl.loadModules([QN], () => {}, "ChimeIn"); } catch (e) {} }
    if (!(rr && env && q)) await sleep(500);
  }
  if (!(rr && rr.fetchQuery && env && q)) return fail("Facebook's page didn't offer its load-more code (" + [rr ? "" : "relay", env ? "" : "env", q ? "" : "query", "tab " + document.visibilityState, window.require ? "" : "no require"].filter(Boolean).join(", ") + ")");
  let gid = /^\d+$/.test(String(o.group_id || "")) ? String(o.group_id) : "";
  if (!gid) { const m = /\/groups\/(\d+)/.exec(location.pathname); if (m) gid = m[1]; }
  if (!gid) for (const sc of document.querySelectorAll('script[type="application/json"]')) { const m = /"groupID":"(\d+)"/.exec(sc.textContent); if (m) { gid = m[1]; break; } }
  if (!gid) return fail("couldn't find the group's number on the page");
  // Facebook's answers, as they arrive (the page's own requests are left untouched).
  const raw = [];
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__ciu = u; return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () { if (String(this.__ciu || "").includes("/api/graphql")) this.addEventListener("load", () => { try { raw.push(this.responseText); } catch (e) {} }); return os.apply(this, arguments); };
  const byId = new Map();
  const now = Date.now() / 1000;
  // The post's own words first; for a shared post with none, the shared post's words.
  const firstText = (o2, d, own) => {
    if (!o2 || typeof o2 !== "object" || d > 40) return "";
    if (o2.message && typeof o2.message.text === "string" && o2.message.text) return o2.message.text;
    for (const k in o2) { if ((own && k === "attached_story") || k === "feedback" || k === "comments") continue; const t = firstText(o2[k], d + 1, own); if (t) return t; }
    return "";
  };
  const comments = (o2, d) => {
    if (!o2 || typeof o2 !== "object" || d > 40) return -1;
    for (const k of ["total_comment_count"]) if (typeof o2[k] === "number") return o2[k];
    if (o2.comments && typeof o2.comments.total_count === "number") return o2.comments.total_count;
    if (o2.comment_rendering_instance && o2.comment_rendering_instance.comments && typeof o2.comment_rendering_instance.comments.total_count === "number") return o2.comment_rendering_instance.comments.total_count;
    let best = -1;
    for (const k in o2) { if (k === "attached_story") continue; const n = comments(o2[k], d + 1); if (n > best) best = n; }
    return best;
  };
  const walk = (o2, d, inStory) => {
    if (!o2 || typeof o2 !== "object" || d > 80) return;
    if (Array.isArray(o2)) { for (const x of o2) walk(x, d + 1, inStory); return; }
    if (!inStory && o2.__typename === "Story" && o2.post_id && typeof o2.creation_time === "number") {
      const p = byId.get(o2.post_id) || { id: o2.post_id };
      p.time = o2.creation_time;
      const link = String(o2.permalink_url || o2.url || "");
      if (/\/(posts|permalink)\//.test(link)) p.link = link.slice(0, 400);
      const a = Array.isArray(o2.actors) && o2.actors[0];
      if (a && a.name) p.author = String(a.name).slice(0, 120);
      const t = firstText(o2, 0, true) || firstText(o2, 0, false); if (t && t.length > (p.text || "").length) p.text = t.slice(0, 4000);
      const c = comments(o2, 0); if (c >= 0) p.cc = Math.max(p.cc || 0, c);
      byId.set(o2.post_id, p);
      for (const k in o2) if (k !== "attached_story") walk(o2[k], d + 1, true);
      return;
    }
    for (const k in o2) walk(o2[k], d + 1, inStory);
  };
  const vars = (cursor) => ({ count: 3, cursor, feedLocation: "GROUP", feedType: "DISCUSSION", feedbackSource: 0, filterTopicId: null, focusCommentID: null, id: gid, privacySelectorRenderLocation: "COMET_STREAM", referringStoryRenderLocation: null, renderLocation: "group", scale: 2, sortingSetting: "CHRONOLOGICAL", stream_initial_count: 1, useDefaultActor: false, youthIntegrityHostID: gid, ...(o.vars && typeof o.vars === "object" ? o.vars : {}) });
  let cursor = null, oldRun = 0;
  try {
    // A background tab runs slower and a request can stall there (14 Dec: the whole read ran past the tab's limit and
    // everything was lost). Each request gets 20 s, and the loop stops 25 s before the budget so what was read comes back.
    for (let page = 0; page < 30 && byId.size < max && Date.now() - t0 < budget - 25000; page++) {
      const before = raw.length;
      try { await Promise.race([rr.fetchQuery(env, q, vars(cursor), { fetchPolicy: "network-only" }).toPromise(), new Promise((_, rej) => setTimeout(() => rej(new Error("no answer in 20 s")), 20000))]); }
      catch (e) { if (!page) return fail("Facebook said no: " + String((e && e.message) || e).slice(0, 120)); out.fbdata.stopped = String((e && e.message) || e).slice(0, 80); break; }
      await sleep(600);
      const fresh = raw.slice(before);
      out.fbdata.pages++;
      const n0 = byId.size;
      let next = null, more = false;
      for (const chunk of fresh) for (const line of chunk.split("\n")) {
        if (!line.trim()) continue;
        let j; try { j = JSON.parse(line); } catch (e) { continue; }
        walk(j, 0, false);
        // The feed's own bookmark (not a comment thread's): data.node.group_feed.page_info, or a streamed piece
        // whose path ends at group_feed.
        const d0 = j && j.data;
        const pi = (d0 && d0.node && d0.node.group_feed && d0.node.group_feed.page_info) || (Array.isArray(j && j.path) && j.path[j.path.length - 1] === "group_feed" && d0 && d0.page_info) || (Array.isArray(j && j.path) && j.path.includes("group_feed") && !j.path.includes("comments") && d0 && d0.page_info) || null;
        if (pi && pi.end_cursor) { next = pi.end_cursor; if (pi.has_next_page) more = true; }
      }
      // Newest first: a few posts in a row older than wanted means the rest are older too.
      const added = Array.from(byId.values()).slice(n0);
      for (const p of added) oldRun = stopDays && (now - p.time) / 86400 > stopDays ? oldRun + 1 : 0;
      if ((stopDays && oldRun >= 3) || !next || !more || next === cursor) break;
      cursor = next;
      await sleep(pause[0] + Math.random() * Math.max(0, pause[1] - pause[0]));
    }
  } finally {
    XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os;
  }
  const age = (t) => { const s = Math.max(0, now - t); return s < 3600 ? Math.max(1, Math.round(s / 60)) + "m" : s < 86400 ? Math.round(s / 3600) + "h" : Math.floor(s / 86400) + "d"; };
  out.posts = Array.from(byId.values()).sort((a, b) => b.time - a.time).slice(0, 80).map((p) => ({ ...p, text: p.text || "", age: age(p.time) }));
  if (!out.posts.length) return fail("Facebook's answers had no posts (" + out.fbdata.pages + " pages" + (out.fbdata.stopped ? "; " + out.fbdata.stopped : "") + ")");
  out.fbdata.ok = true;
  out.fbdata.ms = Date.now() - t0;
  return out;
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
  let ed = null, note = "";
  // 0.8.1 (EXT-BACKLOG #1): a reply to someone's comment goes UNDER that comment, tagged. Facebook labels comments
  // "Comment by <name> …" / "Reply by <name> to …"; its Reply button opens a box that already tags the person.
  const rt = o.reply_to && o.reply_to.name ? o.reply_to : null;
  if (rt) {
    const nm = norm(rt.name), first = nm.split(" ")[0], words = norm(rt.text).slice(0, 30);
    const findTarget = () => {
      const arts = Array.from(document.querySelectorAll('[role="article"]')).filter(visible);
      const lab = (a) => norm(a.getAttribute("aria-label"));
      let c = arts.filter((a) => lab(a).startsWith("comment by " + nm) || lab(a).startsWith("reply by " + nm) || lab(a).startsWith("commento di " + nm) || lab(a).startsWith("risposta di " + nm));
      if (!c.length) c = arts.filter((a) => lab(a) && lab(a).includes(nm));
      return c.find((a) => words && norm(a.innerText).includes(words)) || c[0] || null;
    };
    let target = findTarget();
    // Not on screen yet: open more comments (only expands the list), up to 3 times.
    for (let i = 0; i < 3 && !target; i++) {
      const more = Array.from(document.querySelectorAll('[role="button"]')).filter(visible).find((b) => /^(view more comments|view all \d+ replies|view \d+ more comments|altri commenti|visualizza altri commenti)/i.test((b.innerText || "").trim()));
      if (!more) break;
      more.click(); await sleep(1500);
      target = findTarget();
    }
    const replyBtn = target && Array.from(target.querySelectorAll('[role="button"]')).find((b) => /^(reply|rispondi|responder|répondre|antworten)$/i.test((b.innerText || "").trim()));
    if (replyBtn) {
      const before = new Set(document.querySelectorAll('div[role="textbox"][contenteditable="true"]'));
      target.scrollIntoView({ block: "center" });
      replyBtn.click();
      for (let i = 0; i < 12 && !ed; i++) {
        await sleep(400);
        const a = document.activeElement;
        if (a && a.getAttribute && a.getAttribute("role") === "textbox" && a.isContentEditable) ed = a;
        else ed = Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"]')).find((b) => !before.has(b) && visible(b)) || null;
      }
      if (ed && !norm(ed.innerText).includes(first)) {
        // Not tagged by Facebook: type @first-name and pick the person from Facebook's own suggestions.
        ed.focus();
        document.execCommand("insertText", false, "@" + rt.name.split(" ")[0]);
        let opt = null;
        for (let i = 0; i < 10 && !opt; i++) {
          await sleep(300);
          opt = Array.from(document.querySelectorAll('[role="listbox"] [role="option"], ul[role="listbox"] li')).filter(visible).find((x) => norm(x.innerText).includes(nm)) || null;
        }
        if (opt) { for (const t of ["mousedown", "mouseup", "click"]) opt.dispatchEvent(new MouseEvent(t, { bubbles: true })); await sleep(500); }
        else {
          // Remove the typed "@First" in one go (Facebook's editor ignores most single deletes in a row).
          try { const sl = window.getSelection(); for (let k = 0; k < rt.name.split(" ")[0].length + 1; k++) sl.modify("extend", "backward", "character"); document.execCommand("delete", false); } catch (e) {}
          note = "posted without a tag (Facebook didn't suggest " + rt.name + ")";
        }
      }
      if (ed) {
        // Put the cursor at the end, after the tag.
        try { const rg = document.createRange(); rg.selectNodeContents(ed); rg.collapse(false); const sl = window.getSelection(); sl.removeAllRanges(); sl.addRange(rg); } catch (e) {}
      }
    }
    if (!ed) note = "posted as a comment on the post: couldn't find " + rt.name + "'s comment to reply under";
  }
  for (const sel of ed ? [] : o.open || []) { const b = Array.from(document.querySelectorAll(sel)).find(visible); if (b) { b.click(); await sleep(800); break; } }
  for (let i = 0; i < 40 && !ed; i++) {
    for (const sel of o.editors || []) { const f = Array.from(document.querySelectorAll(sel)).filter(visible); if (f.length) { ed = f[0]; break; } }
    if (!ed) await sleep(500);
  }
  if (!ed) return { posted: false, error: /log ?in|sign ?in|accedi/i.test(document.body.innerText.slice(0, 3000)) ? "not signed in in this browser" : "couldn't find the comment box" };
  ed.scrollIntoView({ block: "center" });
  if (!rt || note) { ed.focus(); ed.click(); }
  else ed.focus();
  await sleep(500);
  // Instagram swaps its comment box for a new one when it's clicked (11 Dec: the old box left the page and the text
  // went into the new one, so the check read an empty box): type into, and check, the box that now has the focus.
  const act = document.activeElement;
  if (act && act !== ed && (act.tagName === "TEXTAREA" || act.isContentEditable)) ed = act;
  else if (!document.contains(ed)) { for (const sel of o.editors || []) { const f = Array.from(document.querySelectorAll(sel)).filter(visible); if (f.length) { ed = f[0]; ed.focus(); break; } } }
  document.execCommand("insertText", false, text);
  await sleep(700);
  if (!document.contains(ed) && document.activeElement && (document.activeElement.tagName === "TEXTAREA" || document.activeElement.isContentEditable)) ed = document.activeElement;
  // Whichever box holds the text now is the one to check and send from; none does (the reading window isn't the
  // focused window, so typing can miss): put the text into the current box the way a paste does, once.
  const boxes = () => (o.editors || []).flatMap((sel) => Array.from(document.querySelectorAll(sel)).filter(visible));
  const valOf = (e) => (e.tagName === "TEXTAREA" ? e.value : e.innerText);
  const want = norm(text).slice(0, 40);
  let hit = boxes().find((e) => norm(valOf(e)).includes(want));
  if (!hit) {
    const b = boxes()[0];
    if (b && b.tagName === "TEXTAREA") {
      b.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(b, text);
      b.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(700);
      hit = boxes().find((e) => norm(valOf(e)).includes(want));
    }
  }
  if (hit) ed = hit;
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
    if (!box.includes(snip.slice(0, 30)) && norm(document.body.innerText).includes(snip)) return { posted: true, note: note || undefined };
  }
  return { posted: false, error: "submitted but couldn't see the reply appear; check the post before trying again" };
}

const COMMENT_CHANNELS = ["facebook", "instagram", "skool"];
async function doComment(job, ch) {
  if (!COMMENT_CHANNELS.includes(ch.id)) return { ok: false, error: "posting isn't allowed on " + ch.label };
  if (!job.approved_item) return { ok: false, error: "posting needs an approved item" };
  const res = await harvestInTab(job.url, postComment, 60000, true, "ISOLATED", [{ text: job.text, editors: job.editors || [], open: job.open || [], submit: job.submit || "", submit_text: job.submit_text || [], reply_to: job.reply_to && typeof job.reply_to === "object" ? job.reply_to : null }], !!job.wide); // wide (0.8.2): Instagram's desktop layout has the comment box
  const r = res && typeof res === "object" && !Array.isArray(res) ? res : { posted: false, error: "no answer from the page" };
  return { ok: !!r.posted, posted: !!r.posted, already: !!r.already, note: r.note || undefined, error: r.error || undefined, status: 200, url: job.url, channel: ch.id };
}

async function doPage(job, ch) {
  // Facebook (and LinkedIn's feed) only load posts in a visible window; the server can ask for one per job.
  // no_window (0.8.3, 14 Dec): never open a window to read; a page that can't be read in a background tab is skipped.
  const visible = (ch.id === "facebook" || !!job.visible) && !job.no_window;
  const maxMs = Math.min(job.max_ms || 60000, 120000);
  // fbdata (0.8.3): a Facebook group read from Facebook's own data in a background tab (no window, no scrolling).
  // If that doesn't work, the same job is read the old way below, and the reason travels with the result.
  let fbErr = "";
  if (ch.id === "facebook" && job.fbdata && typeof job.fbdata === "object") {
    let r1 = null;
    try { r1 = await withHiddenTab(job.url, Math.max(maxMs, 150000), (tabId, until) => fbStepped(tabId, until, job.fbdata)); } catch (e) { fbErr = String((e && e.message) || e).slice(0, 500); }
    if (r1 && r1.fbdata && r1.fbdata.ok) return { ok: true, status: 200, url: r1.url || job.url, body: JSON.stringify(r1).slice(0, MAX_BYTES), channel: ch.id };
    fbErr = fbErr || (r1 && r1.fbdata && r1.fbdata.error) || "no answer from the page";
    if (!job.posts || job.no_window) return { ok: false, error: "Facebook data: " + fbErr, channel: ch.id };
  }
  // ytdata (0.8.5): YouTube Studio's comments list from Studio's own data in a background tab (never a window).
  if (ch.id === "youtube" && job.ytdata && typeof job.ytdata === "object") {
    let r3 = null, ytErr = "";
    try { r3 = await harvestInTab(job.url, readYtStudio, maxMs, false, "MAIN", [{ path: String(job.ytdata.path || ""), fields: job.ytdata.fields || {}, max: job.ytdata.max || 50 }]); } catch (e) { ytErr = String((e && e.message) || e).slice(0, 300); }
    const r = r3 && typeof r3 === "object" && !Array.isArray(r3) ? r3 : { ytdata: { ok: false, error: ytErr || "no answer from the page" } };
    if (ytErr && r.ytdata && !r.ytdata.error) r.ytdata.error = ytErr;
    const tooMany = /\b429\b|too many requests/i.test(String((r.ytdata && r.ytdata.error) || ""));
    return { ok: true, status: tooMany ? 429 : 200, url: r.url || job.url, body: JSON.stringify({ ...r, hidden: true }).slice(0, MAX_BYTES), channel: ch.id };
  }
  // igdata (0.8.3): Instagram from its own data in a background tab; the old way below only if that didn't work.
  let igErr = "";
  if (ch.id === "instagram" && job.igdata && typeof job.igdata === "object") {
    let r2 = null;
    try { r2 = await harvestInTab(job.url, readIgData, maxMs, false, "MAIN", [{ ...job.igdata }]); } catch (e) { igErr = String((e && e.message) || e).slice(0, 300); }
    if (r2 && r2.igdata && r2.igdata.ok) return { ok: true, status: 200, url: r2.url || job.url, body: JSON.stringify({ ...r2, hidden: true }).slice(0, MAX_BYTES), channel: ch.id };
    igErr = igErr || (r2 && r2.igdata && r2.igdata.error) || "no answer from the page";
  }
  // posts (0.8.0): collect posts while scrolling, inside a budget that ends before the tab's own time limit.
  const args = [{ scrolls: Math.min(job.scrolls || 0, 15), wait: job.wait || 0, html: !!job.html, links: !!job.links, pick: job.pick || null, posts: job.posts && typeof job.posts === "object" ? job.posts : null, budget: maxMs - 12000, data: !!job.data, root: job.root ? String(job.root).slice(0, 80) : "" }];
  // try_hidden (0.8.3, e.g. Messenger's inbox): read in a background tab first; the small window only if the page
  // came back empty there (no text, or none of the links the server asked for).
  let hiddenTry = null;
  if (job.try_hidden && (visible || job.no_window)) {
    let h = null, herr = "";
    try { h = await harvestInTab(job.url, readPage, maxMs, false, "ISOLATED", args, !!job.wide); } catch (e) { herr = String((e && e.message) || e).slice(0, 160); }
    const want = job.try_hidden && typeof job.try_hidden === "string" ? job.try_hidden : "";
    const good = h && typeof h === "object" && String(h.text || "").length >= 200 && (!want || (Array.isArray(h.links) && h.links.some((l) => String(l[0] || "").includes(want))));
    if (good) return { ok: true, status: 200, url: h.url || job.url, body: JSON.stringify({ ...h, hidden: true }).slice(0, MAX_BYTES), channel: ch.id };
    // Why the window was needed, for the run log (14 Dec).
    hiddenTry = { len: h && typeof h === "object" ? String(h.text || "").length : -1, links: h && Array.isArray(h.links) ? h.links.length : -1, error: herr };
    if (job.no_window) return { ok: false, error: "couldn't read this page without a window (background tab gave " + hiddenTry.len + " characters" + (herr ? "; " + herr : "") + ")", channel: ch.id };
  }
  const res = await harvestInTab(job.url, readPage, maxMs, visible, "ISOLATED", args, !!job.wide);
  // 0.8.1: too big to send whole? Drop what matters least first (data blocks, then HTML, then links), so the page text
  // and the posts always arrive as readable JSON instead of being cut mid-way.
  const r0 = res && typeof res === "object" && !Array.isArray(res) ? res : {};
  if (fbErr) r0.fbdata = { ok: false, error: fbErr, fell_back: true };
  if (hiddenTry) r0.hidden_try = hiddenTry; else if (job.try_hidden) r0.hidden = false;
  if (igErr) r0.igdata = { ok: false, error: igErr, fell_back: true };
  let body = JSON.stringify(r0);
  for (const k of ["data", "html", "links"]) {
    if (body.length <= MAX_BYTES) break;
    if (k === "links" && Array.isArray(r0.links)) r0.links = r0.links.slice(0, 300); else delete r0[k];
    body = JSON.stringify(r0);
  }
  if (body.length > MAX_BYTES && typeof r0.text === "string") { r0.text = r0.text.slice(0, 200000); body = JSON.stringify(r0); }
  return { ok: true, status: 200, url: r0.url || job.url, body: body.slice(0, MAX_BYTES), cut: body.length > MAX_BYTES, channel: ch.id };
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
