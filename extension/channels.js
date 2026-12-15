// One entry per channel. Each one only knows how to: tell if you're signed in, and (where it can)
// list the groups you're in. Reading posts and posting on Skool are in work.js (0.6.0): the extension only
// fetches what the Chime In server asks for; the server reads the pages.
// If a platform changes its pages, the fix goes here and nowhere else.

export const CHANNELS = [
  {
    id: "skool", label: "Skool", mark: "S", groupWord: "communities",
    origins: ["https://www.skool.com/*", "https://skool.com/*", "https://api2.skool.com/*"],
    cookies: [{ url: "https://www.skool.com", name: "auth_token" }, { url: "https://skool.com", name: "auth_token" }],
    signIn: "https://www.skool.com/login",
    icon: "https://www.skool.com/favicon.ico",
    switchUrl: "https://www.skool.com/settings",
  },
  {
    id: "facebook", label: "Facebook", mark: "f", groupWord: "groups",
    origins: ["https://www.facebook.com/*"],
    cookies: [{ url: "https://www.facebook.com", name: "c_user" }],
    signIn: "https://www.facebook.com/",
    icon: "https://www.facebook.com/favicon.ico",
    switchUrl: "https://www.facebook.com/",
    opensTab: true,
  },
  {
    id: "instagram", label: "Instagram", mark: "IG", groupWord: null,
    origins: ["https://www.instagram.com/*"],
    cookies: [{ url: "https://www.instagram.com", name: "sessionid" }],
    signIn: "https://www.instagram.com/accounts/login/",
    icon: "icons/instagram.png",
    showAs: "handle",
    switchUrl: "https://www.instagram.com/",
  },
  {
    id: "linkedin", label: "LinkedIn", mark: "in", groupWord: null,
    origins: ["https://www.linkedin.com/*"],
    cookies: [{ url: "https://www.linkedin.com", name: "li_at" }],
    signIn: "https://www.linkedin.com/login",
    icon: "https://www.linkedin.com/favicon.ico",
    switchUrl: "https://www.linkedin.com/feed/",
  },
  {
    id: "youtube", label: "YouTube", mark: "YT", groupWord: null,
    origins: ["https://www.youtube.com/*"],
    // 0.8.4 (S759): YouTube Studio's comments list (all unanswered comments, every video and Short). Asked for when
    // YouTube is switched on; kept apart from origins so members who allowed YouTube before stay on and signed in.
    extra: ["https://studio.youtube.com/*"],
    cookies: [{ url: "https://www.youtube.com", name: "SAPISID" }, { url: "https://www.youtube.com", name: "__Secure-3PAPISID" }],
    signIn: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/",
    icon: "https://www.youtube.com/favicon.ico",
    showAs: "handle",
    switchUrl: "https://www.youtube.com/account",
  },
  {
    id: "substack", label: "Substack", mark: "S", groupWord: null,
    origins: ["https://substack.com/*"],
    cookies: [{ url: "https://substack.com", name: "substack.sid" }, { url: "https://substack.com", name: "substack.lli" }],
    signIn: "https://substack.com/sign-in",
    icon: "https://substack.com/favicon.ico",
    switchUrl: "https://substack.com/settings",
  },
];

export const byId = (id) => CHANNELS.find((c) => c.id === id);

// ready | signed_out | no_permission
export async function checkSignIn(ch) {
  const ok = await chrome.permissions.contains({ origins: ch.origins });
  if (!ok) return "no_permission";
  for (const c of ch.cookies) {
    try {
      const k = await chrome.cookies.get(c);
      if (k && k.value) return "ready";
    } catch (e) { /* ignore and try the next one */ }
  }
  return "signed_out";
}

// ---------- group lists ----------

// Skool: signed-in pages carry the communities you're in, in the page data (pageProps.self.allGroups;
// measured in the Skoolgrades extension). That list can be partial, so we also read the list Skool shows
// on Settings > Communities (in a background tab) and merge the two.
async function skoolPageData() {
  const pages = ["https://www.skool.com/settings?t=communities", "https://www.skool.com/settings", "https://www.skool.com/"];
  let lastErr = "no_data";
  for (const u of pages) {
    try {
      const r = await fetch(u, { credentials: "include", redirect: "follow" });
      if (!r.ok) { lastErr = "http_" + r.status; continue; }
      const html = await r.text();
      const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) { lastErr = "no_page_data"; continue; }
      return JSON.parse(m[1]);
    } catch (e) { lastErr = String((e && e.message) || e); }
  }
  throw new Error("skool: " + lastErr);
}

