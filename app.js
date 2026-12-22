/* Dar Turki · Agenda des shootings — application web installable (PWA) */
(() => {
'use strict';

const CFG = Object.assign({ API_URL: '', DAY_START: 0, DAY_END: 24, DEFAULT_DURATION: 60 }, window.APP_CONFIG || {});
const KEY = { token: 'dt_token', cache: 'dt_cache_v1', sync: 'dt_last_sync', outbox: 'dt_outbox', blocks: 'dt_blocks_v1' };
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DOW = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
const PAY = ['Non payé', '50%', 'Payé'];
const DURS = [30, 45, 60, 90, 120, 150, 180, 240, 300, 360, 480];
const TYPES = ['Shooting', 'Dinner', 'Event'];
const MODES = ['Cash', 'Virement', 'Chèque'];
const FACTS = ['Facture', 'Gratuit', 'Collab'];

/* ---------- utilitaires ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignoré */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* ignoré */ } };

const ymd = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const todayStr = () => { const d = new Date(); return ymd(d.getFullYear(), d.getMonth(), d.getDate()); };
const parseYMD = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const hm2min = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const min2hm = (n) => `${pad(Math.floor(n / 60) % 24)}:${pad(n % 60)}`;
const endHM = (it) => min2hm(hm2min(it.heure) + it.duree);
const fmtDur = (m) => { const h = Math.floor(m / 60), r = m % 60; return h ? `${h}h${r ? pad(r) : ''}` : `${r} min`; };
const fmtLong = (s) => parseYMD(s).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtFR = (s) => s.split('-').reverse().join('/');
const fmtShort = (s) => { const p = s.split('-'); return `${p[2]}/${p[1]}`; };
const cmp = (a, b) => (a.date + a.heure).localeCompare(b.date + b.heure);
const fullName = (it) => `${it.prenom} ${it.nom}`.trim();
const active = (it) => it.statut !== 'Annulé';
const driveUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const money = (n) => (Math.round(n * 100) / 100).toLocaleString('fr-FR');

/* ---------- état ---------- */
const now0 = new Date();
const st = {
  token: lsGet(KEY.token) || '',
  items: [],
  blocks: [],           // créneaux / journées bloqués
  tab: 'month',         // month | exports | settings
  y: now0.getFullYear(),
  m: now0.getMonth(),
  day: null,            // date affichée dans la vue « jour »
  expYear: now0.getFullYear(),
  offline: !navigator.onLine,
  info: null,
  sync: lsGet(KEY.sync) || '',
  loading: false,
  installEvt: null,
  lastErr: '',
};
try { st.items = (JSON.parse(lsGet(KEY.cache) || '[]') || []).map(normItem); } catch (e) { st.items = []; }
try { st.blocks = JSON.parse(lsGet(KEY.blocks) || '[]') || []; } catch (e) { st.blocks = []; }
const saveBlocks = () => lsSet(KEY.blocks, JSON.stringify(st.blocks));

let form = null;                 // formulaire ouvert
const ctCache = new Map();       // images de contrat déjà chargées
const layers = [];               // pile « retour » Android

function normItem(i) {
  return Object.assign({}, i, {
    duree: Number(i.duree) || 60,
    prix: (i.prix === '' || i.prix == null) ? '' : Number(i.prix),
    contrats: Array.isArray(i.contrats) ? i.contrats : [],
    paiement: i.paiement || 'Non payé',
    statut: i.statut || 'Confirmé',
    notes: i.notes || '', telephone: i.telephone || '', nom: i.nom || '', prenom: i.prenom || '',
    type: TYPES.includes(i.type) ? i.type : 'Shooting',
    mode: i.mode || '',
    avance: (i.avance === '' || i.avance == null) ? '' : Number(i.avance),
    facturation: FACTS.includes(i.facturation) ? i.facturation : 'Facture',
    fact_num: (i.fact_num === '' || i.fact_num == null) ? '' : Number(i.fact_num),
    fact_pdf: i.fact_pdf || '', fact_doc: i.fact_doc || '', cin: i.cin || '',
    wa_stop: i.wa_stop === 'oui' ? 'oui' : '', wa_envoye: i.wa_envoye || '',
  });
}
function saveCache() { lsSet(KEY.cache, JSON.stringify(st.items)); }
function upsert(item) {
  const it = normItem(item);
  delete it._warning;
  const k = st.items.findIndex((x) => x.id === it.id);
  if (k >= 0) st.items[k] = it; else st.items.push(it);
  saveCache();
}

/* ---------- file d'attente hors ligne ---------- */
// Chaque modification faite sans réseau est gardée sur le téléphone (IndexedDB) puis envoyée dans l'ordre
// dès que la connexion revient. Les créations utilisent un identifiant client : un renvoi ne crée jamais de doublon.
let outbox = [];   // [{ uid, k: 'save' | 'photo' | 'del', id, item?, create?, data? }]
let flushing = false, retryT = null;
const newUid = () => Math.random().toString(36).slice(2, 10);
const newCid = () => { let r = ''; while (r.length < 12) r += Math.random().toString(36).slice(2); return r.slice(0, 12); };
const isNet = (e) => !!e && (e.message === 'OFFLINE' || e.message === 'NETWORK' || e.message === 'BUSY');
const hasOps = (id) => outbox.some((o) => o.id === id);
const pendingPhotos = (id) => outbox.filter((o) => o.id === id && o.k === 'photo');

