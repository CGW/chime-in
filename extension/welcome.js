import { CHANNELS } from "./channels.js";
import { APIS } from "./config.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
let state = { channels: {} };
const busy = new Set();

function statusOf(ch, c) {
  if (busy.has(ch.id)) return { text: c.enabled ? (ch.opensTab ? `Reading your ${ch.groupWord} in a small ${ch.label} window. Leave it open; it closes by itself (up to a minute or two).` : "Checking…") : "Waiting for your OK…", cls: "", busy: true };
  if (!c.enabled) return { text: c.state === "no_permission" ? "Permission not given. Switch on to try again." : "Off", cls: c.state === "no_permission" ? "warn" : "" };
  if (c.state === "signed_out") return { text: `You're not signed in to ${ch.label} in this browser.`, cls: "warn", signIn: true };
  if (c.state === "ready") {
    const who = c.account ? ` as ${c.account}` : "";
    if (c.error) return { text: `Ready${who} · ` + c.error, cls: "ready", ready: true };
    if (c.needsRecheck) return { text: `Ready${who} · press Recheck to read your ${ch.groupWord} for this account`, cls: "warn", ready: true };
    if (ch.groupWord) return { text: `Ready${who} · found ${c.groups || 0} ${ch.groupWord} you're in`, cls: "ready", ready: true };
    return { text: `Ready${who}`, cls: "ready", ready: true };
  }
  return { text: "Off", cls: "" };
}

// The platform's own site icon; the letter if it doesn't load.
export function markInto(el, ch) {
  el.textContent = "";
  const img = document.createElement("img");
  img.src = ch.icon; img.alt = ""; img.width = 24; img.height = 24;
  img.addEventListener("error", () => { el.textContent = ch.mark; });
  el.appendChild(img);
}

