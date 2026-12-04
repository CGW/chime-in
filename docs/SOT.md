# Chime In: Source of Truth (pointer)

Last updated: 3 Dec 2026, 17:00 Rome (S735)

**The full, current SOT lives in the Claude project "Dreamtech / Tech Mastery For Entrepreneurs", doc `chime-in/SOT.md`.** This repo copy is a pointer so the two can't drift apart. The Chrome Web Store sheet (every field, reviewer account, assets) is the project doc `chime-in/CWS-listing.md`.

## State at the end of S735 (3 Dec 2026)
- **Live** `chime-in` Worker: serving customers. Version unconfirmed (V 1.0.8 or 1.1.0); check with the live connector's `chimein_start` before promoting anything.
- **Beta** `chime-in-beta`: commit `743b030`, deployed. Extension-based flow (`/setup`, install page, Channels, Add to Claude), daily sweep rebuilt to match the "Chime-In: Skool" task, plan in 9 queries, completeness check, newly joined groups, hard rules check.
- **Extension 0.4.1** submitted to the Chrome Web Store on 3 Dec, 16:57 Rome, Unlisted, item ID `pcljlaeloeledcfelicfoopdpgebpgff`. Store package `dist/chime-in-ext-0.4.1-cws.zip`; assets in `dist/cws/`.
- **Tests:** `node --no-warnings --import ./test/register.mjs test/test.mjs` (58 server checks, Node 22.5+). Run before every beta deploy.

## Next
1. Wait for store approval, then set `EXT_STORE_URL` on the beta Worker.
2. Compare the 05:03 beta sweep with the 05:30 "Chime-In: Skool" list on the same model; approve from one list only.
3. Confirm the live version; then promote beta to live and switch the store listing's addresses to live.

## Changelog
| Date | Change |
| --- | --- |
| 2026-12-03 | S735: beta extension flow; sweep parity with "Chime-In: Skool"; server tests; extension 0.4.1 (working popup button); privacy page with Limited Use statement; submitted to the Chrome Web Store. Full SOT moved to the Claude project; this file is now a pointer. |