let idbP = null;
function idb() {
  if (!idbP) {
    idbP = new Promise((resolve) => {
      try {
        const rq = indexedDB.open('dt_offline', 1);
        rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => resolve(null);
        rq.onblocked = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }
  return idbP;
}
async function idbGet(key) {
  const db = await idb(); if (!db) return null;
  return new Promise((resolve) => {
    try {
      const rq = db.transaction('kv').objectStore('kv').get(key);
      rq.onsuccess = () => resolve(rq.result === undefined ? null : rq.result);
      rq.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
async function idbSet(key, val) {
  const db = await idb(); if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) { resolve(false); }
  });
}
async function persistOutbox() {
  const blob = { url: CFG.API_URL, ops: outbox };
  if (await idbSet('outbox', blob)) { lsDel(KEY.outbox); return; }
  lsSet(KEY.outbox, JSON.stringify(blob));   // repli si IndexedDB est indisponible
}
async function loadOutbox() {
  let blob = await idbGet('outbox');
  if (!blob) { try { blob = JSON.parse(lsGet(KEY.outbox) || 'null'); } catch (e) { blob = null; } }
  // des modifications destinées à un autre serveur (autre URL de script) ne doivent jamais être envoyées ici
  outbox = (blob && blob.url === CFG.API_URL && Array.isArray(blob.ops)) ? blob.ops : [];
  outbox.forEach((o) => { delete o.sending; });
}

async function queueSave(id, isNew, v) {
  const ex = outbox.find((o) => o.id === id && o.k === 'save' && !o.sending);
  if (ex) ex.item = Object.assign({}, ex.item, v);
  else outbox.push({ uid: newUid(), k: 'save', id, create: isNew && !outbox.some((o) => o.id === id), item: Object.assign({}, v) });
  const cur = st.items.find((x) => x.id === id);
  upsert(Object.assign({ contrats: [] }, cur || {}, v, { id }));   // affichage immédiat
  await persistOutbox(); updateBanner();
}
async function queuePhoto(id, data) {
  outbox.push({ uid: newUid(), k: 'photo', id, data });
  await persistOutbox(); updateBanner();
}
async function queueDelete(id) {
  // un shooting jamais envoyé au serveur disparaît simplement de la file ; sinon on demande sa suppression
  const neverSent = outbox.some((o) => o.id === id && o.k === 'save' && o.create && !o.sending);
  outbox = outbox.filter((o) => o.id !== id || o.sending);
  if (!neverSent) outbox.push({ uid: newUid(), k: 'del', id });
  st.items = st.items.filter((x) => x.id !== id); saveCache();
  await persistOutbox(); updateBanner();
}

// Remet par-dessus la liste du serveur ce qui est encore en attente d'envoi
function overlayOutbox(items) {
  let out = items.slice();
  outbox.forEach((o) => {
    if (o.k === 'save') {
      const k = out.findIndex((x) => x.id === o.id);
      if (k >= 0) out[k] = normItem(Object.assign({}, out[k], o.item, { id: o.id }));
      else if (o.create) out.push(normItem(Object.assign({ contrats: [] }, o.item, { id: o.id })));
    } else if (o.k === 'del') out = out.filter((x) => x.id !== o.id);
  });
  return out;
}

function serverItem(item) {
  upsert(item);
  outbox.forEach((o) => {
    if (o.k === 'save' && o.id === item.id && !o.sending) {
      const cur = st.items.find((x) => x.id === item.id);
      if (cur) upsert(Object.assign({}, cur, o.item, { id: o.id }));
    }
  });
}

async function runOp(op) {
  if (op.k === 'save') {
    const payload = Object.assign({}, op.item);
    if (op.create) payload.clientId = op.id; else payload.id = op.id;
    const r = await api('save', { item: payload }, 20000);
    const warn = r.item._warning || '';
    serverItem(r.item);
    return warn;
  }
  if (op.k === 'photo') {
    const r = await api('addContract', { id: op.id, data: op.data }, 60000);
    serverItem(r.item);
    return '';
  }
  if (op.k === 'del') {
    try { await api('delete', { id: op.id }, 20000); } catch (e) { if (!/introuvable/i.test(e.message)) throw e; }
    st.items = st.items.filter((x) => x.id !== op.id); saveCache();
  }
  return '';
}

async function flush() {
  const res = { sent: 0, issue: '' };
  if (flushing || !st.token || !outbox.length) return res;
  flushing = true;
  try {
    while (outbox.length) {
      const op = outbox[0];
      op.sending = true;
      try {
        const warn = await runOp(op);
        if (warn) res.issue = warn;
        res.sent++;
        outbox = outbox.filter((o) => o.uid !== op.uid);
        await persistOutbox();
      } catch (e) {
        op.sending = false;
        if (e.message === 'AUTH') { handleAuth(e); break; }
        if (isNet(e) || e.message === 'CONFIG') { setOffline(true); break; }
        res.issue = 'Une modification a été refusée par le serveur : ' + e.message;
        outbox = outbox.filter((o) => o.uid !== op.uid);
        await persistOutbox();
      }
    }
  } finally {
    flushing = false;
    updateBanner();
    clearTimeout(retryT);
    if (outbox.length && st.token) retryT = setTimeout(() => refresh(), 30000);
  }
  return res;
}

/* ---------- interface : toast / attente ---------- */
let toastT;
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg; t.className = isErr ? 'err' : ''; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, isErr ? 4500 : 2400);
}
let busyN = 0;
function busy(msg) {
  busyN++; $('#busyMsg').textContent = msg || 'Patientez…'; $('#busy').hidden = false;
  return () => { busyN = Math.max(0, busyN - 1); if (!busyN) $('#busy').hidden = true; };
}
function setBusyMsg(m) { $('#busyMsg').textContent = m; }
function setOffline(v) { st.offline = v; updateBanner(); }
function updateBanner() {
  const b = $('#offline'); if (!b) return;
  const n = outbox.length, pl = n > 1 ? 's' : '';
  b.dataset.a = 'refresh';
  if (st.offline) b.textContent = n ? `Hors ligne · ${n} modification${pl} en attente d'envoi` : 'Hors ligne : vous pouvez continuer à travailler, tout sera envoyé au retour du réseau';
  else if (n) b.textContent = `⏳ ${n} modification${pl} en attente d'envoi · toucher pour réessayer`;
  b.hidden = !(st.offline || n);
}

/* ---------- API ---------- */
async function api(action, payload, timeoutMs) {
  if (!CFG.API_URL || /^COLLER/.test(CFG.API_URL)) throw new Error('CONFIG');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 40000);
  let res;
  try {
    // Pas d'en-tête Content-Type : requête « simple » (text/plain), pas de pré-vérification CORS.
    res = await fetch(CFG.API_URL, {
      method: 'POST', redirect: 'follow', signal: ctrl.signal,
      body: JSON.stringify(Object.assign({ action, token: st.token }, payload || {})),
    });
  } catch (e) {
    throw new Error(navigator.onLine ? 'NETWORK' : 'OFFLINE');
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!data) throw new Error('NETWORK');
  if (!data.ok) {
    if (data.error === 'AUTH') { const err = new Error('AUTH'); throw err; }
    throw new Error(data.error || 'Erreur serveur');
  }
  setOffline(false);
  return data;
}
function errMsg(e) {
  switch (e.message) {
    case 'OFFLINE': return 'Hors ligne : action impossible pour le moment.';
    case 'NETWORK': return 'Serveur injoignable. Réessayez dans un instant.';
    case 'BUSY': return 'Le serveur est occupé, réessayez dans un instant.';
    case 'AUTH': return 'Code d\'accès incorrect.';
    case 'CONFIG': return 'Application non configurée (voir config.js).';
    default: return e.message;
  }
}
function handleAuth(e) {
  if (e && e.message === 'AUTH') { logout(true); return true; }
  return false;
}

async function refresh(manual) {
  if (!st.token) return;
  const f = outbox.length ? await flush() : { sent: 0, issue: '' };
  if (st.loading || !st.token) return;
  st.loading = true;
  try {
    const r = await api('list');
    st.items = overlayOutbox(r.items.map(normItem));
    saveCache();
    if (Array.isArray(r.blocks)) { st.blocks = r.blocks; saveBlocks(); }
    st.sync = new Date().toISOString(); lsSet(KEY.sync, st.sync);
    if (f.issue) toast(f.issue, true);
    else if (f.sent) toast('Modifications envoyées ✓');
    else if (manual) toast('À jour ✓');
  } catch (e) {
    if (handleAuth(e)) { st.loading = false; return; }
    if (isNet(e)) setOffline(true);
    if (manual) toast(outbox.length ? 'Toujours hors ligne : vos modifications sont gardées sur le téléphone.' : errMsg(e), true);
  } finally { st.loading = false; }
  if (!form) render();
}

/* ---------- navigation « retour » Android ---------- */
function push(kind) { layers.push(kind); try { history.pushState({ k: kind }, ''); } catch (e) { /* ignoré */ } }
function closeLayer(kind) {
  if (layers[layers.length - 1] === kind) { try { history.back(); return; } catch (e) { /* ignoré */ } }
  popped(kind);
}
function popped(kind) {
  if (kind === 'lb') { const lb = $('#lightbox'); lb.hidden = true; lb.innerHTML = ''; }
  else if (kind === 'form') { const sh = $('#sheet'); sh.hidden = true; sh.innerHTML = ''; form = null; render(); }
  else if (kind === 'day') { st.day = null; render(); }
}
window.addEventListener('popstate', () => { const k = layers.pop(); if (k) popped(k); });
window.addEventListener('online', () => { setOffline(false); refresh(); });
window.addEventListener('offline', () => setOffline(true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && st.token && (!st.sync || Date.now() - new Date(st.sync).getTime() > 60000)) refresh();
});
setInterval(() => { if (document.visibilityState === 'visible' && st.token) refresh(); }, 120000);

/* ---------- logique : créneaux ---------- */
function conflicts(ds, heure, duree, ignoreId) {
  const s = hm2min(heure), e = s + duree;
  return st.items.filter((i) => i.date === ds && active(i) && i.id !== ignoreId && hm2min(i.heure) < e && s < hm2min(i.heure) + i.duree).sort(cmp);
}
/* blocages */
const hmM = (h) => (h === '24:00' ? 1440 : hm2min(h));
const blocksOn = (ds) => st.blocks.filter((b) => ds >= b.date && ds <= (b.date_fin || b.date));
const blockFull = (b) => (b.date_fin && b.date_fin !== b.date) || (b.debut === '00:00' && b.fin === '24:00');
const blockSpan = (b) => (blockFull(b) ? [0, 1440] : [hmM(b.debut), hmM(b.fin)]);
function blockHit(ds, heure, duree) {
  const s = hm2min(heure), e = s + duree;
  return blocksOn(ds).find((b) => { const [a, z] = blockSpan(b); return s < z && a < e; }) || null;
}
function blockText(b) {
  const j = b.date_fin && b.date_fin !== b.date ? `du ${fmtFR(b.date)} au ${fmtFR(b.date_fin)}` : fmtFR(b.date);
  return `${j}${blockFull(b) ? ' · journée entière' : ` · ${b.debut}–${b.fin}`}${b.motif ? ' · ' + b.motif : ''}`;
}
function freeSlots(ds, ignoreId) {
  const open = CFG.DAY_START * 60, close = CFG.DAY_END * 60;
  const busyI = st.items.filter((i) => i.date === ds && active(i) && i.id !== ignoreId)
    .map((i) => [hm2min(i.heure), hm2min(i.heure) + i.duree]).concat(blocksOn(ds).map(blockSpan)).sort((a, b) => a[0] - b[0]);
  const out = []; let cur = open;
  for (const [s, e] of busyI) {
    if (cur >= close) break;
    if (s > cur) out.push([cur, Math.min(s, close)]);
    cur = Math.max(cur, e);
  }
  if (cur < close) out.push([cur, close]);
  return out.filter(([a, b]) => b - a >= 30);
}

