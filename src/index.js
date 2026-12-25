import { ICON_LINKS, iconResponse } from "./icon.js";
import { handleAccount } from "./account.js";
import { handleSetupFlow } from "./setupflow.js";
import { V4_MIGRATIONS, INSTRUCTIONS, TOOLS, ADMIN_TOOLS_V4, callToolV4, VERSION } from "./v4.js";
import { COVER_URI, COVER_MIME, COVER_META, COVER_HTML } from "./cover.js";
import { EXT_MIGRATIONS, EXT_ADMIN_TOOLS, handleExt, callExtAdmin, makeInstallLink, isPhone, phoneNotice } from "./ext.js";
import { BETA_MIGRATIONS, BETA_TOOLS, BETA_INSTRUCTIONS, isBeta, betaAllowed, callBeta, getSettings } from "./beta.js";
import { COMPARE_TOOLS, COMPARE_MIGRATIONS, runCompare, comparePage } from "./compare.js";
import { WORK_TOOLS, WORK_MIGRATIONS, callWorkAdmin } from "./work.js";
import { MEMORY_MIGRATIONS } from "./memory.js";
import { dailySweeps } from "./sweep.js";

// Set per request from env.BETA: the beta Worker (wrangler --env beta) serves the extension-based setup.
let BETA_MODE = false;

