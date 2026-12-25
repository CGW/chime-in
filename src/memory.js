// Reply memory (25 Dec, spec chime-in/SPEC-retrieval.md §3.2): the member's own approved replies, kept so new drafts
// sound like them and never reuse their earlier wording.
// - Saved when a member approves a text reply (final text, the first draft, whether they edited it).
// - Drafting gets up to 3 of their closest past replies as voice examples (edited ones count most).
// - Before the AI-risk check, a draft that reuses 5+ words in a row from one of their replies in the last 60 days gets
//   one rewrite.
// Who has it: owners for the 2-week test (Christopher, 25 Dec); everyone once app_flags reply_memory_all = '1'.
// On by default for those members (Christopher's choice); settings key reply_memory = false switches it off.
// Matching is by shared words, not embeddings: a few hundred replies per member, $0, no new service. Embeddings can
// replace `score` later without changing callers.
const s = (x) => (x == null ? "" : String(x));

export const MEMORY_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS reply_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, member_id TEXT NOT NULL, platform TEXT DEFAULT '', community TEXT DEFAULT '', link TEXT DEFAULT '', original TEXT DEFAULT '', draft TEXT DEFAULT '', final TEXT NOT NULL, edited INTEGER DEFAULT 0, used_mem INTEGER DEFAULT 0, repeat_fixed TEXT DEFAULT '', approved_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS reply_memory_member ON reply_memory (member_id, id)`,
];

export const EXAMPLES = 3; // voice examples per draft (spec §7: at most 3)
export const EXAMPLE_CHARS = 300; // each at most 300 characters
export const REPEAT_DAYS = 60;
export const REPEAT_RUN = 5; // words in a row that count as reusing their wording
const POOL = 300; // most recent replies looked at

const STOP = new Set("the and for you your are was but not with this that have has had just what when they them then than there their about from into out our ours can could would should will its it's i'm i've you're don't didn't doesn't isn't one all any how who why get got also very really more some like".split(" "));
export function words(t) {
  return s(t).toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/[^\p{L}\p{N}'\s]+/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
}
// Every word, in order (for the repeat check: stop words matter in a reused phrase).
function seq(t) {
  return s(t).toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/[^\p{L}\p{N}'\s]+/gu, " ").split(/\s+/).filter(Boolean);
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / (a.size + b.size - n);
}

// Is reply memory on for this member? Cached on the env for the life of one request or run.
export async function memoryOn(env, memberId) {
  if (!env || !env.DB || !memberId) return false;
  const c = (env.__memOn ||= {});
  if (memberId in c) return c[memberId];
  let on = false;
  try {
    const m = await env.DB.prepare("SELECT access FROM members WHERE id=?").bind(memberId).first();
    const all = await env.DB.prepare("SELECT value FROM app_flags WHERE key='reply_memory_all'").first().catch(() => null);
    const allowed = (m && m.access === "owner") || (all && s(all.value) === "1");
    if (allowed) {
      const st = await env.DB.prepare("SELECT json FROM member_settings WHERE member_id=?").bind(memberId).first().catch(() => null);
      let j = {}; try { j = JSON.parse((st && st.json) || "{}"); } catch {}
      on = j.reply_memory !== false;
    }
  } catch { on = false; }
  return (c[memberId] = on);
}

async function pool(env, memberId) {
  const c = (env.__memPool ||= {});
  if (c[memberId]) return c[memberId];
  const rows = (await env.DB.prepare("SELECT platform, community, original, final, edited, approved_at FROM reply_memory WHERE member_id=? ORDER BY id DESC LIMIT ?").bind(memberId, POOL).all().catch(() => ({ results: [] }))).results || [];
  return (c[memberId] = rows);
}

// How close a past reply is to what we're answering now: shared words, plus the same community and site, plus edited.
export function score(row, ctx, w = new Set(words(ctx.text))) {
  let x = jaccard(w, new Set(words(s(row.original) + " " + s(row.final))));
  if (ctx.community && s(row.community).toLowerCase() === s(ctx.community).toLowerCase()) x += 0.15;
  if (ctx.platform && s(row.platform).toLowerCase() === s(ctx.platform).toLowerCase()) x += 0.05;
  if (row.edited) x += 0.1;
  return x;
}

// Up to k past replies for this context: closest first; with nothing close, their most recent edited ones, then any.
export async function similarReplies(env, memberId, ctx, k = EXAMPLES) {
  if (!(await memoryOn(env, memberId))) return [];
  const rows = await pool(env, memberId);
  if (!rows.length) return [];
  const w = new Set(words(ctx.text));
  const ranked = rows.map((r) => ({ r, x: score(r, ctx, w) })).sort((a, b) => b.x - a.x);
  const out = ranked.filter((y) => y.x >= 0.12).slice(0, k).map((y) => y.r);
  for (const r of rows.filter((r) => r.edited).concat(rows)) { if (out.length >= k) break; if (!out.includes(r)) out.push(r); }
  return out.slice(0, k);
}

// The prompt block for a draft; "" when there's nothing to show.
export function voiceBlock(rows) {
  if (!rows || !rows.length) return "";
  const cut = (t) => { const x = s(t).replace(/\s+/g, " ").trim(); return x.length > EXAMPLE_CHARS ? x.slice(0, EXAMPLE_CHARS - 1) + "…" : x; };
  return "\n\nREPLIES THEY APPROVED BEFORE (their real voice: match the tone, length, warmth and habits. Never copy a sentence or phrase from these, and don't reuse their openers):\n" + rows.map((r, i) => `${i + 1}. ${r.edited ? "(they rewrote this one themselves) " : ""}"${cut(r.final)}"`).join("\n");
}

// Voice examples for one draft, ready to add to a prompt. Returns { text, n }.
export async function voiceFor(env, memberId, ctx) {
  try { const rows = await similarReplies(env, memberId, ctx); return { text: voiceBlock(rows), n: rows.length }; }
  catch { return { text: "", n: 0 }; }
}

// The first run of REPEAT_RUN+ words this draft shares with one of their replies from the last REPEAT_DAYS days.
export function sharedRun(draft, past, run = REPEAT_RUN) {
  const d = seq(draft);
  if (d.length < run) return "";
  const grams = new Set();
  for (const p of past) { const q = seq(p); for (let i = 0; i + run <= q.length; i++) grams.add(q.slice(i, i + run).join(" ")); }
  for (let i = 0; i + run <= d.length; i++) { const g = d.slice(i, i + run).join(" "); if (grams.has(g)) return g; }
  return "";
}
export async function repeatOf(env, memberId, draft) {
  if (!(await memoryOn(env, memberId))) return "";
  const since = new Date(Date.now() - REPEAT_DAYS * 864e5).toISOString();
  const past = (await pool(env, memberId)).filter((r) => s(r.approved_at) >= since).map((r) => r.final);
  return past.length ? sharedRun(draft, past) : "";
}

// Save an approved text reply. o = the card as it stands after the approve (o.draft = the final text).
export async function rememberReply(env, memberId, o) {
  if (!(await memoryOn(env, memberId))) return false;
  const final = s(o.draft).trim();
  if (!final) return false;
  const link = s(o.link).slice(0, 500);
  const dup = await env.DB.prepare("SELECT id FROM reply_memory WHERE member_id=? AND link=? AND final=?").bind(memberId, link, final).first().catch(() => null);
  if (dup) return false;
  await env.DB.prepare("INSERT INTO reply_memory (member_id, platform, community, link, original, draft, final, edited, used_mem, repeat_fixed, approved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(memberId, s(o.platform).toLowerCase().slice(0, 40), s(o.community).slice(0, 200), link, s(o.original).slice(0, 1500), s(o.first_draft || o.draft).slice(0, 3000), final.slice(0, 3000), o.edited ? 1 : 0, +o.mem || 0, s(o.repeat_fixed).slice(0, 200), new Date().toISOString()).run();
  if (env.__memPool) delete env.__memPool[memberId];
  return true;
}

// The 2-week test's numbers (owner tool): approved replies, how many went out unedited, average change size, and the
// same split by whether the draft had voice examples.
export async function memoryStats(env, memberId, days = 14) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const rows = (await env.DB.prepare("SELECT draft, final, edited, used_mem, repeat_fixed, approved_at FROM reply_memory WHERE member_id=? AND approved_at>=? ORDER BY id DESC").bind(memberId, since).all().catch(() => ({ results: [] }))).results || [];
  const change = (r) => { const a = s(r.draft), b = s(r.final); if (a === b) return 0; let i = 0; while (i < a.length && a[i] === b[i]) i++; let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++; return Math.max(a.length, b.length) - i - j; };
  const sum = (rs) => ({ approved: rs.length, unedited: rs.filter((r) => !r.edited).length, unedited_pct: rs.length ? Math.round(100 * rs.filter((r) => !r.edited).length / rs.length) : null, avg_change_chars: rs.length ? Math.round(rs.reduce((t, r) => t + change(r), 0) / rs.length) : null, repeats_fixed: rs.filter((r) => r.repeat_fixed).length });
  const total = (await env.DB.prepare("SELECT COUNT(*) AS c FROM reply_memory WHERE member_id=?").bind(memberId).first().catch(() => null));
  return { days, on: await memoryOn(env, memberId), stored: (total && total.c) || 0, all: sum(rows), with_examples: sum(rows.filter((r) => r.used_mem > 0)), without_examples: sum(rows.filter((r) => !r.used_mem)), recent: rows.slice(0, 10).map((r) => ({ at: s(r.approved_at).slice(0, 16), edited: !!r.edited, examples: r.used_mem, repeat_fixed: r.repeat_fixed || "", final: s(r.final).slice(0, 160) })) };
}
