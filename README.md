# Chime In connector (Cloudflare Worker `chime-in`)

v0.4 (S734). The member's plan, voice, rules and drafts live in their own Claude project (SOT.md, Drafts.md, History.md),
driven by the playbook this connector serves (`src/playbook.md`). The connector adds shared resources:

| Tool | What it does |
|---|---|
| `chimein_start` | Access check + the playbook (members with access only) |
| `chimein_find_communities` | Skool community search from Skoolgrades data (Supabase RPC `chimein_find_communities`, keyed) |
| `chimein_get_rules` / `chimein_report_rules` / `chimein_report_event` | Shared community rules book + monitoring (D1) |
| `chimein_check_draft` | AI health check, rules only, nothing stored |
| `chimein_settings` | share_rules on/off |
| `chimein_admin_*` | Dreamtech only: grant, revoke, members, announce, rules |

No AI model is called. Old v0.3 tables (brands, channels, items, web_sessions) are kept, unused.
`original-v0.3-worker.js.txt` is the v0.3 code pulled from Cloudflare on 2026-12-01, for reference.

Deploy: `npx wrangler deploy` (keeps dashboard vars; workers.dev stays off until switched on in the dashboard).
Secret needed once: `npx wrangler secret put SG_CHIMEIN_KEY`.
