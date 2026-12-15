// Chime In extension: background worker.
// Thin on purpose: it connects to your Chime In account, checks which channels you're signed in to,
// imports the groups you're in, and reports to the Chime In server. It decides nothing.

import { APIS, VERSION, HEARTBEAT_MINUTES } from "./config.js";
import { CHANNELS, byId, checkSignIn, importGroups, whoAmI, accountLabel } from "./channels.js";
import { workRound } from "./work.js";

const get = (k) => chrome.storage.local.get(k);
const set = (o) => chrome.storage.local.set(o);

async function account() {
  const { api, token, email } = await get(["api", "token", "email"]);
  return api && token ? { api, token, email } : null;
}

// The server no longer knows this browser (a reset, access switched off, or the connection removed):
// start over like a fresh install. Channels off, site permissions handed back, no account.
async function forgetEverything() {
  await set({ token: "", email: "", channels: {} });
  try { await chrome.permissions.remove({ origins: CHANNELS.flatMap((c) => c.origins.concat(c.extra || [])) }); } catch (e) { /* some may not have been granted */ }
  try { chrome.action.setBadgeText({ text: "" }); } catch (e) {}
}

async function call(path, body) {
  const a = await account();
  if (!a) throw new Error("not_connected");
  // 0.8.1: never wait forever on the Chime In server either: 30 s to ask, 2 minutes to send results (a page can be
  // up to 1.5 MB on a slow connection).
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), body === undefined ? 30000 : 120000);
  const r = await fetch(a.api + path, {
    method: body === undefined ? "GET" : "POST", signal: ctl.signal,
    headers: { authorization: "Bearer " + a.token, "content-type": "application/json", "x-ci-version": VERSION },
    body: body === undefined ? undefined : JSON.stringify({ version: VERSION, ...body }),
  }).finally(() => clearTimeout(t));
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { await forgetEverything(); throw new Error("not_connected"); }
  if (!r.ok) throw new Error(data.message || data.error || "server_" + r.status);
  return data;
}

function browserName() {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "Edge";
  if (navigator.brave) return "Brave";
  return "Chrome";
}

// ---------- pairing ----------
async function pair(msg, sender) {
  const api = String(msg.api || "").replace(/\/+$/, "");
  if (!APIS.includes(api)) return { ok: false, message: "This page isn't a Chime In page." };
  const old = await account();
  const r = await fetch(api + "/ext/pair", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: msg.token, browser: browserName(), version: VERSION }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.device_token) return { ok: false, message: data.message || "This link has expired. Ask Claude for a new one." };
  if (old && old.token && old.api === api) fetch(api + "/ext/unlink", { method: "POST", headers: { authorization: "Bearer " + old.token } }).catch(() => {});
  await set({ api, token: data.device_token, email: data.email, pairedAt: Date.now() });
  // From the install page, move on to the Channels screen; the settings page (stay) keeps its tab.
  if (!msg.stay && sender && sender.tab && sender.tab.id) chrome.tabs.update(sender.tab.id, { url: api + "/setup/channels" });
  // A new connection starts empty on the server: report every channel now, and re-read the Skool list
  // (quick, no window). Facebook's list needs its small window, so the setup page asks for Recheck there.
  (async () => {
    await heartbeat();
    const ch = await channelState();
    if (ch.skool && ch.skool.enabled && ch.skool.state === "ready") await check("skool", true);
    const fb = ch.facebook || {};
    if (fb.enabled) { fb.needsRecheck = true; const all = await channelState(); all.facebook = fb; await set({ channels: all }); }
  })().catch((e) => console.warn("[Chime In] after pairing", e.message));
  return { ok: true };
}

// 0.7.0: the Channels screen is a page on the Chime In site (it changes without a new extension version).
async function channelsPage() {
  const a = await account();
  const { api } = await get("api");
  const base = (a && a.api) || (APIS.includes(api) ? api : APIS[APIS.length - 1]);
  return base + (a ? "/setup/channels" : "/setup");
}

// ---------- channels ----------
async function channelState() {
  const { channels = {} } = await get("channels");
  const out = {};
  for (const c of CHANNELS) out[c.id] = { enabled: false, state: "off", groups: 0, ...(channels[c.id] || {}) };
  return out;
}

