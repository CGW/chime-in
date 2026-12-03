# Chime In extension (test build 0.1.0)

What this build does: the **install flow** only.
Install page → extension connects itself (no codes) → switch on channels (one permission prompt per site) → sign-in check → imports your Skool communities and Facebook groups → "You're all set".
Finding posts and posting come in the next build. The popup's **Find posts now** says so.

## Test it locally (nothing touches the live connector)

Everything below runs on your Mac. The extension already allows `http://localhost:8787`.

1. **Start the Worker locally** (Terminal, leave it running):
   ```
   cd ~/chime-in && npx wrangler dev
   ```
   It uses a local copy of the database and reads `.dev.vars` (already created, not committed).

2. **Load the extension**:
   - Open `chrome://extensions`, switch on **Developer mode** (top right).
   - Click **Load unpacked**, choose `~/chime-in/extension`.
   - Pin it (puzzle piece → pin).

3. **Get an install link** (second Terminal tab):
   ```
   curl -s -X POST localhost:8787/mcp -H "authorization: Bearer $(grep ADMIN_KEY .dev.vars | cut -d= -f2)" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"chimein_admin_extension","arguments":{"action":"link"}}}' | grep -o 'http://localhost:8787/install?t=[a-z0-9_]*' | head -1
   ```
   (run it from `~/chime-in`). Open the link in Chrome.

4. **Walk the flow**:
   - The page says "Extension found. Connecting…" and turns into the extension's setup page.
   - Switch on Skool → Chrome asks "Allow on skool.com?" → Allow → should say "Ready · found N communities".
   - Switch on Facebook → Allow → a Facebook tab opens in the background for a few seconds → "Ready · found N groups".
   - Switch on Instagram while signed out of it → should say you're not signed in, with Open Instagram + Recheck.
   - Continue → "You're all set" with the summary.
   - Click the toolbar icon → popup with your channels, run time, Find posts now.

5. **Check what the server stored**:
   ```
   curl -s -X POST localhost:8787/mcp -H "authorization: Bearer $(grep ADMIN_KEY .dev.vars | cut -d= -f2)" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"chimein_admin_extension","arguments":{"action":"status"}}}'
   ```

Edge cases worth trying:
- Open the same link twice → second time says the link has expired.
- Remove the extension, open a new link → install page shows the Load unpacked steps; load it → the open tab connects by itself.
- Open a link on your phone → "Open this on your computer".

**Logs:** `chrome://extensions` → Chime In → "service worker" (background), or right-click the setup page → Inspect.

## Before the Chrome Web Store
- Live was checked on 3 Dec: it runs V 1.0.8, the same as this repo (the SOT's V 1.1.0 / chimein_notes was never deployed).
- Set `EXT_STORE_URL` (Worker variable) to the store listing; the install page then shows **Add to Chrome**.
- Remove `http://localhost:8787/*` from `manifest.json` (host_permissions and content_scripts) and from `config.js`.
- Make `chimein_admin_extension` a member tool (`chimein_extension`), update the playbook Step 0, post a What's new.
