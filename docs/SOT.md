# Chime In: Source of Truth (MCP connector spec)

Last updated: 2 Dec 2026 (S734: V 1.1.0, notes on the connector, no folders, first run from Scheduled)

## Status
**Live, V 1.1.0.** Chime In is a remote MCP connector only: no member web page, no UI of its own. It works inside the member's own Claude project, in chat. The connector serves the playbook (setup, daily sweep and rules), keeps the member's private notes, and provides shared resources: Skoolgrades community search, the AI health check, and the shared community rules book. All browsing and posting happens in the member's own signed-in Chrome, through Claude in Chrome, and only after the member approves.

Access: Tech Mastery Premium/VIP members (granted by Christopher) and paid Stripe buyers. There are no public buy buttons for now (decided 1 Dec).

| Piece | State |
| --- | --- |
| Worker | `chime-in` on Cloudflare (Dreamtech account ee29e10fc2fd8756cd54c8b7f8e00d88). Live version `1551f64b` (2 Dec, V 1.1.0) |
| Connector URL | `https://chime-in.christopher-ee2.workers.dev/mcp`. OAuth 2.1 + PKCE, sign-in with an emailed 6-digit code (Resend, `Chime In <signin@dreamtechbff.com>`). Claude CIMD and DCR both work |
| Code | GitHub `CGW/chime-in` (private, `main`, last `a5f2628`). Local: `~/Downloads/chime-in` on Christopher's Mac. Files: `src/index.js` (OAuth, MCP, admin tools, update alerts), `src/v4.js` (V4 tools, VERSION, notes, AI check), `src/playbook.md`, `src/about.md`, `src/cover.js` (MCP App cover card), `wrangler.toml` |
| Database | D1 `chime-in`, id `a2663be8-1258-4c5a-863c-61bf03281e21`, binding `DB`. V4 tables: `member_notes`, `community_rules`, `rule_reports`, `community_events`, `usage_daily`; `members.share_rules` |
| Community search | Skoolgrades Supabase (`gnnvigetjmgbmyqadvzs`) RPC `chimein_find_communities` (SECURITY DEFINER, gated by the sha256 hash of a key stored in `chimein_api_keys`). Full-text search over about 27,900 `skool_communities` with a GIN index; language filter (English needs 3+ hits from a stop-word list); unknown membership included when `free_only`. Migrations s734, s734b and s734c applied; SQL files are in the chime-in repo `sql/` folder (not yet in the skoolgrades repo) |
| Buy | `/buy` → Payment Link https://buy.stripe.com/8x2bJ17EofX0aMgfpJejK04 ($79/month, promo codes on, → `/welcome`). Dreamtech Stripe (acct_1T0Jv2E6aqcRw1iD) is a separate login from Skoolgrades; the Stripe connector only reaches Skoolgrades |
| Free code | `PREMIUM-CHIMEIN` (100% off forever) on the Dreamtech Stripe account. Easier for one person: `chimein_admin_grant` with their email (instant, revocable) |
| Webhook | Stripe destination "creative-triumph" → `/stripe` |

**Worker settings:** `wrangler.toml` vars are SG_SUPABASE_URL and SG_SUPABASE_ANON (publishable key; sent only as the `apikey` header, because it fails as Bearer). Secret: SG_CHIMEIN_KEY. Dashboard vars kept by `keep_vars = true`: ADMIN_KEY, BUY_URL, MAIL_FROM, OWNER_EMAILS, RESEND_API_KEY, STRIPE_WEBHOOK_SECRET. ⚠️ ADMIN_KEY, RESEND_API_KEY and STRIPE_WEBHOOK_SECRET are still plain text, and every deploy warning prints them (they have been exposed in chat 3 times). Rotate them and re-save them as Secrets. The deploy warning that says these vars "will be overridden" is misleading: keep_vars keeps them (verified by checking that /buy still redirects).

## Tools
| Tool | What it does |
| --- | --- |
| `chimein_start` | Returns version, date, the About page, access, share_rules, `notes` (the member's spaces and each SOT's setup line), `how_to_pick_mode` and the playbook. Carries the MCP App cover card (`ui://chime-in/cover-v2.html`, white card with the animated hub from dreamtechbff.com/chime-in and a version pill) |
| `chimein_notes` (V 1.1.0) | The member's private notes: SOT, Drafts and History, per `space` (default `main`; one per business). Actions read, write, append, list, delete. 400,000 characters per file |
| `chimein_find_communities` | Skool communities by query, member counts, free_only, language and limit (Skoolgrades data) |
| `chimein_get_rules` / `chimein_report_rules` / `chimein_report_event` | Shared community rules book: promo days, format, links, mentioning your own community, AI policy. Events: post_removed, flagged_ai, rate_limited, action_blocked, member_removed, warning_from_mod, promo_stayed_up. Community-level facts only; @handles and emails are scrubbed. Sharing is on by default |
| `chimein_check_draft` | Rules-only AI health check: stock phrases, dashes, lists, repeated phrasing, length compared with the thread, never-say words, the community's AI policy and events. Returns a level and a `line` with every reason (up to 6, then "+N more") plus "Cut ..." suggestions |
| `chimein_settings` | share_rules on or off |
| Admin (owners only) | `chimein_admin_grant` / `revoke` / `members` / `announce` / `rules` |