// Opened from the settings page's "Add" button: welcome.html#ch=<id> points at one channel.
const focusList = ((location.hash.match(/^#ch=([a-z,]+)$/) || [])[1] || "").split(",").filter((id) => CHANNELS.some((c) => c.id === id));
const focusCh = focusList.length === 1 ? focusList[0] : "";
let focused = false;
// Facebook only lists everything in a visible window, so reading it opens small windows now and then.
// Say so when Facebook is switched on (in the settings page, the page shows the notice).
const FB_NOTE = "Scanning Facebook requires opening some windows in your browser. If you see small windows pop up for a moment, this is normal: Chime In is reading your groups, and they close by themselves.";
// Resolves when they click Got it (or close the notice): Facebook isn't read until then.
let fbWaiting = null;
function fbNotice() {
  if (fbWaiting) return fbWaiting;
  fbWaiting = new Promise((resolve) => {
    const done = () => { fbWaiting = null; resolve(); };
    if (EMBED) {
      // The settings page shows the notice and posts "fbok" back when they click Got it.
      const onMsg = (e) => { if (e.data && e.data.chimein === "fbok") { window.removeEventListener("message", onMsg); done(); } };
      window.addEventListener("message", onMsg);
      tellPage("fbnotice", "");
      return;
    }
    let d = document.getElementById("fbdlg");
    if (!d) {
      d = document.createElement("dialog");
      d.id = "fbdlg";
      d.style.cssText = "border:0;border-radius:16px;padding:24px 26px;max-width:440px;box-shadow:0 20px 60px rgba(28,26,23,.25);font:16px/1.5 Inter,system-ui,sans-serif;color:#1C1A17";
      d.innerHTML = '<h2 style="margin:0 0 10px;font-size:22px">Heads up</h2><p style="margin:0 0 18px"></p><div style="text-align:right"><button class="btn" type="button" style="padding:10px 18px;font-size:15px">Got it</button></div>';
      d.querySelector("p").textContent = FB_NOTE;
      d.querySelector("button").addEventListener("click", () => d.close());
      document.body.appendChild(d);
    }
    d.addEventListener("close", done, { once: true });
    try { d.showModal(); } catch (e) { d.setAttribute("open", ""); }
  });
  return fbWaiting;
}
// Several channels at once (after a reinstall): one Chrome prompt for all their sites.
async function switchOnAll(chs) {
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: chs.flatMap((ch) => ch.origins) }); } catch (e) { granted = false; }
  if (!granted) return;
  const fbOk = chs.some((ch) => ch.id === "facebook") ? fbNotice() : null;
  for (const ch of chs) { state.channels[ch.id] = { ...(state.channels[ch.id] || {}), enabled: true }; busy.add(ch.id); }
  render();
  // Facebook last, and only after they've clicked Got it.
  for (const ch of chs.slice().sort((a, b) => (a.id === "facebook") - (b.id === "facebook"))) {
    if (ch.id === "facebook" && fbOk) await fbOk;
    const r = await send({ type: "check", id: ch.id, groups: ch.id !== "facebook" });
    busy.delete(ch.id);
    if (r && r.channel) state.channels[ch.id] = r.channel;
    render();
  }
  tellPage("changed");
  if (!EMBED) setTimeout(() => send({ type: "backToAccount" }), 900);
}
// One button: switch on every channel that's off (one Allow for all their sites), then recheck every channel.
async function allOnAndRecheck(b) {
  b.disabled = true; b.textContent = "Switching on…";
  const off = CHANNELS.filter((ch) => !(state.channels[ch.id] || {}).enabled);
  let fbOk = null;
  if (off.length) {
    let granted = false;
    try { granted = await chrome.permissions.request({ origins: off.flatMap((ch) => ch.origins) }); } catch (e) { granted = false; }
    if (!granted) { b.disabled = false; b.textContent = "Switch on and recheck all"; tellPage("denied", ""); return; }
    for (const ch of off) state.channels[ch.id] = { ...(state.channels[ch.id] || {}), enabled: true };
    if (off.some((ch) => ch.id === "facebook")) fbOk = fbNotice();
  }
  b.textContent = "Checking…";
  for (const ch of CHANNELS.slice().sort((a, b) => (a.id === "facebook") - (b.id === "facebook"))) {
    if (!(state.channels[ch.id] || {}).enabled) continue;
    if (ch.id === "facebook" && fbOk) await fbOk;
    tellPage("checking", ch.id);
    const r = await send({ type: "check", id: ch.id, groups: ch.id !== "facebook" });
    if (r && r.channel) state.channels[ch.id] = r.channel;
    tellPage("changed", ch.id);
  }
  b.disabled = false; b.textContent = "Switch on and recheck all";
  tellPage("changed", "");
}
function render() {
  const list = $("list");
  list.textContent = "";
  if (ALLBTN) {
    const b = document.createElement("button");
    b.className = "btn allb"; b.type = "button"; b.textContent = "Switch on and recheck all";
    b.addEventListener("click", () => allOnAndRecheck(b));
    list.appendChild(b);
    return;
  }
  const pending = focusList.length > 1 ? CHANNELS.filter((ch) => focusList.includes(ch.id) && !(state.channels[ch.id] || {}).enabled) : [];
  if (pending.length) {
    const box = document.createElement("div");
    box.className = "ch focus";
    const p = document.createElement("p");
    p.className = "name";
    p.textContent = "Switch on " + pending.map((ch) => ch.label).join(", ") + " with one Allow";
    const b = document.createElement("button");
    b.className = "btn"; b.textContent = "Switch on all";
    b.addEventListener("click", () => switchOnAll(pending));
    box.append(p, b);
    list.appendChild(box);
  }
  for (const ch of (ONLY ? CHANNELS.filter((c) => c.id === ONLY) : CHANNELS)) {
    const c = state.channels[ch.id] || { enabled: false, state: "off" };
    const st = statusOf(ch, c);
    const row = document.createElement("div");
    row.className = "ch" + (st.cls === "warn" && c.enabled ? " warn" : "") + (focusCh === ch.id ? " focus" : "");
    row.id = "ch-" + ch.id;
    row.innerHTML = `<span class="mark"></span><div class="txt"><p class="name"></p><p class="st"></p></div>`;
    markInto(row.querySelector(".mark"), ch);
    row.querySelector(".name").textContent = ch.label;
    const stEl = row.querySelector(".st");
    stEl.className = "st " + st.cls;
    stEl.textContent = st.text + " ";
    if (st.busy) { const sp = document.createElement("span"); sp.className = "spin"; sp.setAttribute("aria-hidden", "true"); stEl.prepend(sp); }
    if (st.signIn) {
      const a = document.createElement("a");
      a.href = ch.signIn; a.target = "_blank"; a.rel = "noopener"; a.textContent = `Open ${ch.label}`;
      stEl.append(a, document.createTextNode(", sign in, then Recheck."));
      const re = document.createElement("button");
      re.className = "ghost"; re.textContent = "Recheck"; re.disabled = busy.has(ch.id);
      re.addEventListener("click", () => recheck(ch));
      row.appendChild(re);
    }
    if (st.ready && !busy.has(ch.id)) {
      const sub = document.createElement("p");
      sub.className = "m";
      sub.append(document.createTextNode("Not you? "));
      const a = document.createElement("a");
      a.href = ch.switchUrl; a.target = "_blank"; a.rel = "noopener"; a.textContent = `Switch account on ${ch.label}`;
      sub.append(a, document.createTextNode(" in this browser, then Recheck."));
      row.querySelector(".txt").appendChild(sub);
      const re = document.createElement("button");
      re.className = "ghost"; re.textContent = "Recheck"; re.disabled = busy.has(ch.id);
      re.addEventListener("click", () => recheck(ch));
      row.appendChild(re);
    }
    if (ch.opensTab && !c.enabled && !busy.has(ch.id)) stEl.textContent += `(Opens a small ${ch.label} window for up to a minute or two to read your ${ch.groupWord}.)`;
    const sw = document.createElement("button");
    sw.className = "sw"; sw.setAttribute("role", "switch"); sw.setAttribute("aria-label", ch.label);
    sw.setAttribute("aria-checked", c.enabled ? "true" : "false");
    sw.disabled = busy.has(ch.id);
    sw.innerHTML = "<span></span>";
    sw.addEventListener("click", () => toggle(ch, !c.enabled));
    row.appendChild(sw);
    list.appendChild(row);
  }
  if (focusCh && !focused) { const el = document.getElementById("ch-" + focusCh); if (el) { focused = true; el.scrollIntoView({ block: "center" }); } }
  const ready = CHANNELS.filter((ch) => (state.channels[ch.id] || {}).enabled && state.channels[ch.id].state === "ready");
  const btn = $("continue");
  // Wait until every switched-on channel has finished its check.
  const checking = CHANNELS.filter((ch) => { const c = state.channels[ch.id] || {}; return busy.has(ch.id) || (c.enabled && statusOf(ch, c).busy); });
  btn.disabled = ready.length === 0 || checking.length > 0;
  btn.classList.toggle("waiting", checking.length > 0);
  btn.textContent = "";
  if (checking.length) {
    const sp = document.createElement("span"); sp.className = "spin"; sp.setAttribute("aria-hidden", "true");
    btn.append(sp, document.createTextNode(`Checking ${checking.map((ch) => ch.label).join(", ")}…`));
  } else btn.textContent = ready.length ? `Continue with ${ready.length} channel${ready.length > 1 ? "s" : ""}` : "Switch on at least one channel";
}