// Chime In — Dreamtech social listening (v0.4).
// v0.4: the member's plan, voice, rules and drafts live in their own Claude project (SOT.md, Drafts.md, History.md),
// run by the playbook this connector serves. The connector adds shared resources: Skool community search,
// the AI health check, and the shared community rules book + monitoring (see src/v4.js). No member page any more.
// Posting still happens in their own Chrome, driven by their own Claude. Nothing here calls an AI model.
//
// Routes
//   POST /mcp                 the connector (OAuth Bearer token; one URL for everyone)
//   /.well-known/oauth-*      discovery for Claude's "Sign in now"
//   /oauth/register|authorize|email|verify|token   OAuth 2.1 + PKCE; sign-in = 6-digit code emailed to the member
//   GET  /welcome?session_id  after Stripe checkout: how to connect
//   POST /stripe              Stripe webhook: creates members, turns access off on cancel
//
// Access is by email: an active member row tagged admin_pass (granted with chimein_admin_grant) or
// stripe_pass (came through Stripe checkout). Dreamtech owners are 'owner'.
// Secrets: RESEND_API_KEY, STRIPE_WEBHOOK_SECRET, ADMIN_KEY (Bearer, for testing only)
// Vars:    MAIL_FROM (e.g. "Chime In <signin@dreamtechbff.com>"), OWNER_EMAILS (comma list, get admin tools), BUY_URL, SUPPORT
//          SG_SUPABASE_URL, SG_SUPABASE_ANON (Skoolgrades publishable key), secret SG_CHIMEIN_KEY (community search)
//          DEV_SHOW_CODE=1 only in local dev (shows the code on the page instead of emailing)

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, email TEXT DEFAULT '', name TEXT DEFAULT '',
    access TEXT DEFAULT 'paid', active INTEGER DEFAULT 1,
    stripe_customer TEXT DEFAULT '', stripe_subscription TEXT DEFAULT '', checkout_session TEXT DEFAULT '',
    created TEXT, updated TEXT, last_seen TEXT)`,
  `CREATE INDEX IF NOT EXISTS members_email ON members(email)`,
  `CREATE INDEX IF NOT EXISTS members_sub ON members(stripe_subscription)`,
  `CREATE TABLE IF NOT EXISTS brands (
    id TEXT PRIMARY KEY, member_id TEXT NOT NULL, name TEXT NOT NULL, brief TEXT DEFAULT '',
    goals TEXT DEFAULT '[]', guardrails TEXT DEFAULT '[]', schedule TEXT DEFAULT '{}', voice TEXT DEFAULT '',
    created TEXT, updated TEXT)`,
  `CREATE INDEX IF NOT EXISTS brands_member ON brands(member_id)`,
  `CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, name TEXT NOT NULL,
    platform TEXT DEFAULT '', url TEXT DEFAULT '', tier TEXT DEFAULT 'help only',
    rules TEXT DEFAULT '', is_on INTEGER DEFAULT 1, notes TEXT DEFAULT '', updated TEXT)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS channels_brand_name ON channels(brand_id, name)`,
  `CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, brand_id TEXT NOT NULL,
    kind TEXT DEFAULT 'opportunity', channel TEXT DEFAULT '', platform TEXT DEFAULT '',
    url TEXT DEFAULT '', author TEXT DEFAULT '', original TEXT DEFAULT '',
    draft TEXT DEFAULT '', flags TEXT DEFAULT '',
    status TEXT DEFAULT 'pending', note TEXT DEFAULT '',
    created TEXT, updated TEXT, posted_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS items_brand_status ON items(brand_id, status)`,
  `CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, redirect_uris TEXT NOT NULL, client_name TEXT DEFAULT '', created TEXT)`,
  `CREATE TABLE IF NOT EXISTS oauth_pending (id TEXT PRIMARY KEY, params TEXT NOT NULL, email TEXT DEFAULT '', code_hash TEXT DEFAULT '',
    attempts INTEGER DEFAULT 0, sends INTEGER DEFAULT 0, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS oauth_codes (code TEXT PRIMARY KEY, member_id TEXT NOT NULL, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS oauth_tokens (hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, client_id TEXT DEFAULT '', expires INTEGER NOT NULL, created TEXT)`,
  `CREATE INDEX IF NOT EXISTS oauth_tokens_member ON oauth_tokens(member_id)`,
];

let schemaReady = false;
// Added after launch: each runs once and is ignored if already applied.
const MIGRATIONS = [
  `ALTER TABLE oauth_tokens ADD COLUMN tools_hash TEXT DEFAULT ''`,
  `ALTER TABLE oauth_tokens ADD COLUMN client TEXT DEFAULT ''`,
  `ALTER TABLE oauth_tokens ADD COLUMN alerted_at INTEGER DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT DEFAULT '', refresh INTEGER DEFAULT 0, active INTEGER DEFAULT 1, created TEXT)`,
  `CREATE TABLE IF NOT EXISTS announcement_seen (member_id TEXT NOT NULL, ann_id TEXT NOT NULL, seen TEXT, PRIMARY KEY (member_id, ann_id))`,
  // v0.3: page sign-in. kind 'link' = one-time link from chimein_dashboard (15 min); kind 'session' = browser cookie (30 days).
  `CREATE TABLE IF NOT EXISTS web_sessions (hash TEXT PRIMARY KEY, member_id TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, created TEXT)`,
  `CREATE INDEX IF NOT EXISTS web_sessions_member ON web_sessions(member_id)`,
  // 5 Dec 2026: access tags premium / comp / paid become admin_pass (granted) / stripe_pass (came through Stripe checkout).
  `UPDATE members SET access = CASE WHEN checkout_session<>'' THEN 'stripe_pass' ELSE 'admin_pass' END WHERE access IN ('premium','comp','paid')`,
];

// Each new worker instance used to run every migration one by one (~3 s before the first byte).
// Now: one quick check of the stored schema stamp; the full run happens only when the code's migrations changed.
async function ensureSchema(db) {
  if (schemaReady) return;
  const all = SCHEMA.concat(MIGRATIONS, V4_MIGRATIONS, EXT_MIGRATIONS, BETA_MIGRATIONS, COMPARE_MIGRATIONS, WORK_MIGRATIONS, MEMORY_MIGRATIONS);
  const stamp = all.length + ":" + all.join("").length;
  try {
    const r = await db.prepare("SELECT v FROM schema_meta WHERE k='schema'").first();
    if (r && r.v === stamp) { schemaReady = true; return; }
  } catch {}
  await db.batch(SCHEMA.map((q) => db.prepare(q)));
  // CREATE ... IF NOT EXISTS statements are safe to repeat, so neighbours go to the database as one call; ALTERs run
  // alone because they fail once the column exists. Same order as before, far fewer database calls per cold start.
  let run = [];
  const flush = async () => {
    if (!run.length) return;
    const qs = run; run = [];
    try { await db.batch(qs.map((q) => db.prepare(q))); }
    catch { for (const q of qs) { try { await db.prepare(q).run(); } catch {} } }
  };
  for (const q of MIGRATIONS.concat(V4_MIGRATIONS, EXT_MIGRATIONS, BETA_MIGRATIONS, COMPARE_MIGRATIONS, WORK_MIGRATIONS, MEMORY_MIGRATIONS)) {
    if (/^\s*CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS/i.test(q)) run.push(q);
    else { await flush(); try { await db.prepare(q).run(); } catch {} }
  }
  await flush();
  await db.prepare("CREATE TABLE IF NOT EXISTS schema_meta (k TEXT PRIMARY KEY, v TEXT)").run();
  await db.prepare("INSERT INTO schema_meta (k,v) VALUES ('schema',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").bind(stamp).run();
  schemaReady = true;
}

const now = () => new Date().toISOString();
const rand = (n) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
};
const newId = (p) => p + "_" + rand(10);
const j = (v, f) => { try { return JSON.parse(v); } catch { return f; } };
const s = (v) => (v === undefined || v === null ? "" : String(v));
const json = (d, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

function safeEqual(a, b) {
  a = s(a); b = s(b);
  if (!a || !b || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const connectorUrl = (origin) => origin + "/mcp";
const sha256hex = async (x) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ownerEmails = (env) => s(env.OWNER_EMAILS).toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
const isOwnerEmail = (env, email) => ownerEmails(env).includes(s(email).toLowerCase());

// ---------- members ----------

// Owners (Dreamtech) always have access and get the admin tools.
async function ensureOwner(env, email) {
  const db = env.DB;
  email = s(email).toLowerCase();
  let m = await db.prepare("SELECT * FROM members WHERE email=? ORDER BY created LIMIT 1").bind(email).first();
  const t = now();
  if (!m) {
    const id = newId("m");
    await db.prepare("INSERT INTO members (id,key,email,name,access,active,created,updated) VALUES (?,?,?,'Dreamtech','owner',1,?,?)").bind(id, rand(32), email, t, t).run();
    m = await db.prepare("SELECT * FROM members WHERE id=?").bind(id).first();
  } else if (m.access !== "owner" || !m.active) {
    await db.prepare("UPDATE members SET access='owner', active=1, updated=? WHERE id=?").bind(t, m.id).run();
    m = { ...m, access: "owner", active: 1 };
  }
  return m;
}

async function memberFromRequest(request, env) {
  const h = s(request.headers.get("authorization"));
  if (!/^Bearer\s+/i.test(h)) return null;
  const tok = h.replace(/^Bearer\s+/i, "").trim();
  if (env.ADMIN_KEY && safeEqual(tok, env.ADMIN_KEY)) {
    const first = ownerEmails(env)[0];
    return first ? ensureOwner(env, first) : null;
  }
  if (!/^ci_[a-z0-9]{40,}$/.test(tok)) return null;
  const row = await env.DB.prepare("SELECT * FROM oauth_tokens WHERE hash=?").bind(await sha256hex(tok)).first();
  if (!row || row.expires < Date.now()) return null;
  let m = await env.DB.prepare("SELECT * FROM members WHERE id=?").bind(row.member_id).first();
  if (m && isOwnerEmail(env, m.email) && m.access !== "owner") m = await ensureOwner(env, m.email);
  if (m) m._tok = { hash: row.hash, tools_hash: s(row.tools_hash), client: s(row.client), alerted_at: Number(row.alerted_at || 0) };
  return m;
}

// ---------- update alerts ----------
// Changing a tool's name, description or schema (or the server instructions) only reaches someone after their
// Claude / ChatGPT reloads the tool list. We record the tool list each connection loaded; when it's out of date,
// tool results carry a notice telling them how to refresh, with what's new. Playbook and behaviour changes need nothing.

const betaGrant = (x) => x.name !== "chimein_admin_grant" ? x : { ...x, inputSchema: { ...x.inputSchema, properties: { ...x.inputSchema.properties, email_them: { type: "boolean", description: "Email them the setup steps from signin@dreamtechbff.com (default true)." } } } };
const betaCheck = (x) => x.name !== "chimein_check_draft" ? x : { ...x,
  description: x.description.replace("Nothing is stored.", "") + " Also a hard rules check against this community's logged rules: links, promotion (days, window, promo thread) and mentioning their own community or business. If rules.verdict is 'blocked' (do_not_post true), never show or post that draft: fix what rules.problems says and check again, or drop it and say why. Nothing is stored.",
  inputSchema: { ...x.inputSchema, properties: { ...x.inputSchema.properties,
    asked_for_it: { type: "boolean", description: "True only if the person you're replying to directly asked for a link, tool, resource or recommendation." },
    in_promo_thread: { type: "boolean", description: "True if this goes inside the community's official promo thread." },
    own_names: { type: "array", items: { type: "string" }, description: "Extra names of their business, community, products or website, if not already saved in settings own_names." } } } };
const baseTools = () => (BETA_MODE ? TOOLS.map(betaCheck).concat(BETA_TOOLS) : TOOLS);
const toolsFor = (m) => (m.access === "owner" ? baseTools().concat(BETA_MODE ? ADMIN_TOOLS.map(betaGrant) : ADMIN_TOOLS) : baseTools());
const instructionsNow = () => (BETA_MODE ? BETA_INSTRUCTIONS : INSTRUCTIONS);
const hashCache = {};
async function toolsHash(m) {
  const k = (BETA_MODE ? "b" : "") + (m.access === "owner" ? "o" : "m");
  if (!hashCache[k]) hashCache[k] = (await sha256hex(JSON.stringify(toolsFor(m)) + "|" + instructionsNow())).slice(0, 16);
  return hashCache[k];
}

function clientOf(name) {
  name = s(name).toLowerCase();
  if (/openai|chatgpt/.test(name)) return "chatgpt";
  if (/claude|anthropic/.test(name)) return "claude";
  return "";
}

const REFRESH_STEPS = {
  claude: "In Claude: open Settings → Connectors, find Chime In, click the ⋯ menu and choose \"Refresh tools list\". If the new feature still doesn't show, click Disconnect, then Connect and sign in again with your email. Then start a new chat.",
  chatgpt: "In ChatGPT: open Settings → Apps (or chatgpt.com/plugins), open Chime In and click Refresh. Then start a new chat.",
};
const refreshSteps = (client) => REFRESH_STEPS[client] || REFRESH_STEPS.claude + "\nUsing ChatGPT? " + REFRESH_STEPS.chatgpt;

async function noticesFor(env, m, toolName) {
  const db = env.DB;
  const lines = [];
  const tok = m._tok;
  const anns = (await db.prepare("SELECT a.* FROM announcements a WHERE a.active=1 ORDER BY a.created DESC LIMIT 10").all()).results;
  const seen = new Set((await db.prepare("SELECT ann_id FROM announcement_seen WHERE member_id=?").bind(m.id).all()).results.map((r) => r.ann_id));

  if (tok && tok.tools_hash && tok.tools_hash !== (await toolsHash(m))) {
    const due = toolName === "chimein_start" || Date.now() - tok.alerted_at > 6 * 3600 * 1000;
    if (due) {
      const news = anns.filter((a) => a.refresh).slice(0, 3).map((a) => `• ${a.title}${a.body ? ": " + a.body : ""}`).join("\n");
      lines.push(`⚠️ Chime In has an update that needs a quick refresh before you can use it.${news ? "\nWhat's new:\n" + news : ""}\nHow to refresh (30 seconds):\n${refreshSteps(tok.client)}`);
      await db.prepare("UPDATE oauth_tokens SET alerted_at=? WHERE hash=?").bind(Date.now(), tok.hash).run();
    }
  }
  const fresh = anns.filter((a) => !seen.has(a.id) && !(a.refresh && lines.length));
  for (const a of fresh.slice(0, 2)) lines.push(`📣 ${a.title}${a.body ? "\n" + a.body : ""}`);
  const mark = anns.filter((a) => !seen.has(a.id) && (fresh.slice(0, 2).includes(a) || (a.refresh && lines.length)));
  if (mark.length) await db.batch(mark.map((a) => db.prepare("INSERT OR IGNORE INTO announcement_seen (member_id,ann_id,seen) VALUES (?,?,?)").bind(m.id, a.id, now())));
  return lines.length ? lines.join("\n\n") : "";
}

export async function grant(db, { email, name, access }) {
  email = s(email).trim().toLowerCase();
  if (!email) throw new Error("Give an email.");
  access = "admin_pass"; // every grant from the admin tool; Stripe checkouts are tagged stripe_pass
  const t = now();
  const existing = await db.prepare("SELECT * FROM members WHERE email=? AND access<>'owner' ORDER BY created LIMIT 1").bind(email).first();
  if (existing) {
    await db.prepare("UPDATE members SET access=?, active=1, name=COALESCE(NULLIF(?,''),name), updated=? WHERE id=?").bind(access, s(name), t, existing.id).run();
    return { ...existing, access, active: 1 };
  }
  const m = { id: newId("m"), key: rand(32), email, name: s(name), access };
  await db.prepare("INSERT INTO members (id,key,email,name,access,active,created,updated) VALUES (?,?,?,?,?,1,?,?)")
    .bind(m.id, m.key, m.email, m.name, m.access, t, t).run();
  return m;
}

// ---------- Stripe ----------

async function stripeGet(env, path) {
  const r = await fetch("https://api.stripe.com/v1/" + path, { headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY } });
  if (!r.ok) throw new Error("Stripe " + r.status);
  return r.json();
}

// Create (once) the member for a completed checkout. Safe to call from both the webhook and /welcome.
async function memberFromCheckout(db, sess) {
  const done = sess.status === "complete" && (sess.payment_status === "paid" || sess.payment_status === "no_payment_required");
  if (!done) return null;
  const found = await db.prepare("SELECT * FROM members WHERE checkout_session=?").bind(sess.id).first();
  if (found) return found;
  const email = s(sess.customer_details && sess.customer_details.email).toLowerCase();
  const total = Number(sess.amount_total || 0);
  const t = now();
  const access = "stripe_pass"; // any completed checkout; amount_total 0 means the 100%-off code was used
  // Same email bought before (or was granted)? Reuse that account so their plans come back.
  const prior = email && (await db.prepare("SELECT * FROM members WHERE email=? AND access<>'owner' ORDER BY created LIMIT 1").bind(email).first());
  if (prior) {
    await db.prepare("UPDATE members SET access=?, active=1, stripe_customer=?, stripe_subscription=?, checkout_session=?, updated=? WHERE id=?")
      .bind(access, s(sess.customer), s(sess.subscription), sess.id, t, prior.id).run();
    return db.prepare("SELECT * FROM members WHERE id=?").bind(prior.id).first();
  }
  const m = {
    id: newId("m"), key: rand(32), email, name: s(sess.customer_details && sess.customer_details.name),
    access,
  };
  await db.prepare("INSERT INTO members (id,key,email,name,access,active,stripe_customer,stripe_subscription,checkout_session,created,updated) VALUES (?,?,?,?,?,1,?,?,?,?,?)")
    .bind(m.id, m.key, m.email, m.name, m.access, s(sess.customer), s(sess.subscription), sess.id, t, t).run();
  return db.prepare("SELECT * FROM members WHERE id=?").bind(m.id).first();
}

async function verifyStripe(env, payload, header) {
  const parts = Object.fromEntries(s(header).split(",").map((p) => p.split("=")));
  const ts = parts.t;
  const sigs = s(header).split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!ts || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 600) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.STRIPE_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(ts + "." + payload));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((x) => safeEqual(x, hex));
}

async function handleStripe(request, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) return new Response("Not configured", { status: 503 });
  const payload = await request.text();
  if (!(await verifyStripe(env, payload, request.headers.get("stripe-signature")))) return new Response("Bad signature", { status: 400 });
  const ev = j(payload, {});
  const o = (ev.data && ev.data.object) || {};
  const db = env.DB;
  if (ev.type === "checkout.session.completed") {
    const had = await db.prepare("SELECT 1 FROM members WHERE checkout_session=?").bind(s(o.id)).first();
    const m = await memberFromCheckout(db, o);
    if (BETA_MODE && m && !had) { try { await sendWelcomeEmail(env, new URL(request.url).origin, m.email); } catch {} }
  }
  if (ev.type === "customer.subscription.deleted" || ev.type === "customer.subscription.updated") {
    const on = ["active", "trialing", "past_due"].includes(o.status) ? 1 : 0;
    await db.prepare("UPDATE members SET active=?, updated=? WHERE stripe_subscription=?").bind(on, now(), s(o.id)).run();
  }
  return json({ received: true });
}

async function handleWelcome(request, env, url) {
  const sid = url.searchParams.get("session_id") || "";
  let m = null;
  if (/^cs_[A-Za-z0-9_]{20,}$/.test(sid)) {
    // The webhook normally creates the member first; the long, unguessable session id is the proof of purchase.
    m = await env.DB.prepare("SELECT * FROM members WHERE checkout_session=?").bind(sid).first();
    if (!m && env.STRIPE_SECRET_KEY) {
      try { m = await memberFromCheckout(env.DB, await stripeGet(env, "checkout/sessions/" + sid)); } catch {}
    }
    if (m && !m.active) m = null;
  }
  if (!m) return page("Chime In", `<h1>We couldn't find that purchase yet.</h1><p>If you just paid, wait a few seconds and reload this page. ${esc(env.SUPPORT || "")}</p>`);
  if (BETA_MODE) return startSetupSession(env, m.id, url.origin);
  return page("You're in", `<h1>You're in.</h1>${connectSteps(url.origin, m.email)}`);
}

