// "Ask Chime In" does things, not just answers (8 Dec 2026, Christopher: "Big fail. The AI should be able to
// completely customize the runs using stored memory and the files").
//
// Haiku reads their notes (SOT: business, themes, offers, voice, rules), settings, groups and today's list, and
// answers with JSON: a short answer plus actions. The server applies only the actions below, checks each one, and
// tells them what actually changed (the "Done" lines are written by the server, never by the model).
//
//   add_rule / remove_rule      SOT §6 "Your rules": read by every run when picking and drafting
//   add_theme / remove_theme    SOT §2 Themes: what's worth answering
//   add_offer / remove_offer    SOT §3 Offers, facts and focus: promos and replies use these
//   add_avoid                   SOT §5 Avoid
//   set                         run_time, run_days, app_run, max_items, caps.<site>, dms.<site>, post_for_me.<site>
//   tick_group / untick_group   Targets ticks (their word wins over the AI picks: keep_watch / unwatch)
//   edit_draft / skip_item      an item on today's list

const s = (x) => (x == null ? "" : String(x));
const SITES = ["skool", "facebook", "instagram", "linkedin", "youtube", "substack"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SECTIONS = { rule: [6, "Your rules"], theme: [2, "Themes"], offer: [3, "Offers, facts and focus"], avoid: [5, "Avoid"] };

export function sectionOf(sot, n) {
  const r = new RegExp("## §" + n + "[^\\n]*\\n([\\s\\S]*?)(?=\\n## |$)");
  const m = s(sot).match(r);
  return m ? m[1].trim() : "";
}
export function putSection(sot, n, title, body) {
  const r = new RegExp("## §" + n + "[^\\n]*\\n[\\s\\S]*?(?=\\n## |$)");
  const block = `## §${n} ${title}\n${body.trim()}\n`;
  return r.test(sot) ? sot.replace(r, block) : s(sot).trimEnd() + "\n\n" + block;
}
const norm = (x) => s(x).toLowerCase().replace(/[^a-z0-9à-ÿ ]+/g, " ").replace(/\s+/g, " ").trim();

export async function chatAction(env, m, b, deps) {
  const { getSettings, askClaude, itemAction, parseDrafts } = deps;
  if (!env.ANTHROPIC_API_KEY) return { answer: "The chat isn't switched on yet." };
  const q = s(b.q).trim().slice(0, 1500);
  if (!q) return { answer: "" };
  const db = env.DB;
  const notes = (await db.prepare("SELECT file, content FROM member_notes WHERE member_id=?").bind(m.id).all()).results || [];
  const note = (f) => s((notes.find((x) => x.file === f) || {}).content);
  const sot = note("SOT");
  const { settings: st } = await getSettings(env, m.id);
  const keep = ["channels", "run_days", "run_time", "timezone", "app_run", "caps", "max_items", "dms", "post_for_me", "home", "watch", "unwatch"];
  const groups = (await db.prepare("SELECT channel, group_id, name FROM member_groups WHERE member_id=? ORDER BY channel, fit DESC, members DESC LIMIT 400").bind(m.id).all().catch(() => ({ results: [] }))).results || [];
  const watched = new Set(Object.entries(st.watch || {}).flatMap(([p, ids]) => (Array.isArray(ids) ? ids : []).map((id) => p + "|" + id)));
  const glist = groups.map((g) => `${g.channel}: ${s(g.name).slice(0, 70)}${watched.has(g.channel + "|" + g.group_id) ? " [ticked]" : ""}`).join("\n").slice(0, 9000);
  const items = parseDrafts(note("Drafts")).slice(0, 40).map((x) => `${x.n}. [${x.status}] ${x.plat} ${x.where} | ${s(x.title).slice(0, 80)} | draft: ${s(x.draft).slice(0, 220)}`).join("\n");

  const sys = `You are Chime In's assistant inside the member's Chime In app. Chime In reads their communities and social media every day, picks conversations worth joining and drafts replies they approve. You can CHANGE how it works for them: their notes (rules, themes, offers, avoid list), their settings, which groups are read, and today's drafts. When they ask for a change, make it with actions. Don't tell them to go and do it themselves.

Answer with JSON only, no other text:
{"answer": "<1-3 short friendly sentences: what you did or the answer to their question>", "actions": [ ... ]}

Actions (use as many as needed, or none for a plain question):
{"do":"add_rule","text":"<one clear rule, written as an instruction to Chime In, e.g. Never reply to posts about crypto.>"}
{"do":"remove_rule","text":"<words from the rule to remove>"}
{"do":"add_theme","text":"<a topic worth answering>"} / {"do":"remove_theme","text":"<words from it>"}
{"do":"add_offer","text":"<a fact, offer or link to mention>"} / {"do":"remove_offer","text":"<words from it>"}
{"do":"add_avoid","text":"<something to stay away from>"}
{"do":"set","key":"run_time","value":"HH:MM"}  {"do":"set","key":"run_days","value":["Mon","Wed"]}  {"do":"set","key":"app_run","value":true}
{"do":"set","key":"max_items","value":<cards a day, 5-200>}  {"do":"set","key":"caps.<site>","value":<cards a day from that site, 0-50>}
{"do":"set","key":"dms.<site>","value":true|false}  {"do":"set","key":"post_for_me.<site>","value":true|false}
  (<site> is one of ${SITES.join(", ")})
{"do":"tick_group","platform":"<site>","name":"<group name as listed>"} / {"do":"untick_group","platform":"<site>","name":"..."}
{"do":"edit_draft","n":<item number>,"draft":"<the new draft, in their voice: short, plain, no lists, no dashes, nothing invented>"}
{"do":"skip_item","n":<item number>}

Rules for you: a standing preference ("always...", "never...", "stop...", "from now on...", "for future runs...") becomes add_rule, worded as a clear instruction. If they're vague, make the most sensible rule and say what you added. Only use what's below; never invent facts about them. Don't say something is done unless you include the action for it.

Settings now: ${JSON.stringify(Object.fromEntries(keep.filter((k) => k in st).map((k) => [k, st[k]]))).slice(0, 3000)}

Their notes:
${sot.slice(0, 12000)}

Their groups (first ${groups.length}):
${glist || "(none imported yet)"}

Today's list:
${items || "(empty)"}`;
  const hist = (Array.isArray(b.history) ? b.history : []).slice(-6).map((h) => `${h.who === "me" ? "Them" : "You"}: ${s(h.text).slice(0, 800)}`).join("\n");
  const r = await askClaude(env, "haiku", sys, (hist ? hist + "\n" : "") + "Them: " + q);
  let out;
  try { const t = s(r.text); out = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch { return { answer: s(r.text) }; }
  const done = await applyActions(env, m, st, sot, Array.isArray(out.actions) ? out.actions.slice(0, 12) : [], { getSettings, itemAction, groups });
  const cards = done.cards || [];
  return { answer: s(out.answer) || (done.length ? "Done." : ""), done: [...done], changed: done.length > 0, cards, other: done.length > cards.length };
}

export async function applyActions(env, m, st0, sot0, actions, { getSettings, itemAction, groups }) {
  const db = env.DB;
  const done = [];
  let sot = s(sot0) || "# SOT\n";
  let sotChanged = false;
  const st = JSON.parse(JSON.stringify(st0 || {}));
  let stChanged = false;
  const day = new Date().toISOString().slice(0, 10);
  for (const a of actions) {
    const what = s(a && a.do);
    const kind = (what.match(/^(add|remove)_(rule|theme|offer|avoid)$/) || []);
    if (kind.length) {
      const [, op, sec] = kind;
      const [n, title] = SECTIONS[sec];
      const label = { rule: "your rules", theme: "your themes", offer: "your offers", avoid: "your avoid list" }[sec];
      const text = s(a.text).replace(/\s+/g, " ").trim().slice(0, 400);
      if (!text) continue;
      const lines = sectionOf(sot, n).split("\n").filter((l) => l.trim());
      if (op === "add") {
        if (lines.some((l) => norm(l).includes(norm(text)))) { done.push(`Already in ${label}: "${text}"`); continue; }
        lines.push(`- ${text}${sec === "rule" ? ` (added ${day})` : ""}`);
        sot = putSection(sot, n, title, lines.join("\n")); sotChanged = true;
        done.push(`Added to ${label}: "${text}"`);
      } else {
        const k = norm(text);
        const left = lines.filter((l) => !norm(l).includes(k));
        if (left.length === lines.length) { done.push(`Couldn't find "${text}" in ${label}`); continue; }
        sot = putSection(sot, n, title, left.join("\n") || "- (none)"); sotChanged = true;
        done.push(`Removed from ${label}: ${lines.length - left.length} line${lines.length - left.length > 1 ? "s" : ""}`);
      }
      continue;
    }
    if (what === "set") {
      const key = s(a.key), v = a.value;
      const [k1, site] = key.split(".");
      if (key === "run_time" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s(v))) { st.run_time = s(v); st.schedule_dirty = true; }
      else if (key === "run_days" && Array.isArray(v) && v.length && v.every((d) => DAYS.includes(d))) { st.run_days = v; st.schedule_dirty = true; }
      else if (key === "app_run" && typeof v === "boolean") st.app_run = v;
      else if (key === "max_items" && Number.isFinite(+v) && +v >= 5 && +v <= 200) st.max_items = Math.round(+v);
      else if (k1 === "caps" && SITES.includes(site) && Number.isFinite(+v) && +v >= 0 && +v <= 50) st.caps = { ...(st.caps || {}), [site]: Math.round(+v) };
      else if ((k1 === "dms" || k1 === "post_for_me") && SITES.includes(site) && typeof v === "boolean") st[k1] = { ...(typeof st[k1] === "object" && st[k1] ? st[k1] : {}), [site]: v };
      else { done.push(`Couldn't change ${key}`); continue; }
      stChanged = true;
      done.push(`Changed ${key.replace("caps.", "cards a day from ").replace("dms.", "read messages on ").replace("post_for_me.", "post for me on ").replace("max_items", "cards a day").replace("run_time", "daily run time").replace("run_days", "run days").replace("app_run", "daily run")} to ${Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "on" : "off") : v}`);
      continue;
    }
    if (what === "tick_group" || what === "untick_group") {
      const p = s(a.platform).toLowerCase(), k = norm(a.name);
      if (!k) continue;
      const hits = groups.filter((g) => (!p || g.channel === p) && norm(g.name).includes(k)).slice(0, 5);
      if (!hits.length) { done.push(`Couldn't find a group called "${s(a.name)}"`); continue; }
      for (const g of hits) {
        const ch = g.channel, id = String(g.group_id);
        const set = (o, key) => { st[o] = st[o] || {}; st[o][ch] = (st[o][ch] || []).map(String); return st[o][ch]; };
        const w = set("watch"), un = set("unwatch"), kw = set("keep_watch");
        if (what === "tick_group") { if (!w.includes(id)) w.push(id); st.unwatch[ch] = un.filter((x) => x !== id); if (!kw.includes(id)) kw.push(id); }
        else { st.watch[ch] = w.filter((x) => x !== id); st.keep_watch[ch] = kw.filter((x) => x !== id); if (!un.includes(id)) un.push(id); }
      }
      stChanged = true;
      done.push(`${what === "tick_group" ? "Now reading" : "Stopped reading"}: ${hits.map((g) => g.name).join(", ")}`);
      continue;
    }
    if (what === "edit_draft" || what === "skip_item") {
      const n = parseInt(a.n, 10);
      if (!n) continue;
      const res = await itemAction(env, m, what === "skip_item" ? { n, do: "skip" } : { n, do: "save", draft: s(a.draft) });
      done.push(res && res.error ? `Item ${n}: ${res.message || "couldn't change it"}` : what === "skip_item" ? `Skipped item ${n}` : `Rewrote the draft for item ${n}`);
      if (!(res && res.error)) (done.cards = done.cards || []).push(what === "skip_item" ? { n, skipped: true } : { n, draft: s(a.draft) }); // the page updates these cards in place
    }
  }
  if (sotChanged) {
    const has = await db.prepare("SELECT 1 AS x FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
    if (has) await db.prepare("UPDATE member_notes SET content=?, updated=? WHERE member_id=? AND file='SOT'").bind(sot, new Date().toISOString(), m.id).run();
    else await db.prepare("INSERT INTO member_notes (member_id,file,content,updated) VALUES (?,?,?,?)").bind(m.id, "SOT", sot, new Date().toISOString()).run();
  }
  if (stChanged) {
    // Merge into the newest settings, so nothing saved meanwhile is lost.
    const { settings: cur } = await getSettings(env, m.id);
    const next = { ...cur };
    for (const k of ["run_time", "run_days", "app_run", "max_items", "schedule_dirty"]) if (k in st && st[k] !== (st0 || {})[k]) next[k] = st[k];
    for (const k of ["caps", "dms", "post_for_me", "watch", "unwatch", "keep_watch"]) if (JSON.stringify(st[k]) !== JSON.stringify((st0 || {})[k])) next[k] = { ...(cur[k] || {}), ...(st[k] || {}) };
    await db.prepare("INSERT INTO member_settings (member_id,json,updated) VALUES (?,?,?) ON CONFLICT(member_id) DO UPDATE SET json=excluded.json, updated=excluded.updated").bind(m.id, JSON.stringify(next), new Date().toISOString()).run();
  }
  return done;
}