async function toggle(ch, on) {
  if (on) {
    // Must be the first thing after the click, so the browser shows its permission prompt.
    let granted = false;
    try { granted = await chrome.permissions.request({ origins: ch.origins }); } catch (e) { granted = false; }
    if (!granted) {
      state.channels[ch.id] = { ...(state.channels[ch.id] || {}), enabled: false, state: "no_permission" };
      render();
      return;
    }
    state.channels[ch.id] = { ...(state.channels[ch.id] || {}), enabled: true };
    busy.add(ch.id); render();
    if (ch.id === "facebook") await fbNotice();
    tellPage("checking");
    const r = await send({ type: "check", id: ch.id, groups: true });
    busy.delete(ch.id);
    if (r && r.channel) state.channels[ch.id] = r.channel;
    render();
    // Opened from the settings page for this channel: done, go back there (it updates by itself).
    tellPage("changed");
    if (!EMBED && focusCh === ch.id && r && r.channel && r.channel.state === "ready") setTimeout(() => send({ type: "backToAccount" }), 900);
  } else {
    tellPage("stopping");
    try { await chrome.permissions.remove({ origins: ch.origins }); } catch (e) {}
    const r = await send({ type: "disable", id: ch.id });
    if (r && r.channel) state.channels[ch.id] = r.channel;
    render();
    tellPage("changed");
  }
}

async function recheck(ch) {
  busy.add(ch.id); render();
  tellPage("checking");
  const r = await send({ type: "check", id: ch.id, groups: true });
  busy.delete(ch.id);
  if (r && r.channel) state.channels[ch.id] = r.channel;
  render();
  tellPage("changed");
}

