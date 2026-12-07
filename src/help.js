// Plain-English help pages for members (S738, 7 Dec 2026).
// Written for someone who has never used Claude, a browser extension or a scheduled task.
// Chime In messages link here instead of explaining in shorthand, so the wording is ours, tested, and fixable
// without anyone re-installing anything. Rules: one action per step; say where on the screen it is and what it
// looks like; say what you should see afterwards; every step has an "if you don't see it" line.

const CLAUDE_EXT = "https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn";
const DESKTOP = "https://claude.com/download";

const step = (n, title, body, check, ifnot) => `<div class="hs"><div class="hn">${n}</div><div><h3>${title}</h3>${body}${check ? `<p class="ok">✅ ${check}</p>` : ""}${ifnot ? `<p class="if"><b>Don't see it?</b> ${ifnot}</p>` : ""}</div></div>`;

const WORDS = `<div class="words"><b>Two words used on this page</b><br>
<b>Chrome</b> is the web browser made by Google: the program you open to visit websites. Its icon is a round circle in red, yellow and green with a blue dot in the middle.<br>
<b>Extension</b> (also called an add-on) is a small helper you add to Chrome. Each one shows a tiny icon at the top right of Chrome, next to the bar where you type web addresses.</div>`;

export const HELP = {
  chrome: {
    title: "Add Claude to your Chrome",
    intro: "Each morning Chime In uses a free helper from Claude, called <b>Claude in Chrome</b>, to open your communities in your Chrome and read the new posts. You add it once, in about 3 minutes. It is made by Anthropic, the company behind Claude. It is a different helper from the Chime In one you already added.",
    steps: [
      ["Open Chrome", "<p>On a Mac: click the Chrome icon in the row of icons at the bottom of your screen. On Windows: click the Chrome icon in the bar at the bottom, or click Start and type <b>Chrome</b>.</p><p>Use the computer that is on in the morning, the one where your Claude app is.</p>", "A Chrome window is open.", "If you don't have Chrome, download it free at https://www.google.com/chrome and install it, then come back here."],
      ["Open the Claude page in the Chrome store", `<p>In Chrome, click this link: <a href="${CLAUDE_EXT}" target="_blank" rel="noopener">${CLAUDE_EXT}</a></p>`, "You see a page titled <b>Claude</b>, by <b>Anthropic</b>, with a large blue button on the right.", "If this page opened in Safari, Edge or another browser, copy the link, open Chrome, paste it into the bar at the top and press Enter."],
      ["Click “Add to Chrome”", "<p>Click the blue <b>Add to Chrome</b> button. A small box pops up at the top asking “Add Claude?”. Click <b>Add extension</b>.</p>", "The button now says <b>Remove from Chrome</b>, and Chrome may open a Claude welcome page.", "If the button already says <b>Remove from Chrome</b>, Claude is already added. Go to step 4."],
      ["Pin it so you can see it", "<p>Look at the top right of Chrome, just right of the bar where web addresses go. Click the small <b>jigsaw-puzzle-piece icon</b>. A list of your extensions opens. Next to <b>Claude</b>, click the <b>pin</b> (it looks like a little thumbtack).</p>", "A small Claude icon (an orange star shape) now sits at the top right of Chrome.", "If you don't see a puzzle piece, look for three small dots at the far top right, click them, then <b>Extensions</b> → <b>Manage Extensions</b>, and check that <b>Claude</b> is in the list with its switch turned blue."],
      ["Sign in to Claude in it", "<p>Click the small Claude icon at the top right of Chrome. A panel opens on the right side of Chrome. If it asks you to sign in, sign in with <b>the same email you use for Claude</b> (the one you used to set up Chime In).</p>", "The panel shows a message box where you could type to Claude. You can close the panel now.", "If it says your plan isn't supported, Claude in Chrome needs a paid Claude plan (Pro or Max). Check your plan at https://claude.ai/settings/billing."],
      ["Say yes when it asks for a site", "<p>The first time Chime In opens Skool, Facebook, Instagram or LinkedIn, Claude may show a box asking to <b>Allow</b> it to use that site. Click <b>Allow</b> (or <b>Always allow</b> if you see it). You only do this once per site.</p>", "", ""],
      ["Tell Chime In you're done", "<p>Go back to your Chime In chat in the Claude app and type <b>fix my daily run</b>. Chime In checks everything again and tells you in one line whether it works now.</p>", "You get a message starting with ✅.", "If you get ❌ again, open <a href=\"/help/daily-run\">the daily run checklist</a>."],
    ],
  },
  "daily-run": {
    title: "Your daily run didn't work: the 5 things to check",
    intro: "Chime In's daily run happens on your own computer, early in the morning, while you're asleep. For it to work, five things must be true at that moment. Go through them in order. Each takes under a minute.",
    steps: [
      ["Your computer is on and awake", "<p>Leave the computer on overnight and plugged in. It can have the screen off, but it must not go to sleep.</p><p>On a Mac: Apple menu (top left) → <b>System Settings</b> → <b>Battery</b> (or <b>Energy</b>) → turn on <b>Prevent automatic sleeping when the display is off</b> (on a laptop, this is under <b>Options…</b> and only works while plugged in).</p><p>On Windows: Start → <b>Settings</b> → <b>System</b> → <b>Power</b> → set <b>When plugged in, put my device to sleep after</b> to <b>Never</b>.</p>", "Your computer stays awake while plugged in.", "A laptop with the lid closed usually sleeps. Leave the lid open."],
      ["The Claude app is open (not claude.ai in a browser)", `<p>The <b>Claude app</b> is a program on your computer, with its own icon (an orange star shape). It is different from going to claude.ai in a browser. Chime In's daily run only works from the app.</p><p>Open it the way you open any program. Leave it open overnight (you can minimise it).</p>`, "You see the Claude window, and the top of the window does not show a web address.", `If you don't have it, download it free at <a href="${DESKTOP}" target="_blank" rel="noopener">${DESKTOP}</a>, install it, open it and sign in with your Claude email.`],
      ["Chrome is open", "<p>Open Chrome and leave it open overnight (you can minimise it). The daily run opens its own tabs in it and closes them when done.</p>", "", ""],
      ["Claude is added to your Chrome and signed in", `<p>Look at the top right of Chrome for a small orange Claude icon. If it isn't there, follow <a href="/help/chrome">Add Claude to your Chrome</a> (about 3 minutes).</p>`, "Clicking the Claude icon opens a panel that is signed in with your Claude email.", ""],
      ["You're signed in to your sites in Chrome", "<p>In Chrome, open each site Chime In uses (Skool, Facebook, Instagram, LinkedIn…) and check you're signed in to the account you want Chime In to use. Chime In never signs in for you.</p>", "Each site shows your own name or photo at the top.", ""],
      ["Tell Chime In to check again", "<p>In your Chime In chat in the Claude app, type <b>fix my daily run</b>. It runs a one-minute check and tells you in one line whether it works.</p>", "A message starting with ✅.", "Still ❌ after all five? Reply <b>help</b> in the Chime In chat, or post in the Tech Mastery community, and include the exact ❌ line."],
    ],
  },
  "create-run": {
    title: "Create your daily run",
    intro: "Your daily run is a task that Claude starts by itself every morning. Chime In creates it for you, but Claude asks you to confirm it once.",
    steps: [
      ["Be in the Claude app on your computer", `<p>The daily run has to be created from the <b>Claude app</b> on the computer that's on in the morning, not from claude.ai in a browser and not from your phone. The app has its own icon (an orange star shape). If you don't have it: <a href="${DESKTOP}" target="_blank" rel="noopener">${DESKTOP}</a>.</p><p>In the app, find your Chime In chat in the list of recent chats on the left and open it.</p>`, "The Chime In chat is open in the Claude app.", ""],
      ["Reply retry", "<p>Type <b>retry</b> in the message box at the bottom and press Enter.</p>", "", ""],
      ["Confirm the box that appears", "<p>A grey box appears in the chat titled <b>Scheduled task</b>, with the name of your daily run. If it has a button (for example <b>Schedule</b>, <b>Allow</b> or <b>Confirm</b>), click it. If it has no button, there's nothing to click: just wait.</p>", "A moment later Chime In says it's checking your daily run, then sends a line starting with ✅.", "If it asks you to reply <b>retry</b> again, check you are in the Claude app (step 1), then reply retry once more."],
    ],
  },
  extension: {
    title: "Connect the Chime In helper",
    intro: "The Chime In helper (an extension in Chrome) tells Chime In which accounts you're signed in to. It has to be connected to your Chime In account once.",
    steps: [
      ["Open your Chime In settings page in Chrome", `<p>In Chrome, go to your settings page: <a href="/account">/account</a> on this site. If it asks, enter your email and the code we email you.</p>`, "", ""],
      ["Click Connect", "<p>If the page shows a <b>Connect</b> button, click it. The page connects the helper by itself and shows your sites with a green “Ready”.</p>", "Your sites show “Ready as …” with your account name.", "If the page says the helper isn't installed, click the <b>Add to Chrome</b> button on it, then come back to this page."],
      ["Tell Chime In", "<p>Back in your Chime In chat in the Claude app, type <b>fix my daily run</b>.</p>", "", ""],
    ],
  },
};