Daily caps per tool are in `DAILY_CAPS` (v4.js). VERSION and the date come from `CF_VERSION_METADATA` and show as "V x · Mon D YYYY" on the About page.

## How setup works (playbook)
- **First reply:** the cover card, then the About page (version, date, sections 1–4), then Let's set it up / I have a question.
- **Step 0:**
  - Check silently that the chat is in a project.
  - Start the notes with `chimein_notes`. Never mention folders.
  - Ask for the **Claude plan** with buttons (Pro / Max / Free / Not sure, then Max 5x or 20x) and apply its profile:

    | Plan | Outside groups per run | Threads per group | Max items |
    | --- | --- | --- | --- |
    | Free | 2, hand-run only (no scheduled tasks) | 1 | 5 |
    | Pro | 5 (3 if they use Claude heavily) | 1 | 8 |
    | Max 5x | 10 | 2 | 12 |
    | Max 20x | 15–20 | 3 | 20 |
    | Team / Enterprise | same as Pro | 1 | 8 |

  - Load Chrome.
- **Steps 1–3:**
  - Channels.
  - The account-risk message.
  - Business, plus every Skool or Facebook community they run (numbered list).
  - Themes.
  - "What kinds of other people's posts should I avoid?"
- **Step 4, communities:** numbered tables, never the button tool (it caps at 4 options). "Scan for more groups" runs 3–6 `find_communities` searches at 25 results each, plus Facebook and LinkedIn searches. Buttons: Sweep all recommended / I'll reply with numbers / Scan for more groups / I'll add groups myself. Rotation through `groups_per_run`, with the plan's number marked "(recommended)".
- **Steps 5–7:** daily options (DMs, drafts or notes, new-group suggestions, promo reminders, max items), voice from their own posts, rhythm (days and time).
- **Step 8:**
  - Create the scheduled task: "<Business> Chime In daily sweep", attached to the project.
  - **No folders, and not marked as needing local files.**
  - **Model always Sonnet on every plan**, read back after creating. If it isn't Sonnet: "Scheduled → task → Model → Sonnet → Save".
  - Prompt: "Run my Chime In daily sweep: call chimein_start from the Chime In connector and follow it, using my Chime In notes (space <space>)."
  - Show the daily-run checklist.
  - **First run from the Scheduled page, while they're at the computer:** "Click Scheduled → your task → Run now; click Allow if Claude asks." Setup waits for "It's running" and never runs the sweep in the setup chat instead.
  - Settings → Usage check after the first run.
- **Older setups:** a member set up before V 1.1 has `SOT.md` in the project folder. It's imported into the notes the first time an interactive chat finds it.

## Daily sweep (Part 3)
- **Start:** read the notes and post approved items first.
- **Scan:** home communities, DMs, a rotation of outside groups (`groups_per_run`, at most `threads_per_group` threads each, 7-day window), and promo opportunities by community rules.
- **Before showing anything:** every draft goes through `check_draft`. ONE list, then wait for the reply; post only approved items, one at a time.
- **Out of allowance:** save, send what's ready, note where it stopped. After twice in a week, suggest the next smaller setting.
- **Notes missing:** one plain line ("open your Chime In project and say Set up Chime In, or reply retry") and a push. Never folder jargon.
- **Commands:** "make Chime In lighter" steps the sweep down one notch. "I upgraded to Max" applies that plan's profile; the task stays on Sonnet.

## Usage (Claude plans)
Claude plans aren't measured in tokens: there's a 5-hour allowance plus a weekly cap, and Anthropic publishes no token figures. Measured estimate:

| Part of a sweep | Tokens |
| --- | --- |
| Loading | 20–30k |
| Each home community | 30–60k |
| DMs, per platform | 15–30k |
| Each outside group | 30–60k |
| Each draft | 3–5k |
| Each post | 5–10k |

A small sweep comes to about 300–600k tokens, and 10 groups to 500–900k, more in practice. On Pro that can be a large part of one 5-hour window. Sonnet plus the plan profiles keep it in range. The only real measure is Settings → Usage before and after a run.

## Updates to members
- **Playbook, About and VERSION changes** reach everyone on deploy, with nothing to do.
- **Tool-list or INSTRUCTIONS changes** change the tool hash. Each connection then gets the "⚠️ needs a quick refresh" notice (Settings → Connectors → Chime In → ⋯ → Refresh tools list, or Disconnect/Connect). It shows on `chimein_start` and at most every 6 hours on other Chime In calls, until they refresh.
- **What's new:** `chimein_admin_announce` adds lines to that notice. Posted 2 Dec: `an_d3qfuvsdmw` "No more folders" (needs_refresh).