function showDone() {
  const box = $("summary");
  box.textContent = "";
  const off = [];
  for (const ch of CHANNELS) {
    const c = state.channels[ch.id] || {};
    if (!(c.enabled && c.state === "ready")) { off.push(ch.label); continue; }
    // "@handle · 1,065 followers 524 following" -> account + detail
    const parts = (c.account || "").split(" · ");
    const account = parts[0] || "";
    const detail = ch.groupWord ? `${(c.groups || 0).toLocaleString("en-US")} ${ch.groupWord}` : parts.slice(1).join(" · ");
    const row = document.createElement("div");
    row.className = "sumrow";
    row.innerHTML = `<span class="mark sm"></span><div class="who2"><p class="n"></p><p class="a"></p></div><p class="cnt"></p>`;
    markInto(row.querySelector(".mark"), ch);
    row.querySelector(".n").textContent = ch.label;
    row.querySelector(".a").textContent = account;
    row.querySelector(".cnt").textContent = detail;
    box.appendChild(row);
  }
  if (off.length) {
    const p = document.createElement("p");
    p.className = "m";
    p.style.marginTop = "4px";
    p.textContent = "Off: " + off.join(", ");
    box.appendChild(p);
  }
  $("channels").hidden = true;
  const api = (state && state.api) || "https://chime-in.christopher-ee2.workers.dev";
  $("mcpUrl").textContent = api + "/mcp";
  $("mcpEmail").textContent = (state && state.email) || "your Chime In email";
  $("copyUrl").onclick = () => navigator.clipboard.writeText(api + "/mcp").then(() => { $("copyUrl").textContent = "Copied"; setTimeout(() => { $("copyUrl").textContent = "Copy"; }, 1500); });
  $("done").hidden = false;
  window.scrollTo(0, 0);
}

// "Return to Claude": bring the Claude desktop app forward (it reopens the chat they were in), then close
// this tab. No new chat is started. In the browser, closing the tab returns them to their Claude tab.
// Embedded in the Chime In settings page (welcome.html?embed=1): just the channel switches, and tell the
// page when something changed and how tall the panel is.
const EMBED = new URLSearchParams(location.search).get("embed") === "1";
// One channel's switch only (a row of the settings page's channel table).
const ONLY = EMBED ? (new URLSearchParams(location.search).get("only") || "") : "";
// The settings page's "Switch on and recheck all" button, drawn by the extension so Chrome's Allow prompt
// can appear right there (Chrome only asks for site access from a click on the extension's own page).
const ALLBTN = EMBED && new URLSearchParams(location.search).get("all") === "1";
function tellPage(type, only) { if (EMBED) try { parent.postMessage({ chimein: type, only: only !== undefined ? only : ONLY, h: document.documentElement.scrollHeight }, "*"); } catch (e) {} }
if (EMBED) {
  document.documentElement.classList.add("embed");
  if (ONLY || ALLBTN) document.documentElement.classList.add("mini");
  if (ALLBTN) document.documentElement.classList.add("allbtn");
  new ResizeObserver(() => tellPage("size")).observe(document.body);
}
// Done steps in the step bar are links back to that step (on the Chime In site).
function linkSteps() {
  const api = state && state.api;
  if (!api) return;
  const paths = { 1: "/setup", 3: "/setup/run", 4: "/setup/focus", 5: "/setup/launch" };
  document.querySelectorAll(".steps span.done").forEach((sp) => {
    const n = parseInt((sp.textContent.match(/(\d)\./) || [])[1], 10);
    if (!paths[n] || sp.closest("a")) return;
    const a = document.createElement("a");
    a.href = api + paths[n]; a.style.cssText = "display:flex;text-decoration:none;color:inherit";
    sp.replaceWith(a); a.appendChild(sp); sp.style.cursor = "pointer"; sp.style.display = "block"; if (a.parentNode) a.parentNode.style.alignItems = "center";
  });
}
async function init() {
  state = await send({ type: "state" });
  linkSteps();
  if (!state.connected) {
    if (EMBED) { tellPage("notconnected"); return; }
    $("notConnected").hidden = false;
    // Added again (or a fresh install): the settings page connects this browser by itself once signed in.
    // While Chime In is in beta, members are on the beta host.
    const api = APIS.includes(state.api) ? state.api : APIS[APIS.length - 1];
    $("connectNow").addEventListener("click", () => chrome.tabs.update({ url: api + "/setup?next=account" }));
    return;
  }
  $("who").innerHTML = "Signed in as <b></b>";
  $("who").querySelector("b").textContent = state.email;
  $("channels").hidden = false;
  render();
  // Next: step 4 (daily run) is a page on the Chime In site, signed in already; it ends in the Chime In app.
  $("continue").addEventListener("click", () => { if (state && state.api) location.href = state.api + "/setup/run"; else showDone(); });
  $("back").addEventListener("click", (e) => { e.preventDefault(); $("done").hidden = true; $("channels").hidden = false; });
}
init();
