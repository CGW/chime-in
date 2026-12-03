// One entry per channel. Each one only knows how to: tell if you're signed in, and (where it can)
// list the groups you're in. Finding posts and posting come in the next build, as one module per channel.
// If a platform changes its pages, the fix goes here and nowhere else.

export const CHANNELS = [
  {
    id: "skool", label: "Skool", mark: "S", groupWord: "communities",
    origins: ["https://www.skool.com/*", "https://skool.com/*", "https://api2.skool.com/*"],
    cookies: [{ url: "https://www.skool.com", name: "auth_token" }, { url: "https://skool.com", name: "auth_token" }],
    signIn: "https://www.skool.com/login",
  },
  {
    id: "facebook", label: "Facebook", mark: "f", groupWord: "groups",
    origins: ["https://www.facebook.com/*"],
    cookies: [{ url: "https://www.facebook.com", name: "c_user" }],
    signIn: "https://www.facebook.com/",
    opensTab: true,
  },
  {
    id: "instagram", label: "Instagram", mark: "IG", groupWord: null,
    origins: ["https://www.instagram.com/*"],
    cookies: [{ url: "https://www.instagram.com", name: "sessionid" }],
    signIn: "https://www.instagram.com/accounts/login/",
  },
  {
    id: "linkedin", label: "LinkedIn", mark: "in", groupWord: null,
    origins: ["https://www.linkedin.com/*"],
    cookies: [{ url: "https://www.linkedin.com", name: "li_at" }],
    signIn: "https://www.linkedin.com/login",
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

// Skool: every signed-in page carries the communities you're in, in the page data
// (pageProps.self.allGroups; measured in the Skoolgrades extension). We try a few light pages.
async function skoolGroups() {
  const pages = ["https://www.skool.com/settings?t=communities", "https://www.skool.com/settings", "https://www.skool.com/"];
  let lastErr = "no_data";
  for (const u of pages) {
    try {
      const r = await fetch(u, { credentials: "include", redirect: "follow" });
      if (!r.ok) { lastErr = "http_" + r.status; continue; }
      const html = await r.text();
      const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) { lastErr = "no_page_data"; continue; }
      const data = JSON.parse(m[1]);
      const groups = findKey(data, "allGroups");
      if (!Array.isArray(groups)) { lastErr = "no_groups_in_page"; continue; }
      return groups.map((g) => {
        let meta = g && g.metadata;
        if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = {}; } }
        meta = meta || {};
        return {
          id: String(g.id || g.name || ""),
          name: String(meta.displayName || g.displayName || g.name || ""),
          url: g.name ? "https://www.skool.com/" + g.name : "",
          members: Number(meta.totalMembers || g.totalMembers || 0) || 0,
        };
      }).filter((g) => g.id && g.name);
    } catch (e) { lastErr = String(e && e.message || e); }
  }
  throw new Error("skool: " + lastErr);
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
async function facebookGroups() {
  const tab = await chrome.tabs.create({ url: "https://www.facebook.com/groups/joins/?nav_source=tab", active: false });
  try {
    await waitForLoad(tab.id, 25000);
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: harvestFacebookGroups });
    const list = (res && res.result) || [];
    if (!list.length) throw new Error("facebook: no groups found on the page");
    return list;
  } finally {
    chrome.tabs.remove(tab.id).catch(() => {});
  }
}

function waitForLoad(tabId, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { chrome.tabs.onUpdated.removeListener(fn); reject(new Error("page took too long")); }, ms);
    function fn(id, info) {
      if (id === tabId && info.status === "complete") { clearTimeout(t); chrome.tabs.onUpdated.removeListener(fn); setTimeout(resolve, 1500); }
    }
    chrome.tabs.onUpdated.addListener(fn);
  });
}

// Runs inside the Facebook tab. Must be self-contained.
async function harvestFacebookGroups() {
  const skip = new Set(["joins", "feed", "discover", "create", "notifications", "search", "your_groups", "categories", "membership"]);
  const seen = new Map();
  for (let i = 0; i < 8; i++) {
    document.querySelectorAll('a[href*="/groups/"]').forEach((a) => {
      const m = a.href.match(/facebook\.com\/groups\/([^/?#]+)\/?(?:[?#].*)?$/);
      if (!m) return;
      const id = decodeURIComponent(m[1]);
      if (skip.has(id)) return;
      const name = (a.innerText || a.getAttribute("aria-label") || "").split("\n")[0].trim();
      if (!name || name.length > 150) return;
      const prev = seen.get(id);
      if (!prev || prev.name.length < name.length) seen.set(id, { id, name, url: "https://www.facebook.com/groups/" + id + "/" });
    });
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 1200));
  }
  return Array.from(seen.values());
}

export async function importGroups(id) {
  if (id === "skool") return skoolGroups();
  if (id === "facebook") return facebookGroups();
  return null; // Instagram and LinkedIn: no group list
}