/* ---------- rendu ---------- */
function render() {
  const view = $('#view');
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === st.tab));
  $('#tabs').hidden = !st.token;
  if (!st.token) { view.innerHTML = lockHTML(); return; }
  if (st.tab === 'exports') view.innerHTML = exportsHTML();
  else if (st.tab === 'settings') view.innerHTML = settingsHTML();
  else view.innerHTML = st.day ? dayHTML() : monthHTML();
}

function lockHTML(errText) {
  const missing = !CFG.API_URL || /^COLLER/.test(CFG.API_URL);
  return `<div class="lock">
    <h1>Dar Turki</h1><p>Agenda des shootings</p>
    ${missing ? '<p class="err">Application non configurée : renseignez l\'URL du script dans config.js.</p>' : `
    <div class="field"><input id="code" type="password" placeholder="Code d'accès" autocomplete="current-password" style="text-align:center"></div>
    <div class="err" id="lockErr">${esc(errText || '')}</div>
    <button class="btn" data-a="unlock">Entrer</button>`}
  </div>`;
}

function cardHTML(it, showDate) {
  const pi = Math.max(0, PAY.indexOf(it.paiement));
  const can = !active(it);
  return `<button class="card ${can ? 'cancel' : ''}" data-a="open" data-id="${esc(it.id)}">
    <div class="t">${esc(it.heure)}<small>${showDate ? esc(fmtShort(it.date)) : '→ ' + esc(endHM(it))}</small></div>
    <div class="m"><div class="n">${esc(fullName(it))}</div>
      <div class="s"><span>${esc(fmtDur(it.duree))}${it.prix !== '' ? ' · ' + esc(it.prix) + ' DT' : ''}</span>
      ${can ? '<span class="chip can">Annulé</span>' : `<span class="chip pay-${pi}">${esc(it.paiement)}</span>`}
      ${(it.contrats.length + pendingPhotos(it.id).length) ? `<span class="chip ct">📄 ${it.contrats.length + pendingPhotos(it.id).length}</span>` : ''}
      ${it.type !== 'Shooting' ? `<span class="chip typ">${esc(it.type)}</span>` : ''}
      ${st.info && st.info.waActif && !can && it.wa_stop ? '<span class="chip">💬 ✖</span>' : (st.info && st.info.waActif && !can && it.wa_envoye ? '<span class="chip ct">💬 ✓</span>' : '')}
      ${it.fact_num !== '' ? `<span class="chip ct">🧾 N°${esc(it.fact_num)}</span>` : (it.facturation !== 'Facture' ? `<span class="chip">${esc(it.facturation)}</span>` : '')}
      ${hasOps(it.id) ? '<span class="chip wait">⏳ En attente</span>' : ''}</div></div>
  </button>`;
}

function syncLabel() {
  if (outbox.length) return `⏳ ${outbox.length} en attente d'envoi`;
  if (!st.sync) return 'Pas encore synchronisé';
  const d = new Date(st.sync);
  return `Synchronisé à ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function monthHTML() {
  const { y, m } = st;
  const map = {};
  st.items.forEach((i) => { if (active(i)) (map[i.date] = map[i.date] || []).push(i); });
  const first = (new Date(y, m, 1).getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();
  const today = todayStr();
  let cells = DOW.map((d) => `<div class="dow">${d}</div>`).join('');
  for (let i = 0; i < first; i++) cells += '<div class="day blank"></div>';
  for (let d = 1; d <= dim; d++) {
    const ds = ymd(y, m, d); const n = (map[ds] || []).length;
    const bl = blocksOn(ds); const bcls = bl.some(blockFull) ? 'blocked' : (bl.length ? 'pblock' : '');
    cells += `<button class="day ${ds === today ? 'today' : ''} ${ds < today ? 'past' : ''} ${n ? 'has' : ''} ${bcls}" data-a="day" data-d="${ds}" aria-label="${d} ${MONTHS[m]}, ${n} shooting${n > 1 ? 's' : ''}${bl.length ? ', bloqué' : ''}">${d}${n ? `<span class="badge">${n}</span>` : ''}</button>`;
  }
  const mk = `${y}-${pad(m + 1)}`;
  const mi = st.items.filter((i) => i.date.startsWith(mk) && active(i));
  const total = mi.reduce((s, i) => s + (Number(i.prix) || 0), 0);
  const d0 = new Date();
  const nowKey = `${todayStr()}T${pad(d0.getHours())}:${pad(d0.getMinutes())}`;
  const up = st.items.filter((i) => active(i) && `${i.date}T${i.heure}` >= nowKey).sort(cmp).slice(0, 5);

  return `<div class="bar">
      <button class="ib" data-a="prevM" aria-label="Mois précédent">‹</button>
      <h1>${cap(MONTHS[m])} ${y}<small>${esc(syncLabel())}</small></h1>
      <button class="ib" data-a="nextM" aria-label="Mois suivant">›</button>
      <button class="ib" data-a="refresh" aria-label="Actualiser">⟳</button>
    </div>
    <div class="grid">${cells}</div>
    <div class="summary"><b>${mi.length}</b> shooting${mi.length > 1 ? 's' : ''} ce mois${total ? ` · ${money(total)} DT` : ''}</div>
    <div class="bar" style="gap:8px">
      <button class="pill ghost" data-a="today">Aujourd'hui</button>
      <button class="pill" data-a="xl" data-y="${y}" data-m="${m}">⬇ Excel de ${MONTHS[m]}</button>
      <button class="pill" data-a="sheet" data-y="${y}" data-m="${m}">📊 Sheet</button>
    </div>
    <h2>À venir</h2>
    ${up.length ? `<div class="list">${up.map((i) => cardHTML(i, true)).join('')}</div>` : '<div class="empty">Aucun shooting à venir</div>'}`;
}

function dayHTML() {
  const ds = st.day;
  const items = st.items.filter((i) => i.date === ds).sort(cmp);
  const act = items.filter(active);
  const slots = freeSlots(ds);
  return `<div class="bar">
      <button class="ib" data-a="back" aria-label="Retour">‹</button>
      <h1>${esc(cap(fmtLong(ds)))}<small>${act.length} shooting${act.length > 1 ? 's' : ''}</small></h1>
    </div>
    <div class="lbl">Créneaux libres${CFG.DAY_START === 0 && CFG.DAY_END === 24 ? ' (24h/24)' : ` (${CFG.DAY_START}h–${CFG.DAY_END}h)`}</div>
    <div class="slots">${slots.length ? slots.map(([a, b]) => `<span class="chip">${min2hm(a)} – ${b >= 1440 ? '24:00' : min2hm(b)}</span>`).join('') : (blocksOn(ds).some(blockFull) ? '<span class="chip" style="background:#fbd5d5;color:#8a1f1f">⛔ Journée bloquée</span>' : '<span class="chip" style="background:var(--warn-soft);color:var(--warn)">Journée complète</span>')}</div>
    ${blocksOn(ds).map((b) => `<div class="blk">⛔ <span>${esc(blockText(b))}</span><button class="ib" data-a="delblock" data-id="${esc(b.id)}" aria-label="Supprimer le blocage">🗑</button></div>`).join('')}
    <div class="bar" style="gap:8px"><button class="pill ghost" data-a="newblock" data-d="${ds}">⛔ Bloquer un créneau / la journée</button></div>
    <h2>Shootings</h2>
    ${items.length ? `<div class="list">${items.map((i) => cardHTML(i, false)).join('')}</div>` : '<div class="empty">Aucun shooting ce jour.<br>Créneau entièrement disponible ✅</div>'}
    <button class="fab" data-a="new" data-d="${ds}">＋ Nouveau shooting</button>`;
}

function exportsHTML() {
  const y = st.expYear;
  const rows = MONTHS.map((name, m) => {
    const mk = `${y}-${pad(m + 1)}`;
    const all = st.items.filter((i) => i.date.startsWith(mk));
    const act = all.filter(active);
    const total = act.reduce((s, i) => s + (Number(i.prix) || 0), 0);
    return `<div class="mrow"><div class="m"><b>${name}</b><small>${act.length} shooting${act.length > 1 ? 's' : ''}${all.length > act.length ? ` · ${all.length - act.length} annulé${all.length - act.length > 1 ? 's' : ''}` : ''}${total ? ` · ${money(total)} DT` : ''}</small></div>
      <button class="pill" data-a="xl" data-y="${y}" data-m="${m}" ${all.length ? '' : 'disabled'}>⬇ Excel</button>
      <button class="pill" data-a="sheet" data-y="${y}" data-m="${m}" ${all.length ? '' : 'disabled'}>📊 Sheet</button></div>`;
  }).join('');
  return `<div class="bar">
      <button class="ib" data-a="expPrev">‹</button><h1>Export Excel<small>Un fichier par mois</small></h1><button class="ib" data-a="expNext">›</button>
    </div>
    <div class="bar"><h1 style="text-align:center">${y}</h1></div>
    <div class="list">${rows}</div>`;
}

function settingsHTML() {
  const info = st.info || {};
  return `<div class="bar"><h1>Réglages<small>${esc(syncLabel())} · ${st.items.length} shooting${st.items.length > 1 ? 's' : ''} en mémoire</small></h1></div>
    ${outbox.length ? `<div class="set"><p>⏳ ${outbox.length} modification${outbox.length > 1 ? 's' : ''} gardée${outbox.length > 1 ? 's' : ''} sur ce téléphone, en attente d'envoi.</p></div>` : ''}
    <div class="set"><p>Récupérer les dernières données du serveur.</p><button class="btn alt" data-a="refresh">⟳ Actualiser maintenant</button></div>
    <div class="set"><p>${st.installEvt ? 'Installez l\'application sur l\'écran d\'accueil pour l\'ouvrir en un geste.' : 'Pour l\'installer : menu ⋮ de Chrome › « Installer l\'application » (ou « Ajouter à l\'écran d\'accueil »).'}</p>
      ${st.installEvt ? '<button class="btn" data-a="install">📲 Installer l\'application</button>' : ''}</div>
    <div class="set"><p>Vos données restent dans votre compte Google :</p>
      ${info.sheetUrl ? `<p><a href="${esc(info.sheetUrl)}" target="_blank" rel="noopener">📄 Tableur des shootings (Google Sheets)</a></p>` : ''}
      ${info.folderUrl ? `<p><a href="${esc(info.folderUrl)}" target="_blank" rel="noopener">📁 Dossier des contrats (Google Drive)</a></p>` : '<p>(liens disponibles une fois connecté)</p>'}
      ${info.recapFolderUrl ? `<p><a href="${esc(info.recapFolderUrl)}" target="_blank" rel="noopener">📊 Dossier des récaps mensuels (Google Sheets)</a></p>` : ''}
      ${info.factureFolderUrl ? `<p><a href="${esc(info.factureFolderUrl)}" target="_blank" rel="noopener">🧾 Dossier des factures (Google Drive)</a></p>` : ''}
      <p>Modèle de facture : ${info.factureOk ? 'configuré ✓' : 'non configuré (voir le guide)'}</p>
      <p>Notifications : Google Agenda ${info.telegram ? '+ Telegram ' : ''}+ e-mail.</p></div>
    ${info.waActif ? `<div class="set"><p><b>💬 Message WhatsApp d'arrivée</b> (envoyé en 1 appui, 1 h avant). Texte actuel :</p><p class="hint" style="white-space:pre-line">${esc(info.waMessage || '')}</p><p class="hint">Pour le modifier : variable WHATSAPP_MESSAGE dans Code.gs.</p></div>` : ''}
    <div class="set"><button class="btn danger" data-a="logout">Changer le code d'accès</button></div>`;
}

