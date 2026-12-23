// Draft quality test (S738, 7 Dec 2026): the same threads drafted three ways through the Claude API, shown blind.
// A: Haiku 5.5 with the voice rules. B: Haiku 5.5 + one rewrite when the AI-risk check flags it. C: Sonnet 5.5.
// Owner-only tool chimein_admin_compare; results at /compare/<id> (unguessable id, no sign-in, noindex).
import { checkDraft } from "./v4.js";

const API = "https://api.anthropic.com/v1/messages";
const MODELS = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5" };
// USD per million tokens (platform.claude.com pricing, 7 Dec 2026).
// Decisions 7 Dec (Christopher): Haiku for everything; rewrite when the detector scores 6+; warn on approval at 4+.
export const REWRITE_AT = 5; // 7 Dec: drafts must score 4/10 or lower
export const WARN_AT = 5;
const PRICE = { haiku: { in: 0.10, out: 0.50 }, sonnet: { in: 2, out: 10 } };

export const COMPARE_TOOLS = [{
  name: "chimein_admin_compare",
  description: "Dreamtech only. Draft the same threads three ways through the Claude API (Haiku, Haiku with an AI-risk rewrite, Sonnet), using the caller's Chime In voice notes, and return a link to a blind side-by-side page with AI-risk and cost per draft. threads: [{platform, community, kind, author, original, context}], up to 6 per call; pass id from a previous call to add more threads to the same page.",
  inputSchema: { type: "object", required: ["threads"], properties: { id: { type: "string", description: "Add to this earlier comparison" }, label: { type: "string" }, threads: { type: "array", items: { type: "object", properties: { platform: { type: "string" }, community: { type: "string" }, kind: { type: "string" }, author: { type: "string" }, original: { type: "string" }, context: { type: "string" } } } } } },
}];

export const COMPARE_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS compare_runs (id TEXT PRIMARY KEY, member_id TEXT NOT NULL, label TEXT DEFAULT '', json TEXT NOT NULL, created TEXT)`,
];

const s = (x) => (x == null ? "" : String(x));
const esc = (x) => s(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function system(sot) {
  const pick = (h) => { const i = sot.indexOf(h); if (i < 0) return ""; const j = sot.indexOf("\n## ", i + 3); return sot.slice(i, j < 0 ? undefined : j).slice(0, 4000); };
  const voice = pick("## §4 Voice") || pick("## 4. Voice");
  const biz = pick("## §1 Business") || pick("## 1. Business");
  const facts = pick("## §3 Offers") || pick("## 3. Offers");
  const theirRules = pick("## §6 Your rules"); // set by them in "Ask Chime In" (src/chatdo.js)
  return `You write one reply to a social media or community post, as the person described below, in their own voice. They will read it, maybe edit it, and post it themselves.

Rules (these matter more than anything else):
- Sound like a busy person typing quickly: plain everyday words, contractions, uneven sentence lengths.
- 1 to 3 sentences for a comment or reply. Shorter is better.
- Make ONE point. Start from something specific the other person said.
- No lists, no bullets, no "X, Y and Z" triples, no dashes of any kind, no bold, no hashtags, no emojis unless the thread is full of them.
- At most one number, and only if it truly answers them. Never a study or statistic lead-in.
- No stock phrases ("Great question", "Here's the thing", "game-changer", "Love this", "absolutely", "I hope this helps").
- No neat ending: no summary line, and only ask a question if it is a real one they'd want to answer.
- Never invent facts, prices, results or experiences. If a fact is needed and it isn't below, write [CHECK: what's missing].
- **No invented experiences (most important).** Never write "I do…", "I tried…", "what worked for us…", "we found…", or any habit, method, result or story of theirs unless it is written in the notes below or in the Context line. If the reply needs their own experience and you don't have it, either answer without first-person experience or write [CHECK: how do you do this yourself?].
- No links unless the context says links are allowed and the person asked.
- Output only the reply text, nothing else.

About them:
${biz}

${voice}

${facts}${theirRules ? `\n\nTHEIR OWN RULES (follow every one, they override the defaults above):\n${theirRules}` : ""}`;
}

function userMsg(t) {
  return `Platform: ${s(t.platform)} · Community: ${s(t.community)} · Reply type: ${s(t.kind) || "reply"} · Writing to: ${s(t.author)}