async function report(extra = {}) {
  const channels = await channelState();
  const body = { channels: Object.fromEntries(Object.entries(channels).map(([id, c]) => [id, { enabled: c.enabled, state: c.enabled ? c.state : "off", account: c.enabled ? c.account || "" : "", home_id: c.enabled ? c.home_id || "" : "" }])), ...extra };
  let res = null;
  try { res = await call("/ext/channels", body); } catch (e) { console.warn("[Chime In] report failed", e.message); }
  if (res && res.latest) autoUpdate(String(res.latest)).catch(() => {});
}
// 0.8.4 (S759): when the server says the store has a newer version, ask Chrome for it now (at most once an hour;
// Chrome also limits how often) and install it as soon as it's downloaded (onUpdateAvailable), between reading rounds.
const newer = (a, b) => { a = String(a).split(".").map(Number); b = String(b).split(".").map(Number); for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return false; };
async function autoUpdate(latest) {
  if (!newer(latest, VERSION)) return;
  const { updAskedAt = 0 } = await get(["updAskedAt"]);
  if (Date.now() - updAskedAt < 60 * 60 * 1000) return;
  await set({ updAskedAt: Date.now() });
  try { await chrome.runtime.requestUpdateCheck(); } catch (e) { /* unpacked copies have no store to ask */ }
}

async function check(id, withGroups) {
  const ch = byId(id);
  if (!ch) return { ok: false };
  const channels = await channelState();
  const state = await checkSignIn(ch);
  const c = { ...channels[id], enabled: state !== "no_permission", state, checked: Date.now(), error: "", needsRecheck: false };
  let groups, groupsError;
  if (state === "ready") {
    const who = await whoAmI(id);
    // Facebook's name only comes with the group list: keep the last known one on a quick recheck.
    c.account = accountLabel(ch, who) || channels[id].account || "";
    // Their own profile, as Chime In ids: LinkedIn "in/<slug>", Instagram "@handle".
    c.home_id = who && who.handle ? (id === "linkedin" ? "in/" + who.handle.replace(/^@/, "") : ["instagram", "youtube", "substack"].includes(id) ? "@" + who.handle.replace(/^@/, "") : "") : channels[id].home_id || "";
  } else { c.account = ""; c.home_id = ""; }
  if (state === "ready" && withGroups && ch.groupWord) {
    try {
      const res = await importGroups(id);
      groups = res.groups || [];
      c.groups = groups.length;
      c.partial = res.target && groups.length < res.target ? res.target : 0;
      if (c.partial) c.error = "Read " + groups.length + " of your " + res.target + " " + ch.groupWord + ". Click Recheck to read the rest (it reads in a background tab: you can keep browsing).";
      if (!c.account && res.account) c.account = accountLabel(ch, res.account);
      c.read_note = res.note || ""; // 0.8.3: why the old reader was used, if it was
      groupsError = "";
    } catch (e) {
      c.error = "Couldn't read your " + ch.groupWord + " list (" + (e.message || e) + "). Click Recheck to try again, or add them yourself on the Chime In site: Targets → Add a community.";
      groupsError = c.error;
      console.warn("[Chime In]", c.error);
    }
  }
  // Save only this channel, on a fresh copy: another check or the heartbeat may have saved in the meantime,
  // and writing back the copy read before the slow network reads would undo it (Instagram kept switching off).
  const fresh = await channelState();
  fresh[id] = c;
  await set({ channels: fresh });
  // 0.8.0: up to 2,000 groups (the server keeps 2,000), and whether reading the list failed (EXT-BACKLOG #7, #9).
  const extra = {};
  if (groups) extra.groups = { [id]: groups.slice(0, 2000) };
  if (groupsError !== undefined) extra.groups_error = { [id]: groupsError };
  if (groups) extra.groups_note = { [id]: c.read_note || "" };
  await report(extra);
  return { ok: true, channel: c };
}