/* ---------- formulaire ---------- */
function openForm(item, dateStr, opts) {
  opts = opts || {};
  const isNew = !item;
  const ds = item ? item.date : dateStr;
  const slots = freeSlots(ds);
  const it = item || {
    prenom: '', nom: '', telephone: '', date: ds,
    heure: (() => { const c = slots.find(([a, b]) => a <= 600 && b > 600); return c ? '10:00' : slots.length ? min2hm(slots[0][0]) : '10:00'; })(),
    duree: CFG.DEFAULT_DURATION, prix: '', paiement: 'Non payé', statut: 'Confirmé', notes: '', contrats: [],
    type: 'Shooting', mode: '', avance: '', facturation: 'Facture', cin: '', wa_stop: '', wa_envoye: '',
  };
  form = { item: item ? normItem(item) : null, pending: opts.pending || [], cid: opts.cid || newCid(), dirty: false };
  const durs = DURS.includes(it.duree) ? DURS : DURS.concat([it.duree]).sort((a, b) => a - b);
  const sh = $('#sheet');
  sh.innerHTML = `<div class="wrap">
    <div class="bar"><button class="ib" data-a="closeForm" aria-label="Fermer">✕</button>
      <h1>${isNew ? 'Nouveau shooting' : 'Shooting'}<small>${esc(cap(fmtLong(ds)))}</small></h1></div>
    <div class="field"><div class="lbl">Type</div><div class="seg">
      ${TYPES.map((p) => `<label><input type="radio" name="typ" value="${p}" ${p === it.type ? 'checked' : ''}><span>${p}</span></label>`).join('')}
    </div></div>
    <div class="row2">
      <div class="field"><label for="f_prenom">Prénom</label><input id="f_prenom" value="${esc(it.prenom)}" autocomplete="off" autocapitalize="words"></div>
      <div class="field"><label for="f_nom">Nom</label><input id="f_nom" value="${esc(it.nom)}" autocomplete="off" autocapitalize="words"></div>
    </div>
    <div class="field"><label for="f_tel">Téléphone</label><input id="f_tel" type="tel" inputmode="tel" value="${esc(it.telephone)}" autocomplete="off"></div>
    <div class="field"><label for="f_cin">CIN / Passeport (pour la facture)</label><input id="f_cin" type="text" value="${esc(it.cin)}" autocomplete="off"></div>
    <div class="row2">
      <div class="field"><label for="f_date">Date</label><input id="f_date" type="date" value="${esc(it.date)}"></div>
      <div class="field"><label for="f_heure">Heure</label><input id="f_heure" type="time" step="900" value="${esc(it.heure)}"></div>
    </div>
    <div class="row2">
      <div class="field"><label for="f_duree">Durée</label><select id="f_duree">${durs.map((d) => `<option value="${d}" ${d === it.duree ? 'selected' : ''}>${esc(fmtDur(d))}</option>`).join('')}</select></div>
      <div class="field"><label for="f_prix">Prix (DT)</label><input id="f_prix" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.prix)}"></div>
    </div>
    <div id="avail" class="avail" hidden></div>
    <div class="field"><div class="lbl">Paiement</div><div class="seg">
      ${PAY.map((p) => `<label><input type="radio" name="pay" value="${esc(p)}" ${p === it.paiement ? 'checked' : ''}><span>${esc(p)}</span></label>`).join('')}
    </div></div>
    <div class="row2">
      <div class="field"><label for="f_avance">Avance (DT)</label><input id="f_avance" type="number" inputmode="decimal" min="0" step="any" value="${esc(it.avance)}"></div>
      <div class="field"><label for="f_mode">Mode de paiement</label><select id="f_mode">${[''].concat(MODES).map((p) => `<option value="${esc(p)}" ${p === it.mode ? 'selected' : ''}>${p ? esc(p) : '— Non précisé'}</option>`).join('')}</select></div>
    </div>
    <div class="field"><div class="lbl">Statut</div><div class="seg">
      ${['Confirmé', 'Annulé'].map((p) => `<label><input type="radio" name="stat" value="${p}" ${p === it.statut ? 'checked' : ''}><span>${p}</span></label>`).join('')}
    </div></div>
    <div class="field"><div class="lbl">Facturation</div><div class="seg">
      ${FACTS.map((p) => `<label><input type="radio" name="fac" value="${p}" ${p === it.facturation ? 'checked' : ''}><span>${p}</span></label>`).join('')}
    </div><div id="inv"></div></div>
    ${(st.info && st.info.waActif) ? `<div class="field"><div class="lbl">💬 Message WhatsApp d'arrivée</div>
      <label class="chk"><input type="checkbox" id="f_wa" ${it.wa_stop ? '' : 'checked'}><span>Me préparer le message 1 h avant l'arrivée</span></label>
      <div class="hint">${it.wa_envoye ? esc('Déjà notifié / envoyé : ' + it.wa_envoye + '. ') : ''}Décochez pour <b>annuler l'envoi</b> pour cette personne.</div>
      ${isNew ? '' : '<button class="btn alt" data-a="wa" type="button" style="margin-top:8px">💬 Envoyer le message maintenant</button>'}
    </div>` : ''}
    <div class="field"><label for="f_notes">Notes</label><textarea id="f_notes" rows="2">${esc(it.notes)}</textarea></div>
    <div class="field"><div class="lbl">Contrat signé</div>
      <div id="cts" class="contracts"></div>
      <div class="row2">
        <label class="btn alt" for="f_cam">📷 Scanner</label>
        <label class="btn alt" for="f_gal">🖼 Galerie</label>
      </div>
      <input id="f_cam" type="file" accept="image/*" capture="environment" hidden>
      <input id="f_gal" type="file" accept="image/*" multiple hidden>
    </div>
  </div>
  <div class="sticky"><div class="in">
    ${isNew ? '' : '<button class="btn danger sm" data-a="del">🗑</button>'}
    <button class="btn" data-a="save">Enregistrer</button>
  </div></div>`;
  sh.hidden = false; sh.scrollTop = 0;
  push('form');
  renderContracts();
  renderInvoice();
  updateAvail();
}

