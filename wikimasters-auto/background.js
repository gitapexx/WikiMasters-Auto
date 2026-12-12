// WikiMasters Auto — service worker : enregistre et restaure les sessions (cookies) de chaque compte.
// Les valeurs des cookies ne sont jamais renvoyées à la page : seules des actions (enregistrer, basculer, supprimer) sont exposées.

const DOMAIN = 'wiki-masters.com';

const urlFor = (c) => 'https://' + c.domain.replace(/^\./, '') + c.path;
const getAll = () => chrome.cookies.getAll({ domain: DOMAIN });

async function getAccounts() {
  const { accounts } = await chrome.storage.local.get('accounts');
  return accounts || {};
}
async function setAccounts(accounts) {
  await chrome.storage.local.set({ accounts });
}

async function snapshot() {
  const cookies = await getAll();
  return cookies.map((c) => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path, hostOnly: c.hostOnly,
    secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite, session: c.session, expirationDate: c.expirationDate,
  }));
}

async function clearAll() {
  const cookies = await getAll();
  await Promise.all(cookies.map((c) => chrome.cookies.remove({ url: urlFor(c), name: c.name }).catch(() => null)));
}

async function restore(cookies) {
  let ok = 0;
  for (const c of cookies) {
    const d = { url: urlFor(c), name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite };
    if (!c.hostOnly) d.domain = c.domain;
    if (!c.session && c.expirationDate) d.expirationDate = c.expirationDate;
    try { await chrome.cookies.set(d); ok++; } catch (e) { /* cookie ignoré */ }
  }
  return ok;
}

async function handle(cmd, args = {}) {
  const accounts = await getAccounts();
  switch (cmd) {
    case 'ping':
      return { ok: true };
    case 'version':
      return { version: chrome.runtime.getManifest().version };
    case 'reload':
      setTimeout(() => chrome.runtime.reload(), 100);
      return { ok: true };
    case 'list':
      return {
        accounts: Object.values(accounts)
          .map((a) => ({ userId: a.userId, name: a.name, savedAt: a.savedAt }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    case 'save': {
      if (!args.userId) return { error: 'compte non détecté' };
      const name = (args.name || '').trim() || (accounts[args.userId] && accounts[args.userId].name) || 'Compte';
      accounts[args.userId] = { userId: args.userId, name, cookies: await snapshot(), savedAt: Date.now() };
      await setAccounts(accounts);
      return { ok: true };
    }
    case 'refresh': {
      // met à jour la session d'un compte déjà enregistré (les jetons de connexion peuvent changer)
      const a = accounts[args.userId];
      if (!a) return { ok: false };
      a.cookies = await snapshot(); a.savedAt = Date.now();
      await setAccounts(accounts);
      return { ok: true };
    }
    case 'rename': {
      const a = accounts[args.userId];
      if (!a) return { error: 'compte inconnu' };
      a.name = (args.name || '').trim() || a.name;
      await setAccounts(accounts);
      return { ok: true };
    }
    case 'clear':
      // déconnexion locale : retire les cookies du site sans fermer la session côté serveur
      await clearAll();
      return { ok: true };
    case 'remove':
      delete accounts[args.userId];
      await setAccounts(accounts);
      return { ok: true };
    case 'switch': {
      const a = accounts[args.userId];
      if (!a) return { error: 'compte inconnu' };
      await clearAll();
      const n = await restore(a.cookies);
      return n ? { ok: true } : { error: 'aucun cookie restauré' };
    }
    default:
      return { error: 'commande inconnue' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const host = sender.url ? new URL(sender.url).hostname : '';
  if (!/(^|\.)wiki-masters\.com$/.test(host)) { sendResponse({ error: 'origine refusée' }); return false; }
  handle(msg && msg.cmd, msg && msg.args).then(sendResponse, (e) => sendResponse({ error: String(e && e.message || e) }));
  return true;
});