async function disable(id) {
  // Hand the site access back too (0.7.0: the Chime In page asks for this; no prompt needed to give it up).
  const def = byId(id);
  if (def) { try { await chrome.permissions.remove({ origins: def.origins.concat(def.extra || []) }); } catch (e) {} }
  const channels = await channelState();
  channels[id] = { ...channels[id], enabled: false, state: "off" };
  await set({ channels });
  await report();
  return { ok: true, channel: channels[id] };
}

// Settings the member chose in Claude (run days/time, caps, watch list...). The server is the source of truth.
async function syncSettings() {
  try {
    const me = await call("/ext/me");
    await set({ settings: me.settings || {}, settingsAt: Date.now() });
    return me.settings || {};
  } catch (e) { return (await get("settings")).settings || {}; }
}

// Heartbeat: tell the server we're alive and re-check sign-ins (cheap: cookie reads only).
async function heartbeat() {
  if (!(await account())) return;
  const seen = {};
  for (const c of CHANNELS) {
    if (!(await channelState())[c.id].enabled) continue;
    seen[c.id] = await checkSignIn(c);
  }
  // Only the sign-in state changes here, on a fresh copy (never switch a channel on or off from an old copy).
  const channels = await channelState();
  for (const [id, st] of Object.entries(seen)) if (channels[id].enabled) channels[id].state = st;
  await set({ channels });
  await report();
  await syncSettings();
  chrome.action.setBadgeText({ text: Object.values(channels).some((c) => c.enabled && c.state !== "ready") ? "!" : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#C2410C" });
}

// ---------- messages from the setup page, popup and install page ----------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    switch (msg && msg.type) {
      case "pair": return pair(msg, sender);
      case "state": {
        const a = await account();
        const settings = a ? await syncSettings() : {};
        const { paused = false, lastWork = null } = await get(["paused", "lastWork"]);
        return { connected: !!a, email: a ? a.email : "", api: a ? a.api : "", channels: await channelState(), settings, version: VERSION, paused, lastWork };
      }
      case "check": return check(msg.id, !!msg.groups);
      case "workNow": runWork(); return { ok: true };
      // 0.8.4 (S759, Christopher: "there should be a button that says click here to update"): the Chime In page's
      // "Update now" asks Chrome for the newest store version and installs it at once (reload). Nothing else changes:
      // sign-ins, switches and the connection are kept, as with any store update.
      case "updateNow": return updateNow();
      case "pause": await set({ paused: !!msg.paused }); return { ok: true, paused: !!msg.paused };
      case "disable": return disable(msg.id);
      // From the Chime In settings page: open the Channels screen at one channel, so they can switch it on
      // (Chrome only accepts the site permission from a click on the extension's own page).
      case "backToAccount": {
        const { backTab } = await chrome.storage.session.get("backTab").catch(() => ({}));
        if (backTab) { try { await chrome.tabs.update(backTab, { active: true }); } catch (e) {} }
        if (sender && sender.tab && sender.tab.id) setTimeout(() => chrome.tabs.remove(sender.tab.id).catch(() => {}), 300);
        return { ok: true };
      }
      case "openChannels": if (sender && sender.tab && sender.tab.id) await chrome.storage.session.set({ backTab: sender.tab.id }).catch(() => {});
        { const ids = String(msg.channel || "").split(",").filter((id) => CHANNELS.some((c) => c.id === id));
        await chrome.tabs.create({ url: await channelsPage() + (ids.length ? "#ch=" + ids.join(",") : "") }); return { ok: true }; }
      case "openSetup": if (sender && sender.tab) chrome.tabs.update(sender.tab.id, { url: await channelsPage() }); return { ok: true };
      case "channelsPage": return { url: await channelsPage() };
      case "setRunTime": await set({ runTime: String(msg.runTime || "07:30").slice(0, 5) }); return { ok: true };
      default: return { ok: false, message: "unknown" };
    }
  })().then(reply, (e) => reply({ ok: false, message: e.message || String(e) }));
  return true;
});

