// Chime In daily run as a job queue (S738, 7 Dec 2026).
// Three runs in a row stopped by themselves after a few steps: one long playbook plus a whole plan let Claude
// decide when it had "done enough". Now the server keeps the list of jobs and hands out one at a time, each with
// only the instructions it needs and a counter of what's left. The list is only sent once the server says so.

const LABEL = { skool: "Skool", facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", substack: "Substack" };
const lab = (p) => LABEL[p] || p;
const SKOOL_BATCH = 5;

// Build today's jobs from the plan, in the order of the plan's `order`.
export function buildJobs(p) {
  const jobs = [];
  const add = (j) => jobs.push({ n: jobs.length + 1, status: "pending", ...j });
  add({ kind: "prep", title: "Get ready: recheck, notes, Chrome, approved items" });
  for (const h of p.home || []) add({ kind: "home", platform: h.platform, id: h.id, title: `Home: ${lab(h.platform)} ${h.name || h.id}`, target: h });
  add({ kind: "replies", title: "Replies to you elsewhere (notifications and your recent outside comments)" });
  for (const d of p.dms || []) if (d !== "youtube") add({ kind: "dms", platform: d, title: `DMs on ${lab(d)}` });
  for (const f of p.feeds || []) add({ kind: "feed", platform: f, title: `${lab(f)} feed` });
  if (p.import_instagram) add({ kind: "import", platform: "instagram", title: "Import Instagram: on-theme accounts you follow and that follow you (once)" });
  const ig = (p.check_today || []).filter((g) => g.platform === "instagram");
  for (let i = 0; i < ig.length; i += 10) {
    const part = ig.slice(i, i + 10);
    add({ kind: "accounts", platform: "instagram", title: `Instagram accounts ${i + 1}-${i + part.length} of ${ig.length}: ` + part.map((g) => g.name || g.id).join(", "), targets: part });
  }
  const sk = (p.check_today || []).filter((g) => g.platform === "skool");
  for (let i = 0; i < sk.length; i += SKOOL_BATCH) {
    const part = sk.slice(i, i + SKOOL_BATCH);
    add({ kind: "groups", platform: "skool", title: `Skool groups ${i + 1}-${i + part.length} of ${sk.length}: ` + part.map((g) => g.name || g.id).join(", "), targets: part });
  }
  for (const g of (p.check_today || []).filter((g) => g.platform !== "skool" && g.platform !== "instagram")) add({ kind: "groups", platform: g.platform, title: `${lab(g.platform)} group: ${g.name || g.id}`, targets: [g] });
  for (const g of p.promo_today || []) add({ kind: "promo", platform: g.platform, id: g.id, title: `Promo in ${g.name || g.id}`, target: (p.check_today || []).find((x) => x.platform === g.platform && x.id === g.id) || g });
  if ((p.new_groups || []).length) add({ kind: "new_groups", title: "Newly joined groups", targets: p.new_groups });
  for (const f of p.find_places || []) add({ kind: "find_places", platform: f, title: `Find places to listen on ${lab(f)}` });
  if (p.discovery_today) add({ kind: "discovery", title: "Discovery: up to 3 new communities" });
  return jobs;
}

// Pull one line (a bold-led paragraph or bullet) out of the daily playbook by how it starts.
function finder(daily) {
  const lines = String(daily || "").split("\n");
  return (start) => { const l = lines.find((x) => x.trim().startsWith(start)); return l ? l.trim() : ""; };
}
const sectionOf = (daily, head, nextHead) => {
  const s = String(daily || ""); const a = s.indexOf(head); if (a < 0) return "";
  const b = nextHead ? s.indexOf(nextHead, a + head.length) : -1; return s.slice(a, b < 0 ? undefined : b).trim();
};

const SAVE = "Save each item as soon as it's drafted: run the draft through `chimein_check_draft`, then append ONE line to the Drafts note (`chimein_notes` append): `ITEM ` followed by JSON on the same line with n, status \"waiting\", platform, community, post_title, post_author, kind, person, link, post_date, original (the exact text being answered, in full), context, draft, tag, rule, ai_risk, detector (Part 7 Drafts note). The Chime In app shows these as cards. Nothing posts now.";

export function jobInstructions(job, daily, p) {
  const L = finder(daily);
  const t = [];
  const k = job.kind, pl = job.platform;
  if (k === "prep") {
    t.push("Call `chimein_extension` recheck (no groups). Read `chimein_notes` SOT, Drafts and History (don't print them). Don't call `chimein_today` plan: these jobs are today's plan.");
    t.push(L("Load Claude in Chrome"));
    t.push("Drafts items with status `approved`: post them now, one at a time (Part 5 posting rules), unless older than 7 days or not allowed today (mark `expired` with the reason).");
    if ((p.wrong_account || []).length) t.push("Before your recheck, the extension saw a wrong account (if the recheck now shows the home account, ignore this): " + p.wrong_account.map((w) => `${lab(w.platform)} is signed in as ${w.signed_in_as}, not ${w.expected}`).join("; ") + ". " + L("**Wrong account (the plan's `wrong_account`).**"));
    if ((p.skip || []).length) t.push("Signed out today (no jobs for them; say so at the top of the list): " + p.skip.map(lab).join(", ") + ".");
    t.push("If SOT §4 Voice is empty: " + L("- **Voice (when SOT §4 is empty)").replace(/^- /, ""));
    t.push("If SOT §3 has no Focus line for this month, remember to put the focus question at the top of today's list (the last step tells you how).");
  } else if (k === "home") {
    if (pl === "skool") {
      t.push(L("**Skool: read it the cheap way"));
      t.push(L("**Skool home communities are an engagement sweep.**"));
      for (const s of ["1. **Likes, as ONE item", "2. **A top-level comment**", "3. **A reply to every unanswered comment,**", "4. **Any @mention**"]) t.push(L(s));
      t.push(L("**How to write home drafts.**"), L("**What they already said to this person"), L("**Duplication check, on every home draft.**"), L("**Home limits.**"));
      t.push("This job is only " + (job.target && job.target.url ? job.target.url : job.id) + ". Pass nothing about likes to anyone: likes are one item in the list, done only after their yes.");
    } else {
      t.push(L("**A. Home spaces**"));
      if (pl === "youtube" || pl === "substack") t.push(L("**YouTube and Substack (when in `channels`).**"));
      t.push("This job: their " + lab(pl) + " home " + (job.target && job.target.url ? job.target.url : job.id) + ". Unanswered comments on their posts from the last 7 days, questions to them, @mentions.");
      t.push(L("**How to write home drafts.**"), L("**What they already said to this person"));
    }
  } else if (k === "replies") {
    t.push(L("**A2. Replies to them elsewhere"), L("**What they already said to this person"));
  } else if (k === "dms") {
    t.push(L("**B. DMs**"), "Never start a DM conversation: only reply where they were written to first.", "This job: " + lab(pl) + " DMs only." + (pl === "substack" ? " Substack DMs: https://substack.com/chat." : ""));
  } else if (k === "feed") {
    const head = { instagram: "- **Instagram:**", linkedin: "- **LinkedIn:**", substack: "- **Substack:**" }[pl];
    t.push(L("**C2. Feeds**"), (L(head) || "").replace(/^- /, ""), L("Keep posts from the last 3 days"), "**Today: everything posted in the last 48 hours.** Keep scrolling until the posts are older than 48 hours (and at least the minimum below).", L("**Outside groups**"));
  } else if (k === "groups") {
    if (pl === "skool") t.push(L("**Skool: read it the cheap way"));
    t.push(L("**C. Today's groups**").replace(/ When you've finished, call `chimein_today` action done[\s\S]*$/, ""));
    t.push(L("**Outside groups**"), L("**Skool-owned places**"), L("**What they already said to this person"));
    t.push("This job's groups, with their rules on file (\"unknown\" = help only, no links or promos; read and log the rules on the page if you'll post there):\n" + (job.targets || []).map((g) => `- ${g.name || g.id} · ${g.url || g.id} · rules: ${typeof g.rules === "string" ? g.rules : JSON.stringify(g.rules)}`).join("\n"));
    if (pl === "facebook") t.push("**Facebook: read every post in this group from the last 48 hours** (sort by New posts if the group offers it, scroll until you reach posts older than 48 hours). Keep up to 3 where they can add something. Report seen = how many posts from the last 48 hours you read (0 is fine if the group was quiet, say so in closest).");
    else t.push(`At most ${p.threads_per_group || 1} thread(s) per group.`);
  } else if (k === "import") {
    t.push(`**Import Instagram (once).** Find the accounts worth listening to among the people they follow and the people who follow them, as their home account. Open https://www.instagram.com/${String((p.home_ig || "")).replace(/^@/, "") || "<their handle>"}/following/ and then /followers/, and scroll each list (look at up to 300 accounts in all, at a calm pace; stop at any warning). For each account, judge from the name and bio whether it posts about their themes (SOT §2); when unsure, open the profile. **Keep only accounts that post about their themes and have posted in the last 14 days** (check the newest post's date). Skip brands with no person behind them, giveaway and spam accounts, and their own accounts.`);
    t.push("Save the kept accounts into watch.instagram with `chimein_my_setup` save (keep the ones already there; ids as @handle). Then report this job with seen = accounts you looked at and items = accounts kept. Chime In then adds today's account jobs right after this one. In the list, add one line under \"Where Chime In listens now\": how many accounts were kept and 5 example handles.");
  } else if (k === "accounts") {
    t.push("**Instagram accounts (last 48 hours).** For each account below, open its profile as their home account. For every post from the last 48 hours, open it and read the caption and the comments from the last 48 hours. Keep posts where they can genuinely add something (a question they can answer, a struggle on their themes, a win worth a real comment), and comments in those threads that ask something they can answer. Skip posts with more than 100 comments, ads and giveaways. At most 3 items from this job.");
    t.push(L("**Outside groups**"), L("**What they already said to this person"));
    t.push("Accounts:\n" + (job.targets || []).map((g) => `- ${g.name || g.id} · ${g.url || "https://www.instagram.com/" + String(g.id).replace(/^@/, "") + "/"}`).join("\n"));
    t.push("Report seen = how many of these accounts you opened (all of them), items = items saved.");
  } else if (k === "promo") {
    t.push(L("**D. Promotion.**"));
    const g = job.target || {};
    t.push(`This job: one promo in ${g.name || job.id} (${g.url || ""}). Rules on file: ${typeof g.rules === "string" ? g.rules : JSON.stringify(g.rules || {})}${g.rule_quote ? ` Quote: "${g.rule_quote}"` : ""}. Check the History note: if they already promoted there today, or a waiting promo for this group exists, write nothing new and report done.`);
  } else if (k === "new_groups") {
    t.push(L("**E0. Newly joined groups"), "Groups: " + (job.targets || []).map((g) => `${lab(g.platform)} · ${g.name || g.id} · ${g.url || ""}`).join("; "));
  } else if (k === "find_places") {
    t.push(L("**E1. First run"), L("- **Skool and Facebook:**"), L("- **Instagram, LinkedIn, YouTube, Substack:**"), L("- **Save them straight into `watch`**"), L("- In the list, add a short section headed \"Where Chime In listens now\""), "This job: " + lab(pl) + " only.");
  } else if (k === "discovery") {
    t.push(L("**E. Discovery**"));
  }
  const MIN = { feed: { instagram: 30, linkedin: 30, substack: 20 } };
  const min = (MIN[k] || {})[pl];
  if (min) t.push(`**Read at least ${min} posts in this job** (scroll down; the newest first), and report \`seen\` (how many you actually read). Fewer is refused.`);
  if (k === "feed" || k === "accounts" || (k === "groups" && pl !== "skool") || (k === "home" && pl !== "skool")) t.push("If you keep nothing, report `closest`: the 2 posts that came nearest (who, link, one line each) and why each was dropped. They are shown to them in the list.");
  t.push(SAVE);
  return t.filter(Boolean).join("\n\n");
}

// After the last job: build and send the one list (draft checks, list format, wait, post, learn).
export function finishInstructions(daily, p) {
  return [
    "All of today's jobs are done. Now send the ONE list. Don't do any more reading.",
    sectionOf(daily, "### 4. Draft, then health-check", "### 5."),
    sectionOf(daily, "### 5. Save Drafts and send ONE list", "### 7."),
    finder(daily)("**Liking on Skool, only after their yes:**"),
    sectionOf(daily, "### 7. Learn and log", "\n---"),
    L2(daily),
  ].filter(Boolean).join("\n\n");
}
const L2 = (daily) => finder(daily)("**§3 offers and facts (every run).**") + "\n" + ["- **First run, or §3 thin:**", "- **Focus for the month:**", "- **Every answer is a fact:**"].map((s) => finder(daily)(s)).join("\n");

export const JOB_LOOP = `## TODAY'S RUN: ONE JOB AT A TIME
Chime In hands out today's work as numbered jobs. This is the whole method:
1. Call \`chimein_today\` with action **next** (no job number) to get job 1.
2. Do exactly that job, and only that job. Save each item to the Drafts note as soon as it's drafted.
3. Call \`chimein_today\` action **next** with \`job\` (its number), \`result\` ("done", or "failed" with a \`reason\`), \`items\` (how many items you saved), \`seen\` (how many posts you read) and, when you kept nothing on a feed or group, \`closest\`. It answers with the next job.
4. Repeat until it answers \`finished: true\`. Then it gives you the instructions for the ONE list. Send the list only then.
**Never stop, summarise or send a list while there are jobs left.** There is no time limit and nobody is waiting; every answer tells you how many jobs are left. A job that can't be done (page won't load after a reload and a screenshot, signed out, wrong account you can't switch, a platform warning, rules ban it) is reported as "failed" with that reason, and you go straight on to the next one: one failure never ends the run. "Too long", "no time", "manageable" and "covered earlier" are not reasons, and the server sends those jobs back.
If you are not sure about a detail, \`chimein_step\` part "daily" has the full method; you rarely need it.`;