export function helpBody(slug, origin) {
  const h = HELP[slug];
  if (!h) {
    const list = Object.entries(HELP).map(([k, v]) => `<li><a href="/help/${k}">${v.title}</a></li>`).join("");
    return { title: "Chime In help", html: `<h1>Chime In help</h1><ul class="big">${list}</ul>` };
  }
  const steps = h.steps.map((s, i) => step(i + 1, ...s)).join("");
  return { title: h.title, html: `<h1>${h.title}</h1><p class="big">${h.intro}</p>${slug === "chrome" || slug === "daily-run" ? WORDS : ""}${steps}<p class="m" style="margin-top:28px">Stuck? Reply <b>help</b> in your Chime In chat, or ask in the Tech Mastery community. Tell us which step and what you see.</p>` };
}

export const HELP_CSS = `.hs{display:flex;gap:16px;margin:22px 0;padding:18px;border:1px solid #e6e1d8;border-radius:14px;background:#fff}.hn{flex:0 0 36px;height:36px;border-radius:50%;background:#c2410c;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;font-size:18px}.hs h3{margin:4px 0 8px;font-size:20px}.hs p{font-size:17px;line-height:1.55;margin:6px 0}.ok{color:#166534}.if{color:#57534e}.words{background:#fdf6ec;border-radius:12px;padding:14px 16px;font-size:16px;line-height:1.6;margin:16px 0}`;