// The extension-based setup (beta): connector, sign in, then "Set up Chime In" in any chat.
const setupSteps = (origin, email) => [
  `Open your setup page in Chrome on your computer: ${origin}/setup. Sign in with ${email} (we'll email you a code).`,
  `The page walks you through the rest, about 5 minutes: add the Chime In extension, switch on your channels (Skool, Facebook, Instagram, LinkedIn, YouTube, Substack), choose how much Chime In does each day, and check your own spaces and themes.`,
  `That's it: Chime In finds conversations worth joining every morning and your list appears in the Chime In app. Nothing is posted until you approve it.`,
];

const connectSteps = (origin, email) => BETA_MODE
  ? `<ol>${setupSteps(origin, email).map((x) => `<li>${esc(x).replace(/Set up Chime In/, "<b>Set up Chime In</b>").replace(esc(connectorUrl(origin)), `<b>${esc(connectorUrl(origin))}</b>`)}</li>`).join("")}</ol><p>An email with these steps is on its way to <b>${esc(email)}</b>.</p>`
  : `<ol>
<li>In Claude, open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.</li>
<li>Name: <b>Chime In</b>. URL: <b>${esc(connectorUrl(origin))}</b></li>
<li>Click <b>Connect</b> and sign in with <b>${esc(email)}</b>. We'll email you a code.</li>
<li>Have Claude in Chrome installed, and be signed in to your groups in Chrome.</li>
<li>In Claude, create a project named after your business (for example "Bloom Coaching Chime In"), open a chat inside it and say: <b>Set up Chime In</b>.</li>
</ol>`;

