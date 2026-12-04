// ---------- Chime In V 1.x: playbook + shared resources (works without any skill) ----------
// Everything about a member (plan, voice, channels, drafts, history) now lives in their own Claude project
// (SOT.md / Drafts.md / History.md), driven by the playbook below. The connector only serves:
//   1. the playbook (members with access only)
//   2. Skool community search (read-only, from Skoolgrades data via a keyed Supabase RPC)
//   3. the AI health check (rules only, no AI model, nothing stored)
//   4. the shared community rules book + monitoring (community-level facts only)
// No AI model is called anywhere. Old v0.3 tables (brands, channels, items, web_sessions) are kept, unused.

import PLAYBOOK from "./playbook.md";
import ABOUT from "./about.md";

// Bump VERSION with every change (members see it at the top of "About Chime In").
// The date comes from the deploy itself (Cloudflare version metadata), so it updates on every deploy.
export const VERSION = "1.0.8";
const FALLBACK_DATE = "2026-12-01";
import { COVER_TOOL_META } from "./cover.js";
export function versionInfo(env) {
  const ts = env && env.CF_VERSION_METADATA && env.CF_VERSION_METADATA.timestamp;
  const d = new Date(ts || FALLBACK_DATE + "T12:00:00Z");
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Europe/Rome" }).replace(",", "");
  return { version: VERSION, date, line: "V " + VERSION + " · " + date };
}
export function aboutText(env) { return ABOUT.replace("{{VERSION_LINE}}", versionInfo(env).line); }

export const V4_MIGRATIONS = [
  `ALTER TABLE members ADD COLUMN share_rules INTEGER DEFAULT 1`,
  `CREATE TABLE IF NOT EXISTS community_rules (
    key TEXT PRIMARY KEY, platform TEXT NOT NULL, url TEXT NOT NULL, name TEXT DEFAULT '',
    fields TEXT DEFAULT '{}', source_quote TEXT DEFAULT '', rules_hash TEXT DEFAULT '',
    reports INTEGER DEFAULT 0, reporters INTEGER DEFAULT 0,
    first_seen TEXT, last_verified TEXT, last_changed TEXT, updated TEXT)`,
  `CREATE TABLE IF NOT EXISTS rule_reports (
    id TEXT PRIMARY KEY, key TEXT NOT NULL, member_id TEXT NOT NULL, fields TEXT DEFAULT '{}',
    rules_hash TEXT DEFAULT '', source_quote TEXT DEFAULT '', created TEXT)`,
  `CREATE INDEX IF NOT EXISTS rule_reports_key ON rule_reports(key, created)`,
  `CREATE TABLE IF NOT EXISTS community_events (
    id TEXT PRIMARY KEY, key TEXT NOT NULL, member_id TEXT NOT NULL, kind TEXT NOT NULL, note TEXT DEFAULT '', created TEXT)`,
  `CREATE INDEX IF NOT EXISTS community_events_key ON community_events(key, created)`,
  `CREATE TABLE IF NOT EXISTS usage_daily (member_id TEXT NOT NULL, day TEXT NOT NULL, tool TEXT NOT NULL, n INTEGER DEFAULT 0, PRIMARY KEY (member_id, day, tool))`,
];

export const INSTRUCTIONS = `Chime In (by Dreamtech) runs a daily social listening sweep for this person across Skool, Facebook, Instagram and LinkedIn, inside their own Claude project, using their own Chrome. Before doing anything else for Chime In, call chimein_start and follow the playbook it returns. Their plan, voice, rules and drafts live in their project's SOT.md, Drafts.md and History.md, not in this connector. Triggers: "Set up Chime In", "Run my Chime In sweep", "Chime In, go", or any request about their Chime In setup, communities or drafts.`;

const s = (v) => (v === undefined || v === null ? "" : String(v));
const nowIso = () => new Date().toISOString();
const today = () => new Date().toISOString().slice(0, 10);
const rid = (p) => p + "_" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (x) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x))), (b) => b.toString(16).padStart(2, "0")).join("");
const jparse = (v, f) => { try { return JSON.parse(v); } catch { return f; } };

