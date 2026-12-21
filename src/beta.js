// ---------- Chime In BETA: extension-based setup, settings and notes stored on the connector ----------
// Runs only on the beta Worker (env.BETA === "1", deployed with `npx wrangler deploy --env beta`).
// The live connector never loads these tools or the beta playbook, so members see no change.
//
//   member_settings  one JSON row per member: what the extension and the daily run follow
//                    (channels, watch list, run days/time, caps, DMs, plan...)
//   member_notes     the member's SOT / Drafts / History text (what used to be files in their Claude project)
//
// Tools (beta only): chimein_start (beta playbook), chimein_my_setup, chimein_notes, chimein_extension.

import BETA_PLAYBOOK from "./playbook-ext.md";
import { versionInfo, aboutText, communityKey, checkDraft, rulesFor } from "./v4.js";
import { makeInstallLink } from "./ext.js";
import { buildJobs, jobInstructions, finishInstructions, JOB_LOOP } from "./jobs.js";
import { judge, REWRITE_AT, WARN_AT } from "./compare.js";

export const BETA_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS member_settings (member_id TEXT PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated TEXT)`,
  `CREATE TABLE IF NOT EXISTS member_sweeps (member_id TEXT NOT NULL, platform TEXT NOT NULL, group_id TEXT NOT NULL, last_swept TEXT, PRIMARY KEY (member_id, platform, group_id))`,
  `CREATE TABLE IF NOT EXISTS member_notes (member_id TEXT NOT NULL, file TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', updated TEXT, PRIMARY KEY (member_id, file))`,
  `CREATE TABLE IF NOT EXISTS sweep_plans (member_id TEXT PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated TEXT)`,
];

export const isBeta = (env) => env && env.BETA === "1";

// How big the daily list can be, per Claude plan (likes batch not counted). Per channel the list is also held to
// that channel's cap. Raised 7 Dec (S738): 15/30/60 was too small for a full day across six channels.
export const PLAN_ITEMS = { "Pro": 40, "Max 5x": 80, "Max 20x": 120, "Team": 40, "Enterprise": 40, "Free": 10 };
const OLD_PLAN_ITEMS = [5, 15, 30, 60];
export const SKOOL_PER_RUN = 25;
export const IG_PER_RUN = 60;
const planKey = (x) => Object.keys(PLAN_ITEMS).find((k) => k.toLowerCase().replace(/\s/g, "") === String(x || "").toLowerCase().replace(/\s/g, "")) || "Pro";
// A saved number that is just an old plan default moves up to the new default; a number they chose stays.
export function maxItemsFor(st) {
  const def = PLAN_ITEMS[planKey(st.plan)];
  const n = Number(st.max_items);
  return !n || OLD_PLAN_ITEMS.includes(n) ? def : n;
}