function skoolFromData(data) {
  const groups = findKey(data, "allGroups");
  if (!Array.isArray(groups)) return [];
  return groups.map((g) => {
    let meta = g && g.metadata;
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
    meta = meta || {};
    return {
      id: String(g.name || g.id || ""),
      name: String(meta.displayName || g.displayName || g.name || ""),
      url: g.name ? "https://www.skool.com/" + g.name : "",
      members: Number(meta.totalMembers || g.totalMembers || 0) || 0,
    };
  }).filter((g) => g.id && g.name);
}

// Skool's own list (Settings > Communities uses it): api2.skool.com/self/groups, 30 per page, with has_more.
async function skoolGroupsFromApi() {
  const out = [];
  for (let offset = 0, page = 0; page < 40; page++, offset += 30) {
    const r = await fetch(`https://api2.skool.com/self/groups?offset=${offset}&limit=30&prefs=false&members=true`, { credentials: "include" });
    if (!r.ok) throw new Error("skool list http_" + r.status);
    const j = await r.json();
    const arr = Array.isArray(j.groups) ? j.groups : [];
    for (const g of arr) {
      let meta = g && g.metadata;
      if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
      meta = meta || {};
      if (!g || !g.name) continue;
      let mem = meta.member;
      if (typeof mem === "string") { try { mem = JSON.parse(mem); } catch { mem = {}; } }
      const role = String((mem && mem.role) || "");
      out.push({
        id: String(g.name),
        name: String(meta.display_name || meta.displayName || g.name),
        url: "https://www.skool.com/" + g.name,
        members: Number(meta.total_members || meta.totalMembers || 0) || 0,
        // Communities they run (owner or admin): their home spaces.
        admin: /admin|owner/i.test(role) || undefined,
        about: /admin|owner/i.test(role) ? String(meta.description || "").slice(0, 400) : undefined,
      });
    }
    if (!j.has_more || arr.length === 0) break;
    await new Promise((res) => setTimeout(res, 400)); // human pace
  }
  return out;
}

async function skoolGroups() {
  try {
    const list = await skoolGroupsFromApi();
    if (list.length) return list;
  } catch (e) { console.warn("[Chime In] skool list", e.message); }
  // Fallback: the page data (can be partial).
  const list = skoolFromData(await skoolPageData());
  if (!list.length) throw new Error("skool: no communities found");
  return list;
}