// Welcome email with the setup steps (beta flow). Same sender as the sign-in codes.
export async function sendWelcomeEmail(env, origin, to) {
  if (!env.RESEND_API_KEY || !to) return false;
  const steps = setupSteps(origin, to);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>",
      to: [to],
      subject: "You're in: start your Chime In setup",
      text: `Welcome to Chime In.\n\nYou must be on a desktop or laptop computer to set up Chime In. After that you can use your phone to view daily runs.\n\n${steps.map((x, i) => `${i + 1}. ${x}`).join("\n\n")}\n\nQuestions? Reply to christopher@dreamtechbff.com.\n\nChime In by Dreamtech`,
      html: `<p>Welcome to Chime In.</p><p style="background:#FFF4E5;border:1px solid #F5C08A;border-radius:10px;padding:10px 14px"><b>You must be on a desktop or laptop computer</b> to set up Chime In. After that you can use your phone to view daily runs.</p><p><a href="${origin}/setup" style="display:inline-block;background:#C2410C;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Start your Chime In setup</a></p><ol>${steps.map((x) => `<li style="margin-bottom:10px">${esc(x).replace(esc(origin + "/setup"), `<a href="${origin}/setup">${esc(origin + "/setup")}</a>`).replace(/Set up Chime In/, "<b>Set up Chime In</b>")}</li>`).join("")}</ol><p>Questions? Write to christopher@dreamtechbff.com.</p><p style="color:#888">Chime In by Dreamtech</p>`,
    }),
  });
  return r.ok;
}

// ---------- OAuth 2.1 (Claude's "Sign in now"), sign-in by emailed code ----------

const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const CODE_TTL = 10 * 60 * 1000;
// Emailed sign-in codes: 30 minutes (8 Dec: a member timed out while fetching the code from her inbox).
const EMAIL_CODE_TTL = 30 * 60 * 1000;
const TOKEN_TTL = 90 * 24 * 3600 * 1000;

function page(title, inner, status = 200, extraHeaders = {}, script = "") {
  const nonce = script ? rand(16) : "";
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="robots" content="noindex">${ICON_LINKS}
<style>:root{color-scheme:light}body{font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f6f3ee;color:#1c1b19}
.card{background:#fff;width:min(420px,92vw);box-sizing:border-box;border:1px solid #e6e1d8;border-radius:16px;padding:28px;box-shadow:0 6px 28px rgba(0,0,0,.06)}
.brand{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#8a8378;margin-bottom:6px}h1{font-size:22px;margin:0 0 10px}p{color:#4d4840;margin:8px 0}
label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}input{width:100%;box-sizing:border-box;padding:12px;font-size:16px;border:1px solid #cfc8bc;border-radius:10px}
input.code{letter-spacing:.4em;font-size:22px;text-align:center}button,.button{display:block;text-align:center;text-decoration:none;box-sizing:border-box;width:100%;margin-top:16px;padding:12px;border:0;border-radius:10px;background:#1c1b19;color:#fff;font-size:16px;font-weight:600;cursor:pointer}
.m{font-size:13px;color:#8a8378}.err{color:#a3361f;font-weight:600}a{color:#1c1b19}</style></head>
<body><div class="card"><div class="brand">Chime In · by Dreamtech</div>${inner}</div>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'${script ? `; script-src 'nonce-${nonce}'` : ""}`, ...extraHeaders } });
}

function discoveryAS(origin) {
  return {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    registration_endpoint: origin + "/oauth/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    client_id_metadata_document_supported: true,
    scopes_supported: ["chimein"],
  };
}
// The connector answers at /mcp, and also at /app or / for people who paste the page address into Claude or ChatGPT.
const MCP_PATHS = ["/mcp", "/app", "/"]; // /app kept so old pasted page links still reach the connector
const discoveryPR = (origin, path) => ({ resource: origin + (path === "/app" ? "/app" : "/mcp"), authorization_servers: [origin], scopes_supported: ["chimein"], bearer_methods_supported: ["header"] });

// Claude's "Use Claude's published identity" (Client ID Metadata Documents): the client_id is an https URL
// pointing at a JSON document that lists the client's name and redirect URIs.
// Known AI apps whose metadata host may block server-to-server fetches (bot protection). For these only, if the
// document can't be fetched, accept a redirect_uri on the same https origin as the client_id: the code can only
// ever be delivered to that app's own site, and PKCE still protects the exchange.
const CIMD_TRUSTED_HOSTS = ["chatgpt.com", "claude.ai", "claude.com"];

async function cimdClient(url, redirectUri) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const fallback = () => {
    try {
      const r = new URL(s(redirectUri));
      if (CIMD_TRUSTED_HOSTS.includes(u.hostname) && r.protocol === "https:" && r.origin === u.origin) {
        return { id: url, client_name: u.hostname === "chatgpt.com" ? "ChatGPT" : "Claude", redirect_uris: JSON.stringify([r.toString()]) };
      }
    } catch {}
    return null;
  };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(u.toString(), { headers: { accept: "application/json", "user-agent": "ChimeIn-OAuth/1.0 (+https://chime-in.christopher-ee2.workers.dev)" }, redirect: "follow", signal: ctl.signal }).finally(() => clearTimeout(timer));
    if (!r.ok) { console.log("cimd fetch status", r.status, u.hostname); return fallback(); }
    const text = await r.text();
    if (text.length > 20000) return null;
    const doc = JSON.parse(text);
    if (s(doc.client_id) !== url || !Array.isArray(doc.redirect_uris)) { console.log("cimd doc mismatch", u.hostname); return null; }
    const uris = doc.redirect_uris.map(s).filter(validRedirect).slice(0, 10);
    if (!uris.length) return null;
    return { id: url, client_name: s(doc.client_name).slice(0, 100), redirect_uris: JSON.stringify(uris) };
  } catch (e) {
    console.log("cimd fetch error", u.hostname, String(e && e.message || e));
    return fallback();
  }
}

function validRedirect(u) {
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.hostname === "localhost" || p.hostname === "127.0.0.1";
  } catch { return false; }
}

async function oauthRegister(request, env) {
  const body = await request.json().catch(() => ({}));
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(s).slice(0, 10) : [];
  if (!uris.length || !uris.every(validRedirect)) return json({ error: "invalid_redirect_uri" }, 400);
  const id = "cl_" + rand(24);
  await env.DB.prepare("INSERT INTO oauth_clients (id,redirect_uris,client_name,created) VALUES (?,?,?,?)").bind(id, JSON.stringify(uris), s(body.client_name).slice(0, 100), now()).run();
  return json({ client_id: id, redirect_uris: uris, client_name: s(body.client_name), grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none" }, 201);
}

async function getPending(env, pid) {
  if (!/^p_[a-z0-9]{24}$/.test(s(pid))) return null;
  const p = await env.DB.prepare("SELECT * FROM oauth_pending WHERE id=?").bind(pid).first();
  if (!p || p.expires < Date.now()) return null;
  return { ...p, params: j(p.params, {}) };
}

const emailForm = (pid, msg, email, web) => `<h1>${web ? "Set up Chime In" : "Sign in to Chime In"}</h1>
<p>Use the email you signed up with (the one on your Stripe receipt). We'll email you a 6-digit code.</p>
${msg ? `<p class="err">${msg}</p>` : ""}
<form method="POST" action="/oauth/email"><input type="hidden" name="pid" value="${esc(pid)}">
<label for="e">Email</label><input id="e" name="email" type="email" autocomplete="email" required autofocus value="${esc(email || "")}">
<button type="submit">Email me a code</button></form>`;

// Step 1: Claude sends the person here. Check the client, remember the request, ask for their email.
async function oauthAuthorize(env, url, request) {
  const q = Object.fromEntries(url.searchParams);
  if (q.response_type !== "code" || !q.client_id || !q.redirect_uri) return page("Chime In", "<h1>Something's missing</h1><p>Start again from Claude.</p>", 400);
  const client = /^https:\/\//i.test(q.client_id)
    ? await cimdClient(q.client_id, q.redirect_uri)
    : await env.DB.prepare("SELECT * FROM oauth_clients WHERE id=?").bind(q.client_id).first();
  if (!client || !j(client.redirect_uris, []).includes(q.redirect_uri)) return page("Chime In", "<h1>Unknown app</h1><p>Remove the connector in Claude and add it again.</p>", 400);
  if (!q.code_challenge || q.code_challenge_method !== "S256") return page("Chime In", "<h1>Unsupported app</h1><p>This app didn't use a secure sign-in (PKCE).</p>", 400);
  const pid = "p_" + rand(24);
  const params = { client_id: q.client_id, redirect_uri: q.redirect_uri, state: s(q.state), challenge: q.code_challenge, client_name: client.client_name };
  await env.DB.prepare("INSERT INTO oauth_pending (id,params,expires) VALUES (?,?,?)").bind(pid, JSON.stringify(params), Date.now() + 30 * 60 * 1000).run();
  env.DB.prepare("DELETE FROM oauth_pending WHERE expires < ?").bind(Date.now()).run().catch(() => {});
  // Already signed in on this browser (from the setup page)? One click instead of a second email code.
  const known = request && !url.searchParams.get("other") ? await setupMember(request, env) : null;
  if (known) {
    const opens = await opensSetupChat(env, known.id);
    return page("Connect Chime In", `<h1>Connect Chime In to ${esc(client.client_name || "Claude")}</h1>
<p>You're signed in as <b>${esc(known.email)}</b>.</p>
<p><a class="btn" id="approve" href="/oauth/approve?pid=${esc(pid)}&k=${await approveKey(pid, known._setupTok)}" style="display:block;text-align:center;background:#1C1A17;color:#fff;padding:14px;border-radius:12px;text-decoration:none;font-weight:600">Approve and connect</a></p>
<p class="m"><a href="${esc(url.pathname + url.search + "&other=1")}">Use a different email</a></p>${opens ? nextStepNote() : ""}`, 200, {}, opens ? openChatScript("approve", "click") : "");
  }
  return page("Sign in to Chime In", emailForm(pid));
}

// One-click approve for a browser already signed in from the setup page.
// A link (GET), not a form: Claude's sign-in window can drop this site's cookie on form posts.
async function oauthApprove(request, env, url) {
  const p = await getPending(env, url.searchParams.get("pid"));
  if (!p || p.params.web) return page("Chime In", "<h1>This sign-in timed out</h1><p>Go back to Claude and click Connect again.</p>", 400);
  const m = await setupMember(request, env);
  if (!m || !safeEqual(s(url.searchParams.get("k")), await approveKey(p.id, m._setupTok))) return page("Sign in to Chime In", emailForm(p.id));
  const authCode = "ac_" + rand(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO oauth_codes (code,member_id,client_id,redirect_uri,challenge,expires) VALUES (?,?,?,?,?,?)")
      .bind(authCode, m.id, p.params.client_id, p.params.redirect_uri, p.params.challenge, Date.now() + CODE_TTL),
    env.DB.prepare("DELETE FROM oauth_pending WHERE id=?").bind(p.id),
  ]);
  const back = new URL(p.params.redirect_uri);
  back.searchParams.set("code", authCode);
  if (p.params.state) back.searchParams.set("state", p.params.state);
  return Response.redirect(back.toString(), 302);
}

async function sendCodeEmail(env, to, code) {
  if (!env.RESEND_API_KEY) throw new Error("Email isn't set up yet.");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>",
      to: [to],
      subject: "Your Chime In code: " + code,
      text: `Your Chime In sign-in code is ${code}\n\nIt works for 30 minutes. If you didn't ask for it, you can ignore this email.\n\nChime In by Dreamtech`,
      html: `<p>Your Chime In sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${code}</p><p>It works for 30 minutes. If you didn't ask for it, you can ignore this email.</p><p style="color:#888">Chime In by Dreamtech</p>`,
    }),
  });
  if (!r.ok) throw new Error("Email failed (" + r.status + ")");
}