// Who may use the beta: owners plus BETA_EMAILS (comma list).
export function betaAllowed(env, m) {
  if (!m) return false;
  if (m.access === "owner") return true;
  // 6 Dec 2026: the beta is the product members are given (welcome email, store listing, /setup all point here),
  // so every active member is allowed. BETA_EMAILS still works for anyone else.
  if (m.active === 1 || m.active === "1" || m.active === true) return true;
  const list = String(env.BETA_EMAILS || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  return list.includes(String(m.email || "").toLowerCase());
}

export const BETA_INSTRUCTIONS = `Chime In BETA (by Dreamtech): daily social listening across Skool, Facebook, Instagram, LinkedIn, YouTube and Substack, with the Chime In browser extension. Before doing anything else for Chime In, call chimein_start and follow the playbook it returns. This person's settings and notes (SOT, Drafts, History) are stored on this connector (chimein_my_setup, chimein_notes), not in project files; no Claude project or folder is needed. Triggers: "Start Chime In", "Set up Chime In", "Chime In, go", "Run my Chime In daily sweep", "Chime In: my browser extension is connected", or any request about their Chime In setup, communities or drafts.`;

// ---------- the playbook, served a piece at a time ----------
// Nothing hands Claude the whole method at once: chimein_start gives what's needed now, chimein_step the rest.
function splitPlaybook(md) {
  const lines = md.split("\n");
  const partAt = (n) => lines.findIndex((l) => l.startsWith("## PART " + n + ":"));
  const slice = (a, b) => lines.slice(a, b < 0 ? lines.length : b).join("\n").replace(/\n---\s*$/,"").trim();
  const P = {}; for (let n = 1; n <= 8; n++) P[n] = partAt(n);
  const core = slice(0, P[2]);                       // intro + where things live + hard rules
  const setupLines = lines.slice(P[2], P[3]);
  const steps = {}; let cur = null, buf = [];
  const intro = [];
  for (const l of setupLines) {
    const m = l.match(/^### Step (\d+)\./);
    if (m) { if (cur !== null) steps[cur] = buf.join("\n").trim(); cur = Number(m[1]); buf = [l]; }
    else if (cur === null) intro.push(l); else buf.push(l);
  }
  if (cur !== null) steps[cur] = buf.join("\n").replace(/\n---\s*$/,"").trim();
  const p8 = slice(P[8], -1);
  const risk = p8.slice(p8.indexOf("### 8C."));
  const checklist = p8.slice(p8.indexOf("### 8A."), p8.indexOf("### 8C."));
  return {
    core, setupIntro: intro.join("\n").trim(), steps,
    daily: slice(P[3], P[4]), rules: slice(P[4], P[5]), writing: slice(P[5], P[6]),
    changes: slice(P[6], P[7]), templates: slice(P[7], P[8]), help: p8, risk, checklist,
  };
}
let PB = null;
const pb = () => (PB = PB || splitPlaybook(BETA_PLAYBOOK));

function setupStep(n) {
  const b = pb();
  const lastStep = Math.max(...Object.keys(b.steps).map(Number));
  if (!(n in b.steps)) return { done: true, note: `Setup has steps 0 to ${lastStep}. All done: save setup "complete".` };
  const extra = [];
  if (n === 0) extra.push(b.risk);
  if (n === 3) extra.push(b.rules);
  if (n === lastStep) extra.push(b.checklist);
  return { part: "setup", step: n, of: lastStep, intro: n === 0 ? b.setupIntro : undefined, text: [b.steps[n]].concat(extra).join("\n\n"), next: n < lastStep ? `When this step is done and saved, call chimein_step part "setup" step ${n + 1}.` : "Last step." };
}

const NOTE_FILES = ["SOT", "Drafts", "History"];
const NOTE_MAX = 400000;

// The fields the extension and the daily run follow. Anything else in `settings` is ignored.
const SETTING_KEYS = {
  plan: "string",            // Free | Pro | Max 5x | Max 20x | Team | Enterprise
  channels: "array",         // ["skool","facebook","instagram","linkedin"]
  watch: "object",           // { skool: [group ids], facebook: [group ids], ... } ids as in chimein_extension groups
  home: "object",            // { skool: [ids they run], facebook: [...] }
  groups_per_run: "number",
  ig_accounts_per_run: "number",
  usage: "string",           // light | medium | heavy (sets caps and max_items; /account Channels)
  ig_imported: "string",     // date the Instagram following/followers import was done (empty = do it in the next run)
  threads_per_group: "number",
  run_days: "array",         // ["Mon","Tue",...]
  run_time: "string",        // "07:30"
  timezone: "string",        // "Europe/Rome"
  caps: "object",            // { skool: 15, facebook: 10, linkedin: 8, instagram: 8 }
  dms: "object",             // { skool: true, facebook: false, ... }
  post_for_me: "object",     // { facebook: true, instagram: true } approved replies posted by the extension (0.7.1+)
  offers_input: "string",    // what they typed in Targeting's offers box
  max_items: "number",
  drafting: "string",        // draft | note-first | draft-own-note-first-elsewhere
  discovery: "string",       // daily | weekly | off
  promotion: "string",       // free text: what and how often
  push: "boolean",
  skool_cloud: "boolean",    // Skool runs in the cloud through their Skoolgrades connection (Channels; src/cloud.js). Unset = on for owners only
  app_run: "boolean",
  focus_done: "boolean",     // setup step 3 (home spaces and themes) saved        // the daily run happens in the Chime In app (extension + server), not in a Claude task
  setup: "string",           // "step N done" | "complete"
  known_groups: "object",    // { platform: [ids] } groups already seen/offered, so only newly joined ones are suggested
  own_names: "array",
  risk_ok: "string",
  connected_mail: "string",  // date the "connected, one last step" email went out (once)
  schedule_dirty: "boolean",
  task_running: "boolean",   // Claude confirmed their scheduled task is created and its test run started
  check_pending: "string",   // set by setup ("start" → now) right before it starts the daily run once as a one-minute check run
  check_result: "object",    // what the check run found: { chrome, extension, signed_out, note, at }
  ready_mail: "string",      // date the "your Chime In is scheduled, make sure that..." email went out (once) // run days/time changed on the settings page; the scheduled task in Claude still has the old ones         // date they agreed to the account-risk note (setup step 4 on the web)        // their business, community, product and website names (for the rules check)
};

export function cleanSettings(input) {
  const out = {};
  for (const [k, t] of Object.entries(SETTING_KEYS)) {
    if (!(k in (input || {}))) continue;
    const v = input[k];
    if (t === "array" && Array.isArray(v)) out[k] = v.slice(0, 500).map((x) => String(x).slice(0, 120));
    else if (t === "object" && v && typeof v === "object" && !Array.isArray(v)) out[k] = JSON.parse(JSON.stringify(v).slice(0, 60000));
    else if (t === "number" && Number.isFinite(Number(v))) out[k] = Number(v);
    else if (t === "boolean") out[k] = !!v;
    else if (t === "string" && v != null) out[k] = String(v).slice(0, 200);
  }
  return out;
}

export async function getSettings(env, memberId) {
  const row = await env.DB.prepare("SELECT json, updated FROM member_settings WHERE member_id=?").bind(memberId).first();
  let s = {};
  try { s = row ? JSON.parse(row.json) : {}; } catch { s = {}; }
  return { settings: s, updated: row ? row.updated : null };
}

export const BETA_TOOLS = [
  {
    name: "chimein_my_setup",
    description: "This person's Chime In settings, stored on the connector (the browser extension and the daily run follow them). action 'get' returns them; action 'save' merges the given fields: plan, channels, watch ({platform: [group ids]}), home ({platform: [ids they run]}), groups_per_run, threads_per_group, run_days, run_time (HH:MM), timezone (IANA), caps ({platform: n}), dms ({platform: bool}), max_items, drafting, discovery, promotion, push, setup ('step N done' | 'complete'). Unknown fields are ignored.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["get", "save", "check"], description: "'check' waits up to about a minute for the result of the check run that setup started, and returns it (call again while it says waiting)." }, settings: { type: "object" } } },
  },
  {
    name: "chimein_step",
    description: "The next piece of the Chime In instructions. part 'setup' with step N (the setup steps, one at a time), or 'daily', 'rules', 'writing', 'changes', 'templates', 'help'. Call it when chimein_start or a previous step tells you to.",
    inputSchema: { type: "object", required: ["part"], properties: { part: { type: "string", enum: ["setup", "daily", "rules", "writing", "changes", "templates", "help"] }, step: { type: "integer" } } },
  },
  {
    name: "chimein_today",
    description: "Today's Chime In plan, worked out by Chime In: Daily runs use action 'next': call it with no job to get the first job, then after each job with job (its number), result ('done' or 'failed'), reason (for failed) and items (how many you saved); it answers with the next job, how many are left, and finally finished: true with the instructions for the one list. action 'plan' returns the date in their time zone, home communities, DM channels, the watched groups to check today (rotation already done) with their known rules, caps, max replies, drafting mode and channels to skip. action 'done' with checked: [{platform, id}] (groups you actually read), dms: [channels you covered], feeds: [channels whose feed you scanned, e.g. instagram, linkedin], home: [platform or platform:id covered], skipped: [{platform, id, reason}] records them so the rotation moves on, and replies with what is still missing from today's plan.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["next", "plan", "done"] }, job: { type: "integer" }, result: { type: "string", enum: ["done", "failed"] }, reason: { type: "string" }, items: { type: "integer" }, seen: { type: "integer", description: "next: how many posts you actually read in this job" }, closest: { type: "string", description: "next: when items is 0 on a feed or group job, the 2 closest posts you saw and why each was dropped" }, checked: { type: "array", items: { type: "object", properties: { platform: { type: "string" }, id: { type: "string" } } } }, dms: { type: "array", items: { type: "string" } }, feeds: { type: "array", items: { type: "string" } }, home: { type: "array", items: { type: "string" } }, skipped: { type: "array", items: { type: "object", properties: { platform: { type: "string" }, id: { type: "string" }, reason: { type: "string" } } } } } },
  },
  {
    name: "chimein_notes",
    description: "This person's Chime In notes, stored on the connector instead of project files: file SOT (business, themes, voice, community rules, lessons, changelog), Drafts (today's items and their status) or History (what was posted). action read | write (replace) | append | list | delete. Up to 400,000 characters per file.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["read", "write", "append", "list", "delete"] }, file: { type: "string", enum: NOTE_FILES }, content: { type: "string" } } },
  },
  {
    name: "chimein_extension",
    description: "The Chime In browser extension for this person. action 'link': their setup page address (never expires; they sign in with their email the first time) to give them as a clickable link. 'status': connected browsers, each channel's state (ready / signed_out / off) and which account it uses, and how many groups were imported per channel. 'recheck': ask their browser extension to recheck now (sign-in, account, profile ids; with_groups also re-reads group lists), waits up to about a minute and returns the fresh status. Use it instead of asking them to press Recheck. 'groups': the communities and groups the extension imported (filter by platform and/or query; paged with offset; ids are what chimein_my_setup watch/home use).",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["link", "status", "groups", "recheck"] }, channels: { type: "array", items: { type: "string", enum: ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"] }, description: "recheck: which channels (default: all switched on)" }, with_groups: { type: "boolean", description: "recheck: also re-read the group list (Facebook opens a small window for a minute or two). Default false." }, platform: { type: "string", enum: ["skool", "facebook", "instagram", "linkedin"] }, query: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } } },
  },
];

const now = () => new Date().toISOString();

export async function extStatus(env, m) {
  const devices = (await env.DB.prepare("SELECT id,browser,version,created,last_seen FROM devices WHERE member_id=? ORDER BY last_seen DESC").bind(m.id).all()).results;
  const channels = {};
  if (devices.length) {
    let rows;
    try { rows = (await env.DB.prepare("SELECT channel,enabled,state,account,checked_at,home_id,groups_error,groups_error_at,groups_read_at FROM device_channels WHERE device_id=?").bind(devices[0].id).all()).results; }
    catch (e) { rows = (await env.DB.prepare("SELECT channel,enabled,state,account,checked_at,home_id,groups_error,groups_error_at FROM device_channels WHERE device_id=?").bind(devices[0].id).all()).results; }
    for (const r of rows) channels[r.channel] = { enabled: !!r.enabled, state: r.state, account: r.account || "", checked_at: r.checked_at, ...(r.home_id ? { home_id: r.home_id } : {}), ...(r.groups_error ? { groups_error: r.groups_error, groups_error_at: r.groups_error_at } : {}), ...(r.groups_read_at ? { groups_read_at: r.groups_read_at } : {}) };
  }
  const counts = (await env.DB.prepare("SELECT channel, COUNT(*) AS n FROM member_groups WHERE member_id=? GROUP BY channel").bind(m.id).all()).results;
  for (const c of counts) (channels[c.channel] = channels[c.channel] || { enabled: false, state: "off" }).groups = c.n;
  // The same wording the extension shows, so Claude's table matches it exactly.
  const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
  const WORD = { skool: "communities", facebook: "groups" };
  for (const [id, c] of Object.entries(channels)) {
    const parts = String(c.account || "").split(" · ");
    c.account_name = parts[0] || "";
    const details = parts.slice(1);
    if (WORD[id] && c.groups) details.unshift(`${Number(c.groups).toLocaleString("en-US")} ${WORD[id]}`);
    c.found = details.join(" · ");
    c.status = !c.enabled ? "Off" : c.state === "ready" ? "Ready" : c.state === "signed_out" ? "Signed out" : c.state;
    c.row = { channel: LABEL[id] || id, account: c.account_name, status: c.status, found: c.found || "" };
  }
  return {
    connected: devices.length > 0,
    browsers: devices.map((d) => ({ browser: d.browser, version: d.version, last_seen: d.last_seen })),
    channels,
    note: devices.length ? "" : "No browser connected yet. Use action 'link' and give them the link.",
  };
}

// ---------- hard rules check (runs inside chimein_check_draft) ----------
// The community's logged rules decide; no rules on file = "help only" (no links, no promo, no naming
// their own community unless someone asked). Home communities (theirs) are never blocked.
const LINK_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|io|co|ai|app|me|ly|it|uk|de|fr|es|biz|info|page|link|shop|store|site|online)(\/\S*)?\b/i;
const low = (x) => String(x || "").toLowerCase();
function parseDays(x) { return (low(x).match(/\b(mon|tue|wed|thu|fri|sat|sun)/g) || []); }
function parseWindow(x) { const m = String(x || "").match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/); return m ? [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4]] : null; }
async function rulesCheck(env, m, a) {
  const problems = [];
  const text = String(a.text || "");
  const kind = low(a.kind);
  const isPromo = /promo/.test(kind);
  const asked = a.asked_for_it === true;
  const { settings: st } = await getSettings(env, m.id);
  let key = null, community = null;
  if (a.community_url) { try { key = communityKey(a.platform, a.community_url); community = (await rulesFor(env.DB, [key.key]))[key.key] || null; } catch {} }
  // Their own spaces: anything goes.
  if (key && st.home) {
    const ids = Object.values(st.home).flat().map((x) => low(x).replace(/^@/, "").replace(/\/+$/, ""));
    const path = low(key.key.split(":").slice(1).join(":"));
    if (ids.some((id) => id && (path === id || path.endsWith("/" + id)))) return { verdict: "ok", home: true, problems };
  }
  const r = (community && community.rules) || {};
  const known = !!(community && community.known);
  const links = low(r.links_allowed || (known ? "" : "no"));
  const promo = low(r.promo_allowed || (known ? "" : "no"));
  const mention = low(r.mention_own_community || (known ? "" : "only if someone asks"));
  const hasLink = LINK_RE.test(text);
  // Their own names: saved own_names, the names of the communities they run (from the extension's import),
  // and the websites in their promotion setting. No need to ask for them separately.
  const homeIds = st.home ? Object.entries(st.home).flatMap(([ch, ids]) => (Array.isArray(ids) ? ids : []).map((id) => [ch, String(id)])) : [];
  let homeNames = [];
  if (homeIds.length) {
    const rows = (await env.DB.prepare(`SELECT name FROM member_groups WHERE member_id=? AND (${homeIds.map(() => "(channel=? AND group_id=?)").join(" OR ")})`).bind(m.id, ...homeIds.flat()).all()).results;
    homeNames = rows.map((r) => r.name);
  }
  const sites = (String(st.promotion || "").match(/https?:\/\/[^\s)]+/g) || []).map((u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter((h) => h && !/^(skool|facebook|instagram|linkedin)\.com$/.test(h));
  const names = (Array.isArray(st.own_names) ? st.own_names : []).concat(Array.isArray(a.own_names) ? a.own_names : [], homeNames, sites).map((x) => String(x).trim()).filter((x) => x.length >= 4);
  const named = names.find((n) => low(text).includes(low(n)));
  if (hasLink) {
    if (links === "no" || links === "none") problems.push("This community doesn't allow links. Remove the link.");
    else if (/only in promo/.test(links) && !isPromo) problems.push("Links are only allowed in promo posts here. Remove the link.");
    else if (/only if someone asks/.test(links) && !asked) problems.push("Links are only allowed here when someone asks for one. Remove the link.");
  }
  if (named) {
    if (mention === "no") problems.push(`This community doesn't allow mentioning your own community or business ("${named}"). Remove it.`);
    else if (/only if someone asks/.test(mention) && !asked && !isPromo) problems.push(`Only mention "${named}" here if someone asked for it. Remove it.`);
  }
  if (isPromo) {
    if (promo === "no" || promo === "none") problems.push(known ? "This community doesn't allow promotion." : "No rules on file for this community, so no promotion. Read and log its rules first (chimein_report_rules).");
    if (/only in promo thread/.test(promo) && a.in_promo_thread !== true) problems.push(`Promotion is only allowed inside the promo thread${r.promo_thread ? " (" + r.promo_thread + ")" : ""}.`);
    const tz = st.timezone || "Europe/Rome";
    let day = "", mins = 0;
    try {
      day = low(new Date().toLocaleDateString("en-US", { timeZone: tz, weekday: "short" }));
      const hm = new Date().toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).split(":");
      mins = +hm[0] * 60 + +hm[1];
    } catch {}
    const days = parseDays(r.promo_days);
    if (days.length && day && !days.includes(day.slice(0, 3))) problems.push(`Promotion here is only on ${r.promo_days}. Today is ${day.slice(0, 1).toUpperCase() + day.slice(1, 3)}.`);
    const w = parseWindow(r.promo_window);
    if (w && (mins < w[0] || mins > w[1])) problems.push(`Promotion here is only between ${r.promo_window}.`);
  }
  return {
    verdict: problems.length ? "blocked" : "ok",
    problems,
    rules_on_file: known,
    rules_used: known ? { links_allowed: r.links_allowed || "", promo_allowed: r.promo_allowed || "", mention_own_community: r.mention_own_community || "", promo_days: r.promo_days || "", promo_window: r.promo_window || "", promo_thread: r.promo_thread || "" } : "none on file: treated as help only",
    source_quote: community ? community.source_quote || "" : "",
  };
}