// Runs inside the Skool tab. Must be self-contained.
async function harvestSkoolCommunities() {
  const reserved = new Set(["settings", "discovery", "signup", "login", "chat", "notifications", "pricing", "terms", "privacy", "affiliate", "about", "games", "careers", "legal", "create-community", "logout"]);
  const seen = new Map();
  for (let i = 0; i < 6; i++) {
    document.querySelectorAll('a[href]').forEach((a) => {
      let u; try { u = new URL(a.href); } catch { return; }
      if (!/(^|\.)skool\.com$/.test(u.hostname)) return;
      const m = u.pathname.match(/^\/([a-z0-9][a-z0-9-]{1,80})(?:\/(?:about)?)?\/?$/i);
      if (!m || reserved.has(m[1].toLowerCase()) || m[1].startsWith("@")) return;
      const name = (a.innerText || a.getAttribute("aria-label") || a.title || "").split("\n").map((x) => x.trim()).filter(Boolean)[0] || "";
      if (!name || name.length > 120) return;
      const prev = seen.get(m[1]);
      if (!prev || prev.name.length < name.length) seen.set(m[1], { id: m[1], name, url: "https://www.skool.com/" + m[1] });
    });
    const sc = document.scrollingElement || document.body;
    sc.scrollTo(0, sc.scrollHeight);
    document.querySelectorAll("*").forEach((el) => { if (el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; });
    await new Promise((r) => setTimeout(r, 1000));
  }
  return Array.from(seen.values());
}

// Background tabs aren't drawn by Chrome, so pages that load more as you scroll (Facebook) stop early.
// visible: true opens a small window in front instead (used while the member is watching setup).
const SEPIA = `html{filter:sepia(.85) saturate(.7) brightness(.98)!important}
body::before{content:"Chime In is reading this page \\2014  it closes by itself";position:fixed;z-index:2147483647;left:50%;top:10px;transform:translateX(-50%);background:#7C2D12;color:#fff;font:600 13px/1 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;padding:9px 14px;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.25);pointer-events:none}`;
// Runs inside a background tab (page world, self-contained): no sound, no playing video, no picture-in-picture.
function quietMedia() {
  if (window.__ciQuiet) return;
  window.__ciQuiet = 1;
  try { HTMLVideoElement.prototype.requestPictureInPicture = function () { return Promise.reject(new Error("off in Chime In's reading tab")); }; } catch (e) {}
  try { if (navigator.mediaSession) navigator.mediaSession.setActionHandler("enterpictureinpicture", null); } catch (e) {}
  // No pausing (14 Dec: pausing made Facebook restart its videos over and over and stalled the read); muted, and no
  // picture-in-picture, is enough to keep anything from floating onto the screen.
  const q = () => { try { document.querySelectorAll("video").forEach((v) => { try { if (!v.disablePictureInPicture) { v.disablePictureInPicture = true; v.setAttribute("disablepictureinpicture", ""); } v.muted = true; } catch (e) {} }); } catch (e) {} };
  q();
  // A light check every 2 s (a check on every page change slowed busy Facebook groups past the time limit, 14 Dec).
  setInterval(q, 2000);
}

// 0.8.3: open a muted background tab, wait for it to load, let run(tabId, until) do its reads, and close it.
export async function withHiddenTab(url, maxMs, run) {
  const tab = await chrome.tabs.create({ url, active: false });
  chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
  const quiet = () => chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", injectImmediately: true, func: quietMedia }).catch(() => {});
  const onUpd = (id, info) => { if (id === tab.id && (info.status === "loading" || info.status === "complete")) quiet(); };
  chrome.tabs.onUpdated.addListener(onUpd);
  try {
    quiet();
    await waitForLoad(tab.id, 25000);
    return await run(tab.id, Date.now() + maxMs);
  } finally {
    chrome.tabs.onUpdated.removeListener(onUpd);
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

export async function harvestInTab(url, func, maxMs = 60000, visible = false, world = "ISOLATED", args = [], wide = false) {
  let win = null, tab;
  if (visible) {
    // A window in the bottom-right corner. Facebook only lists everything when the window is big enough:
    // 380x460 read 30 of 354 groups, 280x360 zoomed to 35% also read only 30, 560x820 read all. Keep 560x820.
    // wide: Facebook shows "Groups you manage" only in its sidebar, which needs a wide window.
    const W = wide ? 1280 : 560, H = 820;
    const cur = await chrome.windows.getLastFocused().catch(() => null);
    const pos = cur && cur.width ? { left: Math.max(0, cur.left + cur.width - W - 8), top: Math.max(0, cur.top + cur.height - H - 8) } : {};
    win = await chrome.windows.create({ url, type: "popup", width: W, height: H, focused: true, ...pos });
    tab = win.tabs[0];
  } else {
    tab = await chrome.tabs.create({ url, active: false });
    // 0.8.3 (14 Dec): a background tab is muted and its videos are paused, with picture-in-picture blocked, so a
    // Facebook Live or autoplaying video never floats onto the screen or makes a sound while we read.
    chrome.tabs.update(tab.id, { muted: true }).catch(() => {});
  }
  const quiet = () => { if (!visible) chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", injectImmediately: true, func: quietMedia }).catch(() => {}); };
  quiet();
  // Chrome stops drawing a window that's covered by another app, and Facebook then stops loading more.
  // While we read, bring the small window back to the front every few seconds.
  const keep = win ? setInterval(() => chrome.windows.update(win.id, { focused: true, state: "normal" }).catch(() => {}), 4000) : null;
  // 0.8.3: where the page went while we read (each load and address, no query strings), for the error message.
  const trail = [];
  const onUpd = (id, info) => { if (id !== tab.id) return; if (info.status === "loading" || info.status === "complete") quiet(); if (info.url) trail.push(((u) => { try { const x = new URL(u); return x.hostname.replace(/^www\./, "") + x.pathname; } catch { return "?"; } })(info.url)); if (info.status === "loading") trail.push("load@" + Math.round((Date.now() - t0) / 1000) + "s"); if (info.discarded) trail.push("discarded"); };
  const t0 = Date.now();
  chrome.tabs.onUpdated.addListener(onUpd);
  try {
    await waitForLoad(tab.id, 25000);
    // Windows Chime In opens itself (Facebook, LinkedIn) are sepia-toned with a small label, so they're easy
    // to tell apart from your own browsing. Reading is unaffected.
    if (visible) chrome.scripting.insertCSS({ target: { tabId: tab.id }, css: SEPIA }).catch(() => {});
    // 0.8.3: Facebook often reloads or redirects a page once just after it opens ("Frame with ID 0 was removed", Kate
    // 12 Dec, Christopher 14 Dec). The read is then lost: wait for the page to settle and read it again, up to twice.
    const until = Date.now() + maxMs;
    for (let attempt = 0; ; attempt++) {
      try {
        const [res] = await Promise.race([
          chrome.scripting.executeScript({ target: { tabId: tab.id }, func, world, args }),
          new Promise((_, rej) => setTimeout(() => rej(new Error("reading the list took too long")), Math.max(5000, until - Date.now()))),
        ]);
        return (res && res.result) || [];
      } catch (e) {
        const moved = /Frame with ID|was removed|No frame with id|document.*unloaded|Execution context was destroyed/i.test(String((e && e.message) || e));
        if (!moved || attempt >= 2 || until - Date.now() < 20000) { const m = String((e && e.message) || e); throw new Error(m + (moved ? " [after " + (attempt + 1) + " tries; page: " + trail.slice(-12).join(" > ") + "]" : "")); }
        await new Promise((r) => setTimeout(r, 1500));
        const now = await chrome.tabs.get(tab.id).catch(() => null);
        if (!now) throw e;
        if (now.status !== "complete") await waitForLoad(tab.id, 20000).catch(() => {});
        await new Promise((r) => setTimeout(r, 1500));
        if (visible) chrome.scripting.insertCSS({ target: { tabId: tab.id }, css: SEPIA }).catch(() => {});
      }
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(onUpd);
    if (keep) clearInterval(keep);
    if (win) chrome.windows.remove(win.id).catch(() => {});
    else chrome.tabs.remove(tab.id).catch(() => {});
  }
}

function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const v of Object.values(obj)) {
    const f = findKey(v, key, depth + 1);
    if (f !== undefined) return f;
  }
  return undefined;
}

// Facebook: no data to fetch, so we open "Your groups" in a background tab for a few seconds,
// read the group links, and close it.
// 0.8.0: the reader inside the page stops itself before the 240 s limit and returns what it has (before, a big
// list could run past the limit and nothing at all came back), reads up to 2,000 groups, and when it finds none it
// says what the page showed, so the reason reaches the server (EXT-BACKLOG #7, #9).
const FB_GROUPS_MS = 240000;
// 0.8.3: the list comes from Facebook's own data first, in a background tab with no window and no scrolling (321
// groups in 33 s in testing, each with when you last visited it). Facebook's own "all joined groups" request is asked
// for page by page through the page's own code, a second or two apart. Read only. If Facebook's page doesn't offer
// that code, or the page moves away while loading (Kate, 12 Dec: "Frame with ID 0 was removed"), the old reader runs.
async function readFbGroups(o) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now(), budget = Math.min(+o.budget || 100000, 200000), max = Math.min(+o.max || 2000, 3000);
  const out = { groups: [], me: "", target: 0, data: { ok: false, pages: 0 }, diag: { url: location.href.slice(0, 200), title: document.title.slice(0, 100) } };
  if (/\/login|checkpoint/.test(location.pathname)) { out.data.error = "not signed in to Facebook"; return out; }
  const req = (n) => { try { return window.require(n); } catch (e) { return null; } };
  let rr = null, env = null, q = null;
  const QN = "GroupsCometAllJoinedGroupsSectionPaginationQuery.graphql";
  let asked = false;
  for (let i = 0; i < 40 && !(rr && env && q); i++) {
    rr = req("relay-runtime"); env = req("CometRelayEnvironment"); q = req(QN);
    // A tab in the background isn't drawn, so Facebook may not have loaded this code yet: ask its own loader for it.
    if (!q && !asked && i >= 4) { asked = true; try { const bl = req("Bootloader"); if (bl && bl.loadModules) bl.loadModules([QN], () => {}, "ChimeIn"); } catch (e) {} }
    if (!(rr && env && q)) await sleep(500);
  }
  try { const u = req("CurrentUserInitialData"); if (u && u.NAME) out.me = String(u.NAME); } catch (e) {}
  if (!(rr && rr.fetchQuery && env && q)) { out.data.error = "Facebook's page didn't offer its groups-list code (" + [rr ? "" : "relay", env ? "" : "env", q ? "" : "query", "tab " + document.visibilityState, window.require ? "" : "no require"].filter(Boolean).join(", ") + ")"; return out; }
  const raw = [];
  const oo = XMLHttpRequest.prototype.open, os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__ciu = u; return oo.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () { if (String(this.__ciu || "").includes("/api/graphql")) this.addEventListener("load", () => { try { raw.push(this.responseText); } catch (e) {} }); return os.apply(this, arguments); };
  const seen = new Map();
  let cursor = null;
  try {
    for (let page = 0; page < 200 && seen.size < max && Date.now() - t0 < budget - 20000; page++) {
      const before = raw.length;
      // Each request gets 20 s (a background tab can stall); the loop ends in time for the list to come back.
      try { await Promise.race([rr.fetchQuery(env, q, { count: 20, cursor, ordering: ["viewer_added"], scale: 2 }, { fetchPolicy: "network-only" }).toPromise(), new Promise((_, rej) => setTimeout(() => rej(new Error("no answer in 20 s")), 20000))]); }
      catch (e) { if (!page) { out.data.error = "Facebook said no: " + String((e && e.message) || e).slice(0, 120); return out; } break; }
      await sleep(400);
      out.data.pages++;
      let next = null, more = false;
      for (const chunk of raw.slice(before)) for (const line of chunk.split("\n")) {
        if (!line.trim()) continue;
        let j; try { j = JSON.parse(line); } catch (e) { continue; }
        const walk = (x, d) => {
          if (!x || typeof x !== "object" || d > 40) return;
          if (Array.isArray(x)) { for (const y of x) walk(y, d + 1); return; }
          if (x.__typename === "Group" && x.id && x.name) {
            const m = /facebook\.com\/groups\/([^/?#]+)/.exec(String(x.url || ""));
            const id = m ? decodeURIComponent(m[1]) : String(x.id);
            if (!seen.has(id)) seen.set(id, { id, name: String(x.name).slice(0, 150), url: "https://www.facebook.com/groups/" + id + "/", ...(typeof x.viewer_last_visited_time === "number" ? { last_visit: x.viewer_last_visited_time } : {}) });
          }
          if (x.page_info && x.page_info.end_cursor && x.edges) { next = x.page_info.end_cursor; more = !!x.page_info.has_next_page; }
          for (const k in x) walk(x[k], d + 1);
        };
        walk(j, 0);
      }
      if (!next || !more || next === cursor) break;
      cursor = next;
      await sleep(1200 + Math.random() * 1200);
    }
  } finally { XMLHttpRequest.prototype.open = oo; XMLHttpRequest.prototype.send = os; }
  out.groups = Array.from(seen.values()).slice(0, max);
  out.data.ok = out.groups.length > 0;
  if (!out.data.ok) out.data.error = "Facebook's data had no groups";
  out.diag.secs = Math.round((Date.now() - t0) / 1000);
  return out;
}

// 0.8.4 (S759): never a window. Facebook's own data first (a muted background tab), once more if the page moved
// ("Frame with ID 0 was removed"), then the old list reader, also in a background tab. If none of them can read
// the list hidden, say so and keep the groups we already have (the server keeps the last good list).
async function facebookGroups() {
  const URL0 = "https://www.facebook.com/groups/joins/?nav_source=tab&ordering=viewer_added";
  const moved = (e) => /Frame with ID|was removed|No frame/i.test(String((e && e.message) || e));
  const data = () => harvestInTab(URL0, readFbGroups, 150000, false, "MAIN", [{ budget: 130000, max: 2000 }]);
  let first = null;
  try { first = await data(); } catch (e) { first = { data: { error: String((e && e.message) || e).slice(0, 120) } }; if (moved(e)) { await new Promise((r) => setTimeout(r, 4000)); try { first = await data(); } catch (e2) { first = { data: { error: String((e2 && e2.message) || e2).slice(0, 120) } }; } } }
  if (first && first.data && first.data.ok) return { groups: first.groups, target: first.groups.length, account: first.me ? { name: first.me, handle: "" } : null, via: "data" };
  const why0 = (first && first.data && first.data.error) || "no answer";
  const old = () => harvestInTab(URL0, harvestFacebookGroups, FB_GROUPS_MS, false, "ISOLATED", [{ budget: FB_GROUPS_MS - 25000, max: 2000 }]);
  let res = null;
  try { res = await old(); } catch (e) { if (!moved(e)) throw e; await new Promise((r) => setTimeout(r, 4000)); res = await old(); }
  const list = (res && res.groups) || [];
  if (!list.length) {
    const d = (res && res.diag) || {};
    const why = /login|checkpoint/.test(d.url || "") ? "Facebook asked you to sign in or check your account" : d.links ? "the page had " + d.links + " group links but none in the list" : "the page showed no groups in a background tab";
    throw new Error("facebook: no groups found without opening a window (" + why + (d.title ? "; page: " + String(d.title).slice(0, 60) : "") + "; Facebook data: " + why0 + ")");
  }
  console.warn("[Chime In] Facebook groups read the old way, in a background tab. Facebook data: " + why0);
  return { groups: list, target: res.target || 0, account: res.me ? { name: res.me, handle: "" } : null, note: "Facebook data: " + why0 + " (old reader, background tab)" };
}

export function waitForLoad(tabId, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); reject(new Error("page took too long")); }, ms);
    function fn(id, info) {
      if (id === tabId && info.status === "complete") { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); setTimeout(resolve, 1500); }
    }
    chrome.tabs.onUpdated.addListener(fn);
  });
}