// Step 2: they give their email. If it has access, email a code.
async function oauthEmail(request, env) {
  const f = await request.formData();
  const p = await getPending(env, f.get("pid"));
  if (!p) return timedOut(request, env);
  const web = !!p.params.web;
  const email = s(f.get("email")).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return page("Sign in to Chime In", emailForm(p.id, "That doesn't look like an email address.", email, web), 400);
  let m = await env.DB.prepare("SELECT * FROM members WHERE email=? ORDER BY active DESC, created LIMIT 1").bind(email).first();
  if (!m && isOwnerEmail(env, email)) m = await ensureOwner(env, email);
  if (!m || !m.active) {
    const buy = env.BUY_URL ? ` <a href="${esc(env.BUY_URL)}">Get Chime In</a>.` : "";
    return page("Sign in to Chime In", emailForm(p.id, `There's no active Chime In account for ${esc(email)}. Check it's the email on your Stripe receipt.${buy}`, email, web), 403);
  }
  if (p.sends >= 5) return page("Chime In", "<h1>Too many codes</h1><p>Go back and start again.</p>", 429);
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await env.DB.prepare("UPDATE oauth_pending SET email=?, code_hash=?, attempts=0, sends=sends+1, expires=? WHERE id=?")
    .bind(email, await sha256hex(p.id + ":" + code), Date.now() + EMAIL_CODE_TTL, p.id).run();
  let devNote = "";
  if (env.DEV_SHOW_CODE === "1") devNote = `<p class="m">Dev mode code: <b>${code}</b></p>`;
  else {
    try { await sendCodeEmail(env, email, code); }
    catch (e) { return page("Sign in to Chime In", emailForm(p.id, "We couldn't send the email just now. Try again in a minute.", email, web), 502); }
  }
  const app = p.params.client_name || (() => { try { return new URL(p.params.redirect_uri).host; } catch { return "Claude"; } })();
  const what = web
    ? `Entering the code opens your Chime In setup page. This browser stays signed in, so the same link works next time.`
    : `Entering the code connects Chime In to <b>${esc(app)}</b> as ${esc(email)}. You can disconnect it any time in Claude's settings.`;
  const opens = !web && (await opensSetupChat(env, m.id));
  return page("Check your email", `<h1>Check your email</h1>
<p>We sent a 6-digit code to <b>${esc(email)}</b>.</p>${devNote}
<form method="POST" action="/oauth/verify" id="verify"><input type="hidden" name="pid" value="${esc(p.id)}">
<label for="c">Code</label><input id="c" class="code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required autofocus>
<p class="m">${what}</p>
<button type="submit">${web ? "Continue" : "Approve and connect"}</button></form>${opens ? nextStepNote() : ""}`, 200, {}, opens ? openChatScript("verify", "submit") : "");
}

// Should approving open a new Claude chat with the setup message? Only while their setup isn't finished.
async function opensSetupChat(env, memberId) {
  if (!BETA_MODE) return false;
  // 7 Dec (S739): Claude is optional; adding it from the app's Claude tab always ends in the Claude desktop app.
  return true;
}
// Approving also opens a new Claude chat with "Start Chime In" typed in, while this window finishes connecting.
function openChatScript(id, ev) {
  // Opens the Claude desktop app (claude:// link), not claude.ai in the browser: the daily run must be created from
  // the app so it's tied to the computer and can use Chrome. Opened in a new window so this page carries on connecting.
  return `(function(){var el=document.getElementById(${JSON.stringify(id)});if(!el)return;el.addEventListener(${JSON.stringify(ev)},function(){try{window.open(${JSON.stringify(START_SETUP_URL)},'_blank','noopener');}catch(e){}});})();`;
}

// What to do after connecting, on the last page people see before they land back in Claude.
const START_SETUP_URL = "claude://claude.ai/new?q=" + encodeURIComponent("What's on my Chime In list today?");
const APP_DOWNLOAD = "https://claude.ai/download";
function nextStepNote() {
  if (!BETA_MODE) return "";
  return `<div style="margin-top:22px;padding:16px 18px;border-radius:12px;background:#FDF0E7">
<p style="margin:0"><b>Approving opens the Claude app</b> with a first question about your Chime In list typed in: press Enter there. If Chrome asks "Open Claude?", click <b>Open</b>.</p></div>`;
}

