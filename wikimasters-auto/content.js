// ==UserScript==
// @name         WikiMasters Auto
// @namespace    https://github.com/Adonis-R
// @version      1.10.3
// @description  Ouvre les paquets et trie la collection WikiMasters en un clic (défausse via l'API, vente du top 5, pause pendant la vérification Cloudflare).
// @match        https://www.wiki-masters.com/*
// @match        https://wiki-masters.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__wmAutoLoaded) return;
  window.__wmAutoLoaded = true;

  // ---------------------------------------------------------------------------
  // RÉGLAGES — modifie ces valeurs à ta guise
  // ---------------------------------------------------------------------------
  const CONFIG = {
    MIN_PRICE: 10,              // valeur par défaut (modifiable dans le panneau, section Réglages)
    TOP_N: 5,                   // valeur par défaut (modifiable dans le panneau, section Réglages)
    SELL_DURATION: '3 h',       // durée par défaut des enchères (modifiable dans le panneau)
    CAPTCHA_NOTIFY_AFTER: 4000, // ms : si la vérification dure plus longtemps, il y a une case à cocher -> notification
    AUTO_MIN_PACKS: 10,         // mode Auto : lance la session quand il y a au moins ce nombre de paquets
    AUTO_CHECK_EVERY: 60000,    // mode Auto : vérification toutes les 60 s
    DISCARD_BATCH: 50,          // nombre de cartes envoyées par requête de défausse
  };

  // ---------------------------------------------------------------------------
  // Outils
  // ---------------------------------------------------------------------------
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem('wmAuto.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem('wmAuto.' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } },
  };
  const settings = () => {
    const protect = {};
    ['L', 'UR', 'SR', 'R', 'PC', 'C'].forEach((r) => { protect[r] = store.get('protect.' + r, false); });
    const num = (k, d) => { const v = Number(store.get(k, d)); return Number.isFinite(v) && v >= 0 ? v : d; };
    return { minPrice: num('minPrice', CONFIG.MIN_PRICE), topN: num('topN', CONFIG.TOP_N), discNoPrice: store.get('discNoPrice', true), protect };
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const T = () => document.body.innerText;
  const B = () => [...document.querySelectorAll('button')].filter((b) => !b.closest('#wm-auto'));
  const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const titles = () => [...document.querySelectorAll('h2,h3,h4')].filter((h) => !h.closest('#wm-auto'));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const key = (c) => c.t + '|' + c.r;
  const RARITIES = ['L', 'UR', 'SR', 'R', 'PC', 'C'];

  async function wait(fn, max = 5000, step = 100) {
    const end = Date.now() + max;
    while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(step); }
    return null;
  }

  let running = false;
  let stopReq = false;
  class Stop extends Error {}
  const check = () => { if (stopReq) throw new Stop('stop'); };

  // ---------------------------------------------------------------------------
  // Notifications et vérification Cloudflare
  // ---------------------------------------------------------------------------
  let audioCtx = null;
  function unlockAudio() {
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch (e) { /* ignore */ }
  }
  function beep() {
    try {
      unlockAudio();
      [0, 0.45].forEach((t) => {
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audioCtx.destination);
        o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + 0.3);
      });
    } catch (e) { /* ignore */ }
  }
  function askNotifPermission() {
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* ignore */ }
  }
  const baseTitle = document.title;
  const NOTIF_DEFAULTS = { captcha: true, highs: true, end: true, error: true };
  function notifOn(kind) { return store.get('notif.' + kind, NOTIF_DEFAULTS[kind] !== false); }
  function notify(title, body, kind = 'captcha') {
    if (!notifOn(kind)) return null;
    if (kind === 'captcha') { beep(); document.title = '⚠ ' + title; }
    try {
      if ('Notification' in window && Notification.permission === 'granted') {
        const n = new Notification(title, { body, requireInteraction: kind === 'captcha' || kind === 'highs' });
        n.onclick = () => { window.focus(); n.close(); };
        return n;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  const captchaOn = () => /Vérification rapide/.test(T());
  async function handleCaptcha() {
    if (!captchaOn()) return false;
    status('Vérification Cloudflare : pause…');
    panel.classList.add('alert');
    const t0 = Date.now();
    let notif = null; let notified = false;
    while (captchaOn()) {
      check();
      if (!notified && Date.now() - t0 > CONFIG.CAPTCHA_NOTIFY_AFTER) {
        notified = true;
        status('Case à cocher : clique sur « Vérifiez que vous êtes humain »');
        notif = notify('WikiMasters : case à cocher', 'Coche la case de vérification, le script reprendra tout seul.', 'captcha');
      }
      if (Date.now() - t0 > 15 * 60000) throw new Error('vérification non validée après 15 min');
      await sleep(400);
    }
    try { if (notif) notif.close(); } catch (e) { /* ignore */ }
    document.title = baseTitle;
    panel.classList.remove('alert');
    status('Vérification passée, reprise…');
    await sleep(500);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Navigation (liens du menu = pas de rechargement de page)
  // ---------------------------------------------------------------------------
  async function go(path) {
    if (location.pathname === path) return;
    const a = document.querySelector(`a[href="${path}"]`);
    if (!a) throw new Error('lien ' + path + ' introuvable');
    a.click();
    if (!(await wait(() => location.pathname === path, 8000))) throw new Error('navigation vers ' + path + ' impossible');
    await sleep(300);
  }

  // ---------------------------------------------------------------------------
  // Ouverture des paquets
  // ---------------------------------------------------------------------------
  const inPack = () => /Carte\s*\d\s*\/\s*5/.test(T());
  const packsLeft = () => { const m = T().match(/(\d+)\s*\/\s*10/); return m ? +m[1] : null; };
  function readCard() {
    const b = [...document.querySelectorAll('div')].find((e) => e.children.length === 0 && RARITIES.includes(e.textContent.trim()) && /top-2 left-2/.test(e.className) && !e.closest('#wm-auto'));
    const t = titles().map((e) => e.textContent.trim()).filter((s) => s && !/Ouvrir un paquet|Vérification/.test(s)).join(' | ');
    return { r: b ? b.textContent.trim() : '?', t };
  }
  async function readPack() {
    const cards = [];
    for (let c = 0; c < 5; c++) {
      check();
      await wait(() => { const x = readCard(); return x.t && x.r !== '?'; }, 1500);
      const cur = +((T().match(/Carte\s*(\d)\s*\/\s*5/) || [])[1] || 0);
      cards.push(readCard());
      const btns = B();
      const enc = btns.find((b) => /Encore \d cartes?/.test(b.textContent));
      if (!enc) break;
      btns[btns.indexOf(enc) - 1].click();
      await wait(() => new RegExp('Carte\\s*' + (cur + 1) + '\\s*/').test(T()), 2000);
      await sleep(100);
    }
    await wait(() => B().some((b) => txt(b) === 'Continuer'), 2000);
    const cont = B().find((b) => txt(b) === 'Continuer');
    if (cont) { cont.click(); await wait(() => !inPack(), 3000); await sleep(300); }
    return cards;
  }
  async function pullAll(session) {
    await go('/pulls');
    await wait(() => packsLeft() !== null || inPack(), 8000);
    for (let guard = 0; guard < 80; guard++) {
      check();
      if (await handleCaptcha()) continue;
      if (inPack()) {
        session.packs.push(await readPack());
        status(`Paquet ${session.packs.length} ouvert (${packsLeft() ?? '?'} restants)`);
        continue;
      }
      if (!packsLeft()) break;
      const ob = B().find((b) => b.querySelector('img[alt="Ouvrir un paquet"]'));
      if (!ob || ob.disabled) { await sleep(1500); continue; }
      ob.click();
      await wait(() => inPack() || captchaOn(), 6000);
      await sleep(150);
    }
  }

  // ---------------------------------------------------------------------------
  // Collection : lecture des cartes (via React), pages
  // ---------------------------------------------------------------------------
  function info(h) {
    const k = Object.keys(h).find((x) => x.startsWith('__reactFiber'));
    let f = k ? h[k] : null; let p = null;
    while (f) {
      if (!p && f.memoizedProps && f.memoizedProps.card && f.memoizedProps.card.id) p = f.memoizedProps;
      else if (p && f.key) return { p, uid: f.key };
      f = f.return;
    }
    return p ? { p, uid: null } : null;
  }
  const firstT = () => (titles()[0] ? titles()[0].textContent : '');
  async function toPage1() {
    for (let i = 0; i < 30; i++) {
      const p = B().find((b) => /Précédent/.test(txt(b)));
      if (!p || p.disabled) break;
      const f = firstT(); p.click(); await wait(() => firstT() !== f, 4500, 150);
    }
    await sleep(300);
  }
  async function nextPage() {
    const nx = B().find((b) => /Suivant/.test(txt(b)));
    if (!nx || nx.disabled) return false;
    const f = firstT(); nx.click();
    await wait(() => firstT() !== f, 4500, 150);
    await sleep(250);
    return true;
  }
  async function forEachPage(fn) {
    await toPage1();
    for (let pg = 0; pg < 60; pg++) {
      check();
      if ((await fn()) === 'stop') return;
      if (!(await nextPage())) break;
    }
  }
  async function openCollection() {
    await go('/collection');
    await wait(() => titles().some((h) => info(h)), 10000);
    await sleep(400);
  }

  // ---------------------------------------------------------------------------
  // Tri : relevé des prix et calcul
  // ---------------------------------------------------------------------------
  async function scan() {
    await openCollection();
    const cards = {}; const price = {};
    await forEachPage(async () => {
      const items = [];
      for (const h of titles()) {
        const x = info(h); if (!x) continue;
        const p = x.p;
        let el = h; let fav = false;
        for (let i = 0; i < 8 && el; i++) {
          const b = el.querySelector && el.querySelector('button[aria-label*="favoris"]');
          if (b) { fav = /^Retirer des favoris/.test(b.getAttribute('aria-label')); break; }
          el = el.parentElement;
        }
        items.push({ id: p.card.id, r: p.card.rarity, t: p.card.wikipedia_title, tags: (p.tags || []).length, pend: !!p.pendingTradeLabel, fav });
      }
      await Promise.all(items.map(async (it) => {
        const k = it.id + '|' + it.r; if (k in price) return;
        try {
          const j = await (await fetch('/api/marketplace/cards/' + it.id + '/price-history')).json();
          const w = j && j.by_rarity && j.by_rarity[it.r] && j.by_rarity[it.r].weekly;
          const last = w && w.length ? w[w.length - 1] : null;
          price[k] = last ? Math.round(last.avg) : null;
        } catch (e) { price[k] = 'err'; }
      }));
      for (const it of items) { it.p = price[it.id + '|' + it.r]; cards[key(it)] = it; }
      status(`Relevé des prix : ${Object.keys(cards).length} cartes`);
    });
    const all = Object.values(cards);
    const ok = all.filter((c) => !c.fav && !c.tags && !c.pend && c.p !== 'err');
    const cfg = settings();
    const candidates = ok.filter((c) => typeof c.p === 'number' && c.p >= cfg.minPrice).sort((a, b) => b.p - a.p);
    const top = candidates.slice(0, cfg.topN);
    const topK = new Set(top.map(key));
    const disc = ok.filter((c) => !topK.has(key(c)) && !cfg.protect[c.r]
      && ((c.p === null && cfg.discNoPrice) || (typeof c.p === 'number' && c.p < cfg.minPrice)));
    return { all, ok, candidates, top, disc, errors: all.filter((c) => c.p === 'err').length };
  }

  // ---------------------------------------------------------------------------
  // Défausse via l'API du site
  // ---------------------------------------------------------------------------
  async function discard(disc, dry) {
    if (!disc.length) return 0;
    const S = new Set(disc.map(key));
    const sent = new Set();
    let total = 0;
    for (let round = 0; round < 6; round++) {
      check();
      const ids = new Set();
      await forEachPage(async () => {
        for (const h of titles()) {
          const x = info(h);
          if (x && x.uid && !sent.has(x.uid) && S.has(x.p.card.wikipedia_title + '|' + x.p.card.rarity)) ids.add(x.uid);
        }
      });
      if (!ids.size) break;
      if (dry) return ids.size;
      ids.forEach((i) => sent.add(i));
      const list = [...ids];
      for (let i = 0; i < list.length; i += CONFIG.DISCARD_BATCH) {
        check();
        const chunk = list.slice(i, i + CONFIG.DISCARD_BATCH);
        const r = await fetch('/api/user-cards/bulk-discard', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_ids: chunk }),
        });
        let body = ''; try { body = await r.text(); } catch (e) { /* ignore */ }
        let j = {}; try { j = JSON.parse(body); } catch (e) { /* ignore */ }
        if (!r.ok) throw new Error('défausse refusée (HTTP ' + r.status + (j.error ? ' : ' + j.error : '') + ') après ' + total + ' cartes');
        total += typeof j.discarded_count === 'number' ? j.discarded_count : chunk.length;
        status(`Défausse : ${total} cartes`);
        await sleep(400);
      }
      await sleep(1200);
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Vente du top 5
  // ---------------------------------------------------------------------------
  async function salesSlots() {
    await go('/marketplace');
    const m = await wait(() => T().match(/Mes ventes\s*\((\d+)\s*\/\s*(\d+)\)/), 8000);
    return m ? { used: +m[1], max: +m[2] } : null;
  }
  async function closeModals() {
    for (let i = 0; i < 3; i++) {
      const a = B().find((b) => txt(b) === 'Annuler');
      const f = document.querySelector('button[aria-label="Fermer"]');
      if (a) { a.click(); await sleep(400); } else if (f) { f.click(); await sleep(400); } else break;
    }
  }
  async function findCard(title) {
    let found = null;
    await forEachPage(async () => {
      const h = titles().find((x) => x.textContent.trim() === title);
      if (h) { found = h; return 'stop'; }
    });
    return found;
  }
  async function sellOne(c, dry, duration) {
    const h = await findCard(c.t);
    if (!h) return 'introuvable';
    h.click();
    const m = await wait(() => B().find((b) => /Mettre aux enchères/.test(txt(b))), 3000);
    if (!m) { await closeModals(); return 'pas de bouton (verrouillée ?)'; }
    m.click();
    const d = await wait(() => B().find((b) => txt(b) === duration), 3000);
    await sleep(250);
    const inp = [...document.querySelectorAll('input')].find((i) => /^\d+$/.test(i.value) && !i.closest('#wm-auto'));
    const v = inp ? +inp.value : null;
    if (!d) { await closeModals(); return 'durée ' + duration + ' introuvable'; }
    if (v !== c.p) { await closeModals(); return 'prix pré-rempli ' + v + ' ≠ ' + c.p; }
    if (dry) { await closeModals(); return 'ok'; }
    d.click(); await sleep(250);
    const l = B().find((b) => txt(b) === "Lancer l'enchère");
    if (!l) { await closeModals(); return 'bouton « Lancer l\'enchère » absent'; }
    l.click(); await sleep(1500);
    const f = document.querySelector('button[aria-label="Fermer"]');
    if (f) { f.click(); await sleep(400); }
    return 'ok';
  }
  async function sell(s, dry, duration) {
    const res = { sold: [], failed: [], slots: null };
    if (!s.candidates.length) return res;
    const slots = await salesSlots();
    res.slots = slots;
    if (!slots) { res.failed.push({ t: '—', why: 'compteur « Mes ventes » introuvable' }); return res; }
    let free = slots.max - slots.used;
    if (dry && free <= 0) free = 1; // en simulation, teste quand même le parcours de vente sur une carte
    if (free <= 0) return res;
    await openCollection();
    const topN = settings().topN;
    if (!topN) return res;
    for (const c of s.candidates.slice(0, topN + 5)) {
      if (res.sold.length >= topN) break;
      if (free <= 0) break;
      check();
      status(`Vente : ${c.t}…`);
      const why = await sellOne(c, dry, duration);
      if (why === 'ok') { res.sold.push(c); free--; } else res.failed.push({ t: c.t, why });
    }
    return res;
  }

  // ---------------------------------------------------------------------------
  // Session complète
  // ---------------------------------------------------------------------------
  const getActs = () => ({ open: store.get('act.open', true), sort: store.get('act.sort', true), sell: store.get('act.sell', true) });
  async function run(opts = {}) {
    if (running) return null;
    const acts = opts.acts || getActs();
    if (!acts.open && !acts.sort && !acts.sell) { status('Coche au moins une action.'); return null; }
    const duration = store.get('duration', CONFIG.SELL_DURATION);
    if (!store.get('job', null)) clearLog();
    running = true; stopReq = false; refresh();
    const dry = store.get('dry', false);
    const session = { packs: [] };
    const accountId = currentUserId();
    const rep = { date: new Date().toLocaleString('fr-FR'), acts, dry, duration, account: accountId ? accName(accountId) : null };
    try {
      if (acts.open) {
        status('Ouverture des paquets…');
        await pullAll(session);
        rep.packsLeft = packsLeft();
      }
      if (acts.sort || acts.sell) {
        status('Relevé des prix…');
        const s = await scan();
        rep.errors = s.errors;
        if (acts.sort) {
          status(`Défausse de ${s.disc.length} cartes…`);
          rep.discarded = await discard(s.disc, dry);
        }
        let sales = { sold: [], failed: [], slots: null };
        if (acts.sell) {
          sales = await sell(s, dry, duration);
          rep.sold = sales.sold.map((c) => ({ t: c.t, r: c.r, p: c.p }));
          rep.failed = sales.failed;
          rep.slots = sales.slots;
        }
        if (acts.open) {
          const byKey = new Map(s.all.map((c) => [key(c), c]));
          const discK = new Set(acts.sort ? s.disc.map(key) : []);
          const soldK = new Set(sales.sold.map(key));
          const seen = new Set();
          rep.kept = session.packs.flat().filter((c) => {
            const k = key(c); const x = byKey.get(k);
            if (!x || seen.has(k)) return false; seen.add(k);
            return !x.fav && !x.tags && !x.pend && !discK.has(k) && !soldK.has(k);
          }).map((c) => ({ t: c.t, r: c.r, p: byKey.get(key(c)).p }));
        }
      } else if (acts.open) {
        rep.packs = session.packs;
      }
      status(dry ? 'Simulation terminée.' : 'Terminé.');
    } catch (e) {
      if (e instanceof Stop) { status('Arrêté.'); rep.stopped = true; } else { status('Erreur : ' + e.message); rep.error = e.message; console.error('[WikiMasters Auto]', e); }
    } finally {
      rep.opened = session.packs.length;
      rep.highs = session.packs.flat().filter((c) => c.r === 'UR' || c.r === 'L');
      if (acts.open && !rep.packs && !rep.kept) rep.packs = session.packs;
      document.title = baseTitle;
      panel.classList.remove('alert');
      store.set('lastReport', rep);
      if (accountId) {
        const reps = store.get('reports', {}); reps[accountId] = rep; store.set('reports', reps);
      }
      const hist = store.get('history', []);
      hist.unshift({ date: rep.date, account: rep.account || '—', summary: summary(rep), dry, rep });
      store.set('history', hist.slice(0, 30));
      log('Résumé : ' + summary(rep));
      if (rep.highs && rep.highs.length) notify('WikiMasters : ' + rep.highs.map((c) => c.r).join(', ') + ' obtenue !', (rep.account ? rep.account + ' : ' : '') + rep.highs.map((c) => c.r + ' ' + c.t).join(', '), 'highs');
      if (rep.error) notify('WikiMasters : erreur', (rep.account ? rep.account + ' : ' : '') + rep.error, 'error');
      else if (!store.get('job', null) && !rep.stopped) notify('WikiMasters Auto', 'Session terminée : ' + summary(rep), 'end');
      running = false; refresh(); renderAccounts(); renderHistory();
    }
    return rep;
  }
  function summary(r) {
    if (r.error) return 'erreur : ' + r.error;
    const p = [];
    if (r.acts && r.acts.open) p.push((r.opened || 0) + ' paquets');
    if (r.highs && r.highs.length) p.push(r.highs.map((c) => c.r + ' ' + c.t).join(', '));
    if (r.discarded != null) p.push(r.discarded + ' défaussées');
    if (r.sold) p.push(r.sold.length + ' en vente' + (r.slots && r.slots.used >= r.slots.max && !r.sold.length ? ' (5/5)' : ''));
    if (r.stopped) p.push('arrêté');
    return (r.dry ? 'simulation : ' : '') + (p.join(', ') || 'rien à faire');
  }

  // ---------------------------------------------------------------------------
  // Multicompte : sessions enregistrées par l'extension (cookies), jamais les mots de passe
  // ---------------------------------------------------------------------------
  let reqId = 0; const pending = {};
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__wmAuto !== 'res') return;
    const cb = pending[e.data.id]; if (cb) { delete pending[e.data.id]; cb(e.data.res || {}); }
  });
  function bg(cmd, args) {
    return new Promise((resolve) => {
      const id = ++reqId; pending[id] = resolve;
      window.postMessage({ __wmAuto: 'req', id, cmd, args }, location.origin);
      setTimeout(() => { if (pending[id]) { delete pending[id]; resolve({ error: 'extension injoignable' }); } }, 8000);
    });
  }
  function currentUserId() {
    const el = document.querySelector('a[href="/collection"]');
    if (!el) return null;
    const k = Object.keys(el).find((x) => x.startsWith('__reactFiber'));
    let f = k ? el[k] : null;
    for (let n = 0; f && n < 400; n++, f = f.return) {
      const pr = f.memoizedProps;
      if (pr && typeof pr === 'object' && typeof pr.userId === 'string' && pr.userId) return pr.userId;
    }
    return null;
  }
  let accounts = []; let bgOk = false;
  const accName = (id) => (accounts.find((a) => a.userId === id) || {}).name || (id ? 'compte ' + id.slice(0, 6) : '?');
  const isActive = (id) => store.get('accSel', {})[id] !== false;
  function ordered() {
    const order = store.get('accOrder', []);
    const pos = (id) => { const i = order.indexOf(id); return i < 0 ? 1e6 : i; };
    return [...accounts].sort((a, b) => pos(a.userId) - pos(b.userId) || a.name.localeCompare(b.name));
  }
  async function loadAccounts() {
    const r = await bg('list');
    bgOk = !r.error; accounts = r.accounts || [];
    renderAccounts();
  }
  function renderAccounts() {
    const box = $('.accs');
    if (!bgOk) {
      box.innerHTML = '<div class="muted">Multicompte disponible uniquement avec l\'extension Chrome (pas avec Tampermonkey).</div>';
      ['saveacc', 'addacc', 'all'].forEach((a) => { $(`[data-a="${a}"]`).disabled = true; });
      return;
    }
    const cur = currentUserId(); const reps = store.get('reports', {});
    const busy = running || !!store.get('job', null);
    const list = ordered();
    box.innerHTML = list.length ? list.map((a) => {
      const r = reps[a.userId];
      return `<div class="acc" draggable="true" data-id="${esc(a.userId)}">`
        + `<div class="accl"><span class="grip" title="Glisser pour réordonner">⋮⋮</span>`
        + `<label class="sw" title="Activé pour « Comptes activés » et le mode Auto"><input type="checkbox" data-acc="${esc(a.userId)}" ${isActive(a.userId) ? 'checked' : ''}><span></span></label>`
        + `<span class="nm" title="Double-clic pour renommer">${esc(a.name)}</span>`
        + (a.userId === cur ? '<span class="tag">connecté</span>' : `<button class="sm" data-sw="${esc(a.userId)}" ${busy ? 'disabled' : ''}>Basculer</button>`)
        + `<button class="x" data-del="${esc(a.userId)}" title="Oublier ce compte">✕</button></div>`
        + (r ? `<div class="muted">${esc(r.date)} — ${esc(summary(r))}</div>` : '') + '</div>';
    }).join('') : '<div class="muted">Aucun compte enregistré.</div>';
    box.querySelectorAll('[data-acc]').forEach((cb) => cb.addEventListener('change', () => {
      const sa = store.get('accSel', {}); sa[cb.dataset.acc] = cb.checked; store.set('accSel', sa);
    }));
    box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Oublier le compte « ' + accName(b.dataset.del) + ' » ?')) return;
      await bg('remove', { userId: b.dataset.del }); loadAccounts();
    }));
    box.querySelectorAll('[data-sw]').forEach((b) => b.addEventListener('click', () => switchTo(b.dataset.sw)));
    box.querySelectorAll('.nm').forEach((el) => el.addEventListener('dblclick', async () => {
      const id = el.closest('.acc').dataset.id;
      const name = prompt('Nouveau nom :', accName(id));
      if (name === null || !name.trim()) return;
      await bg('rename', { userId: id, name }); loadAccounts();
    }));
    // glisser-déposer pour l'ordre de passage
    let dragId = null;
    box.querySelectorAll('.acc').forEach((row) => {
      row.addEventListener('dragstart', (e) => { dragId = row.dataset.id; row.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; });
      row.addEventListener('dragend', () => { row.classList.remove('drag'); box.querySelectorAll('.acc').forEach((r) => r.classList.remove('over')); });
      row.addEventListener('dragover', (e) => { e.preventDefault(); box.querySelectorAll('.acc').forEach((r) => r.classList.toggle('over', r === row && r.dataset.id !== dragId)); });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const ids = ordered().map((x) => x.userId);
        const from = ids.indexOf(dragId); const to = ids.indexOf(row.dataset.id);
        if (from < 0 || to < 0 || from === to) return;
        ids.splice(to, 0, ids.splice(from, 1)[0]);
        store.set('accOrder', ids); renderAccounts();
      });
    });
    ['saveacc', 'addacc'].forEach((a) => { $(`[data-a="${a}"]`).disabled = busy; });
    $('[data-a="all"]').disabled = busy || !list.some((a) => isActive(a.userId));
  }
  async function switchTo(id) {
    if (running || store.get('job', null)) { status('Attends la fin de la session en cours.'); return; }
    const cur = currentUserId();
    if (cur === id) return;
    if (cur && !accounts.some((a) => a.userId === cur)) {
      if (!confirm('Le compte connecté n\'est pas enregistré : sa session sera perdue. L\'enregistrer d\'abord ?')) return;
      if (!(await saveCurrent())) return;
    } else if (cur) {
      await bg('refresh', { userId: cur });
    }
    status('Changement de compte : ' + accName(id) + '…');
    const r = await bg('switch', { userId: id });
    if (r.error) { status('Erreur : ' + r.error); return; }
    location.reload();
  }
  function renderHistory() {
    const h = store.get('history', []);
    $('.hist').innerHTML = h.length ? h.map((x) => `<details><summary><span class="muted">${esc(x.date)}</span> <b>${esc(x.account)}</b><br>${esc(x.summary)}</summary>${x.rep ? '<div class="body">' + reportHtml(x.rep) + '</div>' : ''}</details>`).join('') : '<div class="muted">Aucune session.</div>';
  }
  async function saveCurrent() {
    const id = currentUserId();
    if (!id) { status('Compte connecté introuvable : recharge la page.'); return false; }
    const known = accounts.find((a) => a.userId === id);
    const name = prompt('Nom de ce compte :', known ? known.name : '');
    if (name === null) return false;
    const r = await bg('save', { userId: id, name });
    status(r.error ? 'Erreur : ' + r.error : 'Compte « ' + (name.trim() || accName(id)) + ' » enregistré.');
    await loadAccounts();
    return !r.error;
  }
  async function addAccount() {
    const id = currentUserId();
    if (id && !accounts.some((a) => a.userId === id)) {
      if (!confirm('Le compte connecté n\'est pas encore enregistré. L\'enregistrer d\'abord ?')) return;
      if (!(await saveCurrent())) return;
    } else if (id) {
      await bg('refresh', { userId: id });
    }
    alert('Tu vas être déconnecté localement (sans fermer la session du compte actuel).\nConnecte-toi au nouveau compte, puis clique sur « Enregistrer l’actuel ».');
    const r = await bg('clear');
    if (r.error) { status('Erreur : ' + r.error); return; }
    location.href = '/';
  }

  // Tâche multicompte : survit aux rechargements de page (changement de session)
  async function startAll(opts = {}) {
    if (running || store.get('job', null)) return;
    await loadAccounts();
    const queue = ordered().filter((a) => isActive(a.userId)).map((a) => a.userId);
    if (!queue.length) { status('Active au moins un compte.'); return; }
    const acts = getActs();
    if (!acts.open && !acts.sort && !acts.sell) { status('Coche au moins une action.'); return; }
    const home = currentUserId();
    if (home && !accounts.some((a) => a.userId === home)) {
      status('Enregistre d\'abord le compte connecté, sinon sa session serait perdue.'); return;
    }
    stopReq = false;
    clearLog();
    store.set('job', { queue, i: 0, home, acts, auto: !!opts.auto, started: Date.now(), switchedTo: null, returning: false });
    log(opts.auto ? 'Auto : tour des comptes activés' : 'Tour des comptes activés');
    renderAccounts();
    await continueJob();
  }
  function jobReport(userId, rep) {
    const reps = store.get('reports', {}); reps[userId] = rep; store.set('reports', reps);
    const hist = store.get('history', []);
    hist.unshift({ date: rep.date, account: accName(userId), summary: summary(rep), rep });
    store.set('history', hist.slice(0, 30));
    log(accName(userId) + ' : ' + summary(rep));
    if (rep.error) notify('WikiMasters : erreur', accName(userId) + ' : ' + rep.error, 'error');
  }
  async function continueJob() {
    const job = store.get('job', null);
    if (!job || running) return;
    if (stopReq) { store.set('job', null); status('Arrêté.'); renderAccounts(); return; }
    const cur = currentUserId();
    if (job.i >= job.queue.length) {
      if (job.home && cur !== job.home && !job.returning) {
        if (cur && accounts.some((a) => a.userId === cur)) await bg('refresh', { userId: cur });
        job.returning = true; store.set('job', job);
        status('Retour sur ' + accName(job.home) + '…');
        const r = await bg('switch', { userId: job.home });
        if (!r.error) { location.href = '/pulls'; return; }
      }
      store.set('job', null);
      status(job.home && cur !== job.home && job.returning ? 'Terminé, mais le retour sur ' + accName(job.home) + ' a échoué.' : 'Tous les comptes : terminé.');
      renderAccounts(); renderHistory(); refresh();
      notifyEnd();
      return;
    }
    const target = job.queue[job.i];
    if (cur !== target) {
      if (job.switchedTo === target) {
        jobReport(target, { date: new Date().toLocaleString('fr-FR'), error: 'session expirée : reconnecte-toi puis « Enregistrer l’actuel »' });
        job.i++; job.switchedTo = null; store.set('job', job);
        return continueJob();
      }
      if (cur && accounts.some((a) => a.userId === cur)) await bg('refresh', { userId: cur });
      status('Changement de compte : ' + accName(target) + '…');
      const r = await bg('switch', { userId: target });
      if (r.error) {
        jobReport(target, { date: new Date().toLocaleString('fr-FR'), error: r.error });
        job.i++; store.set('job', job); return continueJob();
      }
      job.switchedTo = target; store.set('job', job);
      location.href = '/pulls';
      return;
    }
    status(`${accName(target)} (${job.i + 1}/${job.queue.length})…`);
    const rep = await run({ acts: job.acts });
    await bg('refresh', { userId: target });
    const j2 = store.get('job', null);
    if (!j2) return;
    if (!rep || rep.stopped) { store.set('job', null); renderAccounts(); refresh(); return; }
    j2.i++; j2.switchedTo = null; store.set('job', j2);
    return continueJob();
  }
  function notifyEnd() { notify('WikiMasters Auto', 'Tous les comptes activés sont traités.', 'end'); }

  // ---------------------------------------------------------------------------
  // Aperçu au survol : la photo de la carte en entier, sans toucher à la carte
  // ---------------------------------------------------------------------------
  (() => {
    const PHOTO = 'div[class*="h-[45%]"]';
    const pv = document.createElement('div');
    pv.id = 'wm-preview';
    pv.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;display:none;padding:6px;background:#15171c;border:1px solid #2f343d;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.6)';
    const im = document.createElement('img');
    im.style.cssText = 'display:block;max-width:min(420px,45vw);max-height:80vh;border-radius:8px';
    pv.appendChild(im);
    document.body.appendChild(pv);
    let timer = null; let cur = null; let lastX = 0; let lastY = 0; let token = 0;
    const bigger = (src) => src.replace(/\/(\d+)px-([^/?#]+)(?=[?#]|$)/, (m, w, f) => (+w < 960 ? '/960px-' + f : m));
    const place = () => {
      if (pv.style.display === 'none') return;
      const r = pv.getBoundingClientRect(); const m = 18;
      let x = lastX + m; let y = lastY - r.height / 2;
      if (x + r.width > innerWidth - 8) x = lastX - m - r.width;
      y = Math.max(8, Math.min(y, innerHeight - r.height - 8));
      pv.style.left = Math.max(8, x) + 'px'; pv.style.top = y + 'px';
    };
    const hide = () => { clearTimeout(timer); timer = null; cur = null; token++; pv.style.display = 'none'; im.removeAttribute('src'); };
    const show = (src) => {
      const t = ++token;
      // affiche tout de suite la miniature déjà chargée (la bonne image), puis la remplace par la version HD
      im.onload = () => { if (t === token) place(); };
      im.src = src;
      pv.style.display = 'block';
      place();
      const big = bigger(src);
      if (big === src) return;
      const hd = new Image();
      hd.onload = () => { if (t === token) im.src = big; };
      hd.src = big;
    };
    document.addEventListener('pointermove', (e) => {
      lastX = e.clientX; lastY = e.clientY;
      if (!store.get('preview', true)) return;
      const area = e.target.closest && e.target.closest(PHOTO);
      const img = area && [...area.querySelectorAll('img')].find((i) => i.naturalWidth >= 120 && !/opacity-70/.test(i.className));
      if (!img) { if (cur) hide(); return; }
      if (img === cur) { place(); return; }
      hide(); cur = img;
      timer = setTimeout(() => { if (cur === img) show(img.currentSrc || img.src); }, 450);
    }, { passive: true });
    window.addEventListener('wheel', hide, { passive: true, capture: true });
    window.addEventListener('scroll', hide, { passive: true, capture: true });
    document.addEventListener('pointerleave', hide);
  })();

  // ---------------------------------------------------------------------------
  // Texte des cartes défilant : sans barre visible, fondu en haut/bas quand il reste du texte
  // ---------------------------------------------------------------------------
  (() => {
    const T = 'div[class*="top-[45%]"] > p';
    const fadeB = 'linear-gradient(#000 calc(100% - 1.1em),transparent)';
    const fadeT = 'linear-gradient(transparent,#000 1.1em)';
    const fadeTB = 'linear-gradient(transparent,#000 1.1em,#000 calc(100% - 1.1em),transparent)';
    const st = document.createElement('style');
    st.id = 'wm-cardtext-css';
    st.textContent = `
      html.wm-cardtext div[class*="top-[45%]"] > h3{-webkit-line-clamp:unset!important;display:block!important;overflow:visible!important}
      html.wm-cardtext ${T}{-webkit-line-clamp:unset!important;display:block!important;flex:1 1 0!important;min-height:1.375em!important;max-height:none!important;overflow-y:auto!important}
      html.wm-cardtext ${T}::-webkit-scrollbar{width:4px}
      html.wm-cardtext ${T}::-webkit-scrollbar-button{display:none;height:0}
      html.wm-cardtext ${T}::-webkit-scrollbar-track{background:transparent}
      html.wm-cardtext ${T}::-webkit-scrollbar-thumb{background:transparent;border-radius:4px}
      html.wm-cardtext ${T}:hover::-webkit-scrollbar-thumb{background:rgba(0,0,0,.3)}
      html.wm-cardtext ${T}.wm-more{-webkit-mask-image:${fadeB};mask-image:${fadeB}}
      html.wm-cardtext ${T}.wm-top{-webkit-mask-image:${fadeT};mask-image:${fadeT}}
      html.wm-cardtext ${T}.wm-more.wm-top{-webkit-mask-image:${fadeTB};mask-image:${fadeTB}}
    `;
    document.head.appendChild(st);
    const apply = () => document.documentElement.classList.toggle('wm-cardtext', store.get('cardText', true));
    apply();
    window.__wmApplyCardText = apply;
    const upd = (el) => {
      el.classList.toggle('wm-more', el.scrollTop + el.clientHeight < el.scrollHeight - 2);
      el.classList.toggle('wm-top', el.scrollTop > 2);
    };
    // marque les textes qui ont une suite (fondu en bas), y compris pour les cartes ajoutées plus tard
    let pend = false;
    const mark = () => { pend = false; if (store.get('cardText', true)) document.querySelectorAll(T).forEach(upd); };
    new MutationObserver(() => { if (!pend) { pend = true; requestAnimationFrame(mark); } }).observe(document.body, { childList: true, subtree: true });
    mark();
    // Molette sur un texte qui a une suite : le texte défile, sauf si la page est déjà en train de défiler
    // (molette tournée il y a moins de 350 ms ou souris arrivée sur le texte il y a moins de 150 ms).
    let hoverEl = null; let hoverSince = 0; let lastWheel = 0; let active = null;
    const scroller = (el) => {
      for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
      }
      return document.scrollingElement || document.documentElement;
    };
    const off = () => {
      if (!active) return;
      const a = active; active = null;
      a.scrollTo({ top: 0, behavior: 'smooth' }); setTimeout(() => upd(a), 350);
    };
    document.addEventListener('pointermove', (e) => {
      const el = e.target.closest && e.target.closest(T);
      if (el !== hoverEl) { hoverEl = el; hoverSince = Date.now(); if (active && active !== el) off(); }
    }, { passive: true });
    window.addEventListener('wheel', (e) => {
      const now = Date.now(); const gap = now - lastWheel; lastWheel = now;
      if (!store.get('cardText', true)) return;
      const el = e.target.closest && e.target.closest(T);
      if (!el || el.scrollHeight <= el.clientHeight + 2) return;
      const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
      // le texte a sa propre barre : quand c'est la page qui doit défiler, on la fait défiler nous-mêmes
      const pageScroll = () => { e.preventDefault(); scroller(el).scrollBy(0, step); };
      if (el !== active) {
        if (gap < 350) { pageScroll(); return; } // la page est en train de défiler
        if (el === hoverEl && now - hoverSince < 150) { pageScroll(); return; } // souris arrivée à l'instant
        hoverEl = el;
        if (active) off();
        active = el;
      }
      const before = el.scrollTop;
      el.scrollTop = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, before + step));
      if (el.scrollTop !== before) { e.preventDefault(); e.stopPropagation(); } else pageScroll(); // au bout du texte : la page reprend
      upd(el);
    }, { capture: true, passive: false });
    document.addEventListener('scroll', (e) => { if (e.target && e.target.matches && e.target.matches(T)) upd(e.target); }, { capture: true, passive: true });
  })();

  // ---------------------------------------------------------------------------
  // Panneau
  // ---------------------------------------------------------------------------
  const ICON = `<svg width="34" height="34" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">  <g transform="rotate(-14 64 70)"><rect x="30" y="22" width="52" height="74" rx="9" fill="#2fbf8f" opacity=".45"/></g>  <g transform="rotate(10 64 70)"><rect x="46" y="26" width="52" height="74" rx="9" fill="#2fbf8f"/>   <path d="M72 44 L76.5 58.5 L91 63 L76.5 67.5 L72 82 L67.5 67.5 L53 63 L67.5 58.5 Z" fill="#0f1a16"/></g> </svg>`;
  const panel = document.createElement('div');
  panel.id = 'wm-auto';
  panel.innerHTML = `
    <style>
      #wm-auto{position:fixed;right:16px;bottom:16px;z-index:2147483647;width:320px;height:min(540px,calc(100vh - 32px));display:flex;flex-direction:column;font:13px/1.4 system-ui,sans-serif;color:#e8e8e8;background:#15171c;border:1px solid #2f343d;border-radius:14px;box-shadow:0 10px 34px rgba(0,0,0,.55);overflow:hidden}
      #wm-auto *{box-sizing:border-box}
      #wm-auto.min .fab{display:flex;align-items:center;justify-content:center;width:48px;height:48px;padding:0;border-radius:50%;background:#15171c;border:1px solid #2f343d;box-shadow:0 6px 20px rgba(0,0,0,.5);transition:transform .15s}
      #wm-auto.min .fab:hover{transform:scale(1.08)}
      #wm-auto.min.busy .fab{border-color:#2fbf8f;animation:wmPulse 1.6s infinite}
      #wm-auto.min.alert .fab{border-color:#f5a524;animation:wmAlert .8s infinite}
      @keyframes wmPulse{0%{box-shadow:0 0 0 0 rgba(47,191,143,.55)}70%{box-shadow:0 0 0 10px rgba(47,191,143,0)}100%{box-shadow:0 0 0 0 rgba(47,191,143,0)}}
      @keyframes wmAlert{0%,100%{box-shadow:0 0 0 0 rgba(245,165,36,.7)}50%{box-shadow:0 0 0 8px rgba(245,165,36,0)}}
      #wm-auto .hd{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:9px 12px;cursor:pointer;font-weight:600;user-select:none}
      #wm-auto .hd .dot{width:8px;height:8px;border-radius:50%;background:#4b5260}
      #wm-auto.busy .hd .dot{background:#2fbf8f;box-shadow:0 0 8px #2fbf8f}
      #wm-auto .hd .ttl{flex:1}
      #wm-auto .hd .tg{color:#8b93a1;font-size:16px;line-height:1}
      #wm-auto .tabs{flex:0 0 auto;display:flex;border-bottom:1px solid #2f343d;padding:0 6px}
      #wm-auto .tabs button{flex:1;background:transparent;border-radius:0;padding:7px 2px;color:#8b93a1;border-bottom:2px solid transparent}
      #wm-auto .tabs button.on{color:#e8e8e8;border-bottom-color:#2fbf8f}
      #wm-auto .pages{flex:1 1 auto;overflow-y:auto;min-height:0;scrollbar-width:thin}
      #wm-auto .page{display:none;padding:10px 12px}
      #wm-auto .page.on{display:block}
      #wm-auto .ft{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid #2f343d;background:#121418}
      #wm-auto .st{flex:1;color:#9aa3b2;min-height:18px;overflow:hidden;text-overflow:ellipsis}
      #wm-auto .fab{display:none}#wm-auto.min{width:auto;height:auto;background:transparent;border:0;box-shadow:none;overflow:visible}#wm-auto.min > :not(.fab):not(style){display:none!important}
      #wm-auto button{font:inherit;border:0;border-radius:8px;padding:7px 10px;cursor:pointer;background:#2b303a;color:#e8e8e8}
      #wm-auto button.main{background:#2fbf8f;color:#08130f;font-weight:600}
      #wm-auto button.wide{width:100%}
      #wm-auto button.stop{background:#5a2a2e;color:#ffd6d6;padding:4px 10px}
      #wm-auto button:disabled{opacity:.4;cursor:default}
      #wm-auto h4{margin:10px 0 6px;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8b93a1;font-weight:600}
      #wm-auto h4:first-child{margin-top:0}
      #wm-auto .row{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;align-items:center}
      #wm-auto .chips{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
      #wm-auto .chip{position:relative;cursor:pointer}
      #wm-auto .chip input{position:absolute;opacity:0;pointer-events:none}
      #wm-auto .chip span{display:inline-block;padding:5px 10px;border-radius:999px;background:#232730;color:#9aa3b2;border:1px solid #2f343d}
      #wm-auto .chip input:checked + span{background:#1d3b32;color:#bff3df;border-color:#2fbf8f}
      #wm-auto .chips.prot .chip input:checked + span{background:#3b2f1a;color:#ffe2a8;border-color:#d9a441}
      #wm-auto .opt{display:flex;align-items:center;gap:8px;margin-bottom:6px;cursor:pointer}
      #wm-auto select,#wm-auto input[type=number]{font:inherit;background:#2b303a;color:#e8e8e8;border:0;border-radius:6px;padding:4px 6px}
      #wm-auto input[type=number]{width:56px}
      #wm-auto .muted{color:#8b93a1;font-size:12px}
      #wm-auto .acc{padding:6px 2px;border-bottom:1px solid #262a33;border-radius:6px}
      #wm-auto .acc.drag{opacity:.4}
      #wm-auto .acc.over{box-shadow:inset 0 2px 0 #2fbf8f}
      #wm-auto .grip{cursor:grab;color:#5f6775;letter-spacing:-2px;padding:0 2px;user-select:none}
      #wm-auto .nm{flex:1;cursor:text;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #wm-auto .tag{font-size:11px;color:#bff3df;background:#1d3b32;border-radius:999px;padding:2px 8px}
      #wm-auto button.sm{padding:3px 8px;font-size:12px}
      #wm-auto .accl label.sw{position:relative;display:inline-block;width:28px;height:16px;flex:0 0 28px;cursor:pointer;gap:0}
      #wm-auto .sw input{position:absolute;opacity:0;pointer-events:none}
      #wm-auto .sw span{position:absolute;inset:0;background:#3a3f4a;border-radius:999px;transition:.15s}
      #wm-auto .sw span:after{content:'';position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#cfd5df;transition:.15s}
      #wm-auto .sw input:checked + span{background:#2fbf8f}
      #wm-auto .sw input:checked + span:after{left:14px;background:#08130f}
      #wm-auto .accl{display:flex;align-items:center;gap:6px}
      #wm-auto .accl label{flex:1;display:flex;align-items:center;gap:6px;cursor:pointer}
      #wm-auto button.x{padding:1px 6px;background:transparent;color:#8b93a1}
      #wm-auto .page[data-page="run"].on{display:flex;flex-direction:column;height:100%;overflow:hidden}
      #wm-auto .page[data-page="run"] > *{flex:0 0 auto}
      #wm-auto .page[data-page="run"] > .log{flex:1 1 auto;min-height:60px;overflow-y:auto;background:#101216;border-radius:8px;padding:6px 8px}
      #wm-auto .log,#wm-auto .pages{scrollbar-width:thin;scrollbar-color:transparent transparent;transition:scrollbar-color .2s}
      #wm-auto .log:hover,#wm-auto .pages:hover{scrollbar-color:rgba(255,255,255,.18) transparent}
      #wm-auto .log{font:12px/1.5 ui-monospace,Consolas,monospace;color:#b8c0cc}
      #wm-auto .log div{white-space:pre-wrap;word-break:break-word}
      #wm-auto .log .t{color:#5f6775}
      #wm-auto .hist details{border-bottom:1px solid #262a33;padding:5px 0}
      #wm-auto .hist summary{cursor:pointer}
      #wm-auto .hist .body{padding:6px 0 2px 4px}
      #wm-auto .hist b{color:#fff}
      #wm-auto .ur{color:#ffcf4d;font-weight:600}
      #wm-auto ul{margin:2px 0 6px 16px;padding:0}
    </style>
    <button class="fab" title="WikiMasters Auto">${ICON}</button>
    <div class="hd"><span class="dot"></span><span class="ttl">WikiMasters Auto</span><span class="tg" title="Réduire">–</span></div>
    <div class="tabs">
      <button data-tab="run" class="on">Lancer</button>
      <button data-tab="acc">Comptes</button>
      <button data-tab="cfg">Réglages</button>
      <button data-tab="hist">Historique</button>
    </div>
    <div class="pages">
      <div class="page on" data-page="run">
        <h4>Actions</h4>
        <div class="chips">
          <label class="chip"><input type="checkbox" data-o="act.open" data-def="1"><span>Ouvrir</span></label>
          <label class="chip"><input type="checkbox" data-o="act.sort" data-def="1"><span>Trier</span></label>
          <label class="chip"><input type="checkbox" data-o="act.sell" data-def="1"><span>Vendre</span></label>
        </div>
        <div class="row">
          <button class="main" data-a="go" style="flex:1">Ce compte</button>
          <button class="main" data-a="all" style="flex:1">Comptes activés</button>
        </div>
        <label class="opt"><input type="checkbox" data-o="auto"> Auto, toutes les <input type="number" min="10" data-n="autoEvery" data-def="100"> min</label>
        <div class="muted" style="margin:-2px 0 8px 24px">Fait le tour des comptes activés (ou du compte connecté s'il n'y en a pas).</div>
        <label class="opt"><input type="checkbox" data-o="dry"> Simulation <span class="muted">(ne défausse et ne vend rien)</span></label>
        <h4>Journal</h4>
        <div class="log"></div>
      </div>
      <div class="page" data-page="acc">
        <div class="accs"></div>
        <div class="row" style="margin-top:8px">
          <button data-a="saveacc" style="flex:1">Enregistrer l’actuel</button>
          <button data-a="addacc" style="flex:1">+ Ajouter</button>
        </div>
        <div class="muted">L'interrupteur active le compte pour « Comptes activés » et le mode Auto. Glisse ⋮⋮ pour changer l'ordre, double-clique sur un nom pour le renommer. N'utilise pas « Se déconnecter » du site : passe par « + Ajouter ».</div>
      </div>
      <div class="page" data-page="cfg">
        <h4>Défausse</h4>
        <div class="row">Défausser si prix &lt; <input type="number" min="0" data-n="minPrice" data-def="10"></div>
        <label class="opt"><input type="checkbox" data-o="discNoPrice" data-def="1"> Défausser les cartes sans prix</label>
        <div class="muted" style="margin:6px 0 4px">Ne jamais défausser :</div>
        <div class="chips prot">
          <label class="chip"><input type="checkbox" data-o="protect.L"><span>L</span></label>
          <label class="chip"><input type="checkbox" data-o="protect.UR"><span>UR</span></label>
          <label class="chip"><input type="checkbox" data-o="protect.SR"><span>SR</span></label>
          <label class="chip"><input type="checkbox" data-o="protect.R"><span>R</span></label>
          <label class="chip"><input type="checkbox" data-o="protect.PC"><span>PC</span></label>
          <label class="chip"><input type="checkbox" data-o="protect.C"><span>C</span></label>
        </div>
        <h4>Vente</h4>
        <div class="row">Vendre les <input type="number" min="0" max="5" data-n="topN" data-def="5"> plus chères</div>
        <div class="row">Durée des enchères
          <select data-o="duration"><option>10 min</option><option>30 min</option><option>1 h</option><option>3 h</option><option>6 h</option><option>12 h</option></select>
        </div>
        <h4>Notifications</h4>
        <label class="opt"><input type="checkbox" data-o="notif.captcha" data-def="1"> Case à cocher Cloudflare (avec son)</label>
        <label class="opt"><input type="checkbox" data-o="notif.highs" data-def="1"> UR ou L obtenue</label>
        <label class="opt"><input type="checkbox" data-o="notif.end" data-def="1"> Fin de session</label>
        <label class="opt"><input type="checkbox" data-o="notif.error" data-def="1"> Erreur (session expirée…)</label>
        <h4>Affichage</h4>
        <label class="opt"><input type="checkbox" data-o="preview" data-def="1"> Photo en grand au survol d'une carte</label>
        <label class="opt"><input type="checkbox" data-o="cardText" data-def="1"> Titre complet et description défilante</label>
        <h4>Extension</h4>
        <div class="row"><button data-a="reload" style="flex:1">Recharger l'extension</button><span class="muted ver"></span></div>
        <div class="muted">Après avoir extrait une nouvelle version par-dessus l'ancien dossier.</div>
      </div>
      <div class="page" data-page="hist"><div class="hist"></div></div>
    </div>
    <div class="ft"><span class="st"></span><button class="stop" data-a="stop" disabled>Arrêter</button></div>
`;
  document.body.appendChild(panel);

  const $ = (s) => panel.querySelector(s);
  function status(s) { $('.st').textContent = s; $('.fab').title = 'WikiMasters Auto — ' + s; log(s); }
  function log(s) {
    if (!s) return;
    const lines = store.get('log', []);
    const k = (x) => x.split(/[:…(]/)[0].trim();
    const time = new Date().toLocaleTimeString('fr-FR');
    if (lines.length && lines[lines.length - 1].m === s) return;
    if (lines.length && k(lines[lines.length - 1].m) === k(s) && /\d/.test(s)) lines[lines.length - 1] = { t: time, m: s };
    else lines.push({ t: time, m: s });
    store.set('log', lines.slice(-200));
    renderLog();
  }
  function clearLog() { store.set('log', []); renderLog(); }
  function renderLog() {
    const box = $('.log'); if (!box) return;
    const lines = store.get('log', []);
    box.innerHTML = lines.length ? lines.map((l) => `<div><span class="t">${esc(l.t)}</span> ${esc(l.m)}</div>`).join('') : '<div class="muted">Rien pour l\'instant.</div>';
    box.scrollTop = box.scrollHeight;
  }
  function refresh() {
    const job = !!store.get('job', null);
    panel.classList.toggle('busy', running || job);
    $('[data-a="go"]').disabled = running || job;
    $('[data-a="stop"]').disabled = !running && !job;
  }
  function reportHtml(r) {
    if (!r) return '';
    const li = (arr, f) => (arr && arr.length ? '<ul>' + arr.map((x) => '<li>' + f(x) + '</li>').join('') + '</ul>' : ' aucune');
    let h = `<div style="color:#9aa3b2">${r.account ? '<b>' + esc(r.account) + '</b> — ' : ''}${esc(r.date)}${r.dry ? ' — <b>simulation</b>' : ''}</div>`;
    const acts = r.acts || { open: r.mode === 'full', sort: true, sell: true };
    if (acts.open) {
      h += `<div class="ur">UR/L obtenues :${r.highs && r.highs.length ? ' ' + r.highs.map((c) => esc(c.r + ' ' + c.t)).join(', ') : ' aucune'}</div>`;
      h += `<div><b>Paquets ouverts :</b> ${r.opened ?? 0}${r.packsLeft != null ? ` (restants : ${r.packsLeft})` : ''}</div>`;
    }
    if (r.discarded != null) h += `<div><b>${r.dry ? 'À défausser' : 'Défaussées'} :</b> ${r.discarded}${r.dry ? '' : ` (+${r.discarded} WikiBidous)`}</div>`;
    if (r.sold) {
      h += `<div><b>${r.dry ? 'À vendre' : 'Mises en vente'} (${esc(r.duration || CONFIG.SELL_DURATION)}) :</b>`;
      if (r.slots && r.slots.used >= r.slots.max && !r.sold.length) h += ` aucune place libre (${r.slots.used}/${r.slots.max})</div>`;
      else h += li(r.sold, (c) => esc(`${c.t} (${c.r}) : ${c.p}`)) + '</div>';
    }
    if (r.failed && r.failed.length) h += `<div><b>Non vendues :</b>${li(r.failed, (f) => esc(f.t + ' — ' + f.why))}</div>`;
    if (acts.open && r.packs && r.packs.length) h += `<div><b>Cartes obtenues :</b>${li(r.packs, (p) => esc(p.map((c) => c.r + ' ' + c.t).join(', ')))}</div>`;
    if (acts.open && r.kept) h += `<div><b>Cartes de la session gardées :</b>${li(r.kept, (c) => esc(`${c.t} (${c.r})${typeof c.p === 'number' ? ' : ' + c.p : ''}`))}</div>`;
    if (r.errors) h += `<div style="color:#ff8a8a">${r.errors} prix illisibles (cartes gardées par sécurité)</div>`;
    if (r.error) h += `<div style="color:#ff8a8a">Erreur : ${esc(r.error)}</div>`;
    if (r.stopped) h += '<div>Session arrêtée avant la fin.</div>';
    return h;
  }

  const setMin = (m) => { panel.classList.toggle('min', m); store.set('min', m); };
  $('.hd').addEventListener('click', () => setMin(true));
  $('.fab').addEventListener('click', () => setMin(false));
  setMin(store.get('min', false));
  panel.querySelectorAll('input[data-o]').forEach((cb) => {
    cb.checked = store.get(cb.dataset.o, cb.dataset.def === '1');
    cb.addEventListener('change', () => { store.set(cb.dataset.o, cb.checked); unlockAudio(); askNotifPermission(); });
  });
  panel.querySelectorAll('input[data-n]').forEach((inp) => {
    inp.value = store.get(inp.dataset.n, Number(inp.dataset.def));
    inp.addEventListener('change', () => {
      let v = Math.max(0, Math.round(Number(inp.value) || 0));
      if (inp.max) v = Math.min(v, Number(inp.max));
      inp.value = v; store.set(inp.dataset.n, v);
    });
  });
  const sel = $('select[data-o="duration"]');
  sel.value = store.get('duration', CONFIG.SELL_DURATION);
  if (!sel.value) sel.value = CONFIG.SELL_DURATION;
  sel.addEventListener('change', () => store.set('duration', sel.value));
  $('[data-a="go"]').addEventListener('click', () => { unlockAudio(); askNotifPermission(); run(); });
  $('[data-a="stop"]').addEventListener('click', () => {
    stopReq = true;
    if (!running && store.get('job', null)) { store.set('job', null); status('Arrêté.'); renderAccounts(); refresh(); return; }
    status('Arrêt en cours…');
  });
  $('[data-o="cardText"]').addEventListener('change', () => window.__wmApplyCardText && window.__wmApplyCardText());
  $('[data-a="reload"]').addEventListener('click', async () => {
    if (running || store.get('job', null)) { status('Attends la fin de la session en cours.'); return; }
    const r = await bg('reload');
    if (r.error) { status('Rechargement impossible : ' + r.error); return; }
    status('Extension rechargée, rechargement de la page…');
    setTimeout(() => location.reload(), 1200);
  });
  bg('version').then((r) => { if (r && r.version) $('.ver').textContent = 'version ' + r.version; });
  $('[data-a="saveacc"]').addEventListener('click', () => saveCurrent());
  $('[data-a="addacc"]').addEventListener('click', () => addAccount());
  $('[data-a="all"]').addEventListener('click', () => { unlockAudio(); askNotifPermission(); startAll(); });
  const showTab = (t) => {
    panel.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    panel.querySelectorAll('[data-page]').forEach((pg) => pg.classList.toggle('on', pg.dataset.page === t));
    store.set('tab', t);
  };
  panel.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    if (panel.classList.contains('min')) { panel.classList.remove('min'); store.set('min', false); $('.tg').textContent = '–'; }
    showTab(b.dataset.tab);
  }));
  showTab(store.get('tab', 'run'));
  refresh();
  $('.st').textContent = 'Prêt.';
  renderLog();
  renderHistory();
  (async () => {
    await wait(() => currentUserId() || /login|connexion/i.test(location.pathname), 10000);
    await loadAccounts();
    const job = store.get('job', null);
    if (job) {
      if (Date.now() - job.started > 4 * 3600000) { store.set('job', null); refresh(); return; }
      await sleep(800);
      continueJob();
    }
  })();

  // ---------------------------------------------------------------------------
  // Mode Auto : lance les actions cochées quand les paquets sont rechargés
  // ---------------------------------------------------------------------------
  setInterval(async () => {
    if (!store.get('auto', false) || running || store.get('job', null)) return;
    if (!document.hidden && location.pathname !== '/pulls') return; // ne pas déranger pendant que tu navigues
    try {
      const every = Math.max(10, Number(store.get('autoEvery', 100)) || 100) * 60000;
      if (Date.now() - store.get('autoLast', 0) < every) return;
      if (bgOk && accounts.some((a) => isActive(a.userId))) {
        store.set('autoLast', Date.now());
        startAll({ auto: true });
        return;
      }
      // sans compte enregistré : compte connecté seulement, quand les paquets sont pleins
      if (location.pathname !== '/pulls') { await go('/pulls'); await wait(() => packsLeft() !== null, 5000); }
      const n = packsLeft();
      if (n !== null && n >= CONFIG.AUTO_MIN_PACKS) { store.set('autoLast', Date.now()); run(); }
    } catch (e) { /* réessaie au prochain tour */ }
  }, CONFIG.AUTO_CHECK_EVERY);
})();