function renderContracts() {
  const box = $('#cts'); if (!box || !form) return;
  const saved = (form.item ? form.item.contrats : []).map((c, i) => `<button class="chip" data-a="viewct" data-f="${esc(c.id)}">📄 Page ${i + 1}</button>`).join('');
  const queued = (form.item ? pendingPhotos(form.item.id) : []).map((o, i) => `<button class="chip pending" data-a="rmop" data-u="${esc(o.uid)}" title="Retirer">⏳ Envoi en attente ${i + 1} ✕</button>`).join('');
  const pend = form.pending.map((_, i) => `<button class="chip pending" data-a="rmpending" data-i="${i}" title="Retirer">⏳ Photo ${i + 1} ✕</button>`).join('');
  box.innerHTML = (saved + queued + pend) || '<span class="lbl" style="margin:0">Aucun contrat joint</span>';
}

const invUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
function renderInvoice() {
  const box = $('#inv'); if (!box || !form) return;
  const fac = ($('input[name=fac]:checked') || {}).value || 'Facture';
  const it = form.item;
  if (it && it.fact_num !== '') {
    box.innerHTML = `<div class="invrow">
        <a class="chip ct" href="${esc(invUrl(it.fact_pdf))}" target="_blank" rel="noopener">🧾 Facture N°${esc(it.fact_num)} · ouvrir</a>
        <a class="chip" href="https://drive.google.com/open?id=${esc(it.fact_doc)}" target="_blank" rel="noopener">✏️ Modifier</a>
        <button class="chip" type="button" data-a="reinv">↻ Mettre à jour</button></div>
      <p class="hint">Le numéro ne change jamais. « Mettre à jour » régénère la facture avec les données enregistrées.</p>`;
  } else if (fac !== 'Facture') {
    box.innerHTML = `<p class="hint">Pas de numéro : « ${esc(fac.toUpperCase())} » s'affichera dans la colonne N° Facture de l'Excel.</p>`;
  } else if (it && !hasOps(it.id)) {
    box.innerHTML = `<button class="btn alt" type="button" data-a="mkinv" style="margin-top:8px">🧾 Créer la facture maintenant</button>
      <p class="hint">Sinon, elle est créée automatiquement avec « Excel du mois », une fois le shooting terminé.</p>`;
  } else {
    box.innerHTML = `<p class="hint">La facture sera créée automatiquement avec « Excel du mois », une fois le shooting terminé.</p>`;
  }
}

async function makeInvoice(regen) {
  if (!form || !form.item) return;
  if (form.dirty) { toast('Enregistrez d\'abord vos modifications, puis rouvrez la fiche.', true); return; }
  if (!navigator.onLine) { toast('Connexion nécessaire pour créer la facture.', true); return; }
  const done = busy(regen ? 'Mise à jour de la facture…' : 'Création de la facture…');
  try {
    const r = await api('invoice', { id: form.item.id, regen: !!regen }, 120000);
    const warn = r.item._warning || '';
    upsert(r.item); form.item = normItem(r.item);
    done(); renderInvoice();
    if (warn) toast(warn, true); else toast(regen ? 'Facture mise à jour ✓' : `Facture N°${r.item.fact_num} créée ✓`);
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}

// créneau bloqué, sauf si le shooting est déjà enregistré à ce même horaire (on peut alors modifier d'autres champs)
function blockedNow(ds, h, d, statut) {
  const it = form && form.item;
  if (it && it.date === ds && it.heure === h && it.duree === d) return null;
  return blockHit(ds, h, d);
}
function updateAvail() {
  const el = $('#avail'); if (!el || !form) return;
  const ds = $('#f_date').value, h = $('#f_heure').value, d = Number($('#f_duree').value);
  if (!ds || !h || !d) { el.hidden = true; return; }
  const c = conflicts(ds, h, d, form.item ? form.item.id : null);
  el.hidden = false;
  const bh = blockedNow(ds, h, d);
  if (bh) {
    el.className = 'avail bad blk-bad';
    el.textContent = '⛔ Créneau bloqué : ' + blockText(bh);
  } else if (c.length) {
    el.className = 'avail bad';
    el.textContent = '⚠️ Chevauche : ' + c.map((i) => `${i.heure}–${endHM(i)} ${fullName(i)}`).join(' · ');
  } else {
    el.className = 'avail';
    el.textContent = `✅ Créneau libre (${h} – ${min2hm(hm2min(h) + d)})`;
  }
}

function readForm() {
  const g = (id) => $('#' + id).value.trim();
  const v = {
    prenom: g('f_prenom'), nom: g('f_nom'), telephone: g('f_tel'), cin: g('f_cin'), date: g('f_date'), heure: g('f_heure'),
    duree: Number($('#f_duree').value), prix: g('f_prix'),
    paiement: $('input[name=pay]:checked').value, statut: $('input[name=stat]:checked').value, notes: g('f_notes'),
    type: $('input[name=typ]:checked').value, mode: $('#f_mode').value, avance: g('f_avance'),
    facturation: $('input[name=fac]:checked').value,
  };
  if ($('#f_wa')) v.wa_stop = $('#f_wa').checked ? '' : 'oui';
  if (!v.prenom && !v.nom) throw new Error('Saisissez au moins un nom ou un prénom.');
  if (!v.date) throw new Error('Choisissez la date.');
  if (!v.heure) throw new Error('Choisissez l\'heure.');
  v.prix = v.prix === '' ? '' : Number(v.prix);
  v.avance = v.avance === '' ? '' : Number(v.avance);
  if (v.avance !== '' && !(v.avance >= 0)) throw new Error('Avance invalide.');
  return v;
}

async function saveForm() {
  let v;
  try { v = readForm(); } catch (e) { toast(e.message, true); return; }
  if (v.statut === 'Confirmé') {
    const bh = blockedNow(v.date, v.heure, v.duree);
    if (bh) { toast('⛔ Créneau bloqué : ' + blockText(bh), true); return; }
    const c = conflicts(v.date, v.heure, v.duree, form.item ? form.item.id : null);
    if (c.length && !confirm('Ce créneau chevauche :\n' + c.map((i) => `• ${i.heure}–${endHM(i)} ${fullName(i)}`).join('\n') + '\n\nEnregistrer quand même ?')) return;
  }
  const isNew = !form.item;
  const id = isNew ? form.cid : form.item.id;
  const done = busy('Enregistrement…');
  let item = null, warn = '';
  let queued = !navigator.onLine || hasOps(id);   // hors ligne, ou des envois déjà en attente pour ce shooting
  let netFail = !navigator.onLine;
  if (!queued) {
    try {
      const payload = Object.assign({}, v);
      if (isNew) payload.clientId = form.cid; else payload.id = id;
      const r = await api('save', { item: payload }, 15000);
      item = r.item; warn = item._warning || '';
      upsert(item);
      form.item = normItem(item);
    } catch (e) {
      if (isNet(e)) { queued = true; netFail = true; }
      else { done(); if (!handleAuth(e)) toast(errMsg(e), true); return; }
    }
  }
  if (queued) {
    await queueSave(id, isNew, v);
    for (const data of form.pending) await queuePhoto(id, data);
    form.pending = [];
    done(); closeLayer('form');
    toast(netFail ? 'Enregistré sur le téléphone ⏳ — envoi automatique au retour du réseau' : 'Enregistré ✓');
    refresh();
    return;
  }
  // Photos du contrat (nouveau shooting) : envoi après l'enregistrement
  try {
    while (form.pending.length) {
      const n = form.pending.length;
      setBusyMsg(`Envoi du contrat (${n} restant${n > 1 ? 's' : ''})…`);
      const r = await api('addContract', { id: item.id, data: form.pending[0] }, 60000);
      form.pending.shift(); item = r.item; upsert(item); form.item = normItem(item);
    }
  } catch (e) {
    if (isNet(e)) {
      for (const data of form.pending) await queuePhoto(item.id, data);
      form.pending = [];
      done(); closeLayer('form');
      toast('Shooting enregistré ✓ Le contrat sera envoyé au retour du réseau ⏳');
      refresh();
      return;
    }
    done();
    toast('Shooting enregistré, mais l\'envoi du contrat a échoué : ' + errMsg(e), true);
    const keep = form.pending.slice();
    closeLayerSilently();
    openForm(item, item.date, { pending: keep });
    return;
  }
  done();
  closeLayer('form');
  if (warn) toast(warn, true); else toast('Enregistré ✓');
}
function closeLayerSilently() { // referme le formulaire sans re-rendre (réouverture immédiate)
  if (layers[layers.length - 1] === 'form') layers.pop();
  const sh = $('#sheet'); sh.hidden = true; sh.innerHTML = ''; form = null;
}

async function deleteItem() {
  if (!form || !form.item) return;
  const id = form.item.id;
  if (!confirm(`Supprimer définitivement le shooting de ${fullName(form.item)} (et ses contrats) ?\n\nPour garder une trace, préférez le statut « Annulé ».`)) return;
  const done = busy('Suppression…');
  const viaQueue = async (msg) => { await queueDelete(id); done(); closeLayer('form'); toast(msg); refresh(); };
  const later = 'Suppression enregistrée ⏳ — envoi au retour du réseau';
  if (!navigator.onLine) { await viaQueue(later); return; }
  if (hasOps(id)) { await viaQueue('Supprimé'); return; }
  try {
    await api('delete', { id }, 15000);
    st.items = st.items.filter((x) => x.id !== id); saveCache();
    done(); closeLayer('form'); toast('Supprimé');
  } catch (e) {
    if (isNet(e)) { await viaQueue(later); return; }
    done(); if (!handleAuth(e)) toast(errMsg(e), true);
  }
}

/* ---------- contrats ---------- */
function compress(file, max, quality) {
  max = max || 1800; quality = quality || 0.72;
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      try {
        let w = img.naturalWidth, h = img.naturalHeight; const k = Math.min(1, max / Math.max(w, h));
        w = Math.round(w * k); h = Math.round(h * k);
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', quality));
      } catch (e) { reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image illisible')); };
    img.src = url;
  });
}

