import { CHANNELS } from "./channels.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

async function init() {
  const s = await send({ type: "state" });
  $("ver").textContent = "V " + s.version;
  $("manage").addEventListener("click", () => send({ type: "channelsPage" }).then((r) => chrome.tabs.create({ url: (r && r.url) || chrome.runtime.getURL("welcome.html") })));
  if (!s.connected) { $("off").hidden = false; $("manage").hidden = true; return; }
  $("on").hidden = false;
  $("email").textContent = s.email;
  const st = s.settings || {};
  if (st.run_time) {
    const days = Array.isArray(st.run_days) && st.run_days.length && st.run_days.length < 7 ? st.run_days.join(", ") : "Every day";
    $("rhythm").textContent = `${days} at ${st.run_time}${st.timezone ? " (" + st.timezone + ")" : ""}. To change it, tell Claude.`;
  } else {
    $("rhythm").textContent = "Finish setting up in Claude to choose your run time.";
  }

  // 0.6.0: reading pages for Chime In, with a pause switch.
  const lw = s.lastWork;
  $("reading").textContent = s.paused ? "Reading for Chime In is paused." : lw && lw.at ? `Last read ${lw.done} page${lw.done === 1 ? "" : "s"} for Chime In ${Math.max(1, Math.round((Date.now() - lw.at) / 60000))} min ago.` : "Chime In reads pages here only on the sites you switched on.";
  $("pause").checked = !!s.paused;
  $("pause").addEventListener("change", async () => { await send({ type: "pause", paused: $("pause").checked }); $("reading").textContent = $("pause").checked ? "Reading for Chime In is paused." : "Reading is on."; });

  const box = $("chs");
  const off = [];
  for (const ch of CHANNELS) {
    const c = s.channels[ch.id] || {};
    if (!c.enabled) { off.push(ch.label); continue; }
    const ready = c.state === "ready";
    const parts = String(c.account || "").split(" · ");
    const detail = !ready ? "Sign in again" : ch.groupWord ? `${(c.groups || 0).toLocaleString("en-US")} ${ch.groupWord}` : parts.slice(1).join(" · ");
    const r = document.createElement("div");
    r.className = "prow";
    r.innerHTML = `<span class="mark xs"></span><div class="who2"><p class="n"></p><p class="a"></p></div><p class="cnt"></p>`;
    const mk = r.querySelector(".mark");
    const img = document.createElement("img");
    img.src = ch.icon; img.alt = ""; img.width = 18; img.height = 18;
    img.addEventListener("error", () => { mk.textContent = ch.mark; });
    mk.appendChild(img);
    r.querySelector(".n").textContent = ch.label;
    r.querySelector(".a").textContent = parts[0] || "";
    const cnt = r.querySelector(".cnt");
    cnt.textContent = detail;
    if (!ready) cnt.style.color = "#9A3412";
    box.appendChild(r);
  }
  if (off.length) {
    const r = document.createElement("p");
    r.className = "m";
    r.innerHTML = `Off: <span></span> · <a href="#" style="font-weight:600">Add</a>`;
    r.querySelector("span").textContent = off.join(", ");
    r.querySelector("a").addEventListener("click", (e) => { e.preventDefault(); send({ type: "channelsPage" }).then((r) => chrome.tabs.create({ url: (r && r.url) || chrome.runtime.getURL("welcome.html") })); });
    box.appendChild(r);
  }

  // When each channel was last read (sign-in, account name), newest first.
  const last = Math.max(0, ...CHANNELS.map((ch) => Number((s.channels[ch.id] || {}).checked) || 0));
  if (last) {
    const mins = Math.round((Date.now() - last) / 60000);
    const hrs = Math.round(mins / 60);
    const ago = mins < 2 ? "just now" : mins < 60 ? mins + " minutes ago" : hrs < 48 ? hrs + (hrs === 1 ? " hour ago" : " hours ago") : Math.round(mins / 1440) + " days ago";
    $("checked").textContent = "Channels last checked " + ago + ".";
    $("checked").hidden = false;
  }

  // Re-read sign-in and account name on every channel that is switched on, then show the fresh result.
  $("recheck").addEventListener("click", async () => {
    const on = CHANNELS.filter((ch) => (s.channels[ch.id] || {}).enabled);
    if (!on.length) { send({ type: "channelsPage" }).then((r) => chrome.tabs.create({ url: (r && r.url) || chrome.runtime.getURL("welcome.html") })); return; }
    $("recheck").disabled = true;
    $("msg").hidden = false;
    $("msg").textContent = "Checking your channels…";
    for (const ch of on) { try { await send({ type: "check", id: ch.id }); } catch (e) { /* the row shows the result */ } }
    location.reload();
  });
}
init();