// Playbook text says {HELP} for our help pages; fill in this host's address.
function fixHelp(x, origin) { try { return JSON.parse(JSON.stringify(x).split("{HELP}").join((origin || "") + "/help")); } catch (e) { return x; } }
async function stepPart(a) {
  const part = String(a.part || "");
  const b = pb();
  if (part === "setup") return setupStep(parseInt(a.step, 10) || 0);
  if (part === "daily") return { part, text: b.daily + "\n\n" + b.writing };
  if (["rules", "writing", "changes", "templates", "help"].includes(part)) return { part, text: b[part] };
  throw new Error("Unknown part.");
}
export async function callBeta(env, origin, m, name, a) {
  return fixHelp(await callBetaInner(env, origin, m, name, a), origin);
}
async function callBetaInner(env, origin, m, name, a) {
  const db = env.DB;
  switch (name) {
    case "chimein_check_draft": {
      let community = null;
      if (a.community_url) { try { const k = communityKey(a.platform, a.community_url); community = (await rulesFor(db, [k.key]))[k.key] || null; } catch {} }
      const out = checkDraft(a, community);
      // Second AI-risk signal (7 Dec): a blind Haiku "moderator" score, 1-10. Costs a fraction of a cent.
      if (env.ANTHROPIC_API_KEY && String(a.text || "").trim()) {
        try {
          const d = await judge(env, String(a.text), "");
          out.detector = { score: d.score, why: d.why };
          out.detector_line = `AI detector: ${d.score}/10 - ${d.why}`;
          if (d.score >= REWRITE_AT) { out.rewrite = true; out.rewrite_why = "The detector scores it " + d.score + "/10. Rewrite it plainer, shorter and less tidy (Part 5), then check again."; }
          if (d.score >= WARN_AT) out.warn_on_approval = true;
        } catch (e) { out.detector = { score: null, why: "detector unavailable" }; }
      }
      const rules = await rulesCheck(env, m, a);
      if (rules.verdict === "blocked") return { ...out, level: "high", do_not_post: true, rules };
      return { ...out, rules };
    }
    case "chimein_start": {
      const vi = versionInfo(env);
      const { settings, updated } = await getSettings(env, m.id);
      const b = pb();
      let mode, now;
      const st = String(settings.setup || "");
      if (checkDue(settings)) {
        // Setup just started this run as a check: no sweep, just "can the daily run reach Chrome", then report.
        return { beta: true, version: vi.version + " beta", mode: "check", how: "This is a check run. Follow `now` only, then stop.", now: CHECK_RUN };
      }
      if (st === "complete") { mode = "daily"; now = JOB_LOOP + "\n\n" + b.writing; }
      else {
        const done = st.match(/step\s+(\d+)\s+done/i);
        const n = done ? Number(done[1]) + 1 : 0;
        mode = "setup"; now = setupStep(n);
      }
      return fixHelp({
        beta: true,
        version: vi.version + " beta",
        version_date: vi.date,
        about: aboutText(env),
        access: m.access,
        share_rules: m.share_rules === 0 || m.share_rules === "0" ? "off" : "on",
        settings, settings_updated: updated,
        extension: await extStatus(env, m),
        mode,
        how: "Follow `core`, then `now`. If they asked for a change, help, or anything else, get it with chimein_step (changes / help / rules / writing / templates).",
        core: b.core,
        now,
      }, origin);
    }

    case "chimein_step": {
      return fixHelp(await stepPart(a), origin);
    }
    case "chimein_today": return fixHelp(await todayPlan(env, m, a), origin);
    case "_unused_step": {
      const part = String(a.part || "");
      const b = pb();
      if (part === "setup") return setupStep(parseInt(a.step, 10) || 0);
      if (part === "daily") return { part, text: b.daily + "\n\n" + b.writing };
      if (["rules", "writing", "changes", "templates", "help"].includes(part)) return { part, text: b[part] };
      throw new Error("Unknown part.");
    }


    case "chimein_my_setup": {
      if (a.action === "get") return await getSettings(env, m.id);
      if (a.action === "check") {
        // Setup waits here for the check run's result (up to ~50 s per call; call again while "waiting").
        const t0 = Date.now();
        for (;;) {
          const { settings: s1 } = await getSettings(env, m.id);
          if (!s1.check_pending && !s1.check_result) return { status: "not_started", note: "No check run was started. Save check_pending \"start\", then run the daily run now." };
          if (s1.check_result && (!s1.check_pending || s1.check_result.at >= s1.check_pending)) return { status: "done", ok: !!s1.check_result.ok, result: s1.check_result, message: s1.check_result.message };
          const waited = Math.round((Date.now() - Date.parse(s1.check_pending)) / 1000);
          if (Date.now() - t0 > 48000) return { status: "waiting", seconds_since_start: waited, note: waited > 240 ? "Over 4 minutes with no result: the run is probably waiting for their OK, or didn't start." : "Not reported yet. Call action check again." };
          await new Promise((r) => setTimeout(r, 6000));
        }
      }
      if (a.action === "save") {
        const cur = (await getSettings(env, m.id)).settings;
        const incoming = cleanSettings(a.settings || {});
        if (incoming.check_pending) { incoming.check_pending = now(); delete cur.check_result; }
        if (incoming.check_result) {
          const r = checkVerdict(incoming.check_result, cur, origin);
          incoming.check_result = r;
          incoming.check_pending = "";
        }
        const merged = { ...cur, ...incoming };
        const json = JSON.stringify(merged);
        if (json.length > 200000) throw new Error("Settings too large.");
        await db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, json, now()).run();
        const out = { ok: true, settings: merged };
        if (incoming.check_result) { out.message = merged.check_result.message; out.check_ok = merged.check_result.ok; return out; }
        if (merged.task_running) {
          out.next_run = nextRunText(merged);
          if (!merged.ready_mail) {
            try {
              if (await readyEmail(env, m, merged, out.next_run)) {
                merged.ready_mail = now().slice(0, 10);
                await db.prepare("UPDATE member_settings SET json=?, updated=? WHERE member_id=?").bind(JSON.stringify(merged), now(), m.id).run();
                out.ready_mail_sent = true;
              }
            } catch (e) { /* the email is a nicety */ }
          }
        }
        return out;
      }
      throw new Error("action must be get or save");
    }

    case "chimein_notes": {
      if (a.action === "list") return { files: (await db.prepare("SELECT file, LENGTH(content) AS chars, updated FROM member_notes WHERE member_id=?").bind(m.id).all()).results };
      const file = String(a.file || "");
      if (!NOTE_FILES.includes(file)) throw new Error("file must be SOT, Drafts or History");
      if (a.action === "read") {
        const r = await db.prepare("SELECT content, updated FROM member_notes WHERE member_id=? AND file=?").bind(m.id, file).first();
        return r ? { file, content: r.content, updated: r.updated } : { file, content: "", note: "empty" };
      }
      if (a.action === "write" || a.action === "append") {
        let content = String(a.content || "");
        if (a.action === "append") {
          const r = await db.prepare("SELECT content FROM member_notes WHERE member_id=? AND file=?").bind(m.id, file).first();
          content = (r ? r.content.replace(/\s*$/, "") + "\n" : "") + content;
        }
        if (content.length > NOTE_MAX) throw new Error(`${file} would be ${content.length} characters (limit ${NOTE_MAX}). Summarise older entries first.`);
        await db.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?) ON CONFLICT(member_id,file) DO UPDATE SET content=excluded.content, updated=excluded.updated").bind(m.id, file, content, now()).run();
        return { ok: true, file, chars: content.length };
      }
      if (a.action === "delete") {
        await db.prepare("DELETE FROM member_notes WHERE member_id=? AND file=?").bind(m.id, file).run();
        return { ok: true, deleted: file };
      }
      throw new Error("unknown action");
    }

    case "chimein_extension": {
      if (a.action === "recheck") {
        const devs = (await db.prepare("SELECT id FROM devices WHERE member_id=?").bind(m.id).all()).results;
        if (!devs.length) return { ok: false, note: "No browser connected yet. Give them the setup link." };
        const want = Array.isArray(a.channels) && a.channels.length ? a.channels : null;
        const since = now();
        const req = JSON.stringify({ channels: want, groups: a.with_groups === true, at: since });
        await db.batch(devs.map((d) => db.prepare("UPDATE devices SET recheck=? WHERE id=?").bind(req, d.id)));
        // The extension picks this up within about a minute while Chrome is open. Wait for its report.
        const until = Date.now() + 50000;
        while (Date.now() < until) {
          await new Promise((r) => setTimeout(r, 4000));
          const row = await db.prepare("SELECT MAX(checked_at) AS t FROM device_channels WHERE device_id IN (" + devs.map(() => "?").join(",") + ")").bind(...devs.map((d) => d.id)).first();
          if (row && row.t && row.t > since) { await new Promise((r) => setTimeout(r, 3000)); return { ok: true, rechecked: true, ...(await extStatus(env, m)) }; }
        }
        return { ok: true, rechecked: false, ...(await extStatus(env, m)), note: a.with_groups ? "Still reading their groups (Facebook takes a minute or two). Call status again in a minute." : "The extension hasn't answered yet. If Chrome is open it will within a minute: call status again. If not, ask them to open Chrome."};
      }
      if (a.action === "link") {
        const link = origin + "/setup";
        return { install_url: link, never_expires: true, show_as: "[Set up the extension and channels](" + link + ")", tell_them: "Click it on your computer, in Chrome (or Edge, Brave or Arc). The page walks you through it: add the extension, connect it, then switch on your channels." };
      }
      if (a.action === "status") return { ...(await extStatus(env, m)), account_url: origin + "/account" };
      if (a.action === "groups") {
        const lim = Math.min(Math.max(parseInt(a.limit, 10) || 100, 1), 200);
        const off = Math.max(parseInt(a.offset, 10) || 0, 0);
        const where = ["member_id=?"], args = [m.id];
        if (a.platform) { where.push("channel=?"); args.push(a.platform); }
        if (a.query) { where.push("name LIKE ?"); args.push("%" + String(a.query).slice(0, 80) + "%"); }
        const total = (await db.prepare(`SELECT COUNT(*) AS n FROM member_groups WHERE ${where.join(" AND ")}`).bind(...args).first()).n;
        const rows = (await db.prepare(`SELECT channel AS platform, group_id AS id, name, url, members FROM member_groups WHERE ${where.join(" AND ")} ORDER BY channel, members DESC, name LIMIT ? OFFSET ?`).bind(...args, lim, off).all()).results;
        return { total, offset: off, returned: rows.length, more: off + rows.length < total, groups: rows };
      }
      throw new Error("action must be link, status or groups");
    }

    default:
      return undefined;
  }
}