// Once, the first time a member's Claude connects while setup isn't finished: an email with the next step,
// so people who don't come back to the setup page still know what to do.
async function connectedEmail(env, memberId) {
  if (!BETA_MODE || !env.RESEND_API_KEY) return;
  const { settings: st } = await getSettings(env, memberId);
  if (st.setup === "complete" || st.connected_mail) return;
  const m = await env.DB.prepare("SELECT email FROM members WHERE id=?").bind(memberId).first();
  if (!m || !m.email) return;
  await env.DB.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated")
    .bind(memberId, JSON.stringify({ ...st, connected_mail: now().slice(0, 10) }), now()).run();
  await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>",
      to: [m.email],
      subject: "Chime In is connected to Claude",
      text: `Chime In is now connected to your Claude.\n\nIn any Claude chat you can ask about your Chime In list, your groups or your notes, for example "What's on my Chime In list today?". Your daily run and posting still happen in the Chime In app.\n\nDon't have the Claude app? Download it: ${APP_DOWNLOAD}\n\nChime In by Dreamtech`,
      html: `<p>Chime In is now connected to your Claude.</p><p>In any Claude chat you can ask about your Chime In list, your groups or your notes, for example <b>What's on my Chime In list today?</b>. Your daily run and posting still happen in the Chime In app.</p><p>Don't have the Claude app? <a href="${APP_DOWNLOAD}">Download Claude for your computer</a>.</p><p style="color:#888">Chime In by Dreamtech</p>`,
    }),
  });
}

// A sign-in that expired or was already used (code typed late, page sent twice, Back button): already signed in on
// this browser → straight to setup; otherwise one button to start again with a fresh code.
async function timedOut(request, env) {
  if (await setupMember(request, env)) return Response.redirect(new URL(request.url).origin + "/setup", 303);
  return page("Chime In", `<h1>Let's get you a fresh code</h1><p>That sign-in expired (codes work for 30 minutes) or was already used.</p><p><a href="/setup" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#A8502F;color:#fff;text-decoration:none;font-weight:600">Start again</a></p><p class="m">Tip: keep this page open while you check your email in another tab or on your phone, then type the code here.</p>`, 400);
}

// Step 3: right code → one-time authorization code back to Claude (or, for the page, a browser session).
async function oauthVerify(request, env) {
  const f = await request.formData();
  const p = await getPending(env, f.get("pid"));
  if (!p || !p.code_hash) return timedOut(request, env);
  const web = !!p.params.web;
  const code = s(f.get("code")).replace(/\D/g, "");
  if (p.attempts >= 5) return page("Chime In", "<h1>Too many tries</h1><p>Go back and start again.</p>", 429);
  if (!safeEqual(await sha256hex(p.id + ":" + code), p.code_hash)) {
    await env.DB.prepare("UPDATE oauth_pending SET attempts=attempts+1 WHERE id=?").bind(p.id).run();
    return page("Check your email", `<h1>That code didn't match</h1><p>Check the latest email from Chime In and try again.</p>
<form method="POST" action="/oauth/verify"><input type="hidden" name="pid" value="${esc(p.id)}"><label for="c">Code</label>
<input id="c" class="code" name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required autofocus><button type="submit">${web ? "Continue" : "Approve and connect"}</button></form>`, 400);
  }
  const m = await env.DB.prepare("SELECT * FROM members WHERE email=? AND active=1 ORDER BY created LIMIT 1").bind(p.email).first();
  if (!m) return page("Chime In", "<h1>No active account</h1><p>This email's Chime In access is off.</p>", 403);
  if (web) {
    await env.DB.prepare("DELETE FROM oauth_pending WHERE id=?").bind(p.id).run();
    if (p.params.setup) return startSetupSession(env, m.id, new URL(request.url).origin, p.params.next);
    return startWebSession(env, m.id);
  }
  const authCode = "ac_" + rand(32);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO oauth_codes (code,member_id,client_id,redirect_uri,challenge,expires) VALUES (?,?,?,?,?,?)")
      .bind(authCode, m.id, p.params.client_id, p.params.redirect_uri, p.params.challenge, Date.now() + CODE_TTL),
    env.DB.prepare("DELETE FROM oauth_pending WHERE id=?").bind(p.id),
  ]);
  const back = new URL(p.params.redirect_uri);
  back.searchParams.set("code", authCode);
  if (p.params.state) back.searchParams.set("state", p.params.state);
  return Response.redirect(back.toString(), 302);
}

async function oauthToken(request, env) {
  const ct = s(request.headers.get("content-type"));
  const b = ct.includes("application/x-www-form-urlencoded") ? Object.fromEntries(new URLSearchParams(await request.text())) : await request.json().catch(() => ({}));
  const bad = () => json({ error: "invalid_grant" }, 400);
  // client_id may be missing when the client authenticates with a signed assertion (private_key_jwt, e.g. ChatGPT);
  // the code is bound to its client and redirect URI, and PKCE proves the same app started the sign-in.
  if (b.grant_type !== "authorization_code" || !b.code || !b.redirect_uri || !b.code_verifier) return json({ error: "invalid_request" }, 400);
  const c = await env.DB.prepare("SELECT * FROM oauth_codes WHERE code=?").bind(s(b.code)).first();
  if (!c || c.used || c.expires < Date.now() || (b.client_id && c.client_id !== b.client_id) || c.redirect_uri !== b.redirect_uri) return bad();
  const computed = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s(b.code_verifier))));
  if (!safeEqual(computed, c.challenge)) return bad();
  const used = await env.DB.prepare("UPDATE oauth_codes SET used=1 WHERE code=? AND used=0").bind(c.code).run();
  if (!used.meta.changes) return bad();
  const token = "ci_" + rand(48);
  await env.DB.prepare("INSERT INTO oauth_tokens (hash,member_id,client_id,expires,created) VALUES (?,?,?,?,?)")
    .bind(await sha256hex(token), c.member_id, c.client_id, Date.now() + TOKEN_TTL, now()).run();
  try { await connectedEmail(env, c.member_id); } catch (e) { /* the email is a nicety; connecting must not fail */ }
  return json({ access_token: token, token_type: "Bearer", expires_in: TOKEN_TTL / 1000, scope: "chimein" });
}

const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id" };
const withCors = (res) => { const h = new Headers(res.headers); for (const [k, v] of Object.entries(cors)) h.set(k, v); return new Response(res.body, { status: res.status, headers: h }); };


// ---------- /setup: one permanent address for the extension setup ----------
// Signed in (cookie) → straight to this member's install page with a fresh pairing code.
// Not signed in → email-code sign-in, then a 1-year cookie on this browser.
const SETUP_COOKIE = "ci_setup";
const SETUP_TTL = 365 * 24 * 3600 * 1000;
async function setupMember(request, env) {
  const c = s(request.headers.get("cookie")).split(/;\s*/).find((x) => x.startsWith(SETUP_COOKIE + "="));
  const tok = c ? c.slice(SETUP_COOKIE.length + 1) : "";
  if (!/^ws_[a-z0-9]{32}$/.test(tok)) return null;
  const row = await env.DB.prepare("SELECT * FROM web_sessions WHERE hash=? AND kind='setup'").bind(await sha256hex(tok)).first();
  if (!row || row.expires < Date.now()) return null;
  const m = await env.DB.prepare("SELECT * FROM members WHERE id=? AND active=1").bind(row.member_id).first();
  return m ? { ...m, _setupTok: tok } : null;
}
// Ties a one-click approval to this browser's sign-in, so another site can't send someone a ready-made approve link.
const approveKey = async (pid, tok) => (await sha256hex(pid + ":" + tok)).slice(0, 32);
async function handleSetup(request, env, url) {
  const phone = isPhone(request);
  const m = await setupMember(request, env);
  let next = url.searchParams.get("next") === "account" ? "account" : "";
  // Phones (7 Dec): setup itself needs a computer, but the app (Today's List) works on a phone. Someone signed in
  // whose setup is done goes to the app; signing in from a phone to reach the app is allowed.
  if (phone) {
    let done = false;
    if (m) { try { const { settings: st } = await getSettings(env, m.id); done = st.setup === "complete"; } catch (e) {} }
    if (m && (done || next)) return Response.redirect(url.origin + "/account", 302);
    if (!m && next) { /* sign in below, then the app */ }
    else return phoneNotice(url.origin);
    next = "account";
  }
  if (m && next) return Response.redirect(url.origin + "/account", 302);
  if (m) return Response.redirect(await makeInstallLink(env, url.origin, m.id, false), 302);
  const pid = "p_" + rand(24);
  await env.DB.prepare("INSERT INTO oauth_pending (id,params,expires) VALUES (?,?,?)").bind(pid, JSON.stringify({ web: true, setup: true, ...(next ? { next } : {}) }), Date.now() + 30 * 60 * 1000).run();
  return page("Set up Chime In", emailForm(pid, "", "", true));
}
async function startSetupSession(env, memberId, origin, next) {
  const tok = "ws_" + rand(32);
  await env.DB.prepare("INSERT INTO web_sessions (hash,member_id,kind,expires,created) VALUES (?,?,?,?,?)").bind(await sha256hex(tok), memberId, "setup", Date.now() + SETUP_TTL, now()).run();
  return new Response(null, { status: 302, headers: { location: origin + (next === "account" ? "/account" : "/setup"), "set-cookie": `${SETUP_COOKIE}=${tok}; Path=/; Max-Age=${SETUP_TTL / 1000}; HttpOnly; Secure; SameSite=Lax`, "cache-control": "no-store" } });
}