const PLATFORMS = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
const RULE_FIELDS = ["level", "promo_allowed", "promo_days", "promo_window", "promo_format", "promo_thread", "promo_limit",
  "links_allowed", "mention_own_community", "dm_promo_allowed", "ai_policy", "other_rules"];
const EVENT_KINDS = ["post_removed", "flagged_ai", "rate_limited", "action_blocked", "member_removed", "warning_from_mod", "promo_stayed_up"];
const DAILY_CAPS = { chimein_find_communities: 60, chimein_get_rules: 300, chimein_report_rules: 300, chimein_report_event: 100, chimein_check_draft: 500 };

// ---------- tools ----------

export const TOOLS = [
  {
    name: "chimein_start",
    _meta: COVER_TOOL_META,
    description: "Call first for anything Chime In, including 'About Chime In', 'Chime In manual' or help. Returns their access, the version, the About page (show it word for word when asked, and at the start of a new setup) and the playbook to follow.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "chimein_find_communities",
    description: "Find active Skool communities that fit a theme, from Dreamtech's Skool data (about 28,000 communities, active in the last 30 days). Use short queries; OR between alternatives (e.g. 'AI OR ChatGPT OR Claude'), quotes for phrases. English-language communities by default (language: 'any' for all). Returns name, link, what it's about, members, total posts, free/paid, last activity, and any shared rules Chime In members have logged. Skool only.",
    inputSchema: {
      type: "object", required: ["query"],
      properties: {
        query: { type: "string", description: "Theme search, e.g. 'coaching OR \"online course\"'" },
        min_members: { type: "integer", description: "Default 50." },
        max_members: { type: "integer" },
        free_only: { type: "boolean", description: "Only communities with a free tier (communities whose membership type is unknown are included and marked)." },
        language: { type: "string", description: "'en' (default) for English-language communities, 'other' for non-English, 'any' for all." },
        limit: { type: "integer", description: "1-25, default 15." },
      },
    },
  },
  {
    name: "chimein_get_rules",
    description: "What Chime In members already know about communities: rules fields (promo days, window, format, links, mentioning your own community, AI policy...), the deciding rule quote, how many members confirmed it and when, whether the rules text changed recently, and recent events there (posts removed, flagged as AI, rate limits). Always confirm on the community's own page before relying on it.",
    inputSchema: {
      type: "object", required: ["communities"],
      properties: { communities: { type: "array", maxItems: 50, items: { type: "object", required: ["url"], properties: { platform: { type: "string", enum: PLATFORMS }, url: { type: "string" } } } } },
    },
  },
  {
    name: "chimein_report_rules",
    description: "Share what you read about communities' rules so every member gets better rules. Community-level facts only: never names, handles, posts or DMs. rules_text is only fingerprinted (not stored) to spot rule changes. Skipped automatically if the member turned sharing off.",
    inputSchema: {
      type: "object", required: ["communities"],
      properties: {
        communities: {
          type: "array", maxItems: 50,
          items: {
            type: "object", required: ["url"],
            properties: {
              platform: { type: "string", enum: PLATFORMS }, url: { type: "string" }, name: { type: "string" },
              level: { type: "string", description: "can promote | help only | be present | write-it-yourself | off (not 'home')" },
              promo_allowed: { type: "string" }, promo_days: { type: "string" }, promo_window: { type: "string" }, promo_format: { type: "string" },
              promo_thread: { type: "string" }, promo_limit: { type: "string" }, links_allowed: { type: "string" }, mention_own_community: { type: "string" },
              dm_promo_allowed: { type: "string" }, ai_policy: { type: "string" }, other_rules: { type: "string" },
              source_quote: { type: "string", description: "The deciding rule, max 300 characters, no names." },
              rules_text: { type: "string", description: "The full rules text as read (fingerprinted only)." },
            },
          },
        },
      },
    },
  },
  {
    name: "chimein_report_event",
    description: "Report something that happened in a community, so others are warned: post_removed, flagged_ai, rate_limited, action_blocked, member_removed, warning_from_mod, promo_stayed_up. Community-level only; the note must not contain names or post text.",
    inputSchema: {
      type: "object", required: ["url", "kind"],
      properties: { platform: { type: "string", enum: PLATFORMS }, url: { type: "string" }, kind: { type: "string", enum: EVENT_KINDS }, note: { type: "string", description: "Max 200 characters, no names or post text." } },
    },
  },
  {
    name: "chimein_check_draft",
    description: "AI health check for a draft before showing it to the person: finds wording that reads as AI-written or reused, compares length with the thread, and checks the community's known AI policy and recent removals. Returns level (low/medium/high), the exact words that trip it, and suggestions. Nothing is stored.",
    inputSchema: {
      type: "object", required: ["text"],
      properties: {
        text: { type: "string" },
        platform: { type: "string", enum: PLATFORMS },
        community_url: { type: "string" },
        kind: { type: "string", description: "comment | reply | DM | post | promo post | promo comment" },
        thread_reply_lengths: { type: "array", items: { type: "integer" }, description: "Character lengths of up to 10 other replies in the thread." },
        recent_texts: { type: "array", items: { type: "string" }, description: "The person's posted texts from the last 14 days (up to 30)." },
        voice_never_say: { type: "array", items: { type: "string" }, description: "The person's never-say list from SOT §4." },
      },
    },
  },
  {
    name: "chimein_settings",
    description: "Change the person's Chime In settings kept on the connector: share_rules (share community rules they read; default on).",
    inputSchema: { type: "object", properties: { share_rules: { type: "boolean" } } },
  },
];