// Instagram / LinkedIn watch ids aren't imported groups: build their links. @handle, #tag, in/x, company/x, groups/123.
export function linkFor(platform, id) {
  id = String(id || "").trim();
  if (/^https:\/\//.test(id)) return id;
  if (platform === "instagram") return id.startsWith("#") ? "https://www.instagram.com/explore/tags/" + encodeURIComponent(id.slice(1)) + "/" : "https://www.instagram.com/" + encodeURIComponent(id.replace(/^@/, "")) + "/";
  if (platform === "linkedin") return id.startsWith("#") ? "https://www.linkedin.com/feed/hashtag/" + encodeURIComponent(id.slice(1)) + "/" : "https://www.linkedin.com/" + id.replace(/^\/+/, "") + (id.endsWith("/") ? "" : "/");
  if (platform === "youtube") return "https://www.youtube.com/" + (id.startsWith("@") ? encodeURIComponent(id) : id.replace(/^\/+/, ""));
  if (platform === "substack") return id.startsWith("@") ? "https://substack.com/" + encodeURIComponent(id) : /\./.test(id) ? "https://" + id.replace(/^\/+/, "") + "/" : "https://" + encodeURIComponent(id) + ".substack.com/";
  if (platform === "facebook") return "https://www.facebook.com/groups/" + encodeURIComponent(id) + "/";
  if (platform === "skool") return "https://www.skool.com/" + encodeURIComponent(id);
  return "";
}

// ---------- today's plan (rotation and rules decided here, not in the instructions) ----------
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// "5:30 AM CET tomorrow (Sat 5 Dec)": the next time their daily run is due, in their time zone.
// ---------- Check run: setup starts the daily run once, right away, to prove it can reach Chrome ----------
const CHECK_WINDOW_MS = 60 * 60 * 1000; // members may have to click Run now themselves
export function checkDue(st, at = Date.now()) {
  const p = Date.parse(st && st.check_pending);
  return Number.isFinite(p) && at - p < CHECK_WINDOW_MS && !(st.check_result && st.check_result.at >= st.check_pending);
}

export const CHECK_RUN = `CHECK RUN. Setup just started this daily run once, right away, only to check that it works. Do exactly this, then stop. Don't read any communities, don't draft anything, don't post. (Only if this is not a scheduled run but a chat where they just asked you for something else, skip the check and get the right instructions with chimein_step part "changes" or "daily".)
1. Call chimein_extension action "recheck" (no groups). Note whether the extension is connected, and which switched-on channels are signed out.
2. Call ToolSearch with query "select:mcp__claude-in-chrome__list_connected_browsers,mcp__claude-in-chrome__tabs_context_mcp". If those tools don't exist, chrome is "no_tools". Otherwise call list_connected_browsers: a connected browser means chrome is "ok"; if none, wait about 30 seconds and call it once more, then "not_reachable". Don't open, click or change anything in the browser.
3. Call chimein_my_setup action "save" with settings { "check_result": { "chrome": "<ok|no_tools|not_reachable>", "extension": "<connected|not_connected>", "signed_out": [<channels signed out>], "note": "<anything odd, one line>" } }. The reply has a "message".
4. Send that message, word for word: with SendUserMessage if you have it (load it with ToolSearch), and as a push notification (PushNotification) if you have it; then end your reply with the same message. Nothing else.`;

const LABEL_CH = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
export function checkVerdict(r, st, origin) {
  const chrome = String(r.chrome || "");
  const ext = String(r.extension || "");
  const out = Array.isArray(r.signed_out) ? r.signed_out.map((x) => LABEL_CH[String(x).toLowerCase()] || String(x)).slice(0, 6) : [];
  const when = nextRunText(st || {});
  let ok = false, message;
  const H = (origin || "") + "/help/";
  if (chrome === "no_tools") message = `❌ **Your daily run was created from the wrong place.** It has to be created from the **Claude app** on your computer, not from claude.ai in a web browser. Here's how, step by step: ${H}create-run`;
  else if (chrome !== "ok") message = `❌ **Your daily run couldn't open your Chrome.** Usually one of these: Chrome wasn't open, or the free **Claude in Chrome** helper isn't added to your Chrome yet (it's different from the Chime In one). Follow these steps (about 3 minutes), then type **fix my daily run** in your Chime In chat: ${H}chrome`;
  else if (ext !== "connected") message = `❌ **Your daily run opened Chrome, but the Chime In helper in your Chrome isn't connected to your account.** Follow these steps (1 minute), then type **fix my daily run** in your Chime In chat: ${H}extension`;
  const NOW = " Don't want to wait? Type **run it now** in your Chime In chat and your first list arrives in about 20 minutes.";
  if (chrome === "ok" && ext === "connected" && out.length) { ok = true; message = `✅ **Your Chime In daily run works.** One thing: you're signed out of ${out.join(", ")} in Chrome. Sign in there before your next run, ${when}.` + NOW; }
  else if (chrome === "ok" && ext === "connected") { ok = true; message = `✅ **Your Chime In daily run works.** It opened your Chrome and your sites are signed in. Your first list arrives ${when}.` + NOW; }
  return { chrome, extension: ext, signed_out: out, note: String(r.note || "").slice(0, 200), ok, message, at: now() };
}

export function nextRunText(st, from = new Date()) {
  const tz = st.timezone || "Europe/Rome";
  const [hh, mm] = String(st.run_time || "05:30").split(":").map((x) => parseInt(x, 10) || 0);
  const days = Array.isArray(st.run_days) && st.run_days.length ? st.run_days : DAYS;
  let zone = tz;
  const part = (opts, d, loc = "en-US") => { try { return new Intl.DateTimeFormat(loc, { timeZone: tz, ...opts }).format(d); } catch { return new Intl.DateTimeFormat(loc, opts).format(d); } };
  for (const loc of ["en-GB", "en-US"]) {
    try {
      const z = new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: "short" }).formatToParts(from).find((x) => x.type === "timeZoneName");
      if (z && !/^(GMT|UTC)/.test(z.value)) { zone = z.value; break; }
    } catch { /* keep the IANA name */ }
  }
  const nowMin = (() => { const t = part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, from).split(":"); return +t[0] * 60 + +t[1]; })();
  const runMin = hh * 60 + mm;
  for (let i = 0; i < 8; i++) {
    const d = new Date(from.getTime() + i * 86400000);
    const wd = part({ weekday: "short" }, d);
    if (!days.includes(wd)) continue;
    if (i === 0 && runMin <= nowMin) continue;
    const time = (((hh + 11) % 12) + 1) + ":" + String(mm).padStart(2, "0") + (hh < 12 ? " AM" : " PM");
    const when = i === 0 ? "today" : i === 1 ? "tomorrow" : "on " + part({ weekday: "long" }, d);
    return `${time} ${zone} ${when} (${wd} ${part({ day: "numeric" }, d)} ${part({ month: "short" }, d)})`;
  }
  return `${st.run_time || "05:30"} ${zone}`;
}

const HELP_BASE = (env) => (env && env.PUBLIC_ORIGIN ? env.PUBLIC_ORIGIN : env && env.BETA === "1" ? "https://chime-in-beta.christopher-ee2.workers.dev" : "https://chime-in.christopher-ee2.workers.dev") + "/help";
export const COMPUTER_CHECKLIST = [
  ["Your computer is on and awake", "Leave it on and plugged in overnight, set so it doesn't go to sleep (a laptop: lid open). How to set that on a Mac or Windows: {HELP}/daily-run"],
  ["The Claude app is open", "The Claude program on your computer (its own icon, an orange star shape), not claude.ai in a web browser. Signed in with your Claude email. You can minimise it."],
  ["Chrome is open", "Google's web browser. Leave it open overnight; you can minimise it. Claude in Chrome must be added to it (the small orange Claude icon at the top right): {HELP}/chrome"],
  ["You're signed in to your sites in Chrome", "Skool, Facebook, Instagram, LinkedIn, YouTube, Substack: whichever you use. Chime In never signs in for you."],
  ["Chime In is set to Always allow in Claude", "Once is enough: open https://claude.ai/customize/connectors, click Chime In, and choose Always allow. Otherwise your morning run stops and waits for you."],
];