async function addPhotos(fileList) {
  const files = Array.from(fileList || []); if (!files.length || !form) return;
  const done = busy('Préparation de la photo…');
  try {
    const imgs = [];
    for (const f of files) imgs.push(await compress(f));
    if (!form.item) { form.pending.push(...imgs); done(); renderContracts(); return; }
    const id = form.item.id; let queuedN = 0;
    for (let k = 0; k < imgs.length; k++) {
      setBusyMsg(`Envoi du contrat ${k + 1}/${imgs.length}…`);
      if (queuedN || !navigator.onLine || hasOps(id)) { await queuePhoto(id, imgs[k]); queuedN++; continue; }
      try {
        const r = await api('addContract', { id, data: imgs[k] }, 60000);
        form.item = normItem(r.item); upsert(r.item);
      } catch (e) {
        if (isNet(e)) { await queuePhoto(id, imgs[k]); queuedN++; } else throw e;
      }
    }
    done(); renderContracts();
    if (queuedN) { toast('Contrat gardé sur le téléphone ⏳ — envoi au retour du réseau'); refresh(); }
    else toast('Contrat ajouté ✓');
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}

async function viewContract(fileId) {
  if (!form || !form.item) return;
  const it = form.item; const c = it.contrats.find((x) => x.id === fileId); if (!c) return;
  const lb = $('#lightbox');
  lb.innerHTML = `<div class="top"><button data-a="closeLb">✕</button><b>${esc(c.name)}</b>
    <a href="${esc(driveUrl(c.id))}" target="_blank" rel="noopener"><button type="button">Drive ↗</button></a>
    <button class="del" data-a="delct" data-f="${esc(c.id)}">🗑</button></div>
    <div class="img"><div class="spin"></div></div>`;
  lb.hidden = false; push('lb');
  try {
    let data = ctCache.get(fileId);
    if (!data) { data = (await api('getContract', { id: it.id, fileId }, 60000)).data; ctCache.set(fileId, data); }
    const box = $('#lightbox .img'); if (box) box.innerHTML = `<img alt="Contrat" src="${data}">`;
  } catch (e) {
    const box = $('#lightbox .img'); if (box) box.innerHTML = `<p style="color:#fff;padding:20px;text-align:center">${esc(isNet(e) ? 'Connexion nécessaire pour afficher ce contrat.' : errMsg(e))}</p>`;
  }
}

async function deleteContract(fileId) {
  if (!form || !form.item) return;
  if (!confirm('Supprimer cette page du contrat ?')) return;
  const done = busy('Suppression…');
  try {
    const r = await api('removeContract', { id: form.item.id, fileId });
    form.item = normItem(r.item); upsert(r.item); ctCache.delete(fileId);
    done(); closeLayer('lb'); renderContracts(); toast('Page supprimée');
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}

/* ---------- export Excel ---------- */
const MONTH_UP = ['JANVIER', 'FEVRIER', 'MARS', 'AVRIL', 'MAI', 'JUIN', 'JUILLET', 'AOUT', 'SEPTEMBRE', 'OCTOBRE', 'NOVEMBRE', 'DECEMBRE'];
const MONTH_LOW = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];

// « NB DE JRS » comme dans le récapitulatif : 1H, 5H, 1H30, 1J …
function durXl(min) {
  if (min >= 480 && min % 480 === 0) return `${min / 480}J`;
  const h = Math.floor(min / 60), r = min % 60;
  if (!h) return `${r}MIN`;
  return r ? `${h}H${pad(r)}` : `${h}H`;
}
function ended(i) {
  const d0 = new Date(), today = todayStr();
  return i.date < today || (i.date === today && hm2min(i.heure) + i.duree <= d0.getHours() * 60 + d0.getMinutes());
}
const invoiceDueLocal = (i) => active(i) && i.facturation === 'Facture' && i.fact_num === '' && ended(i);

// Construit la feuille « RECAP EVENEMENTS » : mêmes colonnes, couleurs, fusions et bordures que le tableau d'origine,
// avec en plus la colonne Heure.
function recapSheet(y, m, rows) {
  const NC = 9;                                    // colonnes du tableau : A..I ; la colonne J (PAIEMENT) est à droite
  const rTotal = 3 + rows.length;
  const ws = {}, merges = [];
  const BLACK = '000000';
  const edge = (style) => ({ style, color: { rgb: BLACK } });
  const FILL = { yellow: 'FFFF00', green: 'D9EAD3', done: '93C47D', gray: 'B7B7B7', total: 'FFE599' };
  const style = (o) => {
    const st = { font: { name: 'Arial', sz: 10, bold: !!o.bold, color: { rgb: o.color || BLACK } },
      alignment: { horizontal: o.h || 'center', vertical: 'center' } };
    if (o.fill) st.fill = { patternType: 'solid', fgColor: { rgb: o.fill }, bgColor: { indexed: 64 } };
    if (o.border) st.border = o.border;
    return st;
  };
  const borderAt = (r, c) => {                     // épais autour du bloc du mois, fin à l'intérieur
    if (r === 1) return { top: edge('thin'), left: edge('thin'), right: edge('thin'), bottom: edge('medium') };
    return {
      top: edge(r === 2 ? 'medium' : 'thin'), bottom: edge(r === rTotal ? 'medium' : 'thin'),
      left: edge(c === 0 ? 'medium' : 'thin'), right: edge(c === NC - 1 ? 'medium' : 'thin'),
    };
  };
  const put = (r, c, v, o, extra) => {
    const cell = (typeof v === 'number') ? { t: 'n', v } : { t: 's', v: v == null ? '' : String(v) };
    cell.s = style(o || {});
    if (extra) Object.assign(cell, extra);
    ws[XLSX.utils.encode_cell({ r, c })] = cell;
  };
  const inBlock = (r, c, o) => Object.assign({ border: borderAt(r, c) }, o);

  // titre
  put(0, 0, `RECAP EVENEMENTS - ${y} -`, { bold: true });
  for (let c = 1; c < NC; c++) put(0, c, '', {});
  merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: NC - 1 } });

  // en-têtes
  ['Evenement', 'Vis a vis', 'Date', 'Heure', 'NB DE JRS', 'AVANCE', 'Prix HT', 'N° Facture', 'DONE']
    .forEach((h, c) => put(1, c, h, inBlock(1, c, { bold: true })));
  put(1, NC, 'PAIEMENT', { bold: true });

  // bandeau du mois
  put(2, 0, MONTH_UP[m], Object.assign(inBlock(2, 0, { bold: true, fill: FILL.gray }), {}));
  ws[XLSX.utils.encode_cell({ r: 2, c: 0 })].s.border = { top: edge('medium'), bottom: edge('thin'), left: edge('medium'), right: edge('medium') };
  for (let c = 1; c < NC; c++) put(2, c, '', inBlock(2, c, { fill: FILL.gray }));
  merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: NC - 1 } });

  // lignes
  let total = 0;
  rows.forEach((i, k) => {
    const r = 3 + k;
    const g = (c, o) => inBlock(r, c, Object.assign({ fill: FILL.green }, o));
    put(r, 0, i.type.toUpperCase(), inBlock(r, 0, { fill: FILL.yellow }));
    put(r, 1, fullName(i), g(1));
    const d = parseYMD(i.date);
    put(r, 2, `${d.getDate()}-${MONTH_LOW[d.getMonth()]}-${d.getFullYear()}`, g(2));
    put(r, 3, i.heure, g(3));
    put(r, 4, durXl(i.duree), g(4));
    if (i.avance === '') put(r, 5, '-', g(5)); else put(r, 5, Number(i.avance), g(5));
    if (i.prix === '') put(r, 6, '', g(6)); else { put(r, 6, Number(i.prix), g(6)); total += Number(i.prix); }
    if (i.fact_num !== '') {
      put(r, 7, `N°${i.fact_num}`, g(7, { bold: true, color: 'FF0000' }),
        i.fact_pdf ? { l: { Target: invUrl(i.fact_pdf), Tooltip: 'Ouvrir la facture dans Google Drive' } } : null);
    } else put(r, 7, i.facturation === 'Gratuit' ? 'GRATUIT' : (i.facturation === 'Collab' ? 'COLLAB' : ''), g(7));
    put(r, 8, ended(i) ? '✔' : '', inBlock(r, 8, { fill: FILL.done, bold: true, color: '274E13' }));
    put(r, NC, (i.mode || '').toLowerCase(), { h: 'left' });
  });

  // total du mois (formule : elle suit vos modifications manuelles dans Excel)
  const T = (c, o) => inBlock(rTotal, c, Object.assign({ fill: FILL.total }, o));
  put(rTotal, 0, `TOTAL ${MONTH_UP[m]}`, T(0, { bold: true }));
  for (let c = 1; c <= 5; c++) put(rTotal, c, '', T(c));
  merges.push({ s: { r: rTotal, c: 0 }, e: { r: rTotal, c: 5 } });
  ws[XLSX.utils.encode_cell({ r: rTotal, c: 6 })] = { t: 'n', v: total, f: `SUM(G4:G${rTotal})`, s: style(Object.assign({ bold: true, color: 'FF0000' }, T(6, { fill: FILL.total }))) };
  put(rTotal, 7, '', T(7)); put(rTotal, 8, '', T(8));

  ws['!merges'] = merges;
  ws['!cols'] = [16, 34, 20, 9, 12, 11, 12, 14, 9, 16].map((wch) => ({ wch }));
  ws['!rows'] = Array.from({ length: rTotal + 1 }, () => ({ hpx: 24 }));
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rTotal, c: NC } });
  return ws;
}

