// The one piece of Chime In's screens the extension still draws: the control that asks Chrome for site
// access. Chrome only shows its "Allow" prompt after a click on the extension's own page, so the Chime In
// pages embed this tiny frame and do everything else themselves (statuses, checks, notices, wording).
//
// allow.html?mode=switch&ch=facebook&on=0        a switch for one channel
// allow.html?mode=button&ch=skool,facebook&label=…&look=primary|secondary   a button for several
//
// It tells the page what happened: {chimein:"allowed", ch:[...], granted:true|false} or
// {chimein:"switchoff", ch:[...]} (switching off needs no prompt; the page does it).
const ORIGINS = {
  skool: ["https://www.skool.com/*", "https://skool.com/*", "https://api2.skool.com/*"],
  facebook: ["https://www.facebook.com/*"],
  instagram: ["https://www.instagram.com/*"],
  linkedin: ["https://www.linkedin.com/*"],
  youtube: ["https://www.youtube.com/*", "https://studio.youtube.com/*"],
  substack: ["https://substack.com/*"],
};
const q = new URLSearchParams(location.search);
const ch = (q.get("ch") || "").split(",").filter((id) => ORIGINS[id]);
const tell = (o) => { try { parent.postMessage({ ...o, ch }, "*"); } catch (e) {} };
const c = document.getElementById("c");
async function ask() {
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: ch.flatMap((id) => ORIGINS[id]) }); } catch (e) { granted = false; }
  tell({ chimein: "allowed", granted });
  return granted;
}
if (q.get("mode") === "switch") {
  const b = document.createElement("button");
  b.className = "sw"; b.setAttribute("role", "switch");
  b.setAttribute("aria-label", q.get("label") || ch.join(", "));
  b.setAttribute("aria-checked", q.get("on") === "1" ? "true" : "false");
  b.disabled = q.get("disabled") === "1" || !ch.length;
  b.innerHTML = "<span></span>";
  b.addEventListener("click", async () => {
    if (b.getAttribute("aria-checked") === "true") { b.setAttribute("aria-checked", "false"); tell({ chimein: "switchoff" }); return; }
    b.setAttribute("aria-checked", "true");
    if (!(await ask())) b.setAttribute("aria-checked", "false");
  });
  c.appendChild(b);
} else {
  const b = document.createElement("button");
  b.className = "b" + (q.get("look") === "secondary" ? " secondary" : "");
  b.textContent = q.get("label") || "Allow";
  b.disabled = q.get("disabled") === "1" || !ch.length;
  b.addEventListener("click", async () => { b.disabled = true; await ask(); b.disabled = false; });
  c.appendChild(b);
}
