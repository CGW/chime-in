import { CHANNELS } from "./channels.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);
let state = { channels: {} };
const busy = new Set();

function statusOf(ch, c) {
  if (busy.has(ch.id)) return { text: c.enabled ? "Checking…" : "Waiting for your OK…", cls: "" };
  if (!c.enabled) return { text: c.state === "no_permission" ? "Permission not given. Switch on to try again." : "Off", cls: c.state === "no_permission" ? "warn" : "" };
  if (c.state === "signed_out") return { text: `You're not signed in to ${ch.label} in this browser.`, cls: "warn", signIn: true };
  if (c.state === "ready") {
    if (c.error) return { text: "Ready · " + c.error, cls: "ready" };
    if (ch.groupWord) return { text: `Ready · found ${c.groups || 0} ${ch.groupWord} you're in`, cls: "ready" };
    return { text: "Ready", cls: "ready" };
  }
  return { text: "Off", cls: "" };
}

function render() {
  const list = $("list");
  list.textContent = "";
  for (const ch of CHANNELS) {
    const c = state.channels[ch.id] || { enabled: false, state: "off" };
    const st = statusOf(ch, c);
    const row = document.createElement("div");
    row.className = "ch" + (st.cls === "warn" && c.enabled ? " warn" : "");
    row.innerHTML = `<span class="mark"></span><div class="txt"><p class="name"></p><p class="st"></p></div>`;
    row.querySelector(".mark").textContent = ch.mark;
    row.querySelector(".name").textContent = ch.label;
    const stEl = row.querySelector(".st");
    stEl.className = "st " + st.cls;
    stEl.textContent = st.text + " ";
    if (st.signIn) {
      const a = document.createElement("a");
      a.href = ch.signIn; a.target = "_blank"; a.rel = "noopener"; a.textContent = `Open ${ch.label}`;
      stEl.append(a, document.createTextNode(", sign in, then Recheck."));
      const re = document.createElement("button");
      re.className = "ghost"; re.textContent = "Recheck";
      re.addEventListener("click", () => recheck(ch));
      row.appendChild(re);
    }
    if (ch.opensTab && !c.enabled && !busy.has(ch.id)) stEl.textContent += `(Opens ${ch.label} in a background tab for a few seconds to read your ${ch.groupWord}.)`;
    const sw = document.createElement("button");
    sw.className = "sw"; sw.setAttribute("role", "switch"); sw.setAttribute("aria-label", ch.label);
    sw.setAttribute("aria-checked", c.enabled ? "true" : "false");
    sw.disabled = busy.has(ch.id);
    sw.innerHTML = "<span></span>";
    sw.addEventListener("click", () => toggle(ch, !c.enabled));
    row.appendChild(sw);
    list.appendChild(row);
  }
  const ready = CHANNELS.filter((ch) => (state.channels[ch.id] || {}).enabled && state.channels[ch.id].state === "ready");
  const btn = $("continue");
  btn.disabled = ready.length === 0;
  btn.textContent = ready.length ? `Continue with ${ready.length} channel${ready.length > 1 ? "s" : ""}` : "Switch on at least one channel";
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
    const r = await send({ type: "check", id: ch.id, groups: true });
    busy.delete(ch.id);
    if (r && r.channel) state.channels[ch.id] = r.channel;
    render();
  } else {
    try { await chrome.permissions.remove({ origins: ch.origins }); } catch (e) {}
    const r = await send({ type: "disable", id: ch.id });
    if (r && r.channel) state.channels[ch.id] = r.channel;
    render();
  }
}

async function recheck(ch) {
  busy.add(ch.id); render();
  const r = await send({ type: "check", id: ch.id, groups: true });
  busy.delete(ch.id);
  if (r && r.channel) state.channels[ch.id] = r.channel;
  render();
}

function showDone() {
  const box = $("summary");
  box.textContent = "";
  const off = [];
  for (const ch of CHANNELS) {
    const c = state.channels[ch.id] || {};
    if (c.enabled && c.state === "ready") {
      const line = document.createElement("div");
      line.className = "line";
      line.innerHTML = `<span style="font-weight:600"></span><span style="color:#45403A"></span>`;
      line.children[0].textContent = ch.label;
      line.children[1].textContent = ch.groupWord ? `${c.groups || 0} ${ch.groupWord}` : "ready";
      box.appendChild(line);
    } else off.push(ch.label);
  }
  if (off.length) {
    const line = document.createElement("div");
    line.className = "line m";
    line.innerHTML = "<span></span><span>off</span>";
    line.children[0].textContent = off.join(", ");
    box.appendChild(line);
  }
  $("channels").hidden = true;
  $("done").hidden = false;
  window.scrollTo(0, 0);
}

async function init() {
  state = await send({ type: "state" });
  if (!state.connected) { $("notConnected").hidden = false; return; }
  $("who").innerHTML = "Signed in as <b></b>";
  $("who").querySelector("b").textContent = state.email;
  $("channels").hidden = false;
  render();
  $("continue").addEventListener("click", showDone);
  $("back").addEventListener("click", (e) => { e.preventDefault(); $("done").hidden = true; $("channels").hidden = false; });
}
init();
