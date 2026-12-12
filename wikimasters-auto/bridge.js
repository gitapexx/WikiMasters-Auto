// WikiMasters Auto — relais entre le script de la page (content.js) et le service worker de l'extension.
const ALLOWED = ['ping', 'list', 'save', 'refresh', 'rename', 'remove', 'switch', 'clear', 'version', 'reload'];
window.addEventListener('message', (e) => {
  if (e.source !== window || !e.data || e.data.__wmAuto !== 'req') return;
  const { id, cmd, args } = e.data;
  if (!ALLOWED.includes(cmd)) return;
  try {
    chrome.runtime.sendMessage({ cmd, args }, (res) => {
      const err = chrome.runtime.lastError;
      window.postMessage({ __wmAuto: 'res', id, res: err ? { error: err.message } : res }, location.origin);
    });
  } catch (err) {
    window.postMessage({ __wmAuto: 'res', id, res: { error: 'extension rechargée : recharge la page' } }, location.origin);
  }
});
