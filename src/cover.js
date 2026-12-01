// Chime In cover card (MCP Apps). Shown in Claude under the reply when chimein_start runs.
// Self-contained apart from Google Fonts (Inter + Space Grotesk, as on dreamtechbff.com/chime-in). The version + date come from the
// chimein_start result (structuredContent.version / version_date).

export const COVER_URI = "ui://chime-in/cover-v2.html";
export const COVER_MIME = "text/html;profile=mcp-app";
export const COVER_META = {
  ui: { csp: { resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"], connectDomains: [] }, prefersBorder: false },
  "openai/widgetCSP": { resource_domains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"], connect_domains: [] },
  "openai/widgetPrefersBorder": false,
  "openai/widgetDescription": "Chime In cover: name, version and what it does.",
};
export const COVER_TOOL_META = { ui: { resourceUri: COVER_URI }, "ui/resourceUri": COVER_URI, "openai/outputTemplate": COVER_URI };

export const COVER_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Chime In</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:transparent}
body{font:15px/1.5 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1C1A17;-webkit-font-smoothing:antialiased}
.cover{display:grid;grid-template-columns:1fr 1.05fr;gap:16px;align-items:center;background:#fff;border:1px solid #E9E3DA;border-radius:18px;padding:24px 24px 18px}
.eye{font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#C2410C}
h1{font-family:'Space Grotesk',Inter,sans-serif;font-size:44px;line-height:1;font-weight:700;letter-spacing:-.03em;margin:10px 0}
.tag{color:#45403A;font-size:15.5px;line-height:1.5;max-width:320px}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.pill{display:inline-flex;align-items:center;font-size:12.5px;font-weight:600;padding:5px 11px;border-radius:999px;background:#F7F3ED;color:#45403A}
.pill.v{background:#C2410C;color:#fff}
.hub svg{width:100%;height:auto;display:block;max-width:360px;margin-left:auto}
.flow{stroke-dasharray:6 6;animation:ci-flow 1.4s linear infinite}
@keyframes ci-flow{to{stroke-dashoffset:-24}}
@media (prefers-reduced-motion:reduce){.flow{animation:none}}
@media (max-width:560px){.cover{grid-template-columns:1fr}.hub svg{margin:4px auto 0;max-width:320px}h1{font-size:38px}.tag{max-width:none}}
</style>
</head>
<body>
<div class="cover">
  <div>
    <div class="eye">Chime In · by Dreamtech</div>
    <h1>Chime In</h1>
    <p class="tag">Show up where your clients are asking for help, in your own words, with your yes on every post.</p>
    <div class="meta">
      <span class="pill v" id="ver">Chime In</span>
      <span class="pill">For Tech Mastery members</span>
    </div>
  </div>
  <div class="hub" aria-hidden="true">
    <svg viewBox="0 0 480 460">
      <defs><marker id="ci-ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#C2410C"/></marker></defs>
      <g class="flow" fill="none" stroke="#C2410C" stroke-width="2" stroke-linecap="round" marker-end="url(#ci-ar)">
        <path d="M100 62 C150 80 180 120 205 150"/>
        <path d="M390 70 C340 86 300 120 275 150"/>
        <path d="M84 200 C130 200 155 196 180 192"/>
        <path d="M396 200 C350 200 325 196 300 192"/>
        <path d="M240 34 L240 128"/>
      </g>
      <g font-family="Inter,system-ui,sans-serif" font-size="14" font-weight="600" fill="#1C1A17">
        <rect x="14" y="38" width="158" height="40" rx="20" fill="#fff" stroke="#E9E3DA"/><circle cx="40" cy="58" r="7" fill="#1877F2"/><text x="54" y="63">Facebook groups</text>
        <rect x="352" y="38" width="90" height="40" rx="20" fill="#fff" stroke="#E9E3DA"/><circle cx="374" cy="58" r="7" fill="#F0B429"/><text x="388" y="63">Skool</text>
        <rect x="190" y="0" width="100" height="40" rx="20" fill="#fff" stroke="#E9E3DA"/><circle cx="212" cy="20" r="7" fill="#0A66C2"/><text x="226" y="25">LinkedIn</text>
        <rect x="0" y="180" width="104" height="40" rx="20" fill="#fff" stroke="#E9E3DA"/><circle cx="22" cy="200" r="7" fill="#E1306C"/><text x="36" y="205">Instagram</text>
        <rect x="376" y="180" width="104" height="40" rx="20" fill="#fff" stroke="#E9E3DA"/><circle cx="398" cy="200" r="7" fill="#8B5CF6"/><text x="412" y="205">Your DMs</text>
      </g>
      <circle cx="240" cy="192" r="62" fill="#FDF0E7"/>
      <circle cx="240" cy="192" r="46" fill="#C2410C"/>
      <text x="240" y="189" text-anchor="middle" font-family="'Space Grotesk',Inter,sans-serif" font-size="17" font-weight="700" fill="#fff">Chime In</text>
      <text x="240" y="207" text-anchor="middle" font-family="Inter,sans-serif" font-size="11" fill="#FDE3D3">in your Claude</text>
      <path class="flow" d="M240 256 L240 292" fill="none" stroke="#C2410C" stroke-width="2" stroke-linecap="round" marker-end="url(#ci-ar)"/>
      <g font-family="Inter,system-ui,sans-serif">
        <rect x="110" y="300" width="260" height="150" rx="16" fill="#fff" stroke="#E9E3DA"/>
        <text x="130" y="328" font-size="12" font-weight="700" fill="#6B645B" letter-spacing="1">TODAY · 6 REPLIES</text>
        <rect x="130" y="342" width="220" height="10" rx="5" fill="#E9E3DA"/>
        <rect x="130" y="360" width="170" height="10" rx="5" fill="#E9E3DA"/>
        <rect x="130" y="386" width="70" height="26" rx="13" fill="#C2410C"/><text x="165" y="403" text-anchor="middle" font-size="12" font-weight="600" fill="#fff">Approve</text>
        <rect x="208" y="386" width="52" height="26" rx="13" fill="#fff" stroke="#E9E3DA"/><text x="234" y="403" text-anchor="middle" font-size="12" font-weight="600" fill="#1C1A17">Edit</text>
        <rect x="268" y="386" width="52" height="26" rx="13" fill="#fff" stroke="#E9E3DA"/><text x="294" y="403" text-anchor="middle" font-size="12" font-weight="600" fill="#1C1A17">Skip</text>
        <text x="130" y="436" font-size="12" fill="#6B645B">Nothing posts without your yes</text>
      </g>
    </svg>
  </div>
</div>
<script>
(function () {
  var nextId = 1, pending = {};
  function send(msg) { window.parent.postMessage(msg, "*"); }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++; pending[id] = { resolve: resolve, reject: reject };
      send({ jsonrpc: "2.0", id: id, method: method, params: params || {} });
    });
  }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }
  function reportSize() { notify("ui/notifications/size-changed", { height: Math.ceil(document.documentElement.getBoundingClientRect().height) }); }
  function onResult(p) {
    var s = (p && (p.structuredContent || (p.result && p.result.structuredContent))) || {};
    if (s.version) document.getElementById("ver").textContent = "V " + s.version + (s.version_date ? " · " + s.version_date : "");
    reportSize();
  }
  window.addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var m = e.data; if (!m || m.jsonrpc !== "2.0") return;
    if (m.id != null && !m.method) { var p = pending[m.id]; if (!p) return; delete pending[m.id]; if (m.error) p.reject(m.error); else p.resolve(m.result); return; }
    if (m.method === "ui/notifications/tool-result") { onResult(m.params || {}); return; }
    if (m.method === "ui/notifications/tool-input" || m.method === "ui/notifications/host-context-changed") return;
    if (m.id != null) send({ jsonrpc: "2.0", id: m.id, result: {} });
  });
  if (window.openai && window.openai.toolOutput) onResult({ structuredContent: window.openai.toolOutput });
  request("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "Chime In", version: "1" }, appCapabilities: {} })
    .then(function () { notify("ui/notifications/initialized", {}); reportSize(); })
    .catch(function () { notify("ui/notifications/initialized", {}); reportSize(); });
  window.addEventListener("resize", reportSize);
})();
</script>
</body>
</html>`;