// ---------- updates (0.8.4) ----------
// Chrome downloads a store update by itself but installs it only when the extension is idle or Chrome restarts.
// When one is waiting and no reading round is going, install it now; "Update now" also asks Chrome to look.
let updateWaiting = "";
chrome.runtime.onUpdateAvailable.addListener((d) => {
  updateWaiting = (d && d.version) || "new";
  if (!working) setTimeout(() => chrome.runtime.reload(), 1500);
});
async function updateNow() {
  const apply = (v) => { setTimeout(() => chrome.runtime.reload(), 800); return { ok: true, status: "updating", version: v || "" }; };
  if (updateWaiting) return apply(updateWaiting);
  let r = null;
  try { r = await chrome.runtime.requestUpdateCheck(); } catch (e) { return { ok: false, status: "unavailable", version: VERSION, message: String((e && e.message) || e).slice(0, 120) }; }
  const st = (r && (r.status || r[0])) || "";
  if (st === "update_available") {
    // Chrome now downloads it; onUpdateAvailable fires when it's ready (a few seconds).
    for (let i = 0; i < 40 && !updateWaiting; i++) await new Promise((res) => setTimeout(res, 500));
    return apply(updateWaiting || (r && r.version) || "");
  }
  return { ok: true, status: st || "no_update", version: VERSION };
}

// ---------- install / startup ----------
chrome.runtime.onInstalled.addListener(async () => {
  chrome.alarms.create("heartbeat", { periodInMinutes: HEARTBEAT_MINUTES });
  chrome.alarms.create("poll", { periodInMinutes: 1 });
  // 0.8.3: after an install, store update or reload, check in now (new version, channels, sign-ins kept), so nobody
  // has to open Chime In or recheck anything for the extension to carry on (14 Dec, Christopher).
  heartbeat().catch(() => {});
  // If the install page is already open, connect it now (content scripts don't run in tabs opened before install).
  const tabs = await chrome.tabs.query({ url: APIS.flatMap((a) => [a + "/install*", a + "/account*"]) }).catch(() => []);
  for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id }, files: ["bridge.js"] }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => heartbeat());
chrome.alarms.onAlarm.addListener((a) => { if (a.name === "heartbeat") heartbeat(); if (a.name === "poll") poll(); });
// 0.6.0: reading jobs from the Chime In server (see work.js). One round at a time.
let working = false, workingSince = 0;
async function runWork() {
  // 0.8.1 watchdog: a round where nothing has finished for 6 minutes (a read that never came back) no longer blocks
  // all later work until Chrome restarts the extension (S755: 14 reads waited 15 minutes). A long round that keeps
  // finishing reads (7 Facebook groups take ~14 minutes) is left alone: lastWork.at moves after every read.
  if (working) {
    const { lastWork } = await get("lastWork");
    const beat = Math.max(workingSince, (lastWork && lastWork.at) || 0);
    if (Date.now() - beat < 6 * 60 * 1000) return;
    console.warn("[Chime In] nothing finished for 6 minutes, starting a new work round");
  }
  working = true; workingSince = Date.now();
  try { await workRound(call, await channelState()); } catch (e) { console.warn("[Chime In] work", e && e.message); }
  finally { working = false; }
  // 0.8.4: an update that arrived during the round is installed now that it's over.
  if (updateWaiting) setTimeout(() => { if (!working) chrome.runtime.reload(); }, 1500);
}
// Every minute: has Claude asked for a recheck? (one tiny request; nothing runs unless it has)
chrome.alarms.get("poll", (x) => { if (!x) chrome.alarms.create("poll", { periodInMinutes: 1 }); });
async function poll() {
  if (!(await account())) return;
  let res;
  try { res = await call("/ext/poll"); } catch { return; }
  if (res && res.work > 0) await runWork();
  const r = res && res.recheck;
  if (!r) return;
  // "Remove" on the settings page: switch these channels off here too.
  if (Array.isArray(r.disable) && r.disable.length) {
    for (const id of r.disable) if (CHANNELS.some((c) => c.id === id)) { try { await disable(id); } catch (e) {} }
    return;
  }
  const channels = await channelState();
  const ids = Array.isArray(r.channels) && r.channels.length ? r.channels : CHANNELS.filter((c) => channels[c.id] && channels[c.id].enabled).map((c) => c.id);
  for (const id of ids) { try { await check(id, !!r.groups); } catch (e) { console.warn("[Chime In] recheck", id, e && e.message); } }
  try { await call("/ext/heartbeat", {}); } catch {}
}
