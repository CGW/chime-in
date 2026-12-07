// Where the extension may talk to. The install page says which one it came from (data-api);
// anything not in this list is ignored, so a look-alike page can't pair the extension elsewhere.
export const APIS = ["https://chimein.dreamtechbff.com", "https://chime-in.christopher-ee2.workers.dev", "https://chime-in-beta.christopher-ee2.workers.dev"];
export const VERSION = chrome.runtime.getManifest().version;
export const HEARTBEAT_MINUTES = 360;
