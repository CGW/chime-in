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
import { versionInfo, aboutText } from "./v4.js";
import { makeInstallLink } from "./ext.js";

export const BETA_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS member_settings (member_id TEXT PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated TEXT)`,
  `CREATE TABLE IF NOT EXISTS member_notes (member_id TEXT NOT NULL, file TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', updated TEXT, PRIMARY KEY (member_id, file))`,
];

export const isBeta = (env) => env && env.BETA === "1";

// Who may use the beta: owners plus BETA_EMAILS (comma list).
export function betaAllowed(env, m) {
  if (!m) return false;
  if (m.access === "owner") return true;
  const list = String(env.BETA_EMAILS || "").toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
  return list.includes(String(m.email || "").toLowerCase());
}

export const BETA_INSTRUCTIONS = `Chime In BETA (by Dreamtech): daily social listening across Skool, Facebook, Instagram and LinkedIn, with the Chime In browser extension. Before doing anything else for Chime In, call chimein_start and follow the playbook it returns. This person's settings and notes (SOT, Drafts, History) are stored on this connector (chimein_my_setup, chimein_notes), not in project files; no Claude project or folder is needed. Triggers: "Set up Chime In", "Chime In, go", "Run my Chime In daily sweep", "Chime In: my browser extension is connected", or any request about their Chime In setup, communities or drafts.`;

const NOTE_FILES = ["SOT", "Drafts", "History"];
const NOTE_MAX = 400000;

// The fields the extension and the daily run follow. Anything else in `settings` is ignored.
const SETTING_KEYS = {
  plan: "string",            // Free | Pro | Max 5x | Max 20x | Team | Enterprise
  channels: "array",         // ["skool","facebook","instagram","linkedin"]
  watch: "object",           // { skool: [group ids], facebook: [group ids], ... } ids as in chimein_extension groups
  home: "object",            // { skool: [ids they run], facebook: [...] }
  groups_per_run: "number",
  threads_per_group: "number",
  run_days: "array",         // ["Mon","Tue",...]
  run_time: "string",        // "07:30"
  timezone: "string",        // "Europe/Rome"
  caps: "object",            // { skool: 15, facebook: 10, linkedin: 8, instagram: 8 }
  dms: "object",             // { skool: true, facebook: false, ... }
  max_items: "number",
  drafting: "string",        // draft | note-first | draft-own-note-first-elsewhere
  discovery: "string",       // daily | weekly | off
  promotion: "string",       // free text: what and how often
  push: "boolean",
  setup: "string",           // "step N done" | "complete"
};

function cleanSettings(input) {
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
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["get", "save"] }, settings: { type: "object" } } },
  },
  {
    name: "chimein_notes",
    description: "This person's Chime In notes, stored on the connector instead of project files: file SOT (business, themes, voice, community rules, lessons, changelog), Drafts (today's items and their status) or History (what was posted). action read | write (replace) | append | list | delete. Up to 400,000 characters per file.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["read", "write", "append", "list", "delete"] }, file: { type: "string", enum: NOTE_FILES }, content: { type: "string" } } },
  },
  {
    name: "chimein_extension",
    description: "The Chime In browser extension for this person. action 'link': a one-time install link (30 minutes) to give them as a clickable link. 'status': connected browsers, each channel's state (ready / signed_out / off) and which account it uses, and how many groups were imported per channel. 'groups': the communities and groups the extension imported (filter by platform and/or query; paged with offset; ids are what chimein_my_setup watch/home use).",
    inputSchema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["link", "status", "groups"] }, platform: { type: "string", enum: ["skool", "facebook", "instagram", "linkedin"] }, query: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } } },
  },
];

const now = () => new Date().toISOString();

async function extStatus(env, m) {
  const devices = (await env.DB.prepare("SELECT id,browser,version,created,last_seen FROM devices WHERE member_id=? ORDER BY last_seen DESC").bind(m.id).all()).results;
  const channels = {};
  if (devices.length) {
    const rows = (await env.DB.prepare("SELECT channel,enabled,state,account,checked_at FROM device_channels WHERE device_id=?").bind(devices[0].id).all()).results;
    for (const r of rows) channels[r.channel] = { enabled: !!r.enabled, state: r.state, account: r.account || "", checked_at: r.checked_at };
  }
  const counts = (await env.DB.prepare("SELECT channel, COUNT(*) AS n FROM member_groups WHERE member_id=? GROUP BY channel").bind(m.id).all()).results;
  for (const c of counts) (channels[c.channel] = channels[c.channel] || { enabled: false, state: "off" }).groups = c.n;
  // The same wording the extension shows, so Claude's table matches it exactly.
  const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn" };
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

export async function callBeta(env, origin, m, name, a) {
  const db = env.DB;
  switch (name) {
    case "chimein_start": {
      const vi = versionInfo(env);
      const { settings, updated } = await getSettings(env, m.id);
      const notes = (await db.prepare("SELECT file, LENGTH(content) AS chars, updated FROM member_notes WHERE member_id=?").bind(m.id).all()).results;
      return {
        beta: true,
        version: vi.version + " beta",
        version_date: vi.date,
        about: aboutText(env),
        access: m.access,
        share_rules: m.share_rules === 0 || m.share_rules === "0" ? "off" : "on",
        settings, settings_updated: updated,
        notes,
        extension: await extStatus(env, m),
        how_to_pick_mode: "settings.setup 'complete' → PART 3 (daily) unless they asked for a change (PART 6) or help. settings.setup 'step N done' → resume PART 2 after step N. No settings → PART 2 from Step 0.",
        playbook: BETA_PLAYBOOK,
      };
    }

    case "chimein_my_setup": {
      if (a.action === "get") return await getSettings(env, m.id);
      if (a.action === "save") {
        const cur = (await getSettings(env, m.id)).settings;
        const merged = { ...cur, ...cleanSettings(a.settings || {}) };
        const json = JSON.stringify(merged);
        if (json.length > 200000) throw new Error("Settings too large.");
        await db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, json, now()).run();
        return { ok: true, settings: merged };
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
      if (a.action === "link") {
        const link = await makeInstallLink(env, origin, m.id, false);
        return { install_url: link, expires_in_minutes: 30, one_use: true, show_as: "[Connect Chime In](" + link + ")", tell_them: "Click Connect Chime In on your computer, in Chrome (or Edge, Brave or Arc). It installs the Chime In extension and connects it by itself." };
      }
      if (a.action === "status") return await extStatus(env, m);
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
