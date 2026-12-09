// The one freshness rule (8 Dec, Christopher): a card is only ever about a post AND a comment/message that are
// FRESH_DAYS old or newer. Every path that makes, saves or shows a card checks it here, so changing this number
// changes the rule everywhere. (9 Dec: the AI-read sites only had it in the prompt; now code enforces it too.)
export const FRESH_DAYS = 14;
export const FRESH_MS = FRESH_DAYS * 864e5;

const s = (x) => (x == null ? "" : String(x));
// "2026-11-26" is read as that whole day (so a post from the 26th is 13 days old on 9 Dec, 14 on the 10th);
// a full timestamp is read exactly.
function ms(v) {
  const t = s(v).trim();
  if (!t) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return Date.parse(t + "T23:59:59Z");
  return Date.parse(t);
}

// Age in days of the OLDEST date the card carries (the post, and the comment or message it answers).
// null when the card carries no date at all.
export function ageDays(it, nowMs = Date.now()) {
  const o = it || {};
  const ts = [o.post_date, o.event_at, o.posted_at].map(ms).filter((x) => !isNaN(x));
  if (!ts.length) return null;
  return Math.max(0, (nowMs - Math.min(...ts)) / 864e5);
}

// Notes (status info), the Likes card, run summaries and promo posts (a new post they write) have no post to date;
// everything else must be fresh.
const exempt = (it) => /^info/i.test(s(it && it.status)) || /^(like|promo|summary)/i.test(s(it && it.kind));

// true = this card breaks the rule and must not be drafted, saved or shown.
// needDate: for cards read by AI from a page, a card with no date is left out ("when you can't tell, leave it out").
export function tooOld(it, nowMs = Date.now(), needDate = false) {
  if (exempt(it)) return false;
  const a = ageDays(it, nowMs);
  if (a == null) return !!needDate;
  return a > FRESH_DAYS;
}
export const OLD = "older than " + FRESH_DAYS + " days";
export const NO_DATE = "no date shown, so its age can't be checked";