export const ADMIN_TOOLS_V4 = [
  {
    name: "chimein_admin_rules",
    description: "Dreamtech only. See the shared rules book: the most-reported communities, recent rule changes and recent events.",
    inputSchema: { type: "object", properties: { limit: { type: "integer" } } },
  },
];

// ---------- helpers ----------

export function communityKey(platform, url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(s(url)) ? s(url) : "https://" + s(url)); } catch { throw new Error("Not a valid community link: " + s(url).slice(0, 80)); }
  const host = u.hostname.toLowerCase().replace(/^(www|m|web)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  let p = s(platform).toLowerCase();
  if (!p) p = host.includes("skool") ? "skool" : host.includes("facebook") ? "facebook" : host.includes("instagram") ? "instagram" : host.includes("linkedin") ? "linkedin" : host.includes("youtube") || host === "youtu.be" ? "youtube" : host.includes("substack") ? "substack" : "";
  if (!PLATFORMS.includes(p)) throw new Error("Unknown platform for " + host);
  let path;
  if (p === "skool") path = parts[0] || "";
  else if (p === "facebook") path = parts[0] === "groups" ? "groups/" + (parts[1] || "") : parts[0] || "";
  else if (p === "linkedin") path = parts[0] === "groups" ? "groups/" + (parts[1] || "") : parts.slice(0, 2).join("/");
  else if (p === "substack") path = host === "substack.com" ? (parts[0] || "") : host.endsWith(".substack.com") ? host.slice(0, -".substack.com".length) : host;
  else path = parts[0] || "";
  path = path.toLowerCase();
  if (!path) throw new Error("That link doesn't point to a community: " + s(url).slice(0, 80));
  const canon = p === "substack" ? (path.startsWith("@") ? "https://substack.com/" + path : path.includes(".") ? "https://" + path + "/" : "https://" + path + ".substack.com/")
    : { skool: "https://www.skool.com/", facebook: "https://www.facebook.com/", instagram: "https://www.instagram.com/", linkedin: "https://www.linkedin.com/", youtube: "https://www.youtube.com/" }[p] + path;
  return { key: p + ":" + path, platform: p, url: canon };
}

