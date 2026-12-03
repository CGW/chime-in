// Runs on the Chime In /install page. Reads the one-time link token from the page and asks the
// extension to connect. Marks the page so it can show "Extension found. Connecting…".
(function () {
  if (window.__chimeInBridge) return;
  window.__chimeInBridge = true;
  const el = document.getElementById("ci-install");
  if (!el) return;
  const token = el.getAttribute("data-token") || "";
  const api = el.getAttribute("data-api") || location.origin;
  document.documentElement.setAttribute("data-chimein-ext", "1");
  chrome.runtime.sendMessage({ type: "pair", token, api }, (res) => {
    const w = document.getElementById("ci-wait");
    if (chrome.runtime.lastError || !res || !res.ok) {
      const msg = (res && res.message) || "Couldn't connect. Ask Claude for a new install link and open it here.";
      if (w) { w.hidden = false; w.textContent = msg; w.style.background = "#FDF0E7"; w.style.color = "#9A3412"; }
    }
    // On success the extension moves this tab to its own setup page.
  });
})();