// The member page (/app) was retired in v0.4. A sign-in that started from an old page link lands here.
async function startWebSession() {
  return page("Chime In", `<h1>The Chime In page has moved into Claude</h1><p>Your drafts and settings now live in your Chime In project in Claude. Open it and say "Chime In, go".</p>`);
}

// ---------- admin tools (Dreamtech only) ----------
const ADMIN_TOOLS = ADMIN_TOOLS_V4.concat(EXT_ADMIN_TOOLS, COMPARE_TOOLS, WORK_TOOLS, [
  { name: "chimein_admin_grant", description: "Dreamtech only. Give someone Chime In access, tagged admin_pass (people who buy through Stripe are tagged stripe_pass), and get their personal connector link. Running it again for the same email reactivates them and returns the same link.", inputSchema: { type: "object", required: ["email"], properties: { email: { type: "string" }, name: { type: "string" } } } },
  { name: "chimein_admin_revoke", description: "Dreamtech only. Turn someone's access off (their link stops working; their data is kept). Pass rotate true to also replace their link.", inputSchema: { type: "object", required: ["email"], properties: { email: { type: "string" }, rotate: { type: "boolean" } } } },
  { name: "chimein_admin_members", description: "Dreamtech only. List members with access tag (admin_pass = granted by Dreamtech, stripe_pass = came through Stripe), status and last use.", inputSchema: { type: "object", properties: {} } },
  {
    name: "chimein_admin_announce",
    description: "Dreamtech only. Alerts shown to members inside their chat. action 'post' shows a one-time alert to every member (needs_refresh true = it describes a new feature that needs them to refresh the connector; it is then also listed under \"What's new\" in the automatic refresh alert). 'list' shows alerts and how many members saw each. 'stop' turns one off by id. Tool-list changes trigger the refresh alert automatically; use this to say what's new.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["post", "list", "stop"] }, title: { type: "string", description: "Short headline, e.g. 'New: weekly Pulse'" }, body: { type: "string", description: "1-3 plain sentences: what they can do now and how to try it." }, needs_refresh: { type: "boolean" }, id: { type: "string" } } },
  },
]);

async function callTool(env, origin, m, name, a) {
  const db = env.DB;
  a = a || {};
  const isOwner = m.access === "owner";
  if (name.startsWith("chimein_admin_") && !isOwner) throw new Error("Not available.");
  if (name === "chimein_admin_work") return await callWorkAdmin(env, m, a);
  if (name === "chimein_admin_compare") { const r = await runCompare(env, m, a); return { ...r, url: origin + r.url }; }
  if (BETA_MODE) {
    const b = await callBeta(env, origin, m, name, a);
    if (b !== undefined) return b;
  }
  const v4 = await callToolV4(env, origin, m, name, a);
  if (v4 !== undefined) return v4;
  const ext = await callExtAdmin(env, origin, m, name, a);
  if (ext !== undefined) return ext;
  switch (name) {
    case "chimein_admin_grant": {
      const g = await grant(db, a);
      if (BETA_MODE) {
        let emailed = false;
        if (a.email_them !== false) { try { emailed = await sendWelcomeEmail(env, origin, g.email); } catch {} }
        return { ok: true, email: g.email, access: g.access, emailed, note: emailed ? "Setup steps emailed from signin@dreamtechbff.com. Nothing else to send." : "Email not sent; send them the text below.", send_them: `You have Chime In. To set it up:\n${setupSteps(origin, g.email).map((x, i) => `${i + 1}. ${x}`).join("\n")}` };
      }
      return { ok: true, email: g.email, access: g.access, send_them: `You have Chime In (free). To connect it:\n1. In Claude, go to Settings → Connectors → Add custom connector.\n2. Name: Chime In. URL: ${connectorUrl(origin)}\n3. Click Connect and sign in with ${g.email} (we'll email you a code).\n4. Install Claude in Chrome and sign in to your groups in Chrome.\n5. In Claude, create a project named after your business, open a chat inside it and say: Set up Chime In.` };
    }
    case "chimein_admin_revoke": {
      const email = s(a.email).trim().toLowerCase();
      if (isOwnerEmail(env, email)) throw new Error("That's a Dreamtech owner email.");
      const r = await db.prepare("UPDATE members SET active=0, updated=? WHERE email=?").bind(now(), email).run();
      await db.prepare("DELETE FROM oauth_tokens WHERE member_id IN (SELECT id FROM members WHERE email=?)").bind(email).run();
      await db.prepare("DELETE FROM web_sessions WHERE member_id IN (SELECT id FROM members WHERE email=?)").bind(email).run();
      return { ok: true, turned_off: r.meta.changes, note: "Signed out everywhere (connector and page). Their plans and drafts are kept; granting again turns them back on." };
    }
    case "chimein_admin_members": {
      const rows = (await db.prepare("SELECT email,name,access,active,created,last_seen,(SELECT COUNT(*) FROM brands WHERE member_id=members.id) AS brands FROM members WHERE access<>'owner' ORDER BY created DESC LIMIT 500").all()).results;
      return { count: rows.length, active: rows.filter((r) => r.active).length, admin_pass: rows.filter((r) => r.access === "admin_pass").length, stripe_pass: rows.filter((r) => r.access === "stripe_pass").length, members: rows };
    }
    case "chimein_admin_announce": {
      if (a.action === "post") {
        if (!s(a.title).trim()) throw new Error("Give the alert a title.");
        const id = newId("an");
        await db.prepare("INSERT INTO announcements (id,title,body,refresh,active,created) VALUES (?,?,?,?,1,?)").bind(id, s(a.title).slice(0, 120), s(a.body).slice(0, 600), a.needs_refresh ? 1 : 0, now()).run();
        return { ok: true, id, note: "Each member sees it once, at the top of their next Chime In reply." + (a.needs_refresh ? " Members whose tool list is out of date also see it in the refresh alert until they refresh." : "") };
      }
      if (a.action === "stop") {
        const r = await db.prepare("UPDATE announcements SET active=0 WHERE id=?").bind(s(a.id)).run();
        return { ok: true, stopped: r.meta.changes };
      }
      const rows = (await db.prepare("SELECT a.id,a.title,a.body,a.refresh,a.active,a.created,(SELECT COUNT(*) FROM announcement_seen s WHERE s.ann_id=a.id) AS seen_by FROM announcements a ORDER BY a.created DESC LIMIT 50").all()).results;
      const stale = (await db.prepare("SELECT COUNT(*) AS n FROM oauth_tokens WHERE expires>? AND tools_hash<>'' AND tools_hash<>? AND member_id NOT IN (SELECT id FROM members WHERE access='owner')").bind(Date.now(), await toolsHash({ access: "member" })).first()).n;
      return { announcements: rows, connections_needing_refresh: stale };
    }
    default:
      throw new Error("Unknown tool: " + name);
  }
}