const clip = (v, n) => s(v).replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
// crude guard so shared text can't carry @handles, emails or links to people
const scrub = (v, n) => clip(v, n).replace(/@[\w.]{2,}/g, "@…").replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "(email)");

async function bump(db, memberId, tool, isOwner) {
  const cap = DAILY_CAPS[tool];
  if (!cap) return;
  const d = today();
  await db.prepare("INSERT INTO usage_daily (member_id,day,tool,n) VALUES (?,?,?,1) ON CONFLICT(member_id,day,tool) DO UPDATE SET n=n+1").bind(memberId, d, tool).run();
  if (isOwner) return;
  const row = await db.prepare("SELECT n FROM usage_daily WHERE member_id=? AND day=? AND tool=?").bind(memberId, d, tool).first();
  if (row && row.n > cap) throw new Error(`Daily limit reached for ${tool} (${cap}). It resets tomorrow.`);
}

function confidenceOf(r) {
  if (!r) return "none";
  const age = (Date.now() - Date.parse(r.last_verified || 0)) / 86400000;
  if (r.reporters >= 3 && age <= 30) return "high";
  if (r.reporters >= 1 && age <= 60) return "medium";
  return "low";
}

export async function rulesFor(db, keys) {
  if (!keys.length) return {};
  const out = {};
  const ph = keys.map(() => "?").join(",");
  const rows = (await db.prepare(`SELECT * FROM community_rules WHERE key IN (${ph})`).bind(...keys).all()).results;
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const ev = (await db.prepare(`SELECT key, kind, COUNT(*) AS n, MAX(created) AS last FROM community_events WHERE key IN (${ph}) AND created > ? GROUP BY key, kind`).bind(...keys, since).all()).results;
  for (const r of rows) {
    out[r.key] = {
      known: true,
      name: r.name,
      rules: jparse(r.fields, {}),
      source_quote: r.source_quote,
      confirmed_by_members: r.reporters,
      last_verified: s(r.last_verified).slice(0, 10),
      rules_changed_recently: !!(r.last_changed && Date.now() - Date.parse(r.last_changed) < 14 * 86400000),
      last_changed: s(r.last_changed).slice(0, 10) || null,
      confidence: confidenceOf(r),
      events_last_30_days: [],
    };
  }
  for (const e of ev) {
    out[e.key] = out[e.key] || { known: false, rules: {}, confidence: "none", events_last_30_days: [] };
    out[e.key].events_last_30_days.push({ kind: e.kind, count: e.n, last: s(e.last).slice(0, 10) });
  }
  return out;
}

// ---------- AI health check (rules only) ----------

const STOCK = [
  ["great question", "stock opener"], ["here('?s| is) the (thing|deal|truth)", "stock phrase"], ["game[- ]?changer", "stock phrase"],
  ["at the end of the day", "stock phrase"], ["i hope this helps", "stock closer"], ["hope (this|that) helps", "stock closer"],
  ["\\babsolutely\\b", "AI-favourite word"], ["\\bdelve", "AI-favourite word"], ["\\bin today'?s\\b", "stock opener"],
  ["it'?s (important|worth) (to note|noting)", "stock phrase"], ["let'?s dive", "stock phrase"], ["dive (in|into|deep)", "stock phrase"],
  ["\\bunlock(ing)?\\b", "marketing word"], ["\\belevate\\b", "marketing word"], ["\\bleverag(e|ing)\\b", "marketing word"],
  ["\\bseamless(ly)?\\b", "marketing word"], ["\\bnavigat(e|ing) the\\b", "stock phrase"], ["a testament to", "stock phrase"],
  ["\\bin conclusion\\b", "summary closer"], ["\\bfeel free to\\b", "stock closer"], ["\\bnot (just|only) [^.?!]{1,40},? but\\b", "'not just X but Y' pattern"],
  ["whether you'?re", "stock phrase"], ["\\bthe key (takeaway|is)\\b", "summary phrase"], ["\\b(to sum up|in short|bottom line)\\b", "summary closer"],
  ["\\bjourney\\b", "AI-favourite word"], ["\\brobust\\b", "AI-favourite word"], ["\\bcrucial\\b", "AI-favourite word"],
  ["\\bthrive\\b", "AI-favourite word"], ["\\bempower(ing)?\\b", "marketing word"], ["\\bharness\\b", "AI-favourite word"],
  ["\\btapestry\\b", "AI-favourite word"], ["\\blandscape\\b", "AI-favourite word"], ["\\bfoster\\b", "AI-favourite word"],
  ["\\bwhat a (great|fantastic|wonderful)\\b", "stock compliment"], ["^\\s*(love this|great (post|point|share)|this is (so|such) )", "opening compliment"],
  ["\\bi'?d be happy to\\b", "assistant phrasing"], ["\\bcertainly\\b", "assistant phrasing"],
];