async function readyEmail(env, m, st, nextRun) {
  if (!env.RESEND_API_KEY || !m.email) return false;
  const origin = env.PUBLIC_ORIGIN || "https://chime-in-beta.christopher-ee2.workers.dev";
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const text = `Your Chime In is scheduled for ${nextRun}.\n\nMake sure that, at that time:\n` +
    COMPUTER_CHECKLIST.map(([a, b], i) => `${i + 1}. ${a}. ${b}`).join("\n").split("{HELP}").join(HELP_BASE(env)) +
    `\n\nIf any of these is off, that day's run can't happen. Nothing is lost: open Claude and say "Chime In, go" when you're back.\n\nChime In will NEVER post without your explicit approval. Your list of drafts waits for your yes.\n\nYour settings: ${origin}/account\n\nChime In by Dreamtech`;
  const html = `<p style="font-size:17px">Your Chime In is scheduled for <b>${esc(nextRun)}</b>.</p><p><b>Make sure that, at that time:</b></p><ol>` +
    COMPUTER_CHECKLIST.map(([a, b]) => `<li style="margin:6px 0"><b>${esc(a)}.</b> ${esc(b.split("{HELP}").join(HELP_BASE(env)))}</li>`).join("") +
    `</ol><p>If any of these is off, that day's run can't happen. Nothing is lost: open Claude and say <b>Chime In, go</b> when you're back.</p>` +
    `<p style="background:#EAF6EE;border:1.5px solid #2E7D4F;color:#1E5C38;border-radius:12px;padding:12px 16px;font-weight:700">🔒 Chime In will NEVER post without your explicit approval.</p>` +
    `<p><a href="${origin}/account">Your Chime In settings</a></p><p style="color:#888">Chime In by Dreamtech</p>`;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "Chime In <onboarding@resend.dev>", to: [m.email], subject: "Chime In runs " + nextRun.replace(/ \(.*\)$/, "") + ": make sure your computer is ready", text, html }),
  });
  return r.ok;
}
// Ids arrive in many spellings (a link, "@handle", "#tag", "company/x", a name) and platforms as "FB" or "Skool". Compare loosely.
const P_ALIAS = { fb: "facebook", ig: "instagram", insta: "instagram", li: "linkedin", "linked in": "linkedin", yt: "youtube", "you tube": "youtube", ss: "substack" };
const normP = (x) => { const p = String(x || "").toLowerCase().trim(); return P_ALIAS[p] || p; };
const normId = (x) => String(x || "").toLowerCase().trim().replace(/^https?:\/\/[^/]+\//, "").replace(/^[@#]/, "").replace(/[?#].*$/, "").replace(/^(groups|explore\/tags|feed\/hashtag)\//, "").replace(/[\/\s]+$/, "");
const lastSeg = (x) => normId(x).split("/").pop();
const idKeys = (platform, id, name) => { const p = normP(platform); const out = new Set(); for (const v of [normId(id), lastSeg(id), normId(name)]) if (v) out.add(p + "|" + v); return out; };
// Only a real blocker excuses a skip. "No time", "too slow" and "covered earlier today" are not blockers.
const WEAK_RE = /(because of|no|not enough|ran out of|out of|lack of|short on|to save|saving|for)\s+time\b|\btime\s*(limit|budget|constraint|box)|time (ran|was) (out|up)|too (slow|long)|took (too |so )?long|\bslow(ly)?\b|(covered|checked|read|swept|done) (earlier|already|before|today|this morning)|earlier (today|sweep|run)|previous (sweep|run)|already (covered|checked|read|swept|done)|keep (it|the run) short/i;
const STRONG_RE = /sign|log(ged)?[ -]?(in|out)|account|unreachable|fail|error|load|404|gone|not found|private|removed|deleted|closed|rate|limit reached|limited|blocked|captcha|unusual|warning|rule|\bban|\bpin\b|permission|exist|allowance|usage|quota|restricted|archived|paused|no posts|timed? ?out|crash|froze/i;
const weakReason = (r) => { const t = String(r || "").trim(); return !t || (WEAK_RE.test(t) && !STRONG_RE.test(t)); };
const RULE_KEEP = ["level", "promo_allowed", "promo_days", "promo_window", "promo_format", "promo_thread", "promo_limit", "links_allowed", "mention_own_community", "dm_promo_allowed", "ai_policy", "other_rules"];
const saveSettings = (db, memberId, obj) => db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(memberId, JSON.stringify(obj), now()).run();

export async function todayPlan(env, m, a) {
  const db = env.DB;
  if (a.action === "next") return await nextJob(env, m, a);
  if (a.action === "done") {
    const t = now();
    // Compare with the plan Chime In handed out, so nothing is silently dropped.
    const row = await db.prepare("SELECT json FROM sweep_plans WHERE member_id=?").bind(m.id).first();
    let plan = {}; try { plan = JSON.parse((row && row.json) || "{}"); } catch (e) { plan = {}; }
    const planGroups = Array.isArray(plan.groups) ? plan.groups : [];
    // 6 Dec 2026: done calls add up. A later call that lists only what was left must not wipe what earlier calls
    // reported (a run read 56 groups, then its last call showed "0 of 62").
    const acc = plan.acc && typeof plan.acc === "object" ? plan.acc : {};
    const arr = (v) => (Array.isArray(v) ? v : []);
    a = { ...a,
      checked: arr(acc.checked).concat(arr(a.checked)).slice(-300),
      dms: arr(acc.dms).concat(arr(a.dms)).slice(-50),
      feeds: arr(acc.feeds).concat(arr(a.feeds)).slice(-50),
      home: arr(acc.home).concat(arr(a.home)).slice(-50),
      skipped: arr(acc.skipped).concat(arr(a.skipped)).slice(-100),
    };
    plan.acc = { checked: a.checked, dms: a.dms, feeds: a.feeds, home: a.home, skipped: a.skipped };
    const keyToGroup = new Map();
    for (const g of planGroups) for (const k of idKeys(g.platform, g.id, g.name)) if (!keyToGroup.has(k)) keyToGroup.set(k, g);
    const matchGroup = (x) => { for (const k of idKeys(x.platform, x.id, x.name)) { const g = keyToGroup.get(k); if (g) return g; } return null; };

    // Record what was read under the plan's own ids, so the rotation moves on however the id was spelled.
    const items = (Array.isArray(a.checked) ? a.checked : []).slice(0, 300).filter((x) => x && typeof x === "object" && (x.id || x.name));
    const doneGroups = new Set(), rec = new Map();
    for (const x of items) {
      const g = matchGroup(x);
      if (g) { doneGroups.add(g.platform + "|" + g.id); rec.set(g.platform + "|" + g.id, [g.platform, g.id]); }
      else { const p = normP(x.platform).slice(0, 20), id = String(x.id || x.name || "").trim().slice(0, 120); if (p && id) rec.set(p + "|" + id, [p, id]); }
    }
    if (rec.size) await db.batch([...rec.values()].map(([p, id]) => db.prepare("INSERT INTO member_sweeps (member_id,platform,group_id,last_swept) VALUES (?,?,?,?) ON CONFLICT(member_id,platform,group_id) DO UPDATE SET last_swept=excluded.last_swept").bind(m.id, p, id, t)));

    const skipped = (Array.isArray(a.skipped) ? a.skipped : []).filter((x) => x && typeof x === "object");
    const strong = skipped.filter((x) => !weakReason(x.reason));
    const weak = skipped.filter((x) => weakReason(x.reason));
    const wholePlatform = (x) => { const id = normId(x.id); return !id || id === "all" || id === "*" || id === "everything" || id === normP(x.platform); };
    const skipPlatforms = new Set(strong.filter(wholePlatform).map((x) => normP(x.platform)));
    const skipKeys = new Set(); for (const x of strong) for (const k of idKeys(x.platform, x.id, x.name)) skipKeys.add(k);
    const groupSkipped = (g) => skipPlatforms.has(normP(g.platform)) || [...idKeys(g.platform, g.id, g.name)].some((k) => skipKeys.has(k));
    const dmSkipped = (p) => skipPlatforms.has(p) || strong.some((x) => normP(x.platform) === p && /dm|message|inbox|chat/.test(normId(x.id)));
    const homeSkipped = (h) => skipPlatforms.has(normP(h.platform)) || strong.some((x) => normP(x.platform) === normP(h.platform) && (/home|profile|own/.test(normId(x.id)) || idKeys(h.platform, h.id, h.name).has(normP(x.platform) + "|" + normId(x.id))));

    const dmsIn = (Array.isArray(a.dms) ? a.dms : []).map((x) => String(x && typeof x === "object" ? x.platform || x.channel || "" : x).toLowerCase());
    const dmDone = (p) => dmsIn.some((x) => normP(x) === p || x.includes(p));
    const feedsIn = (Array.isArray(a.feeds) ? a.feeds : []).map((x) => String(x && typeof x === "object" ? x.platform || x.channel || "" : x).toLowerCase());
    const feedDone = (p) => feedsIn.some((x) => normP(x) === p || x.includes(p));
    const feedSkipped = (p) => skipPlatforms.has(p) || strong.some((x) => normP(x.platform) === p && /feed/.test(normId(x.id)));
    const homeIn = (Array.isArray(a.home) ? a.home : []).map((x) => String(x && typeof x === "object" ? [x.platform, x.id].filter(Boolean).join(":") : x).toLowerCase().trim());
    const homeDone = (h) => { const p = normP(h.platform); const ks = [normId(h.id), lastSeg(h.id), normId(h.name)].filter(Boolean); return homeIn.some((x) => normP(x) === p || ks.some((k) => x === k || x.endsWith(":" + k) || x.endsWith("/" + k) || x.includes(k))); };

    const missing = [];
    for (const h of plan.home || []) if (!homeDone(h) && !homeSkipped(h)) missing.push("home " + h.platform + " " + (h.name || h.id));
    for (const p of plan.dms || []) if (!dmDone(normP(p)) && !dmSkipped(normP(p))) missing.push("DMs on " + p);
    for (const p of plan.feeds || []) if (!feedDone(normP(p)) && !feedSkipped(normP(p))) missing.push("feed on " + p);
    for (const g of planGroups) if (!doneGroups.has(g.platform + "|" + g.id) && !groupSkipped(g)) missing.push("group " + g.platform + " " + (g.name || g.id));

    const calls = (Number(plan.done_calls) || 0) + 1;
    if (row) { try { await db.prepare("UPDATE sweep_plans SET json=?, updated=? WHERE member_id=?").bind(JSON.stringify({ ...plan, done_calls: calls }), t, m.id).run(); } catch (e) { /* best effort */ } }

    if (Array.isArray(plan.new_groups) && plan.new_groups.length) {
      try {
        const cur = (await getSettings(env, m.id)).settings;
        const kg = { ...(cur.known_groups || {}) };
        for (const g of plan.new_groups) kg[g.platform] = Array.from(new Set((kg[g.platform] || []).concat([g.id])));
        await saveSettings(db, m.id, { ...cur, known_groups: kg });
      } catch (e) { /* best effort */ }
    }

    const out = { ok: true, recorded: rec.size, covered: { groups: doneGroups.size + " of " + planGroups.length, dms: (plan.dms || []).filter((p) => dmDone(normP(p))).length + " of " + (plan.dms || []).length, feeds: (plan.feeds || []).filter((p) => feedDone(normP(p))).length + " of " + (plan.feeds || []).length, home: (plan.home || []).filter(homeDone).length + " of " + (plan.home || []).length } };
    if (weak.length) out.not_accepted = weak.slice(0, 20).map((x) => `${x.platform || ""} ${x.id || ""}: "${String(x.reason || "no reason given").slice(0, 80)}" is not a reason to skip`.trim());
    const listed = missing.slice(0, 40).join("; ") + (missing.length > 40 ? `; and ${missing.length - 40} more (see missing)` : "");
    if (missing.length && calls < 3) {
      out.complete = false; out.missing = missing;
      out.instruction = "Not finished. Still to do now: " + listed + ". Go and do them (if a page won't load as text, take a screenshot and read it, or reload once), then call chimein_today done again with everything you covered so far. Only if one truly can't be done (signed out or the wrong account, page unreachable after two tries, a platform warning, or the community's rules ban it), pass it in `skipped` with that reason; for DMs use id \"dms\", for a feed id \"feed\", for a whole channel leave id empty. \"No time\", \"slow\" and \"covered earlier today\" are not reasons: there is no time limit. Don't send the final list yet.";
    } else if (missing.length) {
      // Third call with things still open: never loop forever. Send the list, and say plainly what wasn't covered.
      out.complete = true; out.not_covered = missing;
      out.instruction = "Send the ONE list now. Its second line must name each of these as NOT covered, with the real reason for each: " + listed + ".";
    } else {
      out.complete = true;
      out.instruction = "The whole plan is covered. Now send the ONE list. In its second line say what was swept, anything skipped with the reason, and \"Rechecked: yes\" (only if you called chimein_extension recheck at the start).";
    }
    return out;
  }

  let { settings: st } = await getSettings(env, m.id);
  // Step 7 is creating the scheduled task and its first run. If everything before it is saved, run anyway
  // (the first "Run now" used to fail because setup was only marked complete after it).
  // Where to listen is no longer picked in setup: the first run finds it (Part 3, E1), so an empty watch list is fine.
  const nearlyDone = /^step\s*[67]\b/i.test(String(st.setup || ""));
  if (st.setup !== "complete" && !nearlyDone) return { ready: false, note: "Setup isn't finished yet (last saved: " + (st.setup || "nothing") + "). Follow chimein_start." };
  if (nearlyDone) { try { await saveSettings(db, m.id, { ...st, setup: "complete" }); } catch (e) { /* best effort */ } }
  // Facebook groups picked for you: score new groups against their themes, fill the watch list (src/groupfit.js).
  try { const gf = await import("./groupfit.js"); await gf.scoreGroups(env, m); st = await gf.autoPick(env, m, nearlyDone ? { ...st, setup: "complete" } : st); } catch (e) { console.warn("autoPick", e && e.message); }
  const tz = st.timezone || "Europe/Rome";
  let today, day;
  try {
    today = new Date().toLocaleDateString("en-CA", { timeZone: tz });
    day = new Date().toLocaleDateString("en-US", { timeZone: tz, weekday: "short" });
  } catch { today = new Date().toISOString().slice(0, 10); day = DAYS[new Date().getDay()]; }

  const ext = await extStatus(env, m);
  // The extension's on/off switch decides which channels Chime In uses. Without a connected browser, fall
  // back to the channels saved in settings.
  const switchedOn = Object.keys(ext.channels).filter((c) => ext.channels[c] && ext.channels[c].enabled);
  const wanted = ext.connected && switchedOn.length ? switchedOn : Array.isArray(st.channels) && st.channels.length ? st.channels : Object.keys(ext.channels);
  const skip = wanted.filter((c) => ext.channels[c] && ext.channels[c].enabled && ext.channels[c].state !== "ready");
  const active = wanted.filter((c) => !skip.includes(c));

  const groups = (await db.prepare("SELECT channel, group_id, name, url, members, fit FROM member_groups WHERE member_id=?").bind(m.id).all()).results;
  const byKey = new Map(groups.map((g) => [g.channel + "|" + g.group_id, g]));
  const swept = new Map((await db.prepare("SELECT platform, group_id, last_swept FROM member_sweeps WHERE member_id=?").bind(m.id).all()).results.map((r) => [r.platform + "|" + r.group_id, r.last_swept]));

  // Every home space and watched group, with the key its rules are filed under.
  const entry = (platform, id) => {
    const g = byKey.get(platform + "|" + id) || { name: id, url: linkFor(platform, id), members: 0 };
    let key = ""; try { if (g.url) key = communityKey(platform, g.url).key; } catch (e) { key = ""; }
    return { platform, id, name: g.name || id, url: g.url || "", members: g.members || 0, key, last: swept.get(platform + "|" + id) || "" };
  };
  const homeE = [];
  for (const [p, ids] of Object.entries(st.home || {})) if (active.includes(p)) for (const id of ids || []) homeE.push(entry(p, String(id)));
  const homeSet = new Set(homeE.map((h) => h.platform + "|" + h.id));
  const pool = [];
  for (const [p, ids] of Object.entries(st.watch || {})) if (active.includes(p)) for (const id of ids || []) if (!homeSet.has(p + "|" + id)) pool.push(entry(p, String(id)));
  // 8 Dec: nobody has picked Skool groups to watch yet (e.g. a new account): listen in every Skool community
  // they've joined (the old "Chime-In: Skool" task did the same). It's cheap (Skool's own data), rotated 25 a run.
  // 10 Dec: once their groups are scored, "nothing picked" means none fit, so only the best-scoring few are read
  // (a member's run read 26 general marketing groups, 563 posts, none on their themes).
  if (active.includes("skool") && !((st.watch || {}).skool || []).length) {
    const sk = groups.filter((g) => g.channel === "skool" && !homeSet.has("skool|" + g.group_id));
    const scored = sk.some((g) => g.fit != null && g.fit >= 0);
    const take = scored ? sk.filter((g) => g.fit >= 3).sort((x, y) => y.fit - x.fit || (y.members || 0) - (x.members || 0)).slice(0, 5) : sk;
    for (const g of take) pool.push(entry("skool", String(g.group_id)));
  }

  // All the rules in one or two queries (it used to be one query per group, which is slow and can hit the per-request query limit).
  const rulesBy = new Map();
  const keys = [...new Set(homeE.concat(pool).map((x) => x.key).filter(Boolean))];
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80);
    try {
      const rows = (await db.prepare(`SELECT key, fields, source_quote FROM community_rules WHERE key IN (${part.map(() => "?").join(",")})`).bind(...part).all()).results;
      for (const r of rows) rulesBy.set(r.key, r);
    } catch (e) { /* rules stay unknown */ }
  }
  const withRules = (x) => {
    const r = x.key ? rulesBy.get(x.key) : null;
    let rules = "unknown", quote = "", promoToday = false;
    if (r) {
      let f = {}; try { f = JSON.parse(r.fields || "{}") || {}; } catch (e) { f = {}; }
      rules = {};
      for (const k of RULE_KEEP) { const v = f[k]; if (v != null && String(v).trim()) rules[k] = String(v).slice(0, 220); }
      quote = String(r.source_quote || "").slice(0, 200);
      // Promo today? Allowed at all, and either on a listed day or with no day restriction on file.
      const days = String(f.promo_days || "").toLowerCase().trim();
      const pa = String(f.promo_allowed || "").toLowerCase().trim();
      const allowed = !!pa && !/^(no|none|unknown)\b/.test(pa);
      const noDays = !days || /^(none|unknown|n\/a)$/.test(days);
      promoToday = allowed && (noDays ? !/only on promo days/.test(pa) : (/\b(any|daily|every ?day)\b/.test(days) || days.includes(day.toLowerCase())));
    }
    return { platform: x.platform, id: x.id, name: x.name, url: x.url, members: x.members, last_checked_by_you: x.last || null, rules, rule_quote: quote, promo_today: promoToday };
  };
  const home = homeE.map(withRules);

  // Mix the channels: take turns across platforms, and within each platform never-checked first, then oldest.
  const byP = {};
  for (const x of pool) (byP[x.platform] = byP[x.platform] || []).push(x);
  for (const l of Object.values(byP)) l.sort((x, y) => (x.last || "").localeCompare(y.last || ""));
  // 0.8.5 Your groups: confirmed groups first in their site's list, so they're read every run (rotation fills the rest).
  { const { confirmedFirst } = await import("./mygroups.js"); for (const k of Object.keys(byP)) byP[k] = confirmedFirst(byP[k], st); }
  const order = [];
  const lists = Object.values(byP);
  for (let i = 0; order.length < pool.length; i++) for (const l of lists) if (l[i]) order.push(l[i]);
  const per = Math.max(1, Number(st.groups_per_run) || 5);
  // Skool is read from its own data feed (cheap, no clicking), so it gets its own, larger share instead of
  // being squeezed into the same few slots as Facebook, Instagram and LinkedIn. 25 a run, rotated (oldest first):
  // reading all of them in one run used up the run before DMs, feeds and the other channels (7 Dec).
  const skoolPer = Math.max(0, st.skool_per_run === 0 ? 0 : Number(st.skool_per_run) || SKOOL_PER_RUN);
  const promoFirst = (x, y) => Number(y.promo_today) - Number(x.promo_today);
  const skoolAll = order.filter((x) => x.platform === "skool").map(withRules);
  const isConf = (x) => (((st.confirmed || {})[x.platform]) || []).map(String).includes(String(x.id)) ? 1 : 0;
  const skoolPicked = skoolAll.slice().sort((x, y) => isConf(y) - isConf(x) || promoFirst(x, y)).slice(0, skoolPer);
  // 7 Dec (Christopher): Facebook = every relevant (watched) group, every run, last 48 hours.
  // Instagram = the watched accounts (people they follow or who follow them, on-theme, active in 14 days), rotated,
  // up to ig_accounts_per_run (default 60) a run, last 48 hours of posts and comments. Others share groups_per_run.
  const fbAll = order.filter((x) => x.platform === "facebook").map(withRules);
  const igPer = Math.max(0, st.ig_accounts_per_run === 0 ? 0 : Number(st.ig_accounts_per_run) || IG_PER_RUN);
  const igAll = order.filter((x) => x.platform === "instagram");
  const igPicked = igAll.slice(0, igPer).map(withRules);
  const otherAll = order.filter((x) => !["skool", "facebook", "instagram"].includes(x.platform));
  const otherPicked = otherAll.slice(0, per * 2).map(withRules).sort(promoFirst).slice(0, per);
  const check_today = skoolPicked.concat(fbAll, igPicked, otherPicked);

  // Signed in as a different account than the one they chose as home (Instagram and LinkedIn switch easily).
  const wrong_account = [];
  for (const p of ["instagram", "linkedin", "youtube"]) {
    const accts = (((st.home || {})[p]) || []).map((x) => String(x).toLowerCase().trim()).filter((x) => /^(@|in\/)/.test(x));
    const got = String((ext.channels[p] || {}).home_id || "").toLowerCase().trim();
    if (active.includes(p) && got && accts.length && !accts.includes(got)) wrong_account.push({ platform: p, signed_in_as: (ext.channels[p] || {}).home_id, expected: accts[0] });
  }

  // Groups they joined since last time: in their imported list, not watched, not their own, not offered before.
  // First time: everything currently joined becomes the baseline silently (nothing is offered).
  let new_groups = [];
  const kgIn = st.known_groups && typeof st.known_groups === "object" ? st.known_groups : null;
  const watchedSet = new Set(); for (const [p, ids] of Object.entries(st.watch || {})) for (const id of ids || []) watchedSet.add(p + "|" + id);
  for (const [p, ids] of Object.entries(st.home || {})) for (const id of ids || []) watchedSet.add(p + "|" + id);
  const joined = groups.filter((g) => wanted.includes(g.channel)).map((g) => ({ platform: g.channel, id: g.group_id, name: g.name, url: g.url, members: g.members }));
  if (!kgIn) {
    const base = {}; for (const g of joined) (base[g.platform] = base[g.platform] || []).push(g.id);
    try { await saveSettings(db, m.id, { ...st, known_groups: base }); } catch (e) { /* best effort */ }
  } else {
    const known = new Set(); for (const [p, ids] of Object.entries(kgIn)) for (const id of ids || []) known.add(p + "|" + id);
    const fresh = joined.filter((g) => !watchedSet.has(g.platform + "|" + g.id) && !known.has(g.platform + "|" + g.id));
    const perP = {}; for (const g of fresh) (perP[g.platform] = perP[g.platform] || []).push(g);
    // Nobody joins more than 15 groups on one platform in a day: a jump like that is the first full read after a partial one.
    // Take it as the new baseline instead of offering hundreds of "new" groups.
    const flood = Object.entries(perP).filter(([, l]) => l.length > 15);
    if (flood.length) {
      const kg = { ...kgIn }; for (const [p, l] of flood) kg[p] = Array.from(new Set((kg[p] || []).concat(l.map((g) => g.id))));
      try { await saveSettings(db, m.id, { ...st, known_groups: kg }); } catch (e) { /* best effort */ }
    }
    new_groups = fresh.filter((g) => perP[g.platform].length <= 15).slice(0, 15);
  }

  const dmsList = Object.entries(st.dms || {}).filter(([p, on]) => on && active.includes(p)).map(([p]) => p);
  // Instagram and LinkedIn conversations mostly happen in the feed, not in groups: scan it every run.
  // Substack's conversations are in Notes (its feed); YouTube's are under recent videos, covered by home and watched channels.
  const feedsList = ["instagram", "linkedin", "substack"].filter((p) => active.includes(p));

  const otherPool = otherAll.length;
  const findAll = active.filter((p) => !((st.watch || {})[p] || []).length);
  const runDays = Array.isArray(st.run_days) && st.run_days.length ? st.run_days : DAYS;
  const discoveryToday = st.discovery === "daily" || (st.discovery === "weekly" && String(runDays[0]).slice(0, 3).toLowerCase() === String(day).slice(0, 3).toLowerCase());
  const res = {
    ready: true,
    date: today, day, timezone: tz,
    checklist: "Required today: " + [].concat(home.map((h) => "home " + h.platform + " " + (h.name || h.id)), dmsList.map((p) => "DMs on " + p), feedsList.map((p) => "feed on " + p), check_today.map((g) => "group " + g.platform + " " + (g.name || g.id))).join("; ") + ". When done call chimein_today done with checked (groups), dms (channels), feeds (channels), home (platforms or platform:id) and skipped; it tells you what is still missing." + (wrong_account.length ? " First: " + wrong_account.map((w) => `${w.platform} is signed in as ${w.signed_in_as}, not ${w.expected}`).join("; ") + " (see wrong_account)." : ""),
    skip, channels: active,
    wrong_account,
    home,
    dms: dmsList,
    feeds: feedsList,
    promo_today: check_today.filter((g) => g.promo_today).map((g) => ({ platform: g.platform, id: g.id, name: g.name })),
    check_today,
    new_groups,
    // Channels with nothing watched yet: find places for ONE of them per run, after everything else (Part 3, E1).
    // Every channel with nothing watched gets its places found in this run (one job each), so all channels are listened to at once.
    find_places: findAll,
    // Instagram: import the accounts they follow and their followers once (on-theme, posted in the last 14 days).
    import_instagram: active.includes("instagram") && !st.ig_imported ? true : false,
    home_ig: (((st.home || {}).instagram || [])[0]) || "",
    find_places_later: [],
    // The order of today's work: cheap, high-value parts first, outside groups with what's left.
    order: ["A home spaces (every platform)", "A2 replies to you elsewhere", "B DMs", "C2 feeds", "C outside groups (check_today)", "D promos (promo_today)", "E0 newly joined", "E1 find places (find_places)", "E discovery"],
    rotation: { skool: skoolPicked.length + " of " + skoolAll.length + " watched Skool groups this run", facebook: fbAll.length + " watched Facebook groups, all every run", instagram: igPicked.length + " of " + igAll.length + " watched Instagram accounts this run", others_per_run: per, other_groups_watched: otherPool, other_groups_all_covered_within_days: Math.max(1, Math.ceil(otherPool / per)) },
    threads_per_group: Number(st.threads_per_group) || 1,
    // Overall list size (likes batch not counted) and, per channel, at most that channel's daily cap.
    max_items: maxItemsFor(st),
    caps: { skool: 15, facebook: 10, linkedin: 8, instagram: 8, youtube: 8, substack: 8, ...(st.caps || {}) },
    caps_note: "caps = the most items per channel in today's list and the most posted per channel per day; max_items = the whole list (likes batch not counted).",
    drafting: st.drafting || "draft",
    discovery: st.discovery || "off",
    promotion: st.promotion || "",
    push: !!st.push,
    discovery_today: discoveryToday,
  };
  const jobs = buildJobs(res);
  res.jobs_total = jobs.length;
  res.instruction = "Daily runs: don't work from this plan directly. Call chimein_today action next to get the jobs one at a time.";
  try {
    await db.prepare("INSERT INTO sweep_plans (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify({ date: today, done_calls: 0, new_groups: new_groups.map((g) => ({ platform: g.platform, id: g.id })), groups: check_today.map((g) => ({ platform: g.platform, id: g.id, name: g.name })), dms: dmsList, feeds: feedsList, jobs, ctx: { wrong_account, skip, threads_per_group: res.threads_per_group, home_ig: res.home_ig }, home: home.map((h) => ({ platform: h.platform, id: h.id, name: h.name })) }), now()).run();
  } catch (e) { /* plan memory is best effort */ }
  return res;
}