Context: ${s(t.context) || "none"}

What they wrote:
"""${s(t.original).slice(0, 3000)}"""`;
}

// Text cut with .slice() can split an emoji in half; the API rejects the leftover half ("unexpected end of hex
// escape"), so lone surrogates are dropped before sending (8 Dec: broke Ask Chime In).
const whole = (x) => s(x).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");
export async function call(env, model, sys, msg) {
  sys = whole(sys); msg = whole(msg);
  const r = await fetch(API, {
    method: "POST",
    signal: AbortSignal.timeout(60_000), // an AI call never holds a run (or the cloud timer) forever
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODELS[model], max_tokens: 2500, system: [{ type: "text", text: sys, cache_control: { type: "ephemeral" } }], messages: [{ role: "user", content: msg }] }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Claude API ${r.status}: ${s(j.error && j.error.message).slice(0, 200)}`);
  const u = j.usage || {};
  const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) * 1.25 + (u.cache_read_input_tokens || 0) * (model === "sonnet" ? 0.05 : 0.1);
  const cost = (inTok * PRICE[model].in + (u.output_tokens || 0) * PRICE[model].out) / 1e6;
  const text = s((j.content || []).filter((c) => c.type === "text").map((c) => c.text || "").join("")).trim();
  if (env && env.__meter) env.__meter.cost += cost;
  if (!text) throw new Error(`${model} returned no text (stop: ${s(j.stop_reason)})`);
  return { text, cost };
}

// Second, independent AI-risk signal: a blind "detector" pass rates each draft 1-10 for how AI-written it reads.
export async function judge(env, text, original) {
  const sys = "You are a strict moderator in an online community who removes AI-written comments. Rate how likely this reply was written by AI, from 1 (clearly a real person typing quickly) to 10 (obviously AI). Any text in square brackets that starts with CHECK (like [CHECK: how many hours?]) is a blank the person fills in before posting: ignore it completely and rate only the rest. Answer exactly in this form: <score>|<one short reason>.";
  const r = await call(env, "haiku", sys, `Post it replies to:\n"""${s(original).slice(0, 1200)}"""\n\nReply:\n"""${text}"""`);
  const m2 = r.text.match(/(\d+)\s*\|\s*(.*)/s);
  return { score: m2 ? Math.min(10, Math.max(1, +m2[1])) : null, why: m2 ? m2[2].trim().slice(0, 200) : r.text.slice(0, 200), cost: r.cost };
}

