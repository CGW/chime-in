import { ICON_LINKS } from "./icon.js";
import { helpBody, HELP_CSS } from "./help.js";
import { handleWork, workCount, callWorkAdmin } from "./work.js";
// Chime In extension: server side (install link, pairing, channels, heartbeat).
//
// The extension is thin: it reads posts as plain data and posts what it is told. Everything
// that decides anything stays here on the Worker. This file only covers the install flow:
//
//   GET  /install?t=<link token>   install page (step 1). Shows "Add to Chrome", or the phone / other-browser screen.
//                                  The extension's content script on this page reads the token and pairs.
//   POST /ext/pair                 {token, browser, version} -> {device_token, email}. One-time link, 30 min.
//   POST /ext/channels             Bearer device token. {channels:{skool:{enabled,state}}, groups:{skool:[...]}}
//   POST /ext/heartbeat            Bearer device token. {version}
//   GET  /ext/me                   Bearer device token. Account + channels + group counts.
//   POST /ext/unlink               Bearer device token. Removes this device.
//
// Owner-only tool (no refresh notice for members): chimein_admin_extension {action: link|status, email?}
// Vars: EXT_STORE_URL (Chrome Web Store listing; unset = dev build, the page shows Load unpacked steps)

const LINK_TTL = 30 * 60 * 1000;
const CHANNELS = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
const STATES = ["ready", "signed_out", "no_permission", "off", "error"];

export const EXT_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS ext_links (hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER DEFAULT 0, created TEXT)`,
  `CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, browser TEXT DEFAULT '', version TEXT DEFAULT '', created TEXT, last_seen TEXT)`,
  `CREATE INDEX IF NOT EXISTS devices_member ON devices(member_id)`,
  `CREATE TABLE IF NOT EXISTS device_channels (device_id TEXT NOT NULL, channel TEXT NOT NULL, enabled INTEGER DEFAULT 0, state TEXT DEFAULT 'off', checked_at TEXT, PRIMARY KEY (device_id, channel))`,
  `ALTER TABLE device_channels ADD COLUMN account TEXT DEFAULT ''`,
  `ALTER TABLE ext_links ADD COLUMN reusable INTEGER DEFAULT 0`,
  `ALTER TABLE device_channels ADD COLUMN home_id TEXT DEFAULT ''`,
  // 0.8.0 (EXT-BACKLOG #7): the extension says when reading the joined-groups list failed, so the server can tell
  // "failed" from "never asked". Kept per browser; an empty string clears it (the list was read).
  `ALTER TABLE device_channels ADD COLUMN groups_error TEXT DEFAULT ''`,
  `ALTER TABLE device_channels ADD COLUMN groups_error_at TEXT`,
  // 0.8.3: how the groups list was read last time ("" = from Facebook's own data; otherwise why the old reader ran).
  `ALTER TABLE device_channels ADD COLUMN groups_note TEXT DEFAULT ''`,
  // S759: when this browser last sent the whole group list (Recheck re-reads it only once a week).
  `ALTER TABLE device_channels ADD COLUMN groups_read_at TEXT`,
  `ALTER TABLE devices ADD COLUMN recheck TEXT DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS member_groups (member_id TEXT NOT NULL, channel TEXT NOT NULL, group_id TEXT NOT NULL, name TEXT DEFAULT '', url TEXT DEFAULT '', members INTEGER DEFAULT 0, imported_at TEXT, PRIMARY KEY (member_id, channel, group_id))`,
];

export const EXT_ADMIN_TOOLS = [
  {
    name: "chimein_admin_extension",
    description: "Dreamtech only (testing the Chime In browser extension before members get it). action 'link' makes a one-time install link (30 minutes) for you or for an email; open it on the computer where the extension will run. action 'status' shows that person's connected browsers, channel states and imported groups.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["link", "status"] }, email: { type: "string", description: "Optional. Defaults to you." }, reusable: { type: "boolean", description: "Optional. A 30-day link that works every time (always on for owners; use for a Chrome Web Store reviewer account)." } } },
  },
];

// ---------- small helpers (kept local so this file stands alone) ----------
const now = () => new Date().toISOString();
const s = (v) => (v === undefined || v === null ? "" : String(v));
const rand = (n) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
};
const sha256hex = async (x) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

// ---------- install links ----------
// Owner (Dreamtech) links are test links: reusable for 30 days. Members' links: one use, 30 minutes.
const TEST_LINK_TTL = 30 * 24 * 3600 * 1000;
export async function makeInstallLink(env, origin, memberId, reusable = false) {
  // Member links: short code (one use, 30 minutes). Test links: long code (reusable for 30 days).
  const tok = "cl_" + rand(reusable ? 32 : 12);
  await env.DB.prepare("INSERT INTO ext_links (hash,member_id,expires,created,reusable) VALUES (?,?,?,?,?)")
    .bind(await sha256hex(tok), memberId, Date.now() + (reusable ? TEST_LINK_TTL : LINK_TTL), now(), reusable ? 1 : 0).run();
  env.DB.prepare("DELETE FROM ext_links WHERE expires < ?").bind(Date.now() - 24 * 3600 * 1000).run().catch(() => {});
  return origin + "/install?t=" + tok;
}

async function linkRow(env, tok) {
  if (!/^cl_[a-z0-9]{12,32}$/.test(s(tok))) return null;
  const row = await env.DB.prepare("SELECT * FROM ext_links WHERE hash=?").bind(await sha256hex(tok)).first();
  if (!row || (row.used && !row.reusable) || row.expires < Date.now()) return null;
  return row;
}

// ---------- device auth ----------
async function deviceFromRequest(request, env) {
  const h = s(request.headers.get("authorization"));
  const tok = h.replace(/^Bearer\s+/i, "").trim();
  if (!/^cx_[a-z0-9]{40}$/.test(tok)) return null;
  const d = await env.DB.prepare("SELECT * FROM devices WHERE token_hash=?").bind(await sha256hex(tok)).first();
  if (!d) return null;
  const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(d.member_id).first();
  if (!m) return null;
  return { d, m };
}

// Setup can't happen on a phone or tablet (no extension there). Shown on /setup, the install link and the web setup steps.
export const isPhone = (request) => browserOf(request.headers.get("user-agent")).why === "phone";
export function phoneNotice(origin, email) {
  return htmlResponse(installShell("Use a computer to set up Chime In", `${header(email || "")}<div class="card">