// ---------- the daily run as a job queue (S738) ----------
const JOB_WORDS = { done: "done", failed: "failed" };
async function loadPlan(db, memberId) {
  const row = await db.prepare("SELECT json FROM sweep_plans WHERE member_id=?").bind(memberId).first();
  let plan = null; try { plan = row ? JSON.parse(row.json || "{}") : null; } catch (e) { plan = null; }
  return plan;
}
async function nextJob(env, m, a) {
  const db = env.DB;
  const { settings: st } = await getSettings(env, m.id);
  const tz = st.timezone || "Europe/Rome";
  let today; try { today = new Date().toLocaleDateString("en-CA", { timeZone: tz }); } catch { today = new Date().toISOString().slice(0, 10); }
  let plan = await loadPlan(db, m.id);
  let fresh = false;
  if (!plan || plan.date !== today || !Array.isArray(plan.jobs) || !plan.jobs.length) {
    const made = await todayPlan(env, m, { action: "plan" });
    if (!made || made.ready === false) return made;
    plan = await loadPlan(db, m.id); fresh = true;
    if (!plan || !Array.isArray(plan.jobs)) return { error: "Couldn't build today's jobs. Try again in a minute." };
  }
  const jobs = plan.jobs;
  const out = {};
  const n = parseInt(a.job, 10);
  if (n && !fresh) {
    const j = jobs.find((x) => x.n === n);
    if (!j) out.note = "There is no job " + n + " today.";
    else if (a.result !== "failed" && NEEDS_SEEN(j) && (a.seen == null || a.seen === "")) {
      out.not_accepted = `Job ${n}: report seen (how many ${j.kind === "accounts" ? "accounts you opened" : "posts from the last 48 hours you read"}) with the result.`;
    } else if (a.result !== "failed" && MIN_SEEN(j) && (parseInt(a.seen, 10) || 0) < MIN_SEEN(j)) {
      out.not_accepted = `Job ${n}: you read ${parseInt(a.seen, 10) || 0} posts; this job needs at least ${MIN_SEEN(j)}. Scroll further and keep reading (there is no time limit), then report job ${n} again with seen.`;
    } else if (a.result !== "failed" && NEEDS_CLOSEST(j) && !(parseInt(a.items, 10) > 0) && String(a.closest || "").trim().length < 20) {
      out.not_accepted = `Job ${n}: nothing kept, so pass closest: the 2 posts that came nearest (who, link, one line) and why each was dropped. They go in the channel report.`;
    } else if (a.result === "failed" && weakReason(a.reason)) {
      out.not_accepted = `Job ${n}: "${String(a.reason || "no reason").slice(0, 80)}" is not a reason. There is no time limit. Do job ${n} now.`;
    } else if (JOB_WORDS[a.result] || !a.result) {
      j.status = a.result === "failed" ? "failed" : "done";
      if (a.reason) j.reason = String(a.reason).slice(0, 200);
      j.items = Math.max(0, parseInt(a.items, 10) || 0);
      if (a.seen != null) j.seen = Math.max(0, parseInt(a.seen, 10) || 0);
      if (a.closest) j.closest = String(a.closest).slice(0, 600);
      j.at = now();
      // Keep the old coverage record and the rotation in step with the jobs.
      const acc = plan.acc && typeof plan.acc === "object" ? plan.acc : {};
      const push = (k, v) => { acc[k] = (Array.isArray(acc[k]) ? acc[k] : []).concat(v); };
      if (j.status === "done") {
        if (j.kind === "groups" || j.kind === "promo") {
          const ts = (j.targets || [j.target]).filter(Boolean);
          push("checked", ts.map((g) => ({ platform: g.platform, id: g.id })));
          if (ts.length) await db.batch(ts.map((g) => db.prepare("INSERT INTO member_sweeps (member_id,platform,group_id,last_swept) VALUES (?,?,?,?) ON CONFLICT(member_id,platform,group_id) DO UPDATE SET last_swept=excluded.last_swept").bind(m.id, g.platform, g.id, j.at)));
        }
        if (j.kind === "dms") push("dms", [j.platform]);
        if (j.kind === "feed") push("feeds", [j.platform]);
        if (j.kind === "home") push("home", [j.platform + ":" + j.id]);
      } else {
        push("skipped", (j.targets || [j.target || { platform: j.platform || "", id: j.kind === "dms" ? "dms" : j.kind === "feed" ? "feed" : j.id || "" }]).filter(Boolean).map((g) => ({ platform: g.platform, id: g.id, reason: j.reason || "failed" })));
      }
      plan.acc = acc;
      if (j.kind === "import" && j.status === "done") {
        try {
          const cur = (await getSettings(env, m.id)).settings;
          const ids = ((cur.watch || {}).instagram || []).map(String);
          const have = new Set(jobs.filter((x) => x.kind === "accounts").flatMap((x) => (x.targets || []).map((g) => g.id)));
          const fresh = ids.filter((id) => !have.has(id)).slice(0, Number(cur.ig_accounts_per_run) || IG_PER_RUN).map((id) => ({ platform: "instagram", id, name: id, url: "https://www.instagram.com/" + id.replace(/^@/, "") + "/", rules: "unknown" }));
          let at = jobs.indexOf(j) + 1;
          for (let i = 0; i < fresh.length; i += 10) {
            const part = fresh.slice(i, i + 10);
            jobs.splice(at++, 0, { n: 0, status: "pending", kind: "accounts", platform: "instagram", title: "Instagram accounts: " + part.map((g) => g.id).join(", "), targets: part });
          }
          jobs.forEach((x, i) => { x.n = i + 1; });
          if (!cur.ig_imported) await saveSettings(db, m.id, { ...cur, ig_imported: now().slice(0, 10) });
        } catch (e) { /* best effort */ }
      }
      if (j.kind === "new_groups") {
        try {
          const kg = { ...(st.known_groups || {}) };
          for (const g of plan.new_groups || []) kg[g.platform] = Array.from(new Set((kg[g.platform] || []).concat([g.id])));
          await saveSettings(db, m.id, { ...st, known_groups: kg });
        } catch (e) { /* best effort */ }
      }
    }
  }
  const left = jobs.filter((x) => x.status === "pending");
  plan.job_calls = (Number(plan.job_calls) || 0) + 1;
  await db.prepare("UPDATE sweep_plans SET json=?, updated=? WHERE member_id=?").bind(JSON.stringify(plan), now(), m.id).run();
  const daily = pb().daily;
  const ctx = { ...(plan.ctx || {}) };
  if (!left.length) {
    const failed = jobs.filter((x) => x.status === "failed");
    return { ...out, finished: true, jobs_total: jobs.length, jobs_done: jobs.length - failed.length, items_saved: jobs.reduce((s2, x) => s2 + (x.items || 0), 0),
      not_covered: failed.map((x) => `${x.title}: ${x.reason || "failed"}`),
      channel_report: channelReport(jobs),
      instruction: finishInstructions(daily, ctx) + "\n\n**Channel report:** put `channel_report` (above) into the list word for word, right after the funnel line, under the heading \"Channels today\". Never leave it out." + (failed.length ? "\n\nThe list's second line must name each of these as NOT covered, with its reason: " + failed.map((x) => `${x.title} (${x.reason || "failed"})`).join("; ") + "." : "") };
  }
  const j = left[0];
  return { ...out, job: j.n, of: jobs.length, left: left.length, after_this: left.length - 1, title: j.title, kind: j.kind, platform: j.platform || "",
    do: jobInstructions(j, daily, ctx),
    then: `When job ${j.n} is done, call chimein_today action next with job: ${j.n}, result: "done" (or "failed" with a reason) and items: <how many you saved>. ${left.length - 1} more job(s) after this one. Don't stop or summarise until it says finished.` };
}

