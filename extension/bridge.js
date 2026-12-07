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
  const acct = document.getElementById("acct");
  if (acct) {
    const root = document.documentElement;
    const want = (acct.getAttribute("data-email") || "").toLowerCase();
    const mark = () => chrome.runtime.sendMessage({ type: "state" }, (st) => {
      if (chrome.runtime.lastError) return;
      const same = !!(st && st.connected && String(st.email || "").toLowerCase() === want);
      root.setAttribute("data-chimein-version", (st && st.version) || "");
      root.setAttribute("data-chimein-id", chrome.runtime.id);
      root.setAttribute("data-chimein-connected", same ? "1" : "0");
      root.setAttribute("data-chimein-ext", "1");
    });
    try { mark(); } catch (e) { return; }
    // The page asks to connect this browser (it fetched a one-time token for the signed-in member).
    window.addEventListener("chimein-pair", () => {
      const token = root.getAttribute("data-chimein-pair") || "";
      try {
        chrome.runtime.sendMessage({ type: "pair", token, api: location.origin, stay: true }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok) { root.setAttribute("data-chimein-pairerr", (res && res.message) || "Couldn't connect this browser."); return; }
          mark();
        });
      } catch (e) { root.setAttribute("data-chimein-pairerr", "The extension was updated. Reload this page."); }
    });
    // Approve on Today's List: post now instead of waiting for the next minute's check.
    window.addEventListener("chimein-work", () => { try { chrome.runtime.sendMessage({ type: "workNow" }); } catch (e) {} });
    window.addEventListener("chimein-open", () => {
      const ch = root.getAttribute("data-chimein-open") || "";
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
