// Cloud pilot (S756), dev only. Shows only in an unpacked copy (store copies have
// update_url), so it never reaches members. Saves this browser's Facebook and
// Instagram sign-in to a file on this computer, for a cloud-reader test on the
// owner's own account. Nothing is sent anywhere.
const box = document.getElementById('devtest');
if (box && !('update_url' in chrome.runtime.getManifest())) {
  box.hidden = false;
  const say = (t) => { document.getElementById('devmsg').textContent = t; };
  const SITES = [
    { key: 'facebook', origin: 'https://www.facebook.com/*', domain: 'facebook.com' },
    { key: 'instagram', origin: 'https://www.instagram.com/*', domain: 'instagram.com' },
  ];
  const same = { no_restriction: 'None', lax: 'Lax', strict: 'Strict' };
  document.getElementById('devsave').addEventListener('click', async () => {
    const ok = await chrome.permissions.request({ origins: SITES.map((s) => s.origin) }).catch(() => false);
    if (!ok) return say('Permission not given, nothing saved.');
    const cookies = [];
    const found = {};
    for (const s of SITES) {
      const list = await chrome.cookies.getAll({ domain: s.domain });
      found[s.key] = list.length;
      for (const c of list) cookies.push({
        name: c.name, value: c.value, domain: c.domain, path: c.path,
        expires: c.session ? -1 : Math.floor(c.expirationDate || -1),
        httpOnly: c.httpOnly, secure: c.secure, sameSite: same[c.sameSite] || 'Lax',
      });
    }
    const file = { saved_at: new Date().toISOString(), user_agent: navigator.userAgent, cookies };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    a.download = 'chimein-cloud-test-signin.json';
    a.click();
    say(`Saved to Downloads: Facebook ${found.facebook}, Instagram ${found.instagram} items. Delete it after the test.`);
  });
}