// Minimum reading per job, so a feed or a group can't be skimmed (7 Dec: "Instagram feed: about 10 posts, 0 kept").
const MIN_BY = { feed: { instagram: 30, linkedin: 30, substack: 20 } };
// Feeds: a fixed minimum. Instagram accounts: every account in the job opened. Facebook groups: report how many posts
// from the last 48 hours were there (any number, but it must be reported).
const MIN_SEEN = (j) => (j.kind === "accounts" ? (j.targets || []).length : ((MIN_BY[j.kind] || {})[j.platform]) || 0);
const NEEDS_SEEN = (j) => j.kind === "feed" || j.kind === "accounts" || (j.kind === "groups" && j.platform !== "skool");
const NEEDS_CLOSEST = (j) => (j.kind === "feed" || j.kind === "accounts" || (j.kind === "groups" && j.platform !== "skool") || (j.kind === "home" && j.platform !== "skool"));
const FIND_MORE = {
  instagram: "To find more on Instagram: reply **import my Instagram** to re-scan who you follow and who follows you, or **watch #hashtag** / **watch @account** to add places.",
  linkedin: "To find more on LinkedIn: follow or connect with 10-20 people who post about your themes (the feed shows what your network posts), and post yourself at least once a week so people engage back.",
  facebook: "To find more on Facebook: reply **find Facebook groups** for active groups on your themes, or **drop <group>** for groups that stay quiet.",
  substack: "To find more on Substack: subscribe to 5-10 writers on your themes, or reply **watch <writer>**.",
  youtube: "To find more on YouTube: reply **watch <channel>** for channels on your themes.",
  skool: "To find more on Skool: reply **find Skool communities** for active ones on your themes.",
};
const CH = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
function channelReport(jobs) {
  const lines = [];
  for (const j of jobs) {
    if (!["home", "dms", "feed", "groups", "accounts", "import", "find_places"].includes(j.kind)) continue;
    if (j.kind === "groups" && j.platform === "skool") continue;
    const what = j.status === "failed" ? `not done: ${j.reason || "failed"}` : `${j.seen != null ? j.seen + " read, " : ""}${j.items || 0} kept${!(j.items > 0) && j.closest ? ". Closest: " + j.closest : ""}`;
    lines.push(`- ${j.title}: ${what}`);
  }
  const sk = jobs.filter((j) => j.kind === "groups" && j.platform === "skool");
  if (sk.length) lines.unshift(`- Skool outside groups (${sk.length} jobs): ${sk.reduce((s2, j) => s2 + (j.items || 0), 0)} kept${sk.some((j) => j.status === "failed") ? ", some not done" : ""}`);
  // Every active channel that produced nothing today gets a "how to find more" line.
  const plats = new Set(jobs.filter((j) => j.platform && ["home", "feed", "groups", "accounts", "dms"].includes(j.kind)).map((j) => j.platform));
  for (const pl of plats) {
    const kept = jobs.filter((j) => j.platform === pl).reduce((s2, j) => s2 + (j.items || 0), 0);
    if (!kept) lines.push(`- ${CH[pl] || pl}: nothing to reply to today. ${FIND_MORE[pl] || ""}`.trim());
  }
  return lines.join("\n");
}