<h1 style="font-size:34px">Please use a computer</h1>
<p class="big">You must set up Chime In initially on a desktop or laptop computer. After that you can use your phone to view daily runs.</p>
<p class="m">On your computer, open this address in Chrome:</p><p><code>${esc(origin + "/setup")}</code></p>
<p class="big" style="margin-top:18px">Already set up?</p><p><a class="btn" href="/setup?next=account">Open my list</a></p></div>`), "");
}

export function browserOf(ua) {
  ua = s(ua);
  if (/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) return { ok: false, why: "phone" };
  if (/Firefox\//i.test(ua)) return { ok: false, why: "firefox" };
  if (/Edg\//i.test(ua)) return { ok: true, name: "Edge" };
  if (/Chrome\/|Chromium\//i.test(ua)) return { ok: true, name: "Chrome" };
  if (/Safari\//i.test(ua)) return { ok: false, why: "safari" };
  return { ok: true, name: "Browser" }; // unknown: let them try
}

// ---------- install page (step 1 of the design) ----------
const LOGO = `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="5" fill="#C2410C"/><circle cx="14" cy="14" r="9.5" fill="none" stroke="#C2410C" stroke-width="1.6" stroke-opacity=".45"/><circle cx="14" cy="14" r="13" fill="none" stroke="#C2410C" stroke-width="1.2" stroke-opacity=".2"/></svg>`;

export function installShell(title, body, nonce, extraScript = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">${ICON_LINKS}
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
<style>
:root{--ink:#1C1A17;--body:#45403A;--mute:#6B645B;--line:#E9E3DA;--soft:#F7F3ED;--acc:#C2410C;--acc-d:#9A3412;--tint:#FDF0E7}
*{box-sizing:border-box}body{margin:0;font:17px/1.55 Inter,system-ui,-apple-system,Segoe UI,sans-serif;color:var(--ink);background:#fff;-webkit-font-smoothing:antialiased}
h1,h3{font-family:'Space Grotesk',Inter,sans-serif;letter-spacing:-.02em;margin:0}p{margin:0}a{color:var(--acc)}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:20px clamp(20px,5vw,64px);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:10px;font:700 20px 'Space Grotesk',Inter,sans-serif}.who{font-size:14px;color:var(--mute)}.who b{color:var(--ink)}
.steps{display:flex;gap:8px;flex-wrap:wrap;padding:28px clamp(20px,5vw,64px) 0;font-size:14px;font-weight:600}.steps span{padding:8px 14px;border-radius:999px;background:var(--soft);color:var(--mute)}.steps .on{background:var(--acc);color:#fff}
main{display:flex;flex-wrap:wrap;gap:56px;padding:48px clamp(20px,5vw,64px) 56px;max-width:1280px}
.lead{flex:999 1 420px;display:flex;flex-direction:column;gap:20px;justify-content:center}.eye{font-size:14px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--acc)}
h1{font-size:clamp(34px,5vw,52px);line-height:1.05}.big{font-size:19px;color:var(--body);max-width:540px}.m{font-size:14px;color:var(--mute)}
.btn{display:inline-flex;align-items:center;gap:10px;padding:16px 24px;border-radius:12px;background:var(--acc);color:#fff;font-weight:600;text-decoration:none;border:0;font-size:17px;cursor:pointer}.btn:hover{background:var(--acc-d);color:#fff}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
aside{flex:1 1 380px;background:var(--soft);border-radius:20px;padding:32px;display:flex;flex-direction:column;gap:22px}
.st{display:flex;gap:14px}.n{flex:0 0 32px;height:32px;border-radius:999px;background:#fff;border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px}.st p:first-child{font-weight:600}.st p+p{font-size:15px;color:var(--body)}
.dev{border:1px dashed var(--acc);border-radius:14px;padding:16px 18px;background:var(--tint);font-size:15px;color:var(--body)}.dev ol{margin:8px 0 0;padding-left:20px}
[hidden]{display:none!important}
.share{display:flex;gap:10px;align-items:flex-start;max-width:560px;font-size:14px;line-height:1.45;color:#45403A;cursor:pointer}.share input{margin-top:3px;width:18px;height:18px;accent-color:#C2410C;flex:none}
.ok{display:inline-flex;align-items:center;gap:10px;padding:10px 16px;border-radius:12px;background:#ECFDF3;color:#166534;font-weight:600;font-size:15px}
.card{max-width:460px;margin:12vh auto;padding:0 24px;display:flex;flex-direction:column;gap:18px}
code{font:14px ui-monospace,Menlo,monospace;background:#fff;padding:2px 6px;border-radius:6px;word-break:break-all}
</style></head><body>${body}${nonce ? `<script nonce="${nonce}">
(function(){var el=document.getElementById('ci-install');if(!el)return;
function connected(){return document.documentElement.getAttribute('data-chimein-ext')==='1'}
function show(){var w=document.getElementById('ci-wait');if(connected()&&w){w.hidden=false;var a=document.getElementById('ci-add');if(a)a.hidden=true}}
new MutationObserver(show).observe(document.documentElement,{attributes:true});show();
var sh=document.getElementById('ci-share');if(sh)sh.addEventListener('change',function(){fetch(el.getAttribute('data-api')+'/ext/share',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:el.getAttribute('data-token'),on:sh.checked})}).catch(function(){})});
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible'&&!connected())setTimeout(function(){if(!connected())location.reload()},1500)});
})();${extraScript}</script>` : ""}</body></html>`;
}