async function exportMonth(y, m) {
  if (typeof XLSX === 'undefined' || !XLSX.utils) { toast('Module Excel indisponible.', true); return; }
  const mk = `${y}-${pad(m + 1)}`;
  const done = busy('Préparation du fichier Excel…');
  let note = '';
  try {
    await flush();                                  // d'abord les modifications faites hors ligne
    const todo = st.items.filter((i) => i.date.startsWith(mk) && invoiceDueLocal(i));
    if (todo.length) {
      if (navigator.onLine && !outbox.length) {
        setBusyMsg(`Création des factures (${todo.length})… cela peut prendre un moment`);
        try {
          const r = await api('invoicesMonth', { month: mk }, 240000);
          (r.items || []).forEach((it) => upsert(it));
          if (r.errors && r.errors.length) note = r.errors[0];
        } catch (e) { if (e.message === 'AUTH') throw e; note = 'Factures non créées : ' + errMsg(e); }
      } else note = 'Factures non créées (hors ligne ou envois en attente) : refaites l\'export une fois connecté.';
    }
    setBusyMsg('Préparation du fichier Excel…');
    await refreshQuiet();
  } catch (e) { if (handleAuth(e)) { done(); return; } }
  done();
  const rows = st.items.filter((i) => i.date.startsWith(mk) && active(i)).sort(cmp);
  if (!rows.length) { toast('Aucun shooting ce mois-ci.', true); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, recapSheet(y, m, rows), `${cap(MONTHS[m])} ${y}`);
  XLSX.writeFile(wb, `Recap_Evenements_${mk}.xlsx`);
  if (note) toast(note, true); else toast('Fichier Excel téléchargé ✓');
}
// Ouvre le Google Sheets récapitulatif du mois (créé et mis à jour automatiquement sur le serveur)
async function openSheet(y, m) {
  if (!navigator.onLine) { toast('Connexion nécessaire pour ouvrir le Sheet.', true); return; }
  const mk = `${y}-${pad(m + 1)}`;
  const done = busy('Ouverture du Sheet…');
  try {
    await flush();
    const r = await api('recapMonth', { month: mk }, 120000);
    done();
    if (!window.open(r.url, '_blank')) location.href = r.url;
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}
/* ---------- blocages ---------- */
function openBlockForm(ds) {
  form = { block: true, dirty: false, item: null, pending: [], cid: '' };
  const sh = $('#sheet');
  sh.innerHTML = `<div class="wrap">
    <div class="bar"><button class="ib" data-a="closeForm" aria-label="Fermer">✕</button>
      <h1>⛔ Bloquer<small>Aucune réservation possible sur cette période</small></h1></div>
    <div class="row2">
      <div class="field"><label for="b_date">Du</label><input id="b_date" type="date" value="${esc(ds)}"></div>
      <div class="field"><label for="b_fin_date">Jusqu'au (facultatif)</label><input id="b_fin_date" type="date" value=""></div>
    </div>
    <label class="chk"><input type="checkbox" id="b_all" checked><span>Toute la journée</span></label>
    <div class="row2" id="b_times" hidden>
      <div class="field"><label for="b_debut">De</label><input id="b_debut" type="time" step="900" value="08:00"></div>
      <div class="field"><label for="b_fin">À</label><input id="b_fin" type="time" step="900" value="18:00"></div>
    </div>
    <div class="field"><label for="b_motif">Motif (facultatif)</label><input id="b_motif" placeholder="Travaux, congés, indisponible…" maxlength="80"></div>
    <div class="hint">Si vous choisissez une date de fin, toutes les journées de la période sont bloquées. Les réservations déjà existantes ne sont pas annulées.</div>
  </div>
  <div class="sticky"><div class="in"><button class="btn" data-a="saveblock">⛔ Bloquer</button></div></div>`;
  sh.hidden = false; sh.scrollTop = 0;
  push('form');
}
function syncBlockForm() {
  const multi = $('#b_fin_date').value && $('#b_fin_date').value > $('#b_date').value;
  if (multi) $('#b_all').checked = true;
  $('#b_all').disabled = !!multi;
  $('#b_times').hidden = $('#b_all').checked;
}
async function saveBlockForm() {
  const g = (id) => $('#' + id).value.trim();
  const b = { date: g('b_date'), date_fin: g('b_fin_date'), allDay: $('#b_all').checked, debut: g('b_debut'), fin: g('b_fin'), motif: g('b_motif') };
  if (!b.date) { toast('Choisissez la date.', true); return; }
  if (b.date_fin && b.date_fin < b.date) { toast('La date de fin doit être après la date de début.', true); return; }
  if (!b.allDay && (!b.debut || !b.fin || b.fin <= b.debut)) { toast('Vérifiez les heures du créneau.', true); return; }
  if (!navigator.onLine) { toast('Connexion nécessaire pour bloquer un créneau.', true); return; }
  const done = busy('Enregistrement…');
  try {
    const r = await api('saveBlock', { block: b }, 30000);
    st.blocks = r.blocks; saveBlocks();
    done(); closeLayer('form');
    if (r._warning) toast(r._warning, true); else toast('Créneau bloqué ✓');
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}
async function deleteBlockUI(id) {
  if (!confirm('Supprimer ce blocage ?')) return;
  if (!navigator.onLine) { toast('Connexion nécessaire.', true); return; }
  const done = busy('Suppression…');
  try {
    const r = await api('deleteBlock', { id }, 30000);
    st.blocks = r.blocks; saveBlocks(); done(); render(); toast('Blocage supprimé ✓');
  } catch (e) { done(); if (!handleAuth(e)) toast(errMsg(e), true); }
}

/* ---------- WhatsApp : message d'arrivée (ouverture de la conversation, message prêt) ---------- */
function waPhoneJS(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  const pre = (st.info && st.info.waPrefixe) || '216';
  if (!d) return '';
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.length === 8) d = pre + d;
  else if (d[0] === '0' && d.length === 9) d = pre + d.slice(1);
  return d.length >= 10 && d.length <= 15 ? d : '';
}
async function sendWhatsApp() {
  const tpl = st.info && st.info.waMessage;
  if (!tpl) { toast('Ouvrez une première fois l\'application avec du réseau pour charger le message.', true); return; }
  const g = (id) => $('#' + id).value.trim();
  const phone = waPhoneJS(g('f_tel'));
  if (!phone) { toast('Numéro de téléphone absent ou invalide.', true); return; }
  const vals = { prenom: g('f_prenom'), nom: g('f_nom'), heure: g('f_heure'), date: fmtFR(g('f_date')), duree: fmtDur(Number($('#f_duree').value)), type: $('input[name=typ]:checked').value.toLowerCase() };
  const msg = tpl.replace(/\{(prenom|nom|heure|date|duree|type)\}/g, (m, k) => vals[k]);
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`;
  if (!window.open(url, '_blank')) location.href = url;
  const id = form && form.item && form.item.id;
  if (id && navigator.onLine) {   // on note que le message a été envoyé : plus de notification pour cette personne
    const d = new Date();
    api('save', { item: { id, wa_envoye: `${ymd(d.getFullYear(), d.getMonth(), d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` } }, 15000)
      .then((r) => { upsert(r.item); form.item = normItem(r.item); }).catch(() => {});
  }
}

async function refreshQuiet() {
  try {
    const r = await api('list', null, 15000);
    st.items = overlayOutbox(r.items.map(normItem)); saveCache();
    st.sync = new Date().toISOString(); lsSet(KEY.sync, st.sync);
  } catch (e) { if (e.message === 'AUTH') throw e; }
}

/* ---------- accès ---------- */
async function unlock() {
  const code = ($('#code') || {}).value || '';
  if (!code.trim()) return;
  st.token = code.trim();
  const done = busy('Connexion…');
  try {
    st.info = await api('ping');
    lsSet(KEY.token, st.token);
    done();
    await refresh();
    render();
  } catch (e) {
    done(); st.token = '';
    $('#view').innerHTML = lockHTML(errMsg(e));
  }
}
function logout(authFailed) {
  st.token = ''; lsDel(KEY.token);
  $('#view').innerHTML = lockHTML(authFailed ? 'Code d\'accès incorrect ou modifié.' : '');
  $('#tabs').hidden = true;
}

/* ---------- événements ---------- */
const actions = {
  tab(el) { st.tab = el.dataset.t; if (st.tab === 'month' && st.day) { closeLayer('day'); return; } render(); },
  prevM() { st.m--; if (st.m < 0) { st.m = 11; st.y--; } render(); },
  nextM() { st.m++; if (st.m > 11) { st.m = 0; st.y++; } render(); },
  today() { const d = new Date(); st.y = d.getFullYear(); st.m = d.getMonth(); render(); },
  day(el) { st.day = el.dataset.d; push('day'); render(); $('#view').scrollTop = 0; },
  back() { closeLayer('day'); },
  new(el) { openForm(null, el.dataset.d); },
  open(el) { const it = st.items.find((x) => x.id === el.dataset.id); if (it) openForm(it); },
  closeForm() { closeLayer('form'); },
  newblock(el) { openBlockForm(el.dataset.d); },
  saveblock() { saveBlockForm(); },
  delblock(el) { deleteBlockUI(el.dataset.id); },
  wa() { sendWhatsApp(); },
  save() { saveForm(); },
  del() { deleteItem(); },
  viewct(el) { viewContract(el.dataset.f); },
  closeLb() { closeLayer('lb'); },
  delct(el) { deleteContract(el.dataset.f); },
  mkinv() { makeInvoice(false); },
  reinv() { if (confirm('Régénérer la facture avec les données enregistrées ? Le numéro reste le même.')) makeInvoice(true); },
  rmpending(el) { form.pending.splice(Number(el.dataset.i), 1); renderContracts(); },
  rmop(el) { outbox = outbox.filter((o) => o.uid !== el.dataset.u || o.sending); persistOutbox(); updateBanner(); renderContracts(); },
  xl(el) { exportMonth(Number(el.dataset.y), Number(el.dataset.m)); },
  sheet(el) { openSheet(Number(el.dataset.y), Number(el.dataset.m)); },
  expPrev() { st.expYear--; render(); },
  expNext() { st.expYear++; render(); },
  refresh() { refresh(true); },
  install() { const e = st.installEvt; if (!e) return; e.prompt(); e.userChoice.finally(() => { st.installEvt = null; render(); }); },
  logout() { if (confirm('Changer le code d\'accès sur cet appareil ?')) logout(false); },
  unlock() { unlock(); },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (el && actions[el.dataset.a]) { e.preventDefault(); actions[el.dataset.a](el); return; }
  const tab = e.target.closest('#tabs button');
  if (tab) actions.tab(tab);
});
document.addEventListener('input', (e) => {
  if (!e.target.closest('#sheet')) return;
  if (form && e.target.id !== 'f_cam' && e.target.id !== 'f_gal') form.dirty = true;
  if (/^f_(date|heure|duree)$/.test(e.target.id)) updateAvail();
});
document.addEventListener('change', (e) => {
  if (e.target.closest('#sheet')) {
    if (form && e.target.id !== 'f_cam' && e.target.id !== 'f_gal') form.dirty = true;
    if (/^f_(date|heure|duree)$/.test(e.target.id)) updateAvail();
    if (e.target.name === 'fac') renderInvoice();
    if (e.target.id === 'b_all' || e.target.id === 'b_fin_date' || e.target.id === 'b_date') syncBlockForm();
    if (e.target.name === 'pay' && e.target.value === '50%') {   // avance proposée : la moitié du prix (modifiable)
      const av = $('#f_avance'), px = $('#f_prix');
      if (av && px && av.value === '' && px.value !== '') av.value = String(Math.round(Number(px.value) / 2 * 100) / 100);
    }
  }
  if (e.target.id === 'f_cam' || e.target.id === 'f_gal') { addPhotos(e.target.files); e.target.value = ''; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'code') unlock(); });
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); st.installEvt = e; if (st.tab === 'settings') render(); });

/* ---------- démarrage ---------- */
setOffline(!navigator.onLine);
render();
(async () => {
  await loadOutbox();
  updateBanner();
  render();
  if (st.token) {
    refresh();
    api('ping').then((i) => { st.info = i; if (st.tab === 'settings') render(); }).catch(() => {});
  }
})();
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  // une nouvelle version de l'application vient d'être installée : on recharge pour l'utiliser tout de suite
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloading && !form) { reloading = true; location.reload(); }
  });
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
})();
