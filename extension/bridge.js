// Runs on the Chime In /install and /account pages. Reads the one-time link token from the page and asks the
// extension to connect. Marks the page so it can show "Extension found. Connecting…".
(function () {
  if (window.__chimeInBridge) return;
  window.__chimeInBridge = true;
  const gone = document.getElementById("ci-expired");
  if (gone) {
    // Expired link, but this browser may already be connected: say so instead of looking broken.
    chrome.runtime.sendMessage({ type: "state" }, (st) => {
      if (chrome.runtime.lastError || !st || !st.connected) return;
      gone.innerHTML = '<h1 style="font-size:34px">You\'re already connected</h1><p class="big">This browser is connected to Chime In as <b></b>. Open Chime In from the toolbar to change your channels.</p><p><button class="btn" type="button">Open Chime In setup</button></p>';
      gone.querySelector("b").textContent = st.email || "";
      gone.querySelector("button").addEventListener("click", () => chrome.runtime.sendMessage({ type: "openSetup" }));
    });
    return;
  }
  // The Chime In settings page (/account): tell it the extension is here, and open the Channels
  // screen when its "Add" button is pressed.
  if (document.getElementById("acct")) {
    document.documentElement.setAttribute("data-chimein-ext", "1");
    window.addEventListener("chimein-open", () => {
      const ch = document.documentElement.getAttribute("data-chimein-open") || "";
      try { chrome.runtime.sendMessage({ type: "openChannels", channel: ch }); } catch (e) {}
    });
    return;
  }
  const el = document.getElementById("ci-install");
  if (!el) return;
  const token = el.getAttribute("data-token") || "";
  const api = el.getAttribute("data-api") || location.origin;
  document.documentElement.setAttribute("data-chimein-ext", "1");
  let answered = false;
  const showErr = (msg) => { const w = document.getElementById("ci-wait"); if (w) { w.hidden = false; w.textContent = msg; w.style.background = "#FDF0E7"; w.style.color = "#9A3412"; } };
  setTimeout(() => { if (!answered) showErr("No answer from the extension. Open chrome://extensions, turn Chime In off and on, then reload this tab."); }, 12000);
  try { chrome.runtime.sendMessage({ type: "pair", token, api }, (res) => {
    answered = true;
    const w = document.getElementById("ci-wait");
    if (chrome.runtime.lastError || !res || !res.ok) {
      const msg = (res && res.message) || "Couldn't connect. Ask Claude for a new install link and open it here.";
      if (w) { w.hidden = false; w.textContent = msg; w.style.background = "#FDF0E7"; w.style.color = "#9A3412"; }
    }
    // On success the extension moves this tab to its own setup page.
  }); } catch (e) { answered = true; showErr("The extension was updated. Reload this tab."); }
})();
