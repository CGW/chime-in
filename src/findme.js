// Setup step 4 (Targeting), automatic: find the member's own accounts and suggest their themes.
//
// The setup page asks for a "find" (POST /setup/find). Chime In queues a few reading jobs for their Chrome
// extension (batch "find:<id>"), the extension reads the pages with their own sign-ins, and findResult reads them:
//   - Skool: any Skool page has their user id and group list (groups whose owner is them), then their profile
//     (@handle) has "communities created", their bio, and the links they put there (LinkedIn, YouTube, Instagram…).
//   - Facebook: "Your groups" lists the groups they manage.
//   - LinkedIn: linkedin.com/in/me opens their own profile (handle + headline). Instagram: their profile (bio).
// When everything is in, Haiku suggests a one-line business description and 8 themes from what was found.
// GET /setup/find returns what's known so far, so the page can show it as it arrives.

import { queueJobs } from "./work.js";

const s = (x) => (x == null ? "" : String(x));
const now = () => new Date().toISOString();
const rid = () => "f_" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(36).padStart(2, "0")).join("");

export const FIND_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS member_find (member_id TEXT PRIMARY KEY, run TEXT, json TEXT DEFAULT '{}', updated TEXT)`,
];

async function load(env, memberId) {
  const r = await env.DB.prepare("SELECT run, json, updated FROM member_find WHERE member_id=?").bind(memberId).first().catch(() => null);
  let j = {}; try { j = JSON.parse((r && r.json) || "{}"); } catch {}
  return { run: r && r.run, data: j, updated: r && r.updated };
}
async function save(env, memberId, run, data) {
  await env.DB.prepare("INSERT INTO member_find (member_id, run, json, updated) VALUES (?,?,?,?) ON CONFLICT(member_id) DO UPDATE SET run=excluded.run, json=excluded.json, updated=excluded.updated").bind(memberId, run, JSON.stringify(data), now()).run();
}
const addAcct = (data, a) => {
  data.accounts = data.accounts || [];
  const k = a.platform + "|" + s(a.id).toLowerCase();
  if (!a.id || data.accounts.some((x) => x.platform + "|" + s(x.id).toLowerCase() === k)) return;
  data.accounts.push(a);
};

// Start finding, unless a search started in the last 30 minutes (then keep that one: setup starts it as soon as
// Channels is done, so Targeting usually opens with everything already found). force: always start a new one.
export async function startFindOnce(env, m, force) {
  const cur = await load(env, m.id);
  // Reuse it only if the same channels are switched on (switching one on later means a new search).
  if (!force && cur.run && cur.data && cur.data.started && Date.now() - Date.parse(cur.data.started) < 30 * 60 * 1000) {
    const { extStatus } = await import("./beta.js");
    const ext = await extStatus(env, m).catch(() => ({ channels: {} }));
    const nowOn = Object.keys(ext.channels || {}).filter((c) => ext.channels[c].enabled).sort().join();
    if (nowOn === (cur.data.channels_on || []).slice().sort().join()) return { run: cur.run, reused: true };
  }
  return startFind(env, m);
}
// Start (or restart) finding. Only channels switched on in their extension are read.
export async function startFind(env, m) {
  const { extStatus } = await import("./beta.js");
  const ext = await extStatus(env, m).catch(() => ({ channels: {} }));
  const on = (c) => ext.channels && ext.channels[c] && ext.channels[c].enabled;
  const run = rid();
  const ALL = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
  const data = { started: now(), accounts: [], sources: {}, done: false, channels_on: ALL.filter(on), channels_off: ALL.filter((c) => !on(c)) };
  // What the extension already knows from its channel checks (their own account on each site).
  for (const [p, c] of Object.entries(ext.channels || {})) if (c && c.home_id) addAcct(data, accountFor(p, c.home_id, c.account_name));
  // Their own spaces only, all quick reads: Skool (communities they own, profile, bio, links), their Instagram
  // profile (bio) and their Substack (about). No pop-up windows. Their LinkedIn and YouTube come from the links
  // on their Skool profile.
  // The communities they run are already known from the extension's Skool check (Skool marks their role):
  // no reading needed. Only if that isn't there yet (an older extension) is Skool read now.
  data.descs = data.descs || {};
  const runs = (await env.DB.prepare("SELECT channel, group_id, name, members, about FROM member_groups WHERE member_id=? AND admin=1").bind(m.id).all().catch(() => ({ results: [] }))).results || [];
  for (const g of runs) { addAcct(data, { ...accountFor(g.channel, g.group_id, g.name), members: g.members || 0 }); if (g.about) data.descs[g.group_id] = g.about; }
  const jobs = [];
  if (on("skool") && !runs.some((g) => g.channel === "skool")) jobs.push({ kind: "fetch", fast: true, url: "https://www.skool.com/", meta: { step: "skool_self" } });
  const ig = (data.accounts.find((a) => a.platform === "instagram") || {}).id;
  // Their Instagram bio and Substack about are a bonus: read too, but the page doesn't wait for them
  // (opening Instagram takes several seconds). The Skool descriptions are enough for the themes.
  const extras = [];
  if (on("instagram") && ig) extras.push({ kind: "page", fast: true, url: "https://www.instagram.com/" + ig.replace(/^@/, "") + "/", wait: 1500, meta: { step: "ig_me", extra: true } });
  const ss = (data.accounts.find((a) => a.platform === "substack") || {}).url;
  if (on("substack") && ss) extras.push({ kind: "fetch", fast: true, url: ss.replace(/\/$/, "") + "/about", meta: { step: "ss_me", extra: true } });
  data.pending = jobs.length;
  await save(env, m.id, run, data);
  if (jobs.length || extras.length) await queueJobs(env, m.id, jobs.concat(extras), "find:" + run);
  // Nothing to wait for (their communities are already known): themes now, in this same request.
  if (!jobs.length) await finish(env, m, run, data);
  return { run, jobs: jobs.length };
}

export function accountFor(p, id, name) {
  id = s(id).trim();
  const url = p === "skool" ? "https://www.skool.com/" + id : p === "facebook" ? "https://www.facebook.com/groups/" + id + "/" : p === "instagram" ? "https://www.instagram.com/" + id.replace(/^@/, "") + "/" : p === "linkedin" ? "https://www.linkedin.com/" + id.replace(/^\/|\/$/g, "") + "/" : p === "youtube" ? "https://www.youtube.com/" + (id.startsWith("@") ? id : "@" + id) : p === "substack" ? (/^https?:/.test(id) ? id : "https://" + id.replace(/^https?:\/\//, "")) : id;
  return { platform: p, id: p === "instagram" && !id.startsWith("@") ? "@" + id : id, name: s(name) || id, url };
}

// A link someone pasted, or one from their Skool profile → an account.
export function accountFromUrl(u) {
  let x; try { x = new URL(/^https?:/.test(u) ? u : "https://" + u); } catch { return null; }
  const h = x.hostname.replace(/^www\./, ""), seg = x.pathname.split("/").filter(Boolean);
  if (h === "skool.com" && seg[0] && !seg[0].startsWith("@")) return accountFor("skool", seg[0]);
  if (h === "facebook.com" && seg[0] === "groups" && seg[1]) return accountFor("facebook", seg[1]);
  if (h === "instagram.com" && seg[0]) return accountFor("instagram", seg[0]);
  if (h === "linkedin.com" && seg[0] && seg[1]) return accountFor("linkedin", seg[0] + "/" + seg[1]);
  if (h === "youtube.com" && seg[0]) return accountFor("youtube", seg[0]);
  if (h.endsWith("substack.com")) return accountFor("substack", h);
  return { platform: "web", id: x.origin + x.pathname.replace(/\/$/, ""), name: h + x.pathname.replace(/\/$/, ""), url: x.href };
}

// One result from the extension.
export async function findResult(env, m, jobRow, r) {
  const run = s(jobRow.batch).slice(5);
  const job = JSON.parse(jobRow.job || "{}");
  const step = (job.meta || {}).step;
  const st = await load(env, m.id);
  if (st.run !== run) return; // an older search
  const data = st.data;
  data.sources = data.sources || {};
  try {
    if (r && r.ok !== false && !r.error) {
      if (step === "skool_self" || step === "skool_profile") readSkool(data, s(r.body), step);
      // Their profile (bio, links) is a bonus: the page doesn't wait for it (the extension picks it up on its
      // next check); what it finds is added if it arrives before they save.
      if (step === "skool_self" && data.skool_handle) await queueJobs(env, m.id, [{ kind: "fetch", fast: true, url: "https://www.skool.com/@" + data.skool_handle, meta: { step: "skool_profile", extra: true } }], "find:" + run);
      if (step === "fb_groups") readFacebook(data, r.body);
      if (step === "li_me") readLinkedIn(data, r.body);
      if (step === "ig_me") { let pg = {}; try { pg = JSON.parse(s(r.body)); } catch {} data.sources.instagram = s(pg.text).slice(0, 1500); }
      if (step === "ss_me") { const h = s(r.body); const d = (h.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i) || h.match(/<meta[^>]+property="og:description"[^>]+content="([^"]*)"/i) || [])[1]; data.sources.substack = s(d).slice(0, 800); }
    } else data.sources["error_" + step] = s(r && r.error).slice(0, 120);
  } catch (e) { data.sources["error_" + step] = s(e && e.message).slice(0, 120); }
  if ((job.meta || {}).extra) {
    // A bonus read can land while the themes are being made: merge just what it found into the latest
    // saved search, never write back the copy read before (that undid a finished search).
    const fresh = await load(env, m.id);
    if (fresh.run !== run) return;
    fresh.data.sources = { ...(fresh.data.sources || {}), ...data.sources };
    for (const a of data.accounts || []) addAcct(fresh.data, a);
    await save(env, m.id, run, fresh.data);
    return;
  }
  data.pending = Math.max(0, (data.pending || 1) - 1);
  await save(env, m.id, run, data);
  if (!data.pending) await finish(env, m, run, data);
}

function nextData(html) {
  const mm = s(html).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!mm) return null;
  try { return JSON.parse(mm[1]).props.pageProps || null; } catch { return null; }
}
function readSkool(data, html, step) {
  const pp = nextData(html);
  if (!pp) return;
  const self = pp.self || {};
  if (self.id) data.skool_id = self.id;
  if (self.name) data.skool_handle = self.name;
  const me = data.skool_id;
  const owned = (g) => { const md = g.metadata || {}; let o = md.owner; try { o = JSON.parse(o); } catch {} const oid = o && typeof o === "object" ? o.id : s(o); return me && (oid === me || s(md.createdBy) === me); };
  const groups = [].concat(self.allGroups || [], ((pp.currentUser || {}).profileData || {}).groupsCreatedByUser || []);
  data.descs = data.descs || {};
  for (const g of groups) {
    const created = (((pp.currentUser || {}).profileData || {}).groupsCreatedByUser || []).some((x) => x.id === g.id);
    if (!owned(g) && !created) continue;
    const md = g.metadata || {};
    addAcct(data, { ...accountFor("skool", g.name, md.displayName || g.name), members: md.totalMembers || 0 });
    if (md.description) data.descs[g.name] = s(md.description).slice(0, 400);
  }
  if (step === "skool_profile") {
    const cu = pp.currentUser || {};
    const md = cu.metadata || {};
    if (cu.id && me && cu.id !== me) return; // not their own profile
    data.sources.skool_bio = s(md.bio).slice(0, 600);
    for (const k of ["linkInstagram", "linkLinkedin", "linkYoutube", "linkFacebook", "linkWebsite"]) {
      const v = s(md[k]).trim();
      if (!v) continue;
      const a = accountFromUrl(v);
      if (a) addAcct(data, a);
    }
  }
}
// "Your groups": the "Groups you manage" section, matched to the group links on the page.
function readFacebook(data, body) {
  let pg = {}; try { pg = JSON.parse(s(body)); } catch { return; }
  const text = s(pg.text);
  const a = text.search(/groups you manage/i);
  if (a < 0) { data.sources.facebook = "no managed groups section"; return; }
  const rest = text.slice(a + 18);
  const b = rest.search(/groups you've joined|groups you have joined|all groups you've joined|your groups/i);
  const section = (b > 0 ? rest.slice(0, b) : rest.slice(0, 3000)).toLowerCase();
  for (const [href, label] of pg.links || []) {
    const mm = s(href).match(/facebook\.com\/groups\/([^/?#]+)/);
    const name = s(label).split("\n")[0].trim();
    if (!mm || !name || name.length < 3 || /^(see all|discover|your feed|create)/i.test(name)) continue;
    if (section.includes(name.toLowerCase())) addAcct(data, accountFor("facebook", mm[1], name));
  }
}
function readLinkedIn(data, body) {
  let pg = {}; try { pg = JSON.parse(s(body)); } catch { return; }
  const mm = s(pg.url).match(/linkedin\.com\/(in\/[^/?#]+)/);
  if (mm) addAcct(data, accountFor("linkedin", mm[1], "LinkedIn profile"));
  data.sources.linkedin = s(pg.text).slice(0, 2000);
}

// Everything is in: Haiku suggests the business line and 8 themes.
async function finish(env, m, run, data) {
  data.done = true;
  data.finished = now();
  const bits = [data.sources.skool_bio && "Skool bio: " + data.sources.skool_bio, ...Object.entries(data.descs || {}).map(([k, v]) => `Community ${k}: ${v}`), data.sources.linkedin && "LinkedIn profile: " + data.sources.linkedin, data.sources.instagram && "Instagram profile: " + data.sources.instagram, data.sources.substack && "Substack: " + data.sources.substack].filter(Boolean).join("\n\n").slice(0, 9000);
  if (bits && env.ANTHROPIC_API_KEY) {
    try {
      const { call } = await import("./compare.js");
      const r = await call(env, "haiku", "From a business owner's own profiles and community descriptions, work out what they do and the topics they can genuinely help people with in online communities. Answer with JSON only: {\"business\": \"<one or two plain sentences: what they do and who they help>\", \"themes\": [\"<8 topics, each 3 to 8 plain words>\"]}", bits);
      const a = r.text.indexOf("{"), b = r.text.lastIndexOf("}");
      const j = JSON.parse(r.text.slice(a, b + 1));
      data.business = s(j.business).slice(0, 600);
      data.themes = (Array.isArray(j.themes) ? j.themes : []).map((x) => s(x).trim()).filter(Boolean).slice(0, 10);
    } catch (e) { data.themes_error = s(e && e.message).slice(0, 120); }
  }
  // Keep anything a bonus read added while Haiku was working.
  const fresh = await load(env, m.id);
  if (fresh.run === run && fresh.data) { data.sources = { ...(fresh.data.sources || {}), ...data.sources }; for (const a of fresh.data.accounts || []) addAcct(data, a); }
  await save(env, m.id, run, data);
}

export async function findStatus(env, m) {
  let st = await load(env, m.id);
  // A channel was switched on (or off) after this search started: search again, so nothing shows as off when
  // it's on now.
  if (st.run && st.data && st.data.channels_on) {
    const { extStatus } = await import("./beta.js");
    const ext = await extStatus(env, m).catch(() => null);
    if (ext && ext.channels) {
      const nowOn = Object.keys(ext.channels).filter((c) => ext.channels[c].enabled).sort().join();
      if (nowOn && nowOn !== st.data.channels_on.slice().sort().join()) { await startFind(env, m); st = await load(env, m.id); }
    }
  }
  // Safety net: nothing left to wait for but not marked done (a lost write, a crash): finish now.
  if (st.run && st.data && !st.data.done && !st.data.pending && Date.now() - Date.parse(st.data.started || 0) > 8000) {
    await finish(env, m, st.run, st.data);
    st = await load(env, m.id);
  }
  return { run: st.run || null, updated: st.updated, ...st.data };
}