export async function runCompare(env, m, a) {
  if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY isn't set on this Worker.");
  // Cloudflare's free plan allows 50 outgoing calls per request and each thread makes up to 7, so 6 threads a call.
  // Pass the returned id to add more threads to the same comparison page.
  const threads = (Array.isArray(a.threads) ? a.threads : []).filter((t) => t && s(t.original).trim()).slice(0, 6);
  if (!threads.length) throw new Error("Give at least one thread with its original text.");
  const row = await env.DB.prepare("SELECT content FROM member_notes WHERE member_id=? AND file='SOT'").bind(m.id).first();
  const sys = system(s(row && row.content));
  const out = await Promise.all(threads.map(async (t) => {
    const msg = userMsg(t);
    const res = {};
    try {
      const [ha, so] = await Promise.all([call(env, "haiku", sys, msg), call(env, "sonnet", sys, msg)]);
      const chkA = checkDraft({ text: ha.text, kind: t.kind || "comment" });
      const detA = await judge(env, ha.text, t.original).catch(() => ({ score: null, why: "", cost: 0 }));
      let b = { text: ha.text, cost: ha.cost, rewrote: false };
      if (chkA.level !== "low" || (detA.score || 0) >= REWRITE_AT) {
        const why = chkA.reasons.concat(detA.score >= REWRITE_AT ? [detA.why] : []).join("; ");
        const fix = await call(env, "haiku", sys, msg + `\n\nYour first draft was:\n"""${ha.text}"""\nIt reads as AI-written because: ${why}. ${chkA.suggestions.join(" ")} Rewrite it plainer, shorter and less tidy, the way a busy person types. Output only the new reply.`);
        b = { text: fix.text, cost: ha.cost + fix.cost, rewrote: true };
      }
      res.A = { model: "Haiku", text: ha.text, cost: ha.cost, risk: chkA };
      res.B = { model: "Haiku + rewrite", text: b.text, cost: b.cost, rewrote: b.rewrote, risk: checkDraft({ text: b.text, kind: t.kind || "comment" }) };
      res.C = { model: "Sonnet", text: so.text, cost: so.cost, risk: checkDraft({ text: so.text, kind: t.kind || "comment" }) };
      const js = await Promise.all(["A", "B", "C"].map((k) => judge(env, res[k].text, t.original).catch(() => ({ score: null, why: "detector failed", cost: 0 }))));
      ["A", "B", "C"].forEach((k, i) => { res[k].detector = js[i]; });
    } catch (e) { res.error = s(e.message).slice(0, 300); }
    return { thread: t, ...res };
  }));
  let id = s(a.id).replace(/[^a-z0-9_]/gi, "");
  const prev = id ? await env.DB.prepare("SELECT json FROM compare_runs WHERE id=? AND member_id=?").bind(id, m.id).first() : null;
  if (prev) {
    const all = JSON.parse(prev.json).concat(out);
    await env.DB.prepare("UPDATE compare_runs SET json=? WHERE id=?").bind(JSON.stringify(all), id).run();
    out.splice(0, out.length, ...all);
  } else {
    id = "cmp_" + [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(36).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO compare_runs (id,member_id,label,json,created) VALUES (?,?,?,?,?)").bind(id, m.id, s(a.label).slice(0, 120), JSON.stringify(out), new Date().toISOString()).run();
  }
  const tot = (k) => out.reduce((x, r) => x + ((r[k] && r[k].cost) || 0), 0);
  const lows = (k) => out.filter((r) => r[k] && r[k].risk.level === "low").length;
  const det = (k) => { const v = out.map((r) => r[k] && r[k].detector && r[k].detector.score).filter((x) => x != null); return v.length ? +(v.reduce((x, y) => x + y, 0) / v.length).toFixed(1) : null; };
  const detCost = out.reduce((x, r) => x + ["A", "B", "C"].reduce((y, k) => y + ((r[k] && r[k].detector && r[k].detector.cost) || 0), 0), 0);
  return { ok: true, id, url: "/compare/" + id, threads: out.length, errors: out.filter((r) => r.error).length,
    cost_usd: { haiku: +tot("A").toFixed(4), haiku_rewrite: +tot("B").toFixed(4), sonnet: +tot("C").toFixed(4) },
    low_risk_rules: { haiku: lows("A"), haiku_rewrite: lows("B"), sonnet: lows("C") },
    avg_ai_detector_score_1_to_10: { haiku: det("A"), haiku_rewrite: det("B"), sonnet: det("C") },
    detector_cost_usd: +detCost.toFixed(4) };
}

export async function comparePage(env, id) {
  const row = await env.DB.prepare("SELECT label, json, created FROM compare_runs WHERE id=?").bind(id).first();
  if (!row) return null;
  const out = JSON.parse(row.json);
  // Blind: each thread shows the three drafts in a shuffled order as 1/2/3; "Show which is which" reveals.
  const cards = out.map((r, i) => {
    if (r.error) return `<section class="t"><h3>${i + 1}. ${esc(r.thread.community)}</h3><p class="err">${esc(r.error)}</p></section>`;
    const keys = ["A", "B", "C"].sort(() => Math.random() - 0.5);
    const drafts = keys.map((k, j) => `<div class="d"><div class="dh"><b>Draft ${j + 1}</b> <span class="rv" hidden>${esc(r[k].model)}${r[k].rewrote ? " (rewritten)" : ""} · $${r[k].cost.toFixed(5)}</span></div><p>${esc(r[k].text).replace(/\n/g, "<br>")}</p><p class="risk ${r[k].risk.level}">AI-risk (rules): ${r[k].risk.level}${r[k].risk.reasons.length ? " · " + esc(r[k].risk.reasons.slice(0, 3).join("; ")) : ""}</p>${r[k].detector ? `<p class="risk ${r[k].detector.score == null ? "" : r[k].detector.score <= 3 ? "low" : r[k].detector.score <= 6 ? "medium" : "high"}">AI detector: ${r[k].detector.score == null ? "?" : r[k].detector.score + "/10"} · ${esc(r[k].detector.why)}</p>` : ""}</div>`).join("");
    return `<section class="t"><h3>${i + 1}. ${esc(r.thread.platform)} · ${esc(r.thread.community)} · ${esc(r.thread.author)}</h3><blockquote>${esc(r.thread.original).slice(0, 700)}</blockquote>${r.thread.context ? `<p class="ctx">Context: ${esc(r.thread.context)}</p>` : ""}<div class="ds">${drafts}</div></section>`;
  }).join("");
  const tot = (k) => out.reduce((x, r) => x + ((r[k] && r[k].cost) || 0), 0);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Chime In draft test</title>
<style>body{font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:#1C1A17;max-width:1200px;margin:0 auto;padding:24px}h1{font-size:28px;margin:0 0 6px}.m{color:#6B645B}.t{border:1px solid #E9E3DA;border-radius:14px;padding:18px;margin:18px 0}.t h3{margin:0 0 8px;font-size:17px}blockquote{margin:0 0 8px;padding:10px 14px;background:#F7F3ED;border-radius:10px;white-space:pre-wrap}.ctx{color:#6B645B;font-size:14px}.ds{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}.d{border:1px solid #E9E3DA;border-radius:10px;padding:12px}.dh{font-size:14px;margin-bottom:6px}.rv{color:#C2410C}.risk{font-size:13px;margin-top:8px}.risk.low{color:#166534}.risk.medium{color:#a16207}.risk.high{color:#b91c1c}.err{color:#b91c1c}button{font:600 15px system-ui;padding:10px 16px;border-radius:10px;border:0;background:#C2410C;color:#fff;cursor:pointer}</style></head><body>
<h1>Chime In draft test${row.label ? ": " + esc(row.label) : ""}</h1><p class="m">${out.length} threads, each drafted three ways, in random order. Pick your favourite in each before revealing. Total cost: Haiku $${tot("A").toFixed(4)} · Haiku + rewrite $${tot("B").toFixed(4)} · Sonnet $${tot("C").toFixed(4)}.</p>
<p><button id="rv">Show which is which</button></p>${cards}
<script nonce="__N__">document.getElementById('rv').onclick=function(){document.querySelectorAll('.rv').forEach(function(e){e.hidden=false})}</script></body></html>`;
  return html;
}

// Make a draft read like a person typed it, until the AI detector scores it 4/10 or lower (2 tries, keeps the
// best). Used for new drafts and for "Fix this" on Today's List.
// keep (S760, Christopher: "rewrites it to clean it up without changing the meaning"): same points, facts and length,
// only the wording that reads as AI changes.
// Modes (S760, Christopher: "you should always be in the yellow range… red only if I paste text from somewhere else"):
//  - new drafts (keep falsy): Haiku rewrites at 5+, then Sonnet if it's still red (6+), so a draft is never offered red.
//  - "keep" (Fix AI risk): Sonnet, same meaning, aims for green (3 or lower), 3 tries, told what the detector flagged.
//  - "green" (Make it green, after a warning): Sonnet, may trim or drop a minor point to reach green.
export async function humanize(env, draft, original, why, keep) {
  const mode = keep === "green" ? "green" : keep ? "keep" : "draft";
  let best = { text: String(draft || "").trim(), score: 10, why: why || "" };
  try { const d = await judge(env, best.text, original); best.score = d.score; best.why = d.why; } catch (e) {}
  const GREEN_PROMPT = "Rewrite this reply so an AI detector would read it as typed by a person: plain, casual, specific, short sentences, no stock phrases, no slogans, no dashes, no lists, no sign-off, no neat summary line. You may shorten it and drop a minor point or a flourish to get there, but keep the core answer to what they asked, every name and link, and any [CHECK: ...]. Output only the reply.";
  const tryOnce = async (model, prompt) => {
    const re = await call(env, model, prompt, `Original post:\n"""${String(original || "").slice(0, 1500)}"""\n\nWhat the AI detector flagged: ${best.why}\n\nReply to rewrite:\n"""${best.text}"""`);
    const text = String(re.text || "").trim().replace(/^"+|"+$/g, "");
    if (!text) return;
    const d = await judge(env, text, original);
    if (d.score < best.score) best = { text, score: d.score, why: d.why };
  };
  // S760 (Christopher: "just show red and fix"): Fix and Force aim to get it out of red (below 6).
  if (mode === "green") { for (let i = 0; i < 3 && best.score >= 6; i++) await tryOnce("sonnet", GREEN_PROMPT); return best; }
  for (let i = 0; i < (mode === "keep" ? 3 : 2) && best.score >= (mode === "keep" ? 6 : REWRITE_AT); i++) {
    const re = await call(env, mode === "keep" ? "sonnet" : "haiku", mode === "keep" ? "Rewrite this reply so it doesn't read as AI-written, without changing what it says: keep the same meaning, every point, fact, name, link, question and any [CHECK: ...], in the same order, about the same length or shorter. Change only the wording: plain and casual, no stock phrases, no slogans, no dashes, no lists, no sign-off. Output only the reply." : "Rewrite this reply so it reads like a busy person typed it quickly in a community: shorter, plainer, one point, casual, no stock phrases, no slogans, no dashes, no lists, no sign-off. Keep every fact, name and any [CHECK: ...]. Output only the reply.", `Original post:\n"""${String(original || "").slice(0, 1500)}"""\n\nWhy it reads as AI-written: ${best.why}\n\nReply to rewrite:\n"""${best.text}"""`);
    const text = String(re.text || "").trim().replace(/^"+|"+$/g, "");
    if (!text) break;
    const d = await judge(env, text, original);
    if (d.score < best.score) best = { text, score: d.score, why: d.why };
  }
  // A new draft that's still red after Haiku: Sonnet, same meaning, until it's yellow or better (2 tries).
  if (mode === "draft") for (let i = 0; i < 2 && best.score >= 6; i++) await tryOnce("sonnet", "Rewrite this reply so it doesn't read as AI-written, without changing what it says: same meaning, points, names, links and any [CHECK: ...]. Plain, casual, short sentences, no stock phrases, no dashes, no lists, no sign-off. Output only the reply.");
  return best;
}

// ---------- credits (8 Dec) ----------
// Every AI call reports its exact cost; it's added up per member per month as credits (1 credit = $0.001 of AI).
// Members get MONTHLY_CREDITS a month (owners aren't limited); when they're used up, runs stop until the 1st.
export const CREDIT_USD = 0.001;
export const MONTHLY_CREDITS = 5000; // = $5 of AI a member a month
export function meterEnv(env, memberId) {
  if (env && env.__meter) return env;
  const e = Object.create(env);
  e.__meter = { memberId, cost: 0 };
  return e;
}
export async function flushMeter(e) {
  const mt = e && e.__meter;
  if (!mt || !mt.cost) return;
  const month = new Date().toISOString().slice(0, 7);
  const add = mt.cost; mt.cost = 0;
  await e.DB.prepare("INSERT INTO member_credits (member_id, month, cost) VALUES (?,?,?) ON CONFLICT(member_id, month) DO UPDATE SET cost=cost+excluded.cost").bind(mt.memberId, month, add).run().catch(() => {});
  // Per day too, for the daily cost report (9 Dec).
  await e.DB.prepare("INSERT INTO member_cost_day (member_id, day, cost) VALUES (?,?,?) ON CONFLICT(member_id, day) DO UPDATE SET cost=cost+excluded.cost").bind(mt.memberId, new Date().toISOString().slice(0, 10), add).run().catch(() => {});
}
export async function creditsUsed(env, memberId) {
  const r = await env.DB.prepare("SELECT cost FROM member_credits WHERE member_id=? AND month=?").bind(memberId, new Date().toISOString().slice(0, 7)).first().catch(() => null);
  return Math.round(((r && r.cost) || 0) / CREDIT_USD);
}