const words = (t) => s(t).toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
function shingles(t, n) { const w = words(t); const out = new Set(); for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" ")); return out; }

export function checkDraft(a, community) {
  const text = s(a.text);
  if (!text.trim()) throw new Error("Give the draft text.");
  const kind = s(a.kind).toLowerCase();
  const isLong = /post/.test(kind) && !/comment/.test(kind);
  const highs = [], meds = [], flagged = [], tips = [], stock = [];

  if (/[—–]/.test(text)) { highs.push("em/en dash"); flagged.push("—"); tips.push("Swap dashes for a comma, a full stop or 'and'."); }
  for (const [re, why] of STOCK) {
    const m = text.match(new RegExp(re, "im"));
    if (m) { meds.push(why + ": \"" + m[0].trim() + "\""); flagged.push(m[0].trim()); stock.push(m[0].trim()); }
  }
  if (stock.length) tips.push("Cut " + stock.map((x) => "\"" + x + "\"").join(", ") + ". Say it the way you'd say it out loud, or use a phrase from the person's own phrase bank.");
  if (/\*\*[^*]+\*\*|^#{1,3}\s/m.test(text) && !isLong) { meds.push("bold or headers in a comment"); tips.push("Drop the formatting: people don't bold words in comments."); }
  const listLines = text.split("\n").filter((l) => /^\s*([-•→*]|\d+[.)])\s+/.test(l)).length;
  if (listLines >= 3 && !isLong) { meds.push(listLines + "-line list in a comment"); tips.push("Say it in one or two plain sentences instead of a list."); }
  const triples = (text.match(/\b[\w'-]+(?: [\w'-]+)?, [\w'-]+(?: [\w'-]+)?,? and [\w'-]+/gi) || []).length;
  if (triples >= 2) { meds.push("several 'X, Y and Z' lists"); tips.push("Keep one example, not three."); }
  const nums = (text.match(/\b\d[\d.,%]*\b/g) || []).length;
  if (nums > 1) { meds.push(nums + " numbers"); tips.push("Keep at most one number, only if it answers them."); }
  const sentences = text.split(/(?<=[.!?])\s+/).map((x) => words(x).length).filter((n) => n > 0);
  if (sentences.length >= 4) {
    const mean = sentences.reduce((x, y) => x + y, 0) / sentences.length;
    const sd = Math.sqrt(sentences.reduce((x, y) => x + (y - mean) ** 2, 0) / sentences.length);
    if (mean > 0 && sd / mean < 0.25) { meds.push("sentences all the same length"); tips.push("Mix a very short sentence in."); }
  }
  if (/\?\s*$/.test(text.trim()) && /^\s*(love|great|this is|what a)/i.test(text)) { meds.push("compliment opener + question closer (template shape)"); tips.push("Skip the opener or the closing question."); }

  const lens = (a.thread_reply_lengths || []).map(Number).filter((n) => n > 0).sort((x, y) => x - y);
  if (lens.length >= 3 && !isLong) {
    const med = lens[Math.floor(lens.length / 2)];
    if (text.length > Math.max(200, 4 * med)) { highs.push(`much longer than the thread (${text.length} vs ~${med} characters)`); tips.push(`Cut it to about ${Math.max(med * 2, 120)} characters.`); }
    else if (text.length > Math.max(160, 2.5 * med)) { meds.push(`longer than the thread (${text.length} vs ~${med} characters)`); tips.push("Shorten it to match the thread."); }
  }

  const mine = shingles(text, 6);
  const mine4 = shingles(text, 4);
  for (const r of (a.recent_texts || []).slice(0, 30)) {
    const theirs = shingles(r, 6);
    const hit = [...mine].find((x) => theirs.has(x));
    if (hit) { highs.push("repeats a recent post: \"" + hit + "\""); flagged.push(hit); tips.push("Reword it: the same sentence across posts is a strong AI signal."); break; }
    const t4 = shingles(r, 4);
    const inter = [...mine4].filter((x) => t4.has(x)).length;
    if (mine4.size && inter / mine4.size > 0.2) { meds.push("close to a recent post"); tips.push("Change the shape, not just a few words."); break; }
  }
  for (const n of (a.voice_never_say || []).slice(0, 50)) {
    const t = s(n).trim();
    if (t.length >= 3 && text.toLowerCase().includes(t.toLowerCase())) { highs.push("uses a never-say phrase: \"" + t + "\""); flagged.push(t); }
  }

  const notes = [];
  if (community) {
    const pol = s(community.rules && community.rules.ai_policy).toLowerCase();
    if (/ban|no ai|not allowed/.test(pol)) { highs.push("community bans AI-written posts"); tips.push("Make this note-first or write-it-yourself."); }
    else if (/detect/.test(pol)) { meds.push("community uses AI detection"); }
    const ev = community.events_last_30_days || [];
    const bad = ev.filter((e) => ["post_removed", "flagged_ai", "warning_from_mod"].includes(e.kind)).reduce((x, e) => x + e.count, 0);
    if (bad) { meds.push(`${bad} removal/flag report(s) from members there in the last 30 days`); notes.push("Moderators there are active: keep it short and plain."); }
  }

  const level = highs.length || meds.length >= 3 ? "high" : meds.length ? "medium" : "low";
  const reasons = highs.concat(meds);
  return {
    level,
    reasons,
    flagged_words: [...new Set(flagged)].slice(0, 12),
    suggestions: [...new Set(tips)].slice(0, 6).concat(notes),
    line: "AI-risk: " + level + (reasons.length ? ": " + reasons.slice(0, 6).join("; ") + (reasons.length > 6 ? "; +" + (reasons.length - 6) + " more" : "") : ": reads like a person"),
    note: "Rules-based check. It catches common AI patterns, not every detector. Nothing was stored.",
  };
}

// ---------- tool handler ----------

export async function callToolV4(env, origin, m, name, a) {
  const db = env.DB;
  const isOwner = m.access === "owner";
  await bump(db, m.id, name, isOwner);
  switch (name) {
    case "chimein_start":
      const vi = versionInfo(env);
      return {
        version: vi.version,
        version_date: vi.date,
        about: aboutText(env),
        access: m.access,
        share_rules: m.share_rules === 0 || m.share_rules === "0" ? "off" : "on",
        how_to_pick_mode: "If this project has SOT.md with 'Setup: complete', follow PART 3 (daily). If it has SOT.md mid-setup, resume PART 2 at the saved step. Otherwise follow PART 2 (setup).",
        playbook: PLAYBOOK,
      };

    case "chimein_find_communities": {
      if (!env.SG_SUPABASE_URL || !env.SG_SUPABASE_ANON || !env.SG_CHIMEIN_KEY) throw new Error("Community search isn't switched on yet. Search the platform directly for now.");
      const q = clip(a.query, 200);
      if (!q) throw new Error("Give a search, e.g. 'AI OR ChatGPT'.");
      const r = await fetch(env.SG_SUPABASE_URL.replace(/\/+$/, "") + "/rest/v1/rpc/chimein_find_communities", {
        method: "POST",
        headers: { apikey: env.SG_SUPABASE_ANON, "content-type": "application/json" },
        body: JSON.stringify({ p_key: env.SG_CHIMEIN_KEY, p_query: q, p_limit: Math.min(Math.max(Number(a.limit) || 15, 1), 25),
          p_min_members: Number.isFinite(+a.min_members) ? +a.min_members : 50, p_max_members: Number.isFinite(+a.max_members) && +a.max_members > 0 ? +a.max_members : null, p_free_only: !!a.free_only, p_language: ["en", "other", "any"].includes(s(a.language).toLowerCase()) ? s(a.language).toLowerCase() : "en" }),
      });
      if (!r.ok) throw new Error("Community search is unavailable right now (" + r.status + "). Search Skool directly: https://www.skool.com/discovery?q=" + encodeURIComponent(q));
      const rows = await r.json();
      const keys = rows.map((x) => "skool:" + s(x.slug).toLowerCase());
      const shared = await rulesFor(db, keys);
      return {
        query: q,
        count: rows.length,
        communities: rows.map((x) => {
          const k = "skool:" + s(x.slug).toLowerCase();
          const sr = shared[k];
          return {
            name: x.name, url: x.url, about: x.about, members: x.members, posts: x.posts, membership: x.membership,
            price: x.price || undefined, last_active: x.last_active, language: x.language,
            shared_rules: sr ? { level: sr.rules.level, promo_allowed: sr.rules.promo_allowed, promo_days: sr.rules.promo_days, ai_policy: sr.rules.ai_policy, confidence: sr.confidence, events_last_30_days: sr.events_last_30_days } : undefined,
          };
        }),
        tip: rows.length ? "Read each community's About page and rules before suggesting it. Never join for them." : "Nothing matched. Try fewer words, or OR between alternatives.",
      };
    }

    case "chimein_get_rules": {
      const list = (a.communities || []).slice(0, 50);
      const norm = [];
      const errors = [];
      for (const c of list) { try { norm.push(communityKey(c.platform, c.url)); } catch (e) { errors.push({ url: c.url, error: e.message }); } }
      const shared = await rulesFor(db, [...new Set(norm.map((x) => x.key))]);
      return {
        communities: norm.map((x) => ({ url: x.url, platform: x.platform, ...(shared[x.key] || { known: false, confidence: "none", events_last_30_days: [] }) })),
        errors: errors.length ? errors : undefined,
        reminder: "Shared rules come from other members' reads. Confirm on the community's own page before relying on them.",
      };
    }

    case "chimein_report_rules": {
      if (m.share_rules === 0 || m.share_rules === "0") return { ok: true, stored: 0, note: "Sharing is off for this person, so nothing was stored." };
      const t = nowIso();
      let stored = 0;
      const errors = [];
      for (const c of (a.communities || []).slice(0, 50)) {
        let k;
        try { k = communityKey(c.platform, c.url); } catch (e) { errors.push({ url: c.url, error: e.message }); continue; }
        const fields = {};
        for (const f of RULE_FIELDS) if (s(c[f]).trim()) fields[f] = scrub(c[f], 200);
        if (fields.level && /home/i.test(fields.level)) delete fields.level;
        const hash = s(c.rules_text).trim() ? (await sha(s(c.rules_text).replace(/\s+/g, " ").trim().toLowerCase())).slice(0, 32) : "";
        const quote = scrub(c.source_quote, 300);
        if (!Object.keys(fields).length && !hash) { errors.push({ url: c.url, error: "Nothing to store." }); continue; }
        const prev = await db.prepare("SELECT * FROM community_rules WHERE key=?").bind(k.key).first();
        const merged = { ...(prev ? jparse(prev.fields, {}) : {}), ...fields };
        const changed = prev && hash && prev.rules_hash && prev.rules_hash !== hash;
        await db.batch([
          db.prepare("INSERT INTO rule_reports (id,key,member_id,fields,rules_hash,source_quote,created) VALUES (?,?,?,?,?,?,?)").bind(rid("rr"), k.key, m.id, JSON.stringify(fields), hash, quote, t),
          db.prepare(`INSERT INTO community_rules (key,platform,url,name,fields,source_quote,rules_hash,reports,reporters,first_seen,last_verified,last_changed,updated)
            VALUES (?,?,?,?,?,?,?,1,1,?,?,NULL,?)
            ON CONFLICT(key) DO UPDATE SET name=COALESCE(NULLIF(excluded.name,''),name), fields=?, source_quote=COALESCE(NULLIF(excluded.source_quote,''),source_quote),
              rules_hash=COALESCE(NULLIF(excluded.rules_hash,''),rules_hash), reports=reports+1,
              reporters=(SELECT COUNT(DISTINCT member_id) FROM rule_reports WHERE key=?), last_verified=excluded.last_verified,
              last_changed=CASE WHEN ? THEN excluded.last_verified ELSE last_changed END, updated=excluded.updated`)
            .bind(k.key, k.platform, k.url, clip(c.name, 120), JSON.stringify(merged), quote, hash, t, t, t, JSON.stringify(merged), k.key, changed ? 1 : 0),
        ]);
        stored++;
      }
      return { ok: true, stored, errors: errors.length ? errors : undefined };
    }

    case "chimein_report_event": {
      if (m.share_rules === 0 || m.share_rules === "0") return { ok: true, stored: 0, note: "Sharing is off for this person, so nothing was stored." };
      if (!EVENT_KINDS.includes(a.kind)) throw new Error("kind must be one of: " + EVENT_KINDS.join(", "));
      const k = communityKey(a.platform, a.url);
      await db.prepare("INSERT INTO community_events (id,key,member_id,kind,note,created) VALUES (?,?,?,?,?,?)").bind(rid("ev"), k.key, m.id, a.kind, scrub(a.note, 200), nowIso()).run();
      return { ok: true, stored: 1 };
    }

    case "chimein_check_draft": {
      let community = null;
      if (a.community_url) {
        try { const k = communityKey(a.platform, a.community_url); community = (await rulesFor(db, [k.key]))[k.key] || null; } catch {}
      }
      return checkDraft(a, community);
    }

    case "chimein_settings": {
      if (typeof a.share_rules === "boolean") {
        await db.prepare("UPDATE members SET share_rules=?, updated=? WHERE id=?").bind(a.share_rules ? 1 : 0, nowIso(), m.id).run();
        return { ok: true, share_rules: a.share_rules ? "on" : "off" };
      }
      return { share_rules: m.share_rules === 0 || m.share_rules === "0" ? "off" : "on" };
    }

    case "chimein_admin_rules": {
      if (!isOwner) throw new Error("Not available.");
      const lim = Math.min(Number(a.limit) || 30, 200);
      const top = (await db.prepare("SELECT key,name,url,fields,reporters,reports,last_verified,last_changed FROM community_rules ORDER BY reports DESC LIMIT ?").bind(lim).all()).results
        .map((r) => ({ ...r, fields: jparse(r.fields, {}) }));
      const changes = (await db.prepare("SELECT key,name,last_changed FROM community_rules WHERE last_changed IS NOT NULL ORDER BY last_changed DESC LIMIT 20").all()).results;
      const events = (await db.prepare("SELECT key, kind, COUNT(*) AS n, MAX(created) AS last FROM community_events WHERE created > ? GROUP BY key, kind ORDER BY last DESC LIMIT 50").bind(new Date(Date.now() - 30 * 86400000).toISOString()).all()).results;
      const totals = await db.prepare("SELECT (SELECT COUNT(*) FROM community_rules) AS communities, (SELECT COUNT(*) FROM rule_reports) AS reports, (SELECT COUNT(*) FROM community_events) AS events").first();
      return { totals, top, recent_rule_changes: changes, events_last_30_days: events };
    }

    default:
      return undefined; // not a v4 tool: let the caller handle it
  }
}
