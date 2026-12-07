// 0.7.0: the Channels screen lives on the Chime In site, so it can change without a new extension version.
// This page only forwards there (older links and the toolbar button open it).
chrome.runtime.sendMessage({ type: "channelsPage" }, (r) => {
  const url = (r && r.url) || "https://chime-in-beta.christopher-ee2.workers.dev/setup";
  location.replace(url + location.hash);
});