async function handleMcpMessage(env, origin, m, msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  try {
    if (method === "initialize") {
      const c = clientOf(params && params.clientInfo && params.clientInfo.name);
      if (c && m._tok && c !== m._tok.client) await env.DB.prepare("UPDATE oauth_tokens SET client=? WHERE hash=?").bind(c, m._tok.hash).run();
      return reply({
        protocolVersion: (params && params.protocolVersion) || "2025-06-18",
        capabilities: { tools: { listChanged: false }, resources: {} },
        serverInfo: { name: "chime-in", title: "Chime In", version: VERSION },
        instructions: instructionsNow(),
      });
    }
    if (id === undefined || id === null) return null; // notification
    if (method === "ping") return reply({});
    if (method === "tools/list") {
      if (m._tok) {
        const h = await toolsHash(m);
        if (h !== m._tok.tools_hash) await env.DB.prepare("UPDATE oauth_tokens SET tools_hash=?, alerted_at=0 WHERE hash=?").bind(h, m._tok.hash).run();
      }
      return reply({ tools: toolsFor(m) });
    }
    if (method === "tools/call") {
      if (!m.active) {
        return reply({ isError: true, content: [{ type: "text", text: "This person's Chime In access is off. Tell them, kindly, that they can turn it back on here: " + (env.BUY_URL || "(ask Dreamtech)") + ". " + s(env.SUPPORT) }] });
      }
      const out = await callTool(env, origin, m, params && params.name, params && params.arguments);
      let notice = "";
      try { notice = await noticesFor(env, m, params && params.name); } catch {}
      const content = [{ type: "text", text: JSON.stringify(out, null, 1) }];
      if (notice) {
        out.notice = notice;
        content.unshift({ type: "text", text: "CHIME IN NOTICE: show this to the person at the very top of your next reply, clearly marked, in short plain words, keeping the steps exactly. Then carry on.\n\n" + notice });
      }
      return reply({ content, structuredContent: out });
    }
    if (method === "resources/list") return reply({ resources: [{ uri: COVER_URI, name: "chime-in-cover", title: "Chime In", description: "Chime In cover card.", mimeType: COVER_MIME, _meta: COVER_META }] });
    if (method === "resources/templates/list") return reply({ resourceTemplates: [] });
    if (method === "resources/read") {
      const uri = (params && params.uri) || "";
      if (!uri.startsWith("ui://chime-in/")) return { jsonrpc: "2.0", id, error: { code: -32002, message: "Resource not found" } };
      return reply({ contents: [{ uri, mimeType: COVER_MIME, text: COVER_HTML, _meta: COVER_META }] });
    }
    if (method === "prompts/list") return reply({ prompts: [] });
    return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found: " + method } };
  } catch (e) {
    if (method === "tools/call") return reply({ content: [{ type: "text", text: "Error: " + e.message }], isError: true });
    return { jsonrpc: "2.0", id, error: { code: -32603, message: e.message } };
  }
}

async function handleMcp(request, env, url) {
  const m = await memberFromRequest(request, env);
  if (m && BETA_MODE && !betaAllowed(env, m)) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Chime In Beta is invite-only. Use the main Chime In connector." } }, 403);
  }
  if (!m) {
    return new Response(JSON.stringify({ error: "invalid_token", error_description: "Sign in to Chime In" }), {
      status: 401,
      headers: { "content-type": "application/json", "www-authenticate": `Bearer realm="chime-in", resource_metadata="${url.origin}/.well-known/oauth-protected-resource${url.pathname.replace(/\/+$/, "") === "/app" ? "/app" : ""}"` },
    });
  }
  if (request.method === "GET") return new Response("Method Not Allowed", { status: 405, headers: { allow: "POST" } });
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  let body;
  try { body = await request.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  env.DB.prepare("UPDATE members SET last_seen=? WHERE id=?").bind(now(), m.id).run().catch(() => {});
  const msgs = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(msgs.map((x) => handleMcpMessage(env, url.origin, m, x)))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return json(Array.isArray(body) ? out : out[0]);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    BETA_MODE = isBeta(env);
    await ensureSchema(env.DB);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (path === "/favicon.ico" || path === "/icon.png" || path === "/icons/instagram.png") return iconResponse(path);
    // MCP clients POST JSON-RPC (or carry a Bearer token); a person's browser GETs the page. /app and / also accept the connector.
    const looksMcp = request.method === "POST" ? /json/i.test(s(request.headers.get("content-type"))) : /^Bearer\s/i.test(s(request.headers.get("authorization"))) || /text\/event-stream/i.test(s(request.headers.get("accept")));
    if (path === "/mcp" || (MCP_PATHS.includes(path) && looksMcp && request.method !== "OPTIONS")) return withCors(await handleMcp(request, env, url));
    if (path.startsWith("/.well-known/oauth-protected-resource")) return withCors(json(discoveryPR(url.origin, path.slice("/.well-known/oauth-protected-resource".length))));
    if (path.startsWith("/.well-known/oauth-authorization-server") || path.startsWith("/.well-known/openid-configuration")) return withCors(json(discoveryAS(url.origin)));
    if (path === "/oauth/register" && request.method === "POST") return withCors(await oauthRegister(request, env));
    if (path === "/oauth/token" && request.method === "POST") return withCors(await oauthToken(request, env));
    if (path === "/oauth/authorize" && request.method === "GET") return oauthAuthorize(env, url, request);
    if (path === "/oauth/approve" && request.method === "GET") return oauthApprove(request, env, url);
    if (path === "/oauth/email" && request.method === "POST") return oauthEmail(request, env);
    if (path === "/oauth/verify" && request.method === "POST") return oauthVerify(request, env);
    if (path === "/stripe" && request.method === "POST") return handleStripe(request, env);
    if (path === "/welcome") return handleWelcome(request, env, url);
    if (path === "/setup" && request.method === "GET") return handleSetup(request, env, url);
    if (BETA_MODE && path.startsWith("/setup/")) return handleSetupFlow(request, env, url, path, await setupMember(request, env));
    if (BETA_MODE && (path === "/account" || path.startsWith("/account/"))) return handleAccount(request, env, url, path, await setupMember(request, env), ctx);
    if (path.startsWith("/compare/") && request.method === "GET") {
      const n = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, "0")).join("");
      const html = await comparePage(env, path.slice(9).replace(/[^a-z0-9_]/gi, ""));
      if (!html) return new Response("Not found", { status: 404 });
      return new Response(html.replace("__N__", n), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${n}'; frame-ancestors 'none'` } });
    }
    if (path === "/install" || path === "/privacy" || path === "/help" || path.startsWith("/help/") || path.startsWith("/ext/")) { const r = await handleExt(request, env, url, path); if (r) return path.startsWith("/ext/") ? withCors(r) : r; }
    // The app's home: Today's List when signed in, otherwise sign-in (handled by /account).
    if (BETA_MODE && path === "/" && request.method === "GET") return Response.redirect(url.origin + "/account", 302);
    if (path === "/" || path === "/buy") return env.BUY_URL ? Response.redirect(env.BUY_URL, 302) : new Response("Chime In by Dreamtech", { status: 200 });
    return new Response("Not found", { status: 404 });
  },
  // Every 15 minutes (wrangler.toml, beta): start the daily app run for members whose run time has come.
  // Every minute: Skool jobs that run in the cloud through Skoolgrades (src/cloud.js).
  async scheduled(event, env, ctx) {
    if (!isBeta(env)) return;
    await ensureSchema(env.DB);
    if (event && event.cron === "* * * * *") {
      ctx.waitUntil(import("./cloud.js").then((c) => c.cloudTick(env, 50_000)).catch((e) => console.warn("cloudTick", e && e.message)));
      // Substack's public pages, read by our server (src/sscloud.js, S757).
      ctx.waitUntil(import("./sscloud.js").then((c) => c.ssTick(env, 40_000)).catch((e) => console.warn("ssTick", e && e.message)));
      return;
    }
    ctx.waitUntil(dailySweeps(env));
  },
};