// Runs inside the Facebook tab. Must be self-contained.
async function harvestFacebookGroups(opts) {
  const o = opts || {};
  const t0 = Date.now(), budget = +o.budget || 215000, max = +o.max || 2000;
  const skip = new Set(["joins", "feed", "discover", "create", "notifications", "search", "your_groups", "categories", "membership"]);
  const seen = new Map();
  const target = (() => { const m = document.body.innerText.match(/groups you.ve joined \((\d[\d,.]*)\)/i); return m ? parseInt(m[1].replace(/[,.]/g, ""), 10) : 0; })();
  let still = 0, last = -1;
  // 0.8.0: stops at its own time budget (inside the tab's 240 s) and at 2,000 groups, so a long list comes back.
  for (let i = 0; i < 400 && seen.size < max && Date.now() - t0 < budget && still < (target && seen.size < target ? 12 : 5) && !(target && seen.size >= target); i++) {
    // Only the main list: the notifications panel also links to groups.
    (document.querySelector('[role="main"]') || document).querySelectorAll('a[href*="/groups/"]').forEach((a) => {
      const m = a.href.match(/facebook\.com\/groups\/([^/?#]+)\/?(?:[?#].*)?$/);
      if (!m) return;
      const id = decodeURIComponent(m[1]);
      if (skip.has(id)) return;
      const name = (a.innerText || a.getAttribute("aria-label") || "").split("\n")[0].trim();
      if (!name || name.length > 150) return;
      const prev = seen.get(id);
      if (!prev || prev.name.length < name.length) seen.set(id, { id, name, url: "https://www.facebook.com/groups/" + id + "/" });
    });
    const links = document.querySelectorAll('a[href*="/groups/"]');
    if (links.length) links[links.length - 1].scrollIntoView({ block: "end" });
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 1300));
    still = seen.size === last ? still + 1 : 0;
    last = seen.size;
  }
  let me = "";
  const html = document.documentElement.innerHTML;
  const m = html.match(/"NAME":"((?:[^"\\]|\\.)+)","SHORT_NAME"/) || html.match(/"USER_ID":"\d+","NAME":"((?:[^"\\]|\\.)+)"/);
  if (m) { try { me = JSON.parse('"' + m[1] + '"'); } catch { me = m[1]; } }
  if (!me) { const el = document.querySelector('[aria-label="Your profile"] image, [aria-label="Your profile"] img'); me = el ? (el.getAttribute("alt") || "") : ""; }
  const diag = { url: location.href.slice(0, 200), title: document.title.slice(0, 100), links: document.querySelectorAll('a[href*="/groups/"]').length, secs: Math.round((Date.now() - t0) / 1000) };
  return { groups: Array.from(seen.values()).slice(0, max), me, target, diag };
}

// Always returns { groups, account } (account may be null).
export async function importGroups(id) {
  if (id === "skool") return { groups: await skoolGroups(), account: null };
  if (id === "facebook") return facebookGroups();
  return { groups: null, account: null }; // Instagram and LinkedIn: no group list
}


// ---------- which account is signed in ----------
// Returns { name, handle } or null. Read only; never changes anything on the site.
const unescapeJson = (x) => { try { return JSON.parse('"' + x + '"'); } catch { return x; } };
async function cookieVal(url, name) { try { const c = await chrome.cookies.get({ url, name }); return c ? c.value : ""; } catch { return ""; } }

export async function whoAmI(id) {
  try {
    if (id === "skool") {
      const data = await skoolPageData();
      const self = findKey(data, "self") || data;
      const u = findObj(self, (o) => o && typeof o === "object" && (o.firstName || o.first_name) && (o.lastName !== undefined || o.last_name !== undefined)) || {};
      const first = u.firstName || u.first_name || "", last = u.lastName || u.last_name || "";
      const name = (first + " " + last).trim();
      const handle = typeof u.name === "string" && /^[a-z0-9-]+$/i.test(u.name) ? "@" + u.name : "";
      return name || handle ? { name: name || handle, handle } : null;
    }
    if (id === "facebook") {
      const r = await fetch("https://www.facebook.com/", { credentials: "include" });
      const html = await r.text();
      const m = html.match(/"NAME":"((?:[^"\\]|\\.)+)","SHORT_NAME"/) || html.match(/"USER_ID":"\d+","NAME":"((?:[^"\\]|\\.)+)"/);
      return m ? { name: unescapeJson(m[1]), handle: "" } : null;
    }
    if (id === "instagram") {
      // Inside the tab the read runs in the page's own context ("MAIN"): Instagram answers the extension's
      // separate context with a web page instead of data (seen 4 Dec 2026).
      // Instagram's own "who am I" reads. Since Dec 2026 accounts/edit/web_form_data no longer includes the
      // username, so accounts/current_user comes first. Tried from the background, then inside an Instagram
      // tab (Instagram sometimes answers only there).
      const read = async () => {
        const csrf = (typeof document !== "undefined" && (document.cookie.match(/csrftoken=([^;]+)/) || [])[1]) || "";
        const H = { "x-ig-app-id": "936619743392459", "x-requested-with": "XMLHttpRequest", ...(csrf ? { "x-csrftoken": csrf } : {}) };
        const base = typeof location !== "undefined" && /instagram\.com$/.test(location.hostname) ? "" : "https://www.instagram.com";
        const why = [];
        // 0) 0.8.4 (#15): inside an Instagram tab, the data the page was sent with. The signed-in account's id is
        // the ds_user_id cookie; its username sits next to that id in the page's own JSON (like readIgData).
        if (typeof document !== "undefined" && base === "") {
          try {
            const uid = (document.cookie.match(/ds_user_id=(\d+)/) || [])[1] || "";
            const blobs = Array.from(document.querySelectorAll('script[type="application/json"]')).map((x) => x.textContent || "");
            const pv = blobs.find((t) => t.includes('"PolarisViewer"'));
            const tryIn = (t, k) => { const w = t.slice(Math.max(0, k - 1500), k + 3000); const un = (w.match(/"username":"([A-Za-z0-9._]{1,30})"/) || [])[1]; const fn = (w.match(/"full_name":"((?:[^"\\]|\\.)*)"/) || [])[1]; let name = ""; try { name = fn ? JSON.parse('"' + fn + '"') : ""; } catch (e) { name = ""; } return un ? { username: un, name } : null; };
            if (pv) { const r0 = tryIn(pv, pv.indexOf('"PolarisViewer"')); if (r0) return r0; }
            if (uid) for (const t of blobs) for (const pat of ['"id":"' + uid + '"', '"pk":"' + uid + '"', '"pk_id":"' + uid + '"', '"viewerId":"' + uid + '"']) { const k = t.indexOf(pat); if (k >= 0) { const r1 = tryIn(t, k); if (r1) return r1; } }
            why.push("page data without username" + (uid ? "" : " (no ds_user_id)"));
          } catch (e) { why.push("page data " + String((e && e.message) || e).slice(0, 40)); }
        }
        // 1) The signed-in viewer is embedded in Instagram's own page ("PolarisViewer"). Tested 4 Dec 2026.
        try {
          const r = await fetch(base + "/accounts/edit/", { credentials: "include" });
          const html = await r.text();
          const k = html.indexOf('"PolarisViewer",[],{"data":{');
          if (k >= 0) {
            const s = html.slice(k, k + 8000);
            const un = (s.match(/"username":"([^"]+)"/) || [])[1];
            const fn = (s.match(/"full_name":"((?:[^"\\]|\\.)*)"/) || [])[1];
            let name = ""; try { name = fn ? JSON.parse('"' + fn + '"') : ""; } catch (e) { name = ""; }
            if (un) return { username: un, name };
            why.push("viewer without username");
          } else why.push("page " + r.status + " without viewer");
        } catch (e) { why.push("page " + String((e && e.message) || e).slice(0, 40)); }
        // 2) The older data endpoints, in case Instagram brings them back.
        for (const u of ["/api/v1/accounts/current_user/?edit=true", "/api/v1/accounts/edit/web_form_data/"]) {
          const tag = u.includes("current_user") ? "current_user" : "web_form_data";
          try {
            const r = await fetch(base + u, { credentials: "include", headers: H });
            const txt = await r.text();
            let j = null; try { j = JSON.parse(txt); } catch (e) { why.push(tag + " " + r.status + " not JSON"); continue; }
            const x = (j && (j.user || j.form_data)) || {};
            if (x.username) return { username: x.username, name: x.full_name || x.first_name || "" };
            why.push(tag + " " + r.status + " no username");
          } catch (e) { why.push(tag + " " + String((e && e.message) || e).slice(0, 40)); }
        }
        return { why: why.join("; ") };
      };
      let u = null, why = [];
      try { u = await read(); } catch (e) { u = { why: String(e && e.message) }; }
      if (!u || !u.username) {
        why.push("background: " + ((u && u.why) || "nothing"));
        try { u = await harvestInTab("https://www.instagram.com/", read, 30000, false, "MAIN"); } catch (e) { u = { why: String((e && e.message) || e) }; }
        if (!u || !u.username) why.push("tab: " + ((u && u.why) || "nothing"));
      }
      // Say why in the Account column instead of a silent blank, so it can be fixed.
      if (!u || !u.username) return { name: "Account not read (" + why.join(" | ").slice(0, 160) + ")", handle: "" };
      const extra = await igCounts(u.username);
      return { name: u.name || u.username, handle: "@" + u.username, extra };
    }
    if (id === "youtube") {
      // YouTube's own account switcher lists the channels on this Google sign-in; the one in use is "isSelected".
      const read = async () => {
        const r = await fetch("https://www.youtube.com/getAccountSwitcherEndpoint", { credentials: "include" });
        return (await r.text()).replace(/^\)\]\}'\s*/, "");
      };
      let raw = "";
      try { raw = await read(); } catch (e) {}
      if (!/accountName/.test(raw)) {
        try {
          raw = await harvestInTab("https://www.youtube.com/account", async () => {
            try { const r = await fetch("/getAccountSwitcherEndpoint", { credentials: "include" }); return (await r.text()).replace(/^\)\]\}'\s*/, ""); } catch (e) { return ""; }
          }, 30000);
        } catch (e) { raw = ""; }
      }
      let j = null; try { j = JSON.parse(raw); } catch (e) { return null; }
      const accts = [];
      (function walk(o, d) {
        if (!o || typeof o !== "object" || d > 25) return;
        if (o.accountName && (o.channelHandle || o.isSelected !== undefined)) accts.push(o);
        for (const v of Object.values(o)) walk(v, d + 1);
      })(j, 0);
      const txt = (x) => (x && (x.simpleText || (Array.isArray(x.runs) ? x.runs.map((r) => r.text).join("") : ""))) || "";
      const a = accts.find((x) => x.isSelected) || accts[0];
      if (!a) return null;
      const handle = txt(a.channelHandle);
      return { name: txt(a.accountName) || handle, handle, others: accts.filter((x) => x !== a).map((x) => txt(x.channelHandle) || txt(x.accountName)).filter(Boolean) };
    }
    if (id === "substack") {
      const read = async () => { const r = await fetch("https://substack.com/api/v1/user/profile/self", { credentials: "include" }); return r.ok ? r.json() : null; };
      let u = null;
      try { u = await read(); } catch (e) {}
      if (!u || !u.id) {
        try { u = await harvestInTab("https://substack.com/settings", async () => { try { const r = await fetch("/api/v1/user/profile/self", { credentials: "include" }); return r.ok ? await r.json() : null; } catch (e) { return null; } }, 30000); } catch (e) { u = null; }
      }
      if (!u || !u.id) return null;
      const handle = u.handle ? "@" + u.handle : "";
      if (!u.name && !handle) return { name: "Signed in", handle: "", extra: "no public profile yet: set your name and @handle at substack.com/settings, then Recheck" };
      return { name: u.name || handle, handle };
    }
    if (id === "linkedin") {
      const js = (await cookieVal("https://www.linkedin.com", "JSESSIONID")).replace(/"/g, "");
      if (!js) return null;
      const r = await fetch("https://www.linkedin.com/voyager/api/me", { credentials: "include", headers: { "csrf-token": js, accept: "application/vnd.linkedin.normalized+json+2.1", "x-restli-protocol-version": "2.0.0" } });
      const j = await r.json().catch(() => null);
      const p = findObj(j, (o) => o && typeof o === "object" && o.firstName && o.publicIdentifier);
      if (!p) return null;
      return { name: (p.firstName + " " + (p.lastName || "")).trim(), handle: p.publicIdentifier, extra: await linkedinCounts(p.publicIdentifier) };
    }
  } catch (e) { console.warn("[Chime In] whoAmI", id, e && e.message); }
  return null;
}