## Demo reset
Skill `chime-in-demo-reset`: removes the demo's daily task and its notes, and leaves Christopher's own "Chime-In: Skool" and "Chime-In: Job Sweep" tasks alone. ⚠️ It still looks for local SOT/Drafts/History files. Update it to use `chimein_notes` list/delete. The shared rules book still holds the Skool communities from demo runs (there's no admin clear tool).

## Open items (in order)
1. **Christopher:** test V 1.1.0 end to end:
   - Delete the old demo task (it points at the old folder).
   - Fresh project → Set up Chime In.
   - Confirm there's no folder prompt, the task is on Sonnet, and Run now from Scheduled works.
   - Confirm the next morning's scheduled run.
2. **Christopher:** rotate RESEND_API_KEY, STRIPE_WEBHOOK_SECRET and ADMIN_KEY and store them as Secrets.
3. **Claude:** update the `chime-in-demo-reset` skill for connector notes.
4. **Decide / update copy:** notes (including drafts quoting DMs and other people's posts) are now stored on Dreamtech's Cloudflare D1. The landing page and any "your data stays in your project" wording must change. The landing page also still says "No DMs, ever", lists Reddit, and has old Activate/page links.
5. **Automatic access** for Tech Mastery Premium members (grants are manual now).
6. **Admin tool** to clear demo entries from the shared rules book.
7. **Skoolgrades repo:** commit the `chimein_find_communities` migrations (s734, s734b, s734c) and a §21 row.
8. **Project docs:** `chime-in/SPEC.md` and `SPEC-v0.2.md` describe old versions. This SOT supersedes them.

## Costs and trade-offs
- **Hosting:** Worker + D1 free tier. Notes are a few hundred KB per member at most.
- **Member cost:** their own Claude allowance (see Usage). Sonnet by default keeps daily runs affordable on Pro.
- **Privacy:** notes on the connector make scheduled runs reliable (no folder permissions) but mean Dreamtech holds members' drafts. `chimein_notes delete` removes a space.
- **Shared rules book:** community-level only, scrubbed, can be switched off per member.
- **Stripe:** about $2.60–3.20 per $79 charge; $0 Premium subscriptions cost nothing.

## How to change things
- **Edit and deploy** in `~/Downloads/chime-in`:
  ```
  cd ~/Downloads/chime-in && npx wrangler deploy && git add <files> && git commit -m "S### Chime In V x: ..." && git push
  ```
  Answer yes to the vars warning (keep_vars keeps them). Bump `VERSION` in `src/v4.js` on every member-visible change.
- **Playbook, About and cover:** `src/playbook.md`, `src/about.md`, `src/cover.js`. No member action needed.
- **Tools:** `src/v4.js` (and `src/index.js` for admin). Members get the refresh notice; post a What's new with `chimein_admin_announce`.
- **Switch the connector off for everyone:** `workers_dev = false`, then deploy.
- **Price:** new Stripe price + Payment Link → BUY_URL in the dashboard → check `/buy` → deactivate the old link → update the landing page.

## Changelog
| Date | Change |
| --- | --- |
| 2026-11-11 | Product shaped in chat: Socials concept → Chime In. |
| 2026-11-12 | v0 Worker built; pivot to v0.2 (connector only); OAuth email-code sign-in; Stripe $9, PREMIUM-CHIMEIN, landing page. |
| 2026-11-13 | v0.3: member page at /app; setup scans joined groups; ChatGPT CIMD fix (1a4e2905). |
| 2026-11-15 | Price $9 → $49. |
| 2026-12-01 | Price $49 → $79; landing page reworded. |
| 2026-12-01 | S734 rebuild as V 1.0: /app page and the plan/channel/item tools removed; playbook-in-chat + Skoolgrades community search + rules-only AI check + shared rules book; deployed with wrangler from GitHub CGW/chime-in. |
| 2026-12-01 | V 1.0.1–1.0.6: About page with version and date; MCP App cover card (white, animated hub); community tables with Scan for more and rotation (no 4-group cap); language filter; AI-check reasons; no folder-name prompt; "communities you run"; "posts to avoid". |
| 2026-12-01 | V 1.0.7: Claude-plan question up front with usage profiles; Settings → Usage check; "make Chime In lighter". |
| 2026-12-01 | V 1.0.8: daily task always on Sonnet, read back after creating. |
| 2026-12-02 | V 1.1.0 (1551f64b, a5f2628): the demo's first scheduled run failed on folder access (the test run had been done in the setup chat). Notes moved onto the connector (`chimein_notes`), no folders anywhere; setup ends with Run now from the Scheduled page. What's new alert an_d3qfuvsdmw. |