export function htmlResponse(html, nonce, status = 200) {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

export function header(email) {
  return `<header><div class="brand">${LOGO}<span>Chime In</span></div>${email ? `<span class="who">Signed in as <b>${esc(email)}</b> · <a href="/account">Your settings</a></span>` : ""}</header>`;
}

async function installPage(request, env, url) {
  const tok = url.searchParams.get("t") || "";
  const row = await linkRow(env, tok);
  if (!row) {
    return htmlResponse(installShell("Link expired", `${header("")}<div class="card" id="ci-expired"><h1 style="font-size:34px">Let&#39;s pick up where you left off</h1><p class="big">This page needs a refresh.</p><p><a class="btn" href="/setup">Continue setup</a></p></div>`), "", 410);
  }
  const m = await env.DB.prepare("SELECT email, share_rules FROM members WHERE id=?").bind(row.member_id).first();
  const email = m ? m.email : "";
  const shareOn = !(m && (m.share_rules === 0 || m.share_rules === "0"));
  const b = browserOf(request.headers.get("user-agent"));
  if (b.why === "phone") return phoneNotice(url.origin, email);
  if (!b.ok) {
    const where = b.why === "phone" ? "on a phone" : b.why === "safari" ? "in Safari" : "in Firefox";
    return htmlResponse(installShell("Open this on your computer", `${header(email)}<div class="card">
<h1 style="font-size:34px">Open this on your computer</h1>
<p class="big">The Chime In extension runs in Chrome, Edge, Brave or Arc on a computer. It can't be added ${where}.</p>
<p class="m">On your computer, open this address in Chrome:</p><p><code>${esc(url.origin + "/setup")}</code></p></div>`), "");
  }
  const nonce = rand(16);
  const store = s(env.EXT_STORE_URL);
  const addBtn = store
    ? `<div class="row" id="ci-add"><a class="btn" href="${esc(store)}" target="_blank" rel="noopener"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Add to ${esc(b.name === "Edge" ? "Edge" : "Chrome")}</a><span class="m">Free · takes about a minute</span></div>`
    : `<div class="dev" id="ci-add"><b>Test build (not in the Chrome Web Store yet)</b><ol><li>Open <code>chrome://extensions</code> and switch on <b>Developer mode</b> (top right).</li><li>Click <b>Load unpacked</b> and choose the <code>chime-in/extension</code> folder.</li><li>Come back to this tab. It connects by itself.</li></ol></div>`;
  const body = `${header(email)}
<div class="steps"><span class="on">1. Extension</span><span>2. Channels</span><span>3. Settings</span><span>4. Targeting</span><span>5. Wait or go now</span></div>
<main id="ci-install" data-token="${esc(tok)}" data-api="${esc(url.origin)}">
<section class="lead"><div class="eye">Step 2 of 5</div><h1>Add Chime In to your browser</h1>
<p class="big">A small extension that reads your groups and, soon, finds posts worth replying to and sends the replies you approve. It works in your own browser, with your own logins. Nothing posts without your OK.</p>
${addBtn}
<p class="ok" id="ci-wait" hidden>Extension found. Connecting…</p>
<p class="m">Works in Chrome, Edge, Brave and Arc on a computer.</p></section>
<aside><h3 style="font-size:20px">What happens next</h3>
<div class="st"><span class="n">2</span><div><p>Add the extension</p><p>Click <b>Add extension</b>. This tab then connects it to your account by itself.</p></div></div>
<div class="st"><span class="n">3</span><div><p>Choose your channels</p><p>Skool, Facebook, Instagram, LinkedIn, YouTube, Substack: one click each.</p></div></div>
<div class="st"><span class="n">4</span><div><p>Settings</p><p>How much each day, and when it runs.</p></div></div>
<div class="st"><span class="n">5</span><div><p>Targeting</p><p>Your own communities and the themes you help with, found for you.</p></div></div>
<div class="st"><span class="n">6</span><div><p>Wait or go now</p><p>Your first list arrives at your run time, or start it right away.</p></div></div></aside>
</main>`;
  return htmlResponse(installShell("Install Chime In", body, nonce), nonce);
}

// The "share community rules" box on the install page. The page's own link token says who it is;
// it may already be used for pairing, so only its expiry counts here.
async function saveShare(request, env) {
  let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  if (!/^cl_[a-z0-9]{12,32}$/.test(s(b.token))) return json({ error: "bad_request" }, 400);
  const row = await env.DB.prepare("SELECT member_id, expires FROM ext_links WHERE hash=?").bind(await sha256hex(b.token)).first();
  if (!row || row.expires < Date.now()) return json({ error: "link_expired" }, 410);
  await env.DB.prepare("UPDATE members SET share_rules=? WHERE id=?").bind(b.on ? 1 : 0, row.member_id).run();
  return json({ ok: true, share_rules: b.on ? "on" : "off" });
}

// ---------- API for the extension ----------
async function pair(request, env) {
  let b; try { b = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const row = await linkRow(env, b.token);
  if (!row) return json({ error: "link_expired", message: "This link has expired. Ask Claude for a new one." }, 410);
  if (!row.reusable) {
    const used = await env.DB.prepare("UPDATE ext_links SET used=1 WHERE hash=? AND used=0").bind(row.hash).run();
    if (!used.meta || !used.meta.changes) return json({ error: "link_expired" }, 410);
  }
  const m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(row.member_id).first();
  if (!m || !m.active) return json({ error: "no_access", message: "Your Chime In access is off." }, 403);
  const tok = "cx_" + rand(40);
  const id = "dv_" + rand(10);
  // A reinstall leaves the old browser entry behind: forget this member's entries not seen for 90 days.
  // Not shorter: a forgotten browser resets itself (channels off), and a laptop closed for a few weeks
  // shouldn't come back to that. Status already follows the browser seen most recently.
  const stale = new Date(Date.now() - 90 * 24 * 3600 * 1000).toISOString();
  try {
    const old = (await env.DB.prepare("SELECT id FROM devices WHERE member_id=? AND last_seen < ?").bind(m.id, stale).all()).results;
    if (old.length) await env.DB.batch(old.flatMap((d) => [env.DB.prepare("DELETE FROM device_channels WHERE device_id=?").bind(d.id), env.DB.prepare("DELETE FROM devices WHERE id=?").bind(d.id)]));
  } catch (e) { /* best effort */ }
  await env.DB.prepare("INSERT INTO devices (id,member_id,token_hash,browser,version,created,last_seen) VALUES (?,?,?,?,?,?,?)")
    .bind(id, m.id, await sha256hex(tok), s(b.browser).slice(0, 40), s(b.version).slice(0, 20), now(), now()).run();
  return json({ ok: true, device_token: tok, email: m.email });
}

async function saveChannels(env, d, m, b) {
  const ch = (b && b.channels) || {};
  const stmts = [];
  for (const c of CHANNELS) {
    if (!ch[c]) continue;
    const state = STATES.includes(ch[c].state) ? ch[c].state : "off";
    stmts.push(env.DB.prepare("INSERT INTO device_channels (device_id,channel,enabled,state,checked_at,account,home_id) VALUES (?,?,?,?,?,?,?) ON CONFLICT(device_id,channel) DO UPDATE SET enabled=excluded.enabled, state=excluded.state, checked_at=excluded.checked_at, account=excluded.account, home_id=excluded.home_id")
      .bind(d.id, c, ch[c].enabled ? 1 : 0, state, now(), s(ch[c].account).slice(0, 120), s(ch[c].home_id).slice(0, 120)));
  }
  // Optional (0.8.0+): { groups_error: { facebook: "<message>" } }; "" means the list was read fine.
  const gerr = (b && b.groups_error && typeof b.groups_error === "object") ? b.groups_error : {};
  for (const c of CHANNELS) {
    if (!(c in gerr)) continue;
    const msg = s(gerr[c]).slice(0, 400);
    stmts.push(env.DB.prepare("INSERT INTO device_channels (device_id,channel,groups_error,groups_error_at) VALUES (?,?,?,?) ON CONFLICT(device_id,channel) DO UPDATE SET groups_error=excluded.groups_error, groups_error_at=excluded.groups_error_at")
      .bind(d.id, c, msg, msg ? now() : null));
  }
  const gnote = (b && b.groups_note && typeof b.groups_note === "object") ? b.groups_note : {};
  for (const c of CHANNELS) if (c in gnote) stmts.push(env.DB.prepare("INSERT INTO device_channels (device_id,channel,groups_note) VALUES (?,?,?) ON CONFLICT(device_id,channel) DO UPDATE SET groups_note=excluded.groups_note").bind(d.id, c, s(gnote[c]).slice(0, 400)));
  const groups = (b && b.groups) || {};
  for (const c of CHANNELS) if (Array.isArray(groups[c]) && groups[c].length) stmts.push(env.DB.prepare("INSERT INTO device_channels (device_id,channel,groups_read_at) VALUES (?,?,?) ON CONFLICT(device_id,channel) DO UPDATE SET groups_read_at=excluded.groups_read_at").bind(d.id, c, now()));
  for (const c of CHANNELS) {
    if (!Array.isArray(groups[c])) continue;
    // A list much shorter than the one we hold is almost always a partial read (Facebook's list loads lazily and
    // stops when its window is covered): keep what we have and only add or refresh. A full-size list replaces it.
    // Only rows that are new, gone or really changed are written, so a daily re-read costs almost nothing.
    const existing = new Map();
    try { for (const r of (await env.DB.prepare("SELECT group_id, name, url, members, admin, last_visit FROM member_groups WHERE member_id=? AND channel=?").bind(m.id, c).all()).results) existing.set(r.group_id, r); } catch (e) {
      try { for (const r of (await env.DB.prepare("SELECT group_id, name, url, members, admin FROM member_groups WHERE member_id=? AND channel=?").bind(m.id, c).all()).results) existing.set(r.group_id, r); } catch (e2) { /* treat as empty */ } }
    const partial = existing.size >= 20 && groups[c].length < existing.size * 0.6;
    const seen = new Set();
    for (const g of groups[c].slice(0, 2000)) {
      const gid = s(g.id).slice(0, 120);
      if (!gid || seen.has(gid)) continue;
      seen.add(gid);
      const name = s(g.name).slice(0, 200), gurl = /^https:\/\//.test(s(g.url)) ? s(g.url).slice(0, 300) : "", members = Math.max(0, parseInt(g.members, 10) || 0);
      // admin: they own or run it (Skool marks their role); about: its description. Setup's Targeting uses both.
      const admin = g.admin ? 1 : 0, about = s(g.about).slice(0, 500);
      // last_visit (S759, #18): Facebook's last-visit time from the 0.8.3+ data reader, Unix seconds. A visit
      // newer by over a day is worth a write; smaller moves aren't (keeps a daily re-read nearly free).
      const lv = Number.isFinite(+g.last_visit) && +g.last_visit > 1e9 && +g.last_visit < 4e9 ? Math.floor(+g.last_visit) : 0;
      const old = existing.get(gid);
      const lvMoved = lv && (!old || Math.abs(lv - (+old.last_visit || 0)) > 86400);
      if (old && !lvMoved && old.name === name && old.url === gurl && (old.admin || 0) === admin && Math.abs((old.members || 0) - members) <= Math.max(5, (old.members || 0) * 0.1)) continue;
      const keepLv = lv || (old && +old.last_visit) || 0;
      stmts.push(env.DB.prepare("INSERT INTO member_groups (member_id,channel,group_id,name,url,members,imported_at,admin,about,last_visit) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(member_id,channel,group_id) DO UPDATE SET name=excluded.name, url=excluded.url, members=excluded.members, imported_at=excluded.imported_at, admin=excluded.admin, about=excluded.about, last_visit=excluded.last_visit")
        .bind(m.id, c, gid, name, gurl, members, now(), admin, about, keepLv));
    }
    if (!partial) for (const gid of existing.keys()) if (!seen.has(gid)) stmts.push(env.DB.prepare("DELETE FROM member_groups WHERE member_id=? AND channel=? AND group_id=?").bind(m.id, c, gid));
  }
  stmts.push(env.DB.prepare("UPDATE devices SET last_seen=?, version=COALESCE(NULLIF(?,''),version) WHERE id=?").bind(now(), s(b && b.version).slice(0, 20), d.id));
  if (stmts.length) await env.DB.batch(stmts);
}

async function meFor(env, d, m) {
  const ch = (await env.DB.prepare("SELECT channel,enabled,state,checked_at,account FROM device_channels WHERE device_id=?").bind(d.id).all()).results;
  const counts = (await env.DB.prepare("SELECT channel, COUNT(*) AS n FROM member_groups WHERE member_id=? GROUP BY channel").bind(m.id).all()).results;
  const channels = {};
  for (const c of CHANNELS) channels[c] = { enabled: false, state: "off", groups: 0 };
  for (const r of ch) channels[r.channel] = { ...channels[r.channel], enabled: !!r.enabled, state: r.state, account: r.account || "", checked_at: r.checked_at };
  for (const r of counts) if (channels[r.channel]) channels[r.channel].groups = r.n;
  // What the person set up in Claude (beta: chimein_my_setup). The extension follows it.
  let settings = {};
  try {
    const row = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(m.id).first();
    if (row) {
      const all = JSON.parse(row.json);
      for (const k of ["channels", "watch", "home", "run_days", "run_time", "timezone", "caps", "dms", "max_items", "setup"]) if (k in all) settings[k] = all[k];
    }
  } catch (e) { settings = {}; }
  return { email: m.email, active: !!m.active, channels, settings };
}

// Privacy policy for the extension (linked from the Chrome Web Store listing). DRAFT: Christopher to review.
function privacyPage() {
  const body = `${header("")}<div class="card" style="max-width:760px;margin:6vh auto">
<h1 style="font-size:34px">Chime In: privacy</h1>
<p class="m">Chime In is made by Dreamtech for members of Tech Mastery for Entrepreneurs. Last updated 10 December 2026.</p>
<h3>What the Chime In browser extension reads</h3>
<p class="big">Only on the sites you switch on (Skool, Facebook, Instagram, LinkedIn, YouTube, Substack), and only while you're signed in to them in your own browser:</p>
<ul class="big"><li>whether you're signed in (by checking that the site's login cookie exists);</li>
<li>your account name or @handle on that site, and on Instagram and LinkedIn your follower, following and connection counts, so you can see which account Chime In is using;</li>
<li>the list of communities and groups you're in (name, link, member count), and whether you run them;</li>
<li>during your daily run (or a run you start): the recent posts and comments in the communities, groups and feeds you chose, and the comments on your own recent posts and videos. The extension opens those pages in your browser, one at a time, and sends their text to Chime In, which picks the conversations worth your time and drafts replies;</li>
<li>during those runs, for each channel where you left Messages switched on (Channels page): your message inbox, to see who is waiting for a reply from you. That is the list of your conversations with the latest message shown for each, and on Skool also the recent messages in the conversations waiting on you, so Chime In can draft a reply for you to approve. Switch Messages off for a channel and its inbox isn't read.</li></ul>
<h3>How often it runs</h3>
<p class="big">Once a day at the time you choose, plus whenever you start a run yourself. Every 6 hours it re-checks that you're still signed in to the channels you switched on. Every minute it asks Chime In whether there is work waiting (a run, a check, or a reply you approved); that request contains only a random device token, no personal content.</p>
<h3>Posting, only what you approve</h3>
<p class="big">The extension posts only a reply you approved in the Chime In app, one exact text for one exact post: on Skool, and on Facebook and Instagram only if you switched "Post for me" on for that site (with a daily limit). It types that reply into the site's own comment box in your browser and submits it, the same as doing it by hand, and never posts the same reply twice. Likes and Skool messages you approve in the app are sent the same way. Nothing goes out without your approval of that exact item, and it never follows or joins anything. If you switched on "Skool runs in the cloud" (next section), your approved Skool items are sent through Skoolgrades instead of by the extension.</p>
<h3 id="skoolgrades">Skool through your Skoolgrades connection (optional)</h3>
<p class="big">Skoolgrades is Dreamtech's other product, for Skool community owners. If you have a Skoolgrades account under the same email address, with Skool connected there, you can switch on <b>Skool runs in the cloud</b> on Chime In's Channels page. It is off unless you switch it on, and you can switch it off again at any time.</p>
<p class="big">With it on, Skool is read, and the Skool replies, likes and messages you approve are sent, from Dreamtech's servers by Skoolgrades, using the Skool sign-in already saved in your Skoolgrades account, instead of by the Chime In extension in your browser. So Chrome doesn't need to be open for Skool, and Skool sees these requests coming from Dreamtech's servers rather than from your computer.</p>
<ul class="big"><li><b>What Chime In sends to Skoolgrades:</b> your email address (to find your Skoolgrades account) and each Skool request to make: which community page, post or conversation to read and, for an item you approved, the exact reply, like or message.</li>
<li><b>What comes back to Chime In:</b> the same Skool content the extension would have read (posts and comments in the communities you chose, your Skool conversation list and the conversations waiting on you), and whether each approved item went out.</li>
<li><b>Your Skool sign-in stays in Skoolgrades.</b> Chime In never receives it. Skoolgrades holds it, encrypted, because you connected Skool there, under the <a href="https://www.skoolgrades.com/privacy" target="_blank" rel="noopener">Skoolgrades privacy policy</a>.</li>
<li><b>Only what Chime In needs.</b> Through this connection Skoolgrades will only read a community page, a post's comments or your Skool messages, and only send a like, a message or a reply you approved. It works at a human pace like the extension (a couple of requests, then a pause), stops for 30 minutes at the first warning from Skool, and has its own daily limits (at most 150 reads, 30 approved replies and messages, and 100 approved likes a day; anything over that waits for the extension).</li>
<li><b>What Skoolgrades keeps:</b> how many requests were made for you each day, and for each approved item whether Skool accepted it. It doesn't keep the posts, comments or messages it read for Chime In.</li></ul>
<p class="big">To stop, switch <b>Skool runs in the cloud</b> off on the Channels page (Skool then goes back to the extension in your browser), or disconnect Skool in Skoolgrades.</p>
<h3>What it sends, and to whom</h3>
<p class="big">Only to Dreamtech's Chime In service (chime-in.christopher-ee2.workers.dev, or chime-in-beta.christopher-ee2.workers.dev for early-access members): which channels you switched on, whether you're signed in, the account name and counts above, your community and group list, the text of the pages it read for your runs, the extension's version and the name of your browser (for example Chrome). It is linked to the email address you use for Chime In.</p>
<p class="big">It is never sold, never used for advertising, and never shared with anyone else. The only other companies that handle it are the ones that run the service for us: Cloudflare (hosting and database), Anthropic (its Claude AI reads the posts to choose conversations and draft your replies; it does not use them to train its models) and Resend (which delivers our emails, so it handles your email address). If you switched on "Skool runs in the cloud", your Skool requests are also handled by Skoolgrades (Dreamtech's own service) and the companies that host it, Vercel and Supabase.</p>
<h3>What it's used for</h3>
<p class="big">Only to run Chime In for you: to show which account is connected on each channel, to find conversations worth joining and draft replies for your approval, to post the replies you approve, and to tell you when a channel needs you to sign in again. Nobody at Dreamtech looks at an individual member's information unless that member asks us for help, or we need to for security or to meet a legal duty.</p>
<p class="big">Chime In's use of the information it receives follows the Chrome Web Store User Data Policy, including the Limited Use requirements.</p>
<h3>What else Chime In keeps</h3>
<p class="big">Separately from the extension, the settings and notes you create with Claude while using Chime In (your business details, voice notes, drafts and history) are stored on the same service, so your daily run can use them.</p>
<h3>What it never does</h3>
<ul class="big"><li>It never reads your passwords, and it never sends your login cookies to Dreamtech or anyone else. To read your own account details from a site you switched on, the extension uses that site's session values (for example a security token) inside your browser, in requests made only to that same site.</li><li>It never posts, likes or messages anything you didn't approve, and never joins or follows anything.</li><li>It doesn't track the other websites you visit, and it never reads a site you haven't switched on.</li></ul>
<h3>Keeping and deleting</h3>
<p class="big">Your channel settings and group list are kept while you use Chime In. Switching a channel off stops reading on that site, and removing the extension stops all reading. To delete everything we hold about you, email <b>christopher@dreamtechbff.com</b> and we'll delete it within 30 days.</p>
</div>`;
  return htmlResponse(installShell("Chime In privacy", body), "");
}

export async function handleExt(request, env, url, path) {
  if (path === "/privacy" && request.method === "GET") return privacyPage();
  if ((path === "/help" || path.startsWith("/help/")) && request.method === "GET") {
    const { title, html } = helpBody(path.slice(6).replace(/\/$/, ""), url.origin);
    return htmlResponse(installShell(title, `${header("")}<style>${HELP_CSS}</style><div class="card" style="max-width:760px;margin:6vh auto">${html}</div>`), "");
  }
  if (path === "/install" && request.method === "GET") return installPage(request, env, url);
  if (!path.startsWith("/ext/")) return null;
  if (path === "/ext/pair" && request.method === "POST") return pair(request, env);
  if (path === "/ext/share" && request.method === "POST") return saveShare(request, env);
  const who = await deviceFromRequest(request, env);
  if (!who) return json({ error: "not_connected" }, 401);
  const { d, m } = who;
  if (!m.active) return json({ error: "no_access", message: "Your Chime In access has ended." }, 403);
  let b = {};
  if (request.method === "POST") { try { b = await request.json(); } catch { b = {}; } }
  if (path === "/ext/me" && request.method === "GET") return json(await meFor(env, d, m));
  // latest (S759): the store's newest version; 0.8.4+ fetches and installs it by itself when it's behind.
  if (path === "/ext/channels" && request.method === "POST") { await saveChannels(env, d, m, b); const { LATEST_EXT } = await import("./channelsui.js"); return json({ ok: true, latest: LATEST_EXT, ...(await meFor(env, d, m)) }); }
  // The extension asks every minute whether Claude wants a recheck. One read; a write only when there is one.
  if (path === "/ext/work") return json(await handleWork(env, request, m, b, d));
  if (path === "/ext/poll" && request.method === "GET") {
    const r = s(d.recheck);
    // "Last seen" at most every 5 minutes (one small write), so the app can tell when the computer is asleep.
    if (!d.last_seen || Date.now() - Date.parse(d.last_seen) > 5 * 60 * 1000) await env.DB.prepare("UPDATE devices SET last_seen=? WHERE id=?").bind(now(), d.id).run().catch(() => {});
    // 0.6.0 extensions also read "work": jobs waiting for them (they then call /ext/work).
    if (!r) return json({ recheck: null, work: await workCount(env, m.id).catch(() => 0) });
    await env.DB.prepare("UPDATE devices SET recheck='', last_seen=? WHERE id=?").bind(now(), d.id).run();
    let req = null; try { req = JSON.parse(r); } catch {}
    return json({ recheck: req });
  }
  if (path === "/ext/heartbeat" && request.method === "POST") {
    await env.DB.prepare("UPDATE devices SET last_seen=?, version=COALESCE(NULLIF(?,''),version) WHERE id=?").bind(now(), s(b.version).slice(0, 20), d.id).run();
    return json({ ok: true });
  }
  if (path === "/ext/unlink" && request.method === "POST") {
    await env.DB.batch([env.DB.prepare("DELETE FROM device_channels WHERE device_id=?").bind(d.id), env.DB.prepare("DELETE FROM devices WHERE id=?").bind(d.id)]);
    return json({ ok: true });
  }
  return json({ error: "not_found" }, 404);
}

// ---------- owner tool ----------
export async function callExtAdmin(env, origin, m, name, a) {
  if (name !== "chimein_admin_extension") return undefined;
  // Same owner-only test as chimein_admin_work, reachable from clients that still have the older tool list.
  if (a.work_action) return callWorkAdmin(env, m, { ...a, action: a.work_action });
  const email = s(a.email).trim().toLowerCase();
  const target = email ? await env.DB.prepare("SELECT * FROM members WHERE email=? ORDER BY active DESC, created LIMIT 1").bind(email).first() : m;
  if (!target) throw new Error("No member with that email.");
  if (a.action === "link") {
    const test = target.access === "owner" || a.reusable === true;
    const link = await makeInstallLink(env, origin, target.id, test);
    return { install_url: link, for: target.email, reusable: test, expires: test ? "in 30 days (test link, works every time)" : "in 30 minutes, one use", note: env.EXT_STORE_URL ? "Open it on the computer where the extension will run. The page has an Add to Chrome button (Chrome Web Store)." : "Open it on the computer where the extension will run. Test build: the page shows the Load unpacked steps until EXT_STORE_URL is set." };
  }
  if (a.action === "status") {
    const devices = (await env.DB.prepare("SELECT id,browser,version,created,last_seen FROM devices WHERE member_id=? ORDER BY created DESC").bind(target.id).all()).results;
    for (const d of devices) d.channels = (await env.DB.prepare("SELECT channel,enabled,state,account,checked_at,groups_error,groups_error_at FROM device_channels WHERE device_id=?").bind(d.id).all()).results;
    const groups = (await env.DB.prepare("SELECT channel,name,members FROM member_groups WHERE member_id=? ORDER BY channel, members DESC").bind(target.id).all()).results;
    const byChannel = {};
    for (const g of groups) (byChannel[g.channel] = byChannel[g.channel] || []).push(g.name + (g.members ? ` (${g.members})` : ""));
    const summary = Object.fromEntries(Object.entries(byChannel).map(([c, list]) => [c, { count: list.length, first: list.slice(0, 15) }]));
    return { for: target.email, devices, groups: summary };
  }
  throw new Error("action must be link or status");
}