const fmt = (n) => Number(n || 0).toLocaleString("en-US");
function countsText(u) {
  return u && u.follower_count !== undefined ? `${fmt(u.follower_count)} followers ${fmt(u.following_count)} following` : "";
}
// Follower counts from the profile page's own summary ("1,065 Followers, 524 Following, …"). Tested live.
async function igCounts(username) {
  try {
    const html = await (await fetch("https://www.instagram.com/" + encodeURIComponent(username) + "/", { credentials: "include" })).text();
    const m = html.match(/([\d.,]+[KMkm]?)\s+Followers,\s+([\d.,]+[KMkm]?)\s+Following/i);
    return m ? `${m[1]} followers ${m[2]} following` : "";
  } catch { return ""; }
}

// Followers and connections from the profile page's own text ("1,430 followers", "500+ connections"). Tested live.
async function linkedinCounts(publicId) {
  const url = "https://www.linkedin.com/in/" + encodeURIComponent(publicId) + "/";
  const pick = (text) => {
    const f = text.match(/([\d.,]+[KMkm]?)\s*followers/i);
    const c = text.match(/(\d[\d,]*\+?)\s*connections/i);
    return [f ? f[1] + " followers" : "", c ? c[1] + " connections" : ""].filter(Boolean).join(" · ");
  };
  // 1) Quick: read the profile page directly.
  try {
    const out = pick(await (await fetch(url, { credentials: "include" })).text());
    if (out) return out;
  } catch (e) {}
  // 2) Fallback: LinkedIn can answer background reads with a reduced page, so read it from a background tab.
  try {
    const text = await harvestInTab(url, () => document.body ? document.body.innerText : "", 30000);
    return typeof text === "string" ? pick(text) : "";
  } catch (e) { return ""; }
}

function findObj(obj, test, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 10) return null;
  if (test(obj)) return obj;
  for (const v of Object.values(obj)) {
    const f = findObj(v, test, depth + 1);
    if (f) return f;
  }
  return null;
}

// How a channel's account reads in the UI: "Christopher Grant Ward" or "@handle" (Instagram).
export function accountLabel(ch, who) {
  if (!who) return "";
  const base = ch.showAs === "handle" && who.handle ? who.handle : who.name || who.handle || "";
  return who.extra ? `${base} · ${who.extra}` : base;
}
