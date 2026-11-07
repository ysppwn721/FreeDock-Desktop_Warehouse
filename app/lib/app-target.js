'use strict';

// A package family + application id is stable across Store updates; exe paths are not.
function packagedAppId(value) {
  const text = String(value || '').trim().replace(/^shell:AppsFolder[\\/]/i, '');
  return /^[\w.-]+_[\w]+![\w.-]+$/.test(text) ? text : '';
}

function createAppTargetResolver({ fs, readShortcut, readIdentity, changed, log = () => {} }) {
  const cache = new Map();
  function resolve(file) {
    file = String(file || '');
    if (/\.exe$/i.test(file)) return { exe: fs.existsSync(file) ? file : '' };
    if (!/\.lnk$/i.test(file)) return { exe: '' };
    let signature;
    try { const stat = fs.statSync(file); signature = `${stat.mtimeMs}:${stat.size}`; }
    catch (_) { cache.delete(file); return { exe: '' }; }
    const previous = cache.get(file);
    if (previous && previous.signature === signature && Date.now() < previous.expires) return previous.target;
    let target = { exe: '', appId: '' };
    try {
      const link = readShortcut(file);
      if (/\.exe$/i.test(link.target) && fs.existsSync(link.target)) target.exe = link.target;
      target.appId = packagedAppId(link.appUserModelId) || packagedAppId(link.target);
      if (/[\\/]explorer\.exe$/i.test(link.target)) {
        const appId = packagedAppId(String(link.args || '').replace(/^"|"$/g, ''));
        if (appId) target = { exe: '', appId };
      }
    } catch (_) { /* PIDL-only links are not readable by Electron's IShellLink path API. */ }
    const record = { signature, target, expires: target.exe || target.appId ? Infinity : Date.now() + 60000 };
    cache.set(file, record);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    if (!target.exe && !target.appId) {
      // Isolate Shell COM from the persistent helper and UI. Cache pending and
      // negative reads too, so each Dock refresh cannot spawn another process.
      Promise.resolve().then(() => readIdentity(file)).then(identity => {
        if (cache.get(file) !== record) return;
        target.appId = packagedAppId(identity.appId) || packagedAppId(identity.parsing);
        if (target.appId) { record.expires = Infinity; log('shortcut app identity:', file, target.appId); changed(); }
      }).catch(error => log('shortcut identity failed:', file, error.message));
    }
    return target;
  }
  return { resolve, clear: () => cache.clear() };
}

module.exports = { packagedAppId, createAppTargetResolver };
