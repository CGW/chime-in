import { CHANNELS } from "./channels.js";

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

async function init() {
  const s = await send({ type: "state" });
  $("ver").textContent = "V " + s.version;
  $("manage").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }));
  if (!s.connected) { $("off").hidden = false; $("manage").hidden = true; return; }
  $("on").hidden = false;
  $("email").textContent = s.email;
  $("runTime").value = s.runTime || "07:30";
  $("runTime").addEventListener("change", (e) => send({ type: "setRunTime", runTime: e.target.value }));

  const box = $("chs");
  const off = [];
  for (const ch of CHANNELS) {
    const c = s.channels[ch.id] || {};
    if (!c.enabled) { off.push(ch.label); continue; }
    const r = document.createElement("div");
    r.className = "r";
    const ready = c.state === "ready";
    r.innerHTML = `<span class="dot ${ready ? "ready" : "warn"}"></span><img width="16" height="16" alt=""><span style="font-weight:600;flex-grow:1"></span><span style="color:#6B645B;text-align:right"></span>`;
    r.children[1].src = ch.icon;
    r.children[1].addEventListener("error", () => { r.children[1].hidden = true; });
    r.children[2].textContent = ch.label + (c.account ? " · " + c.account.split(" (")[0] : "");
    r.children[3].textContent = !ready ? "sign in again" : ch.groupWord ? `${c.groups || 0} ${ch.groupWord}` : "ready";
    box.appendChild(r);
  }
  if (off.length) {
    const r = document.createElement("div");
    r.className = "r";
    r.innerHTML = `<span class="dot"></span><span style="flex-grow:1;color:#6B645B"></span><a href="#" style="font-weight:600">Add</a>`;
    r.children[1].textContent = off.join(", ");
    r.querySelector("a").addEventListener("click", (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }); });
    box.appendChild(r);
  }

  $("find").addEventListener("click", async () => {
    const r = await send({ type: "findNow" });
    $("msg").hidden = false;
    $("msg").textContent = (r && r.message) || "Started.";
  });
}
init();
