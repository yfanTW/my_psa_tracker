'use strict';
/* PSA 送鑑追蹤 — 純前端，資料存在 GitHub 私有 repo（或本機瀏覽器） */

// ---------------------------------------------------------------- utils
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const pad = n => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const num = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, '')); return isNaN(n) ? 0 : n; };
const sum = arr => arr.reduce((a, b) => a + b, 0);

function b64encode(str) { return bytesToB64(new TextEncoder().encode(str)); }
function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

// ---------------------------------------------------------------- constants & state
const LS = { settings: 'psa.settings', local: 'psa.localData', view: 'psa.view', filters: 'psa.filters', sort: 'psa.sort.v2', sort2: 'psa.sort2', psaToken: 'psa.psaApiToken' };
const EMPTY_FILTERS = { q: '', status: '', sub: '', agent: '', plan: '', auto: '', grade: '', year: '', stage: '', photo: '', paid: '' };
const DEFAULT_SORT = { key: 'recv', dir: 'asc' }; // 預設依收件日期（代送收件，沒有就用 PSA 收件）
const DEFAULT_SORT2 = { key: 'cert', dir: 'asc' }; // 第二排序：第一排序一樣時，再依 PSA 編號小到大
const MORE_FILTERS = ['plan', 'auto', 'grade', 'year', 'stage', 'photo', 'paid']; // 收在「篩選 / 排序」選單裡的

const DEFAULT_STAGES = [
  { id: 'to_agent', name: '寄給代送' },
  { id: 'agent_recv', name: '代送收件' },
  { id: 'agent_ship', name: '代送寄出 PSA' },
  // PSA 網站上的進度（2026 新版）
  { id: 'arrived', name: 'PSA 收件' },
  { id: 'verify', name: 'Order Verification' },
  { id: 'research', name: 'Research & ID' },
  { id: 'grading', name: 'Auth & Grading' },
  { id: 'assembly', name: 'Encapsulation' },
  { id: 'qa', name: 'Holder & Label Review' },
  { id: 'grades_ready', name: 'Grades Ready' },
  { id: 'psa_shipped', name: 'Complete' },
  { id: 'agent_back', name: '代送收回' },
  { id: 'received', name: '收到' },
];
// 照片種類（依顯示順序）。card / slab 是舊版沒分正反面的照片
const PHOTO_KINDS = {
  card_front: '卡片正面', card_back: '卡片背面',
  slab_front: '評級卡正面', slab_back: '評級卡背面',
  psa_front: '評級卡正面（PSA）', psa_back: '評級卡背面（PSA）',
  card: '卡片', slab: '評級卡',
};
const KIND_ORDER = Object.keys(PHOTO_KINDS);
const UPLOAD_KINDS = ['card_front', 'card_back', 'slab_front', 'slab_back'];

let settings = readJSON(LS.settings);
const state = {
  data: null,
  sha: null,
  rev: 0,          // 每次修改 +1
  savedRev: 0,     // 已儲存的版本
  saving: false,
  view: localStorage.getItem(LS.view) || 'table',
  filters: Object.assign({ ...EMPTY_FILTERS }, readJSON(LS.filters) || {}),
  sort: Object.assign({ ...DEFAULT_SORT }, readJSON(LS.sort) || {}),
  sort2: Object.assign({ ...DEFAULT_SORT2 }, readJSON(LS.sort2) || {}),
};
const isDirty = () => state.rev !== state.savedRev;
const mobileMQ = matchMedia('(max-width: 720px)');
const isGithub = () => settings && settings.mode !== 'local';

function readJSON(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

function emptyData() {
  return { version: 3, currency: 'NT$', stages: DEFAULT_STAGES.map(s => ({ ...s })), submissions: [], cards: [] };
}
function normalize(d) {
  d = d && typeof d === 'object' ? d : emptyData();
  d.version ??= 1;
  d.currency ??= 'NT$';
  if (!Array.isArray(d.stages) || !d.stages.length) d.stages = DEFAULT_STAGES.map(s => ({ ...s }));
  if (!Array.isArray(d.submissions)) d.submissions = [];
  if (!Array.isArray(d.cards)) d.cards = [];
  const migrateV2 = d.version < 2; // v1 只有「卡片名稱」（其實填的是球員）和一個分數
  d.cards.forEach(c => {
    if (!c.dates || typeof c.dates !== 'object') c.dates = {};
    if (!Array.isArray(c.photos)) c.photos = [];
    if (migrateV2 && c.player === undefined) { c.player = c.title || ''; c.title = ''; }
    c.player ??= '';
    c.autoGrade ??= '';
    c.paid = !!c.paid;
  });
  const notes = [];
  if (migrateV2) { d.version = 2; notes.push('原本的「卡片名稱」已移到「球員」欄'); }
  if (d.version < 3) { // v3：PSA 中間階段改成網站新版的進度
    const st = d.stages, at = id => st.findIndex(s => s.id === id);
    const OLD = { grading: ['Grading', 'Auth & Grading'], assembly: ['Assembly', 'Encapsulation'], qa: ['QA Checks', 'Holder & Label Review'], psa_shipped: ['PSA 寄回', 'Complete'] };
    let changed = false;
    for (const [id, [from, to]] of Object.entries(OLD)) { const s = st[at(id)]; if (s && s.name === from) { s.name = to; changed = true; } } // 只改沒自訂過的名稱
    if (at('arrived') >= 0 && at('verify') < 0) { st.splice(at('arrived') + 1, 0, { id: 'verify', name: 'Order Verification' }); changed = true; }
    if (at('qa') >= 0 && at('grades_ready') < 0) { st.splice(at('qa') + 1, 0, { id: 'grades_ready', name: 'Grades Ready' }); changed = true; }
    d.version = 3;
    if (changed) notes.push('PSA 的階段已改成新版：Order Verification → Research & ID → Auth & Grading → Encapsulation → Holder & Label Review → Grades Ready → Complete，原本的日期都保留');
  }
  if (notes.length) d._migrated = notes.join('；');
  return d;
}

// ---------------------------------------------------------------- GitHub API
const encPath = p => p.split('/').map(encodeURIComponent).join('/');
const repoBase = (s = settings) => `https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`;
function ghHeaders(token = settings.token, accept = 'application/vnd.github+json') {
  return { Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
}
async function ghError(r) {
  let msg = '';
  try { msg = (await r.json()).message || ''; } catch { /* ignore */ }
  const hint = {
    401: 'Token 無效或已過期',
    403: 'Token 權限不足（需要該 repo 的 Contents 讀寫權限）',
    404: '找不到 repo 或檔案，請檢查帳號 / repo 名稱，以及 token 是否有授權這個 repo',
  }[r.status] || '';
  const e = new Error(`GitHub ${r.status}${hint ? '：' + hint : ''}${msg ? `（${msg}）` : ''}`);
  e.status = r.status;
  return e;
}
// 所有寫入排隊執行，避免同時 commit 造成衝突
let ghQueue = Promise.resolve();
function enqueue(fn) { const p = ghQueue.then(fn, fn); ghQueue = p.catch(() => {}); return p; }

async function ghPutFile(path, b64, sha, message) {
  return enqueue(async () => {
    const body = { message, content: b64, branch: settings.branch };
    if (sha) body.sha = sha;
    const r = await fetch(`${repoBase()}/contents/${encPath(path)}`, { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
    if (!r.ok) throw await ghError(r);
    return (await r.json()).content.sha;
  });
}
async function ghDeleteFile(path, sha, message) {
  return enqueue(async () => {
    const r = await fetch(`${repoBase()}/contents/${encPath(path)}`, {
      method: 'DELETE', headers: ghHeaders(), body: JSON.stringify({ message, sha, branch: settings.branch }),
    });
    if (!r.ok && r.status !== 404) throw await ghError(r);
  });
}
async function ghGetData() {
  const r = await fetch(`${repoBase()}/contents/${encPath(settings.path)}?ref=${encodeURIComponent(settings.branch)}`, { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) {
    const rr = await fetch(repoBase(), { headers: ghHeaders(), cache: 'no-store' }); // 確認 repo 本身存在
    if (!rr.ok) throw await ghError(rr);
    return { data: null, sha: null };
  }
  if (r.status === 409) return { data: null, sha: null }; // 空的 repo
  if (!r.ok) throw await ghError(r);
  const j = await r.json();
  let content = j.content;
  if (!content && j.sha) { // 超過 1MB 時 contents API 不回內容，改用 blob API
    const br = await fetch(`${repoBase()}/git/blobs/${j.sha}`, { headers: ghHeaders(), cache: 'no-store' });
    if (!br.ok) throw await ghError(br);
    content = (await br.json()).content;
  }
  return { data: JSON.parse(b64decode(content || '')), sha: j.sha };
}
async function ghPutData(data, sha) {
  try {
    return await ghPutFile(settings.path, b64encode(JSON.stringify(data, null, 2) + '\n'), sha,
      `更新卡片資料 ${new Date().toLocaleString('zh-TW', { hour12: false })}`);
  } catch (e) {
    if (e.status === 409 || e.status === 422) {
      const c = new Error(`GitHub 上的資料已經在別的地方（另一台裝置 / 分頁）被修改過。請先到「更多 → 設定」匯出 JSON 備份，再重新載入。（${e.message}）`);
      c.conflict = true;
      throw c;
    }
    throw e;
  }
}
async function ghCheckRepo(s) {
  const r = await fetch(repoBase(s), { headers: ghHeaders(s.token), cache: 'no-store' });
  if (!r.ok) throw await ghError(r);
  return r.json();
}

// ---------------------------------------------------------------- photos
const photoCache = new Map(); // path -> Promise<objectURL>
function loadPhoto(path) {
  if (!photoCache.has(path)) {
    const p = (async () => {
      const r = await fetch(`${repoBase()}/contents/${encPath(path)}?ref=${encodeURIComponent(settings.branch)}`,
        { headers: ghHeaders(undefined, 'application/vnd.github.raw+json') });
      if (!r.ok) throw await ghError(r);
      return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'image/jpeg' }));
    })();
    p.catch(() => photoCache.delete(path));
    photoCache.set(path, p);
  }
  return photoCache.get(path);
}
function hydratePhotos(root = document) {
  if (!isGithub()) return;
  $$('img[data-photo]:not([src])', root).forEach(img => {
    loadPhoto(img.dataset.photo).then(u => { img.src = u; }).catch(() => { img.classList.add('broken'); img.alt = '讀取失敗'; });
  });
}
async function resizeImage(file, max = 1600, quality = 0.85) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    src = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error(`無法讀取「${file.name}」，格式可能不支援（請用 JPG / PNG）`));
      i.src = URL.createObjectURL(file);
    });
  }
  const k = Math.min(1, max / Math.max(src.width, src.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(src.width * k); cv.height = Math.round(src.height * k);
  cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
  return new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('圖片轉換失敗'))), 'image/jpeg', quality));
}
async function uploadPhoto(cardId, kind, file, source) {
  const blob = await resizeImage(file);
  const path = `photos/${cardId}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}-${kind}.jpg`;
  const b64 = bytesToB64(new Uint8Array(await blob.arrayBuffer()));
  const sha = await ghPutFile(path, b64, null, `上傳照片 ${path}`);
  photoCache.set(path, Promise.resolve(URL.createObjectURL(blob)));
  return source ? { path, kind, sha, source } : { path, kind, sha };
}
function deletePhotos(list) {
  return Promise.allSettled(list.filter(p => p.sha && p.path).map(p => ghDeleteFile(p.path, p.sha, `刪除照片 ${p.path}`)));
}
function coverPhoto(c) {
  const ps = c.photos || [];
  for (const k of ['psa_front', 'slab_front', 'slab', 'card_front', 'card']) { const p = ps.find(x => x.kind === k); if (p) return p; }
  return ps[0];
}
// 照片可能存在私有 repo（path），或只是外部連結（url，例如存檔失敗時保留 PSA 的圖片網址）
function photoImg(p, extra = '') {
  return p.path ? `<img data-photo="${esc(p.path)}" ${extra}>` : `<img src="${esc(p.url)}" referrerpolicy="no-referrer" ${extra}>`;
}

const lightbox = $('#lightbox');
// items: [{ p: 照片, cap: 說明 }]，可以同時放正面和背面
function openLightbox(items, caption) {
  const box = $('#lbImgs');
  box.className = items.length > 1 ? 'two' : '';
  box.innerHTML = items.map((it, i) => `<figure><img data-i="${i}" alt="${esc(it.cap || '')}"><figcaption>${esc(it.cap || '')}</figcaption></figure>`).join('');
  items.forEach((it, i) => {
    const img = $(`img[data-i="${i}"]`, box);
    if (it.p.path) loadPhoto(it.p.path).then(u => { img.src = u; }).catch(e => toast(e.message, 'err'));
    else { img.referrerPolicy = 'no-referrer'; img.src = it.p.url; }
  });
  $('#lbCap').textContent = caption || '';
  hidePreview();
  lightbox.showModal();
}
// 點卡片縮圖時要顯示的照片：優先評級卡正反面，沒有的話用一般卡片照片，都沒有就是 null
function viewSet(c) {
  const ps = c.photos || [];
  const usable = p => p && (!p.path || isGithub());
  const pick = kinds => kinds.map(k => ps.find(p => p.kind === k)).find(usable) || null;
  const pair = (label, front, back) => (front || back
    ? { label, items: [front && { p: front, cap: `${label}正面` }, back && { p: back, cap: `${label}背面` }].filter(Boolean) }
    : null);
  return pair('評級卡', pick(['psa_front', 'slab_front', 'slab']), pick(['psa_back', 'slab_back'])) ||
    pair('卡片', pick(['card_front', 'card']), pick(['card_back']));
}
function openViewer(c) {
  const v = viewSet(c);
  if (v) openLightbox(v.items, cardName(c));
}

// 滑鼠移到縮圖上：顯示放大預覽
const preview = $('#hoverPreview');
function hidePreview() { preview.hidden = true; }
function placePreview(e) {
  const w = preview.offsetWidth, h = preview.offsetHeight;
  let x = e.clientX + 16, y = e.clientY - h / 2;
  if (x + w > innerWidth - 8) x = e.clientX - w - 16;
  y = Math.max(8, Math.min(y, innerHeight - h - 8));
  preview.style.left = x + 'px'; preview.style.top = y + 'px';
}

// ---------------------------------------------------------------- PSA 官方 API（抓卡片資料與圖片）
// GitHub 模式：PSA token 存在私有資料 repo 的 settings.json（跟 cards.json 分開，匯出備份時不會帶出去），
// 換裝置只要連上 GitHub 就有；本機模式才存在瀏覽器。
const CFG_PATH = 'settings.json';
const repoCfg = { data: {}, sha: null, loaded: false };
const psaToken = () => (isGithub() ? repoCfg.data.psaToken || '' : localStorage.getItem(LS.psaToken) || '');
async function loadRepoConfig() {
  repoCfg.data = {}; repoCfg.sha = null; repoCfg.loaded = false;
  try {
    const r = await fetch(`${repoBase()}/contents/${encPath(CFG_PATH)}?ref=${encodeURIComponent(settings.branch)}`, { headers: ghHeaders(), cache: 'no-store' });
    if (r.ok) {
      const j = await r.json();
      repoCfg.data = JSON.parse(b64decode(j.content || '')) || {};
      repoCfg.sha = j.sha;
    } else if (r.status !== 404 && r.status !== 409) throw await ghError(r);
    repoCfg.loaded = true;
  } catch (e) { console.warn('讀取 settings.json 失敗', e); return; }
  // 舊版存在瀏覽器裡的 PSA token：搬進 repo
  const old = localStorage.getItem(LS.psaToken);
  if (old && !repoCfg.data.psaToken) {
    try { await setPsaToken(old); localStorage.removeItem(LS.psaToken); toast('PSA token 已搬到私有 repo，其他裝置也能用'); }
    catch (e) { console.warn(e); }
  } else if (old) localStorage.removeItem(LS.psaToken);
}
async function setPsaToken(token) {
  if (!isGithub()) {
    if (token) localStorage.setItem(LS.psaToken, token); else localStorage.removeItem(LS.psaToken);
    return;
  }
  if (!repoCfg.loaded) throw new Error('還沒讀到私有 repo 的設定，請先重新載入');
  if ((repoCfg.data.psaToken || '') === token) return;
  const next = { ...repoCfg.data };
  if (token) next.psaToken = token; else delete next.psaToken;
  repoCfg.sha = await ghPutFile(CFG_PATH, b64encode(JSON.stringify(next, null, 2) + '\n'), repoCfg.sha, '更新設定（PSA token）');
  repoCfg.data = next;
}
async function psaApi(path) {
  const t = psaToken();
  if (!t) throw new Error('請先到「更多 → 設定」填入 PSA API Token');
  const r = await fetch(`https://api.psacard.com/publicapi/cert/${path}`, { headers: { Authorization: `bearer ${t}` } });
  if (r.status === 401 || r.status === 403) throw new Error('PSA API Token 無效或已過期，請到 PSA 網站重新產生');
  if (r.status === 429) { const e = new Error('PSA API 今天的免費額度（每天 100 次）用完了，明天再試'); e.quota = true; throw e; }
  if (!r.ok) throw new Error(`PSA API 錯誤 ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}
const AUTO_RE = /AUTO(?:GRAPH)?\s*(?:GRADE)?\s*:?\s*(\d+(?:\.\d+)?)/;
function psaGradeOf(cardGrade) {
  const g = String(cardGrade || '').toUpperCase().replace(AUTO_RE, '').replace(/[\/|,]\s*$/, '').trim();
  if (!g) return '';
  const m = g.match(/(\d+(?:\.\d+)?)\s*$/) || g.match(/(\d+(?:\.\d+)?)/);
  if (m) return m[1];
  if (g.includes('AUTH')) return 'AUTH';
  return g;
}
// 回傳 { info: 可帶入的欄位, images: [{kind, url}] }，只用 2 次 API
async function psaLookup(certNo) {
  const cert = String(certNo || '').replace(/\D/g, '');
  if (!cert) throw new Error('請先填 PSA 編號');
  const j = await psaApi(`GetByCertNumber/${cert}`);
  const pc = j && j.PSACert;
  if (!pc) throw new Error(`PSA 查不到證書 ${cert}${j?.ServerMessage ? `（${j.ServerMessage}）` : ''}`);
  // 簽名分數：PSA 雙分數卡（卡片分數 + 簽名分數）。欄位名稱各版本不一，盡量都試
  const autoRaw = pc.AutographGrade || pc.AutoGrade || pc.AutographCardGrade ||
    (String(pc.CardGrade || '').toUpperCase().match(AUTO_RE) || String(pc.GradeDescription || '').toUpperCase().match(AUTO_RE) || [])[1] || '';
  const info = {
    player: pc.Subject || '',
    title: pc.Variety || '',
    year: pc.Year || '',
    set: pc.Brand || '',
    cardNo: pc.CardNumber ? (String(pc.CardNumber).startsWith('#') ? pc.CardNumber : '#' + pc.CardNumber) : '',
    grade: psaGradeOf(pc.CardGrade),
    autoGrade: autoRaw ? ((String(autoRaw).match(/\d+(?:\.\d+)?/) || [])[0] || String(autoRaw).toUpperCase()) : '',
  };
  let images = [];
  try {
    const imgs = await psaApi(`GetImagesByCertNumber/${cert}`);
    images = (Array.isArray(imgs) ? imgs : []).filter(x => x && x.ImageURL)
      .map(x => ({ kind: x.IsFrontImage ? 'psa_front' : 'psa_back', url: x.ImageURL }));
  } catch (e) { if (e.quota) throw e; }
  return { info, images };
}
// 下載 PSA 圖片存進私有 repo；下載失敗（例如網路或跨網域限制）時改存成外部連結
async function psaSaveImages(card, images) {
  const have = new Set((card.photos || []).map(p => p.source || p.url).filter(Boolean));
  const added = [];
  for (const im of images) {
    if (have.has(im.url)) continue;
    let p = null;
    if (isGithub()) {
      try {
        const r = await fetch(im.url, { referrerPolicy: 'no-referrer' });
        if (!r.ok) throw new Error(String(r.status));
        p = await uploadPhoto(card.id, im.kind, await r.blob(), im.url);
      } catch (e) { console.warn('PSA 圖片下載失敗，改存連結', e); }
    }
    added.push(p || { kind: im.kind, url: im.url, source: im.url });
  }
  return added;
}
// 填入 PSA 資料：空白欄位才填；分數以 PSA 為準
const PSA_FIELDS = ['player', 'title', 'year', 'set', 'cardNo', 'grade', 'autoGrade'];
function applyPsaInfo(target, info) {
  const changed = [];
  for (const k of ['player', 'title', 'year', 'set', 'cardNo']) if (info[k] && !String(target[k] || '').trim()) { target[k] = info[k]; changed.push(k); }
  for (const k of ['grade', 'autoGrade']) if (info[k] && info[k] !== target[k]) { target[k] = info[k]; changed.push(k); }
  return changed;
}

async function psaFetchAll() {
  if (!psaToken()) { toast('請先到「更多 → 設定」填入 PSA API Token', 'err'); openSettings(false); return; }
  const list = state.data.cards.filter(c => String(c.certNo || '').replace(/\D/g, '') &&
    !(c.photos || []).some(p => p.kind === 'psa_front' || p.kind === 'psa_back'));
  if (!list.length) { toast('沒有需要抓的卡片（已有 PSA 圖片，或還沒填PSA 編號）'); return; }
  const max = 50; // 每張用 2 次，免費額度每天 100 次
  const todo = list.slice(0, max);
  if (!confirm(`要從 PSA 抓 ${todo.length} 張卡片的資料和圖片嗎？${list.length > max ? `\n（共 ${list.length} 張，PSA 每天只能查約 50 張，剩下的明天再按一次）` : ''}\n空白的名稱、年份、系列、卡號會自動填入，分數以 PSA 為準。`)) return;
  let ok = 0, imgs = 0;
  const fails = [];
  for (const [i, c] of todo.entries()) {
    setSync(`PSA 抓取中 ${i + 1}/${todo.length}…`);
    try {
      const { info, images } = await psaLookup(c.certNo);
      applyPsaInfo(c, info);
      const added = await psaSaveImages(c, images);
      c.photos = [...(c.photos || []), ...added];
      imgs += added.length; ok++;
      markDirty();
    } catch (e) {
      fails.push(`${cardName(c)}：${e.message}`);
      if (e.quota) break;
    }
  }
  render();
  if (ok) await save();
  toast(`PSA 抓取完成：${ok} 張、${imgs} 張圖片${fails.length ? `；${fails.length} 張失敗` : ''}`, fails.length ? 'err' : '', 6000);
  if (fails.length) console.warn(fails.join('\n'));
  if (fails.length) alert('以下卡片沒抓到：\n' + fails.slice(0, 15).join('\n'));
}
lightbox.onclick = () => lightbox.close();

// ---------------------------------------------------------------- load / save
async function load() {
  if (!settings) { state.data = null; render(); openSettings(true); return; }
  setSync('載入中…');
  try {
    if (settings.mode === 'local') {
      state.data = normalize(readJSON(LS.local));
      state.sha = null;
    } else {
      const r = await ghGetData();
      state.data = normalize(r.data);
      state.sha = r.sha;
      if (!r.data) toast('私有 repo 裡還沒有資料檔，第一次儲存時會自動建立');
      await loadRepoConfig();
    }
    state.rev = state.savedRev = 0;
    setSync(settings.mode === 'local' ? '本機模式' : '已同步', 'ok');
    if (state.data._migrated) {
      const msg = state.data._migrated;
      delete state.data._migrated;
      if (state.data.cards.length) {
        markDirty();
        toast(`資料格式已更新：${msg}。確認沒問題後按「儲存」。`, '', 10000);
      }
    }
  } catch (e) {
    console.error(e);
    setSync('載入失敗', 'err');
    toast(e.message, 'err', 6000);
  }
  render();
}

async function save() {
  if (!state.data || !isDirty() || state.saving) return false;
  state.saving = true;
  const rev = state.rev;
  setSync('儲存中…');
  updateSaveBtn();
  try {
    if (settings.mode === 'local') localStorage.setItem(LS.local, JSON.stringify(state.data));
    else state.sha = await ghPutData(state.data, state.sha);
    state.savedRev = rev;
    setSync(isDirty() ? '有未儲存的修改' : `已儲存 ${new Date().toLocaleTimeString('zh-TW', { hour12: false })}`, isDirty() ? 'dirty' : 'ok');
    return true;
  } catch (e) {
    console.error(e);
    setSync('儲存失敗', 'err');
    toast(e.message, 'err', 8000);
    return false;
  } finally {
    state.saving = false;
    updateSaveBtn();
  }
}

function markDirty() {
  state.rev++;
  setSync('有未儲存的修改', 'dirty');
  updateSaveBtn();
}
function updateSaveBtn() { $('#btnSave').disabled = !state.data || !isDirty() || state.saving; }
function setSync(text, cls = '') { const el = $('#syncStatus'); el.textContent = text; el.className = 'sync ' + cls; }

let toastTimer;
function toast(msg, cls = '', ms = 2600) {
  const el = $('#toast');
  el.textContent = msg; el.className = 'show ' + cls;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = cls; }, ms);
}

// ---------------------------------------------------------------- card helpers
const stages = () => state.data.stages;
const findCard = id => state.data.cards.find(c => c.id === id);
const findSub = id => state.data.submissions.find(s => s.id === id);
const subOf = c => (c.submissionId ? findSub(c.submissionId) : null);
const subLabel = s => [s.name, s.agent || '直送', s.service].filter(Boolean).join(' · ');
const cardName = c => c.player || c.title || '(未命名)';
const cardSub = c => [c.player ? c.title : '', c.year, c.set, c.cardNo].filter(Boolean).join(' · ');
const money = n => `${state.data.currency || ''}${(Math.round(n * 100) / 100).toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`;
const normGrade = g => String(g ?? '').replace(/^psa\s*/i, '').trim().toUpperCase();

// 這個批次到 PSA「Complete」就算完成（例如 eBay 直送，卡片不會寄回來）。沒設定過的批次，批次名稱或代送有 eBay 就自動算
const isEbay = s => /e-?bay/i.test(`${s.name || ''} ${s.agent || ''}`);
const endsAtComplete = s => !!s && (s.endAtComplete ?? isEbay(s));
const COMPLETE_ID = 'psa_shipped';
function cardProgress(c) {
  const st = stages();
  let lastIdx = -1, first = null, last = null;
  st.forEach((s, i) => {
    const v = c.dates[s.id];
    if (!v) return;
    lastIdx = i;
    if (!first || v < first) first = v;
    if (!last || v > last) last = v;
  });
  const done = st.length > 0 && (!!c.dates[st[st.length - 1].id] || (!!c.dates[COMPLETE_ID] && st.some(x => x.id === COMPLETE_ID) && endsAtComplete(subOf(c))));
  const today = todayStr();
  return {
    lastIdx, done, first, last,
    total: first ? dayDiff(first, done ? last : today) : null,
    sinceLast: last && !done ? dayDiff(last, today) : null,
    status: done ? 'done' : lastIdx < 0 ? 'notstarted' : 'active',
    stageName: lastIdx < 0 ? '尚未開始' : st[lastIdx].name,
  };
}
// 批次層級的費用（運費、代送費、其他）平均分攤到該批每張卡
function subFees(s) { return s ? num(s.shippingFee) + num(s.agentFee) + num(s.otherFee) : 0; }
function cardCost(c) {
  const s = subOf(c);
  let share = 0;
  if (s) {
    const n = state.data.cards.filter(x => x.submissionId === s.id).length;
    share = n ? subFees(s) / n : 0;
  }
  return num(c.gradingFee) + share;
}

function filteredCards() {
  const f = state.filters, q = f.q.trim().toLowerCase();
  return state.data.cards.filter(c => {
    const p = cardProgress(c), s = subOf(c);
    if (f.status && p.status !== f.status) return false;
    if (f.sub && (f.sub === '__none' ? !!s : c.submissionId !== f.sub)) return false;
    if (f.agent && (f.agent === '__direct' ? !!(s && s.agent) : (s?.agent || '') !== f.agent)) return false;
    if (f.plan && (f.plan === '__none' ? !!s?.service : (s?.service || '') !== f.plan)) return false;
    if (f.auto && (f.auto === 'yes') !== !!c.auto) return false;
    if (f.grade) {
      const g = normGrade(c.grade);
      if (f.grade === '__graded' ? !g : f.grade === '__ungraded' ? !!g : g !== f.grade) return false;
    }
    if (f.year && String(c.year || '').trim() !== f.year) return false;
    if (f.stage && (f.stage === '__none' ? p.lastIdx !== -1 : (p.lastIdx < 0 || stages()[p.lastIdx].id !== f.stage))) return false;
    if (f.photo && (f.photo === 'yes') !== !!viewSet(c)) return false;
    if (f.paid && (f.paid === 'yes') !== !!c.paid) return false;
    if (q) {
      const hay = [c.player, c.title, c.year, c.set, c.cardNo, c.limited, c.certNo, c.grade, c.autoGrade, c.note, c.auto ? '簽名 auto' : '', c.paid ? '已付款' : '未付款', s?.name, s?.psaOrderNo, s?.agent, s?.service]
        .join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------- sort
const gradeNum = v => { const n = parseFloat(normGrade(v)); return isNaN(n) ? null : n; };
const SORTS = {
  recv: ['收件日期（代送 / PSA）', c => c.dates.agent_recv || c.dates.arrived || null],
  player: ['球員', c => cardName(c).toLowerCase()],
  year: ['年份', c => num(c.year) || null],
  set: ['系列', c => (c.set || '').toLowerCase() || null],
  batch: ['批次', c => { const i = state.data.submissions.indexOf(subOf(c)); return i < 0 ? null : i; }], // 照送件批次的順序
  plan: ['送鑑定方案', c => subOf(c)?.service || null],
  stage: ['目前階段', c => cardProgress(c).lastIdx],
  last: ['最近一次更新日期', c => cardProgress(c).last],
  since: ['卡在目前階段的天數', c => cardProgress(c).sinceLast],
  total: ['總天數', c => cardProgress(c).total],
  grade: ['卡片分數', c => gradeNum(c.grade)],
  autoGrade: ['簽名分數', c => gradeNum(c.autoGrade)],
  fee: ['鑑定費', c => num(c.gradingFee) || null],
  paid: ['付款', c => (c.paid ? 1 : 0)],
  cert: ['PSA 編號', c => (certDigits(c.certNo) ? Number(certDigits(c.certNo)) : null)],
};
function sortGetter(key) {
  if (key.startsWith('d:')) { const id = key.slice(2); return c => c.dates[id] || null; } // 某個階段的日期
  return SORTS[key]?.[1];
}
function sortLabel(key) {
  if (key.startsWith('d:')) return stages().find(s => s.id === key.slice(2))?.name || '日期';
  return SORTS[key]?.[0] || '';
}
const isBlank = v => v == null || v === '';
function cmpVal(a, b, m) {
  if (isBlank(a)) return isBlank(b) ? 0 : 1; // 空的永遠排最後
  if (isBlank(b)) return -1;
  return (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'zh-Hant', { numeric: true })) * m;
}
// 第一排序 → 第二排序 → 原本順序
function sortCards(list) {
  const levels = [state.sort, state.sort2]
    .filter(s => s.key && sortGetter(s.key))
    .filter((s, i, arr) => arr.findIndex(x => x.key === s.key) === i) // 兩個選一樣的就只算一次
    .map(s => [sortGetter(s.key), s.dir === 'desc' ? -1 : 1]);
  if (!levels.length) return list;
  return list.map(c => [c, levels.map(([get]) => get(c))]).sort(([, a], [, b]) => {
    for (let i = 0; i < levels.length; i++) { const r = cmpVal(a[i], b[i], levels[i][1]); if (r) return r; }
    return 0;
  }).map(([c]) => c);
}
function setSort(key, dir, level = 1) {
  const [prop, def, ls] = level === 2 ? ['sort2', DEFAULT_SORT2, LS.sort2] : ['sort', DEFAULT_SORT, LS.sort];
  state[prop] = key === undefined ? { ...def } : { key, dir: dir || 'asc' };
  localStorage.setItem(ls, JSON.stringify(state[prop]));
  render();
}
// 點表頭：小到大 → 大到小 → 取消
function cycleSort(key) {
  const s = state.sort;
  if (s.key !== key) setSort(key, 'asc');
  else if (s.dir === 'asc') setSort(key, 'desc');
  else setSort(); // 第三次回到預設排序
}
function sortTh(key, label, cls = '') {
  const on = state.sort.key === key || (state.sort.key === 'recv' && (key === 'd:agent_recv' || key === 'd:arrived'));
  return `<th class="sortable${on ? ' sorted' : ''}${cls ? ' ' + cls : ''}" data-act="sort" data-sort="${esc(key)}" title="點一下排序">${label}<span class="sort-ind">${on ? (state.sort.dir === 'asc' ? '▲' : '▼') : ''}</span></th>`;
}

// ---------------------------------------------------------------- render
function render() {
  const wrap = $('.table-wrap') || $('.board');
  const scroll = wrap ? [wrap.scrollLeft, wrap.scrollTop] : null;
  const prevKind = wrap ? wrap.className : null;

  $$('#viewToggle button').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
  updateSaveBtn();
  const main = $('#main');

  if (!state.data) {
    $('#stats').innerHTML = '';
    main.innerHTML = `<div class="empty"><p>還沒有連接資料。</p><button class="primary" data-act="settings">開啟設定</button></div>`;
    return;
  }
  renderTopStats();
  renderFilterOptions();

  const cards = sortCards(filteredCards());
  renderFilterMenu(cards.length);
  if (!state.data.cards.length) {
    main.innerHTML = `<div class="empty"><p>還沒有任何卡片。</p>
      <button class="primary" data-act="add">＋ 新增第一張卡片</button>
      <button data-act="importCsv">從 CSV 匯入</button>
      ${settings?.mode === 'local' ? ' <button data-act="sample">載入範例資料</button>' : ''}</div>`;
    return;
  }
  if (state.view === 'board') main.innerHTML = renderBoard(cards);
  else if (state.view === 'stats') main.innerHTML = renderStatsView(cards);
  else main.innerHTML = mobileMQ.matches ? renderMobileList(cards) : renderTable(cards);

  const w = $('.table-wrap') || $('.board');
  if (scroll && w && w.className === prevKind) { w.scrollLeft = scroll[0]; w.scrollTop = scroll[1]; }
  hydratePhotos(main);
}

function renderTopStats() {
  const ps = state.data.cards.map(cardProgress);
  const done = ps.filter(p => p.done);
  const avg = done.length ? Math.round(sum(done.map(p => p.total || 0)) / done.length) : null;
  $('#stats').innerHTML =
    `<span>共 <b>${ps.length}</b> 張</span>` +
    `<span>進行中 <b>${ps.filter(p => p.status === 'active').length}</b></span>` +
    `<span>已完成 <b>${done.length}</b></span>` +
    (avg != null ? `<span class="hide-sm">完成平均 <b>${avg}</b> 天</span>` : '');
}

function renderFilterOptions() {
  const f = state.filters, subs = state.data.submissions;
  const agents = [...new Set(subs.map(s => s.agent).filter(Boolean))].sort();
  if (f.sub && f.sub !== '__none' && !findSub(f.sub)) f.sub = '';
  if (f.agent && f.agent !== '__direct' && !agents.includes(f.agent)) f.agent = '';
  $('#fSub').innerHTML = `<option value="">全部批次</option><option value="__none">（未分批）</option>` +
    subs.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('#fAgent').innerHTML = `<option value="">全部代送</option><option value="__direct">直送 / 未指定</option>` +
    agents.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
  $('#fSub').value = f.sub;
  $('#fAgent').value = f.agent;
  $('#fStatus').value = f.status;
  if ($('#fSearch').value !== f.q) $('#fSearch').value = f.q;
}

// 「篩選 / 排序」選單
function renderFilterMenu(shown) {
  const f = state.filters, d = state.data;
  const opts = (key, list, extra = '') => {
    const cur = f[key];
    if (cur && !cur.startsWith('__') && !list.some(([v]) => v === cur)) list.push([cur, cur]); // 目前選的值一定要在選項裡
    return extra + list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
  };
  const sel = (v, cur) => (v === cur ? ' selected' : '');
  const plans = [...new Set(d.submissions.map(s => s.service).filter(Boolean))].sort().map(x => [x, x]);
  const grades = [...new Set(d.cards.map(c => normGrade(c.grade)).filter(Boolean))].sort(gradeSort).map(g => [g, 'PSA ' + g]);
  const years = [...new Set(d.cards.map(c => String(c.year || '').trim()).filter(Boolean))].sort().reverse().map(y => [y, y]);
  const stageOpts = stages().map(s => [s.id, s.name]);
  const sortKeys = [...Object.keys(SORTS), ...stages().map(s => 'd:' + s.id)];
  const active = MORE_FILTERS.filter(k => f[k]).length;
  $('#filterMenu > summary').innerHTML = `篩選 / 排序${active ? ` <span class="count-badge">${active}</span>` : ''}${state.sort.key !== DEFAULT_SORT.key || state.sort.dir !== DEFAULT_SORT.dir || state.sort2.key !== DEFAULT_SORT2.key || state.sort2.dir !== DEFAULT_SORT2.dir ? ' <span class="sort-ind">⇅</span>' : ''} ▾`;
  const pop = $('#filterPop');
  pop.innerHTML = `
    <div class="fgrid">
      <label>送鑑定方案<select data-f="plan"><option value="">全部</option><option value="__none"${sel('__none', f.plan)}>（沒填方案）</option>${opts('plan', plans)}</select></label>
      <label>簽名<select data-f="auto"><option value="">全部</option><option value="yes"${sel('yes', f.auto)}>只看簽名卡</option><option value="no"${sel('no', f.auto)}>非簽名卡</option></select></label>
      <label>卡片分數<select data-f="grade"><option value="">全部</option><option value="__graded"${sel('__graded', f.grade)}>已出分</option><option value="__ungraded"${sel('__ungraded', f.grade)}>還沒出分</option>${opts('grade', grades)}</select></label>
      <label>年份<select data-f="year"><option value="">全部</option>${opts('year', years)}</select></label>
      <label>目前階段<select data-f="stage"><option value="">全部</option><option value="__none"${sel('__none', f.stage)}>尚未開始</option>${opts('stage', stageOpts)}</select></label>
      <label>照片<select data-f="photo"><option value="">全部</option><option value="yes"${sel('yes', f.photo)}>有照片</option><option value="no"${sel('no', f.photo)}>沒有照片</option></select></label>
      <label>付款<select data-f="paid"><option value="">全部</option><option value="no"${sel('no', f.paid)}>未付款</option><option value="yes"${sel('yes', f.paid)}>已付款</option></select></label>
    </div>
    ${[[1, '排序', state.sort, '新增順序'], [2, '第二排序', state.sort2, '不使用']].map(([lv, title, so, none]) => `<div class="fsort${lv === 2 ? ' second' : ''}">
      <label>${title}<select data-sortkey="${lv}"><option value=""${sel('', so.key)}>${none}</option>${sortKeys.map(k => `<option value="${esc(k)}"${sel(k, so.key)}>${esc(sortLabel(k))}${k.startsWith('d:') ? ' 的日期' : ''}</option>`).join('')}</select></label>
      <button type="button" data-sortdir="${lv}"${so.key ? '' : ' disabled'}>${so.dir === 'desc' ? '▼ 大到小 / 新到舊' : '▲ 小到大 / 舊到新'}</button>
    </div>`).join('')}
    <p class="muted small">第一排序一樣時，再用第二排序比。表格的欄位標題可以直接點來改第一排序。沒有值的卡片永遠排在最後。</p>
    <div class="ffoot"><span class="muted">顯示 <b>${shown}</b> / ${d.cards.length} 張</span>
      <button type="button" data-clearall>清除篩選、恢復預設排序</button></div>`;
}

function noMatch() {
  return `<div class="empty"><p>沒有符合篩選條件的卡片。</p><button data-act="clearFilters">清除篩選</button></div>`;
}
// PSA 編號：點數字複製，旁邊的小圖示連到 PSA 官網的證書頁
const LINK_ICON = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"/></svg>';
const certDigits = v => String(v || '').replace(/\D/g, '');
const psaCertUrl = v => (certDigits(v) ? `https://www.psacard.com/cert/${certDigits(v)}/psa` : '');
function certCell(cert) {
  if (!cert) return '';
  const url = psaCertUrl(cert);
  return `<span class="cert"><button type="button" class="cert-copy" data-act="copyCert" data-cert="${esc(cert)}" title="點一下複製">${esc(cert)}</button>` +
    (url ? `<a class="psa-link" data-act="extlink" href="${esc(url)}" target="_blank" rel="noopener" title="在 PSA 網站查看">${LINK_ICON}</a>` : '') + '</span>';
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove(); return ok;
  }
}
// PSA 的等級名稱
const GRADE_NAMES = { 10: 'GEM MT', 9: 'MINT', 8: 'NM-MT', 7: 'NM', 6: 'EX-MT', 5: 'EX', 4: 'VG-EX', 3: 'VG', 2: 'GOOD', 1.5: 'FR', 1: 'PR' };
// 「GEM MT 10」這種寫法只取數字
const gradeCore = g => { const n = normGrade(g), m = n.match(/(\d+(?:\.5)?)$/) || n.match(/^(\d+(?:\.5)?)/); return m ? m[1] : n; };
function gradeName(g) {
  const n = gradeCore(g);
  if (/^(A|AUTH|AUTHENTIC)$/.test(n)) return 'AUTHENTIC';
  const v = parseFloat(n);
  if (isNaN(v)) return '';
  if (GRADE_NAMES[v]) return GRADE_NAMES[v];
  return GRADE_NAMES[Math.floor(v)] ? GRADE_NAMES[Math.floor(v)] + '+' : ''; // 半級，例如 8.5 = NM-MT+
}
// 分數 + 等級名稱。stack = 上下排（表格），否則排成一行（看板、手機）
function gradeTag(g, kind = 'card', stack = false) {
  if (!g) return '';
  const n = gradeCore(g), isNum = !isNaN(parseFloat(n));
  const label = kind === 'auto' ? 'AUTO' : gradeName(g);
  const cls = `gtag${stack ? ' stack' : ''}${kind === 'auto' ? ' auto' : parseFloat(n) === 10 ? ' ten' : ''}`;
  return `<span class="${cls}" title="${kind === 'auto' ? '簽名分數' : '卡片分數'}"><b>${esc(isNum || kind === 'auto' ? n : label === 'AUTHENTIC' ? 'A' : g)}</b>${label && label !== n ? `<small>${esc(label)}</small>` : ''}</span>`;
}
function badges(c) {
  return (c.limited ? `<span class="badge">${esc(c.limited)}</span>` : '') +
    (c.auto ? '<span class="badge auto">簽名</span>' : '') +
    gradeTag(c.grade) + gradeTag(c.autoGrade, 'auto');
}
function thumb(c, cls = 'thumb') {
  const v = viewSet(c);
  if (!v) return '';
  return photoImg(v.items[0].p, `class="${cls} zoomable" alt="" draggable="false" data-act="viewPhotos" data-id="${esc(c.id)}" title="點一下看${v.label}${v.items.length > 1 ? '正反面' : ''}"`);
}

// --- table (desktop)
// PSA 內部的階段（PSA 收件 ~ PSA 寄回）欄位比較窄
// 日期欄的樣式：compact = PSA 中間階段的窄欄；noicon = 不顯示日曆圖示（點格子打開日曆）
const NOICON_STAGES = ['agent_recv', 'arrived', 'agent_back', 'received'];
function dateColClass(i) {
  const st = stages();
  if (NOICON_STAGES.includes(st[i].id)) return ' noicon';
  const a = st.findIndex(s => s.id === 'arrived'), b = st.findIndex(s => s.id === 'psa_shipped');
  return a >= 0 && b >= a && i > a && i <= b ? ' compact' : '';
}
function renderTable(cards) {
  if (!cards.length) return noMatch();
  const st = stages();
  let h = `<div class="table-wrap"><table class="grid"><thead><tr>
    ${sortTh('player', '卡片', 'sticky-col')}<th>限量</th><th>簽名</th>${sortTh('batch', '批次 / 代送')}${sortTh('plan', '送鑑定方案')}
    ${st.map((s, i) => sortTh('d:' + s.id, esc(s.name), 'date-col' + dateColClass(i))).join('')}
    ${sortTh('total', '天數')}${sortTh('grade', '卡片分數')}${sortTh('autoGrade', '簽名分數')}${sortTh('cert', 'PSA 編號')}${sortTh('fee', '鑑定費')}${sortTh('paid', '付款')}</tr></thead><tbody>`;
  for (const c of cards) h += tableRow(c);
  return h + '</tbody></table></div>';
}
function tableRow(c) {
  const p = cardProgress(c), s = subOf(c);
  return `<tr class="st-${p.status}" data-id="${esc(c.id)}">
    <td class="sticky-col"><div class="cell-card">${thumb(c)}<div>
      <button class="link" data-act="edit" data-id="${esc(c.id)}">${esc(cardName(c))}</button>
      <div class="sub">${esc(cardSub(c))}</div></div></div></td>
    <td>${esc(c.limited)}</td>
    <td>${c.auto ? '<span class="badge auto">簽名</span>' : ''}</td>
    <td>${s ? `${esc(s.name)}<div class="sub">${esc(s.agent || '直送')}</div>` : '<span class="muted">—</span>'}</td>
    <td>${s?.service ? `<span class="badge plan">${esc(s.service)}</span>` : ''}</td>
    ${stages().map((sg, i) => {
      const v = c.dates[sg.id] || '';
      return `<td class="date-col${i === p.lastIdx ? ' current' : ''}${dateColClass(i)}"><input type="date" class="${v ? '' : 'empty'}" data-act="date" data-id="${esc(c.id)}" data-stage="${esc(sg.id)}" value="${esc(v)}" title="${esc(sg.name)}"></td>`;
    }).join('')}
    <td class="num c-days">${daysCell(p)}</td>
    <td>${gradeTag(c.grade, 'card', true)}</td>
    <td>${gradeTag(c.autoGrade, 'auto', true)}</td>
    <td class="nowrap">${certCell(c.certNo)}</td>
    <td class="num">${num(c.gradingFee) ? money(num(c.gradingFee)) : ''}</td>
    <td>${payTag(c)}</td>
  </tr>`;
}
const payTag = c => `<button type="button" class="paytag ${c.paid ? 'paid' : 'unpaid'}" data-act="paid" data-id="${esc(c.id)}" title="點一下切換">${c.paid ? '已付款' : '未付款'}</button>`;
function daysCell(p) {
  if (p.total == null) return '';
  return `${p.total} 天${p.done ? ' <span class="badge done">完成</span>' : ''}${p.sinceLast != null ? `<div class="sub">此階段 ${p.sinceLast} 天</div>` : ''}`;
}
// 只更新一列的計算欄位，不重畫整個表格（避免打斷正在輸入的日期）
function refreshRow(c) {
  const tr = $(`tr[data-id="${CSS.escape(c.id)}"]`);
  if (!tr) return;
  const p = cardProgress(c);
  tr.className = 'st-' + p.status;
  $$('td.date-col', tr).forEach((td, i) => td.classList.toggle('current', i === p.lastIdx));
  $('.c-days', tr).innerHTML = daysCell(p);
}

// --- list (mobile 表格模式)
function renderMobileList(cards) {
  if (!cards.length) return noMatch();
  const st = stages();
  return `<div class="mlist">${cards.map(c => {
    const p = cardProgress(c), s = subOf(c);
    const cur = p.lastIdx >= 0 ? c.dates[st[p.lastIdx].id] : '';
    return `<article class="mcard st-${p.status}" data-act="edit" data-id="${esc(c.id)}">
      ${thumb(c, 'mthumb')}
      <div class="mbody">
        <div class="t-title">${esc(cardName(c))}</div>
        <div class="sub">${esc(cardSub(c))}</div>
        <div class="badges">${badges(c)}</div>
        ${c.certNo ? `<div class="mcert">${certCell(c.certNo)}</div>` : ''}
        <div class="mpay">${payTag(c)}</div>
        <div class="mstage"><b>${esc(p.stageName)}</b>${cur ? ` · ${esc(cur.slice(5).replace('-', '/'))}` : ''}${p.total != null ? ` · 共 ${p.total} 天` : ''}</div>
        <div class="dots" aria-hidden="true">${st.map((x, i) => `<i class="${c.dates[x.id] ? 'on' : ''}${i === p.lastIdx ? ' cur' : ''}"></i>`).join('')}</div>
        <div class="sub">${s ? esc(subLabel(s)) : '未分批'}</div>
      </div></article>`;
  }).join('')}</div>`;
}

// --- board
function renderBoard(cards) {
  if (!cards.length) return noMatch();
  const st = stages();
  const cols = [{ name: '尚未開始', idx: -1 }, ...st.map((s, i) => ({ name: s.name, idx: i }))];
  const by = new Map(cols.map(c => [c.idx, []]));
  cards.forEach(c => by.get(cardProgress(c).lastIdx).push(c));
  return `<div class="board">${cols.map(col => {
    const list = by.get(col.idx);
    return `<section class="col${col.idx === st.length - 1 ? ' last' : ''}" data-idx="${col.idx}">
      <header><span>${esc(col.name)}</span><span class="count">${list.length}</span></header>
      <div class="col-body">${list.map(cardTile).join('')}</div></section>`;
  }).join('')}</div>`;
}
function cardTile(c) {
  const p = cardProgress(c), s = subOf(c);
  const cur = p.lastIdx >= 0 ? c.dates[stages()[p.lastIdx].id] : '';
  const stale = p.sinceLast != null && p.sinceLast >= 30;
  return `<article class="tile" draggable="true" data-act="edit" data-id="${esc(c.id)}">
    ${thumb(c, 'tthumb')}
    <div class="t-title">${esc(cardName(c))}</div>
    <div class="sub">${esc(cardSub(c))}</div>
    <div class="badges">${badges(c)}</div>
    ${c.certNo ? `<div class="tcert">${certCell(c.certNo)}</div>` : ''}
    <div class="t-foot"><span>${s ? esc(subLabel(s)) : ''}</span>
      <span>${cur ? esc(cur.slice(5).replace('-', '/')) : ''}${p.sinceLast != null ? ` · <span class="${stale ? 'stale' : ''}">${p.sinceLast} 天</span>` : ''}</span></div>
  </article>`;
}

// --- stats
function gradeSort(a, b) {
  const na = parseFloat(a), nb = parseFloat(b);
  if (!isNaN(na) && !isNaN(nb)) return nb - na;
  if (!isNaN(na)) return -1;
  if (!isNaN(nb)) return 1;
  return a.localeCompare(b);
}
// 甜甜圈圖：entries = [[名稱, 張數], ...]。超過 6 塊時，最小的併成「其他」；只有一塊就不畫
function donutChart(label, entries, { keepOrder = false } = {}) {
  let list = entries.filter(e => e[1] > 0);
  if (!keepOrder) list.sort((a, b) => b[1] - a[1]);
  if (list.length > 6) { const rest = list.slice(5); list = [...list.slice(0, 5), ['其他', sum(rest.map(e => e[1]))]]; }
  if (list.length < 2) return null;
  const total = sum(list.map(e => e[1]));
  // 最大餘數法，讓百分比加起來剛好 100%
  const raw = list.map(e => e[1] / total * 100), pcts = raw.map(Math.floor);
  raw.map((v, i) => [v - pcts[i], i]).sort((x, y) => y[0] - x[0]).slice(0, 100 - sum(pcts)).forEach(([, i]) => pcts[i]++);
  const pctOf = new Map(list.map((e, i) => [e[0], pcts[i]])), pct = (n, name) => pctOf.get(name);
  const R = 70, r = 44, C = 75;
  const pt = (a, rad) => `${(C + rad * Math.sin(a)).toFixed(2)} ${(C - rad * Math.cos(a)).toFixed(2)}`;
  let a0 = 0;
  const paths = list.map(([name, n], i) => {
    const a1 = a0 + (n / total) * Math.PI * 2, big = a1 - a0 > Math.PI ? 1 : 0;
    const d = n === total ? '' : `M${pt(a0, R)} A${R} ${R} 0 ${big} 1 ${pt(a1, R)} L${pt(a1, r)} A${r} ${r} 0 ${big} 0 ${pt(a0, r)}Z`;
    a0 = a1;
    return `<path d="${d}" fill="var(--cat-${i + 1})" data-tip="${esc(`${name}：${n} 張（${pct(n, name)}%）`)}"></path>`;
  }).join('');
  return `<div class="donut">
      <svg viewBox="0 0 150 150" role="img" aria-label="${esc(label)}圓餅圖">${paths}
        <text x="75" y="76" text-anchor="middle" class="c-total">${total}</text><text x="75" y="93" text-anchor="middle" class="c-unit">張</text></svg>
      <ul class="legend">${list.map(([name, n], i) => `<li data-tip="${esc(`${name}：${n} 張（${pct(n, name)}%）`)}"><i class="sw" style="background:var(--cat-${i + 1})"></i><span>${esc(name)}</span><span class="n">${n}</span><span class="pc">${pct(n, name)}%</span></li>`).join('')}</ul>
    </div>
    <details class="tbl-toggle"><summary>以表格顯示</summary>
      <table class="list"><thead><tr><th>${esc(label)}</th><th>張數</th><th>比例</th></tr></thead><tbody>
      ${list.map(([name, n]) => `<tr><td>${esc(name)}</td><td>${n}</td><td>${pct(n, name)}%</td></tr>`).join('')}
      </tbody></table></details>`;
}
const countBy = (cards, fn) => { const m = new Map(); cards.forEach(c => { const k = fn(c); m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()]; };

function renderStatsView(cards) {
  if (!cards.length) return noMatch();
  const filtered = cards.length !== state.data.cards.length;
  const graded = cards.filter(c => normGrade(c.grade));
  const nums = graded.map(c => parseFloat(normGrade(c.grade))).filter(n => !isNaN(n));
  const tens = nums.filter(n => n === 10).length;
  const costs = cards.map(cardCost);
  const totalCost = sum(costs);
  const unpaid = cards.filter(c => !c.paid), unpaidCost = sum(unpaid.map(cardCost));
  const done = cards.map(cardProgress).filter(p => p.done);
  const avgDays = done.length ? Math.round(sum(done.map(p => p.total || 0)) / done.length) : null;

  // 分數分布（卡片分數、簽名分數各一張圖）
  const gradeChart = (key, label) => {
    const list = cards.filter(c => normGrade(c[key]));
    const counts = new Map();
    list.forEach(c => { const g = normGrade(c[key]); counts.set(g, (counts.get(g) || 0) + 1); });
    const entries = [...counts.entries()].sort((a, b) => gradeSort(a[0], b[0]));
    if (!entries.length) return null;
    const max = Math.max(1, ...entries.map(e => e[1]));
    const pct = n => Math.round(n / list.length * 100);
    return `
    <div class="bars" role="img" aria-label="${label}分布長條圖">
      ${entries.map(([g, n]) => `<div class="bar-col" data-tip="${label} ${esc(g)}：${n} 張（${pct(n)}%）">
        <span class="bar-val">${n}</span>
        <div class="bar-track"><div class="bar" style="height:${(n / max) * 100}%"></div></div>
        <span class="bar-lab">${esc(g)}</span></div>`).join('')}
    </div>
    <details class="tbl-toggle"><summary>以表格顯示</summary>
      <table class="list"><thead><tr><th>${label}</th><th>張數</th><th>比例</th></tr></thead><tbody>
      ${entries.map(([g, n]) => `<tr><td>${esc(g)}</td><td>${n}</td><td>${pct(n)}%</td></tr>`).join('')}
      </tbody></table></details>`;
  };
  const cardChart = gradeChart('grade', '卡片分數') || '<p class="muted">還沒有卡片出分。在卡片裡填「卡片分數」後就會出現。</p>';
  const autoChart = gradeChart('autoGrade', '簽名分數');

  // 圓餅圖
  const STATUS_NAMES = { notstarted: '尚未開始', active: '進行中', done: '已完成' };
  const statusCounts = countBy(cards, c => cardProgress(c).status);
  const pies = [
    ['卡片分數佔比', donutChart('卡片分數', (() => { // 10、9、8 各一塊，其他併一起
      const e = countBy(graded, c => { const n = parseFloat(gradeCore(c.grade)); return n >= 8 && Number.isInteger(n) ? 'PSA ' + n : '其他'; });
      const order = ['PSA 10', 'PSA 9', 'PSA 8', '其他'];
      return e.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    })(), { keepOrder: true })],
    ['進度狀態', donutChart('進度狀態', ['notstarted', 'active', 'done'].map(k => [STATUS_NAMES[k], statusCounts.find(e => e[0] === k)?.[1] || 0]), { keepOrder: true })],
    ['送鑑定方案', donutChart('送鑑定方案', countBy(cards, c => subOf(c)?.service || '（沒填方案）'))],
    ['代送', donutChart('代送', countBy(cards, c => subOf(c)?.agent || (isEbay(subOf(c) || {}) ? 'eBay 直送' : '直送 / 未指定')))],
  ].filter(([, html]) => html);
  const pieRow = pies.length ? `<div class="pie-row">${pies.map(([t, html]) => `<section class="panel"><h3>${t}</h3>${html}</section>`).join('')}</div>` : '';

  // 依批次的費用
  const groups = new Map();
  cards.forEach(c => { const k = c.submissionId && findSub(c.submissionId) ? c.submissionId : ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); });
  const rows = [...groups.entries()].map(([sid, list]) => {
    const s = sid ? findSub(sid) : null;
    const allInSub = s ? state.data.cards.filter(c => c.submissionId === s.id).length : list.length;
    const ratio = s && allInSub ? list.length / allInSub : 1; // 篩選後只顯示屬於這些卡的分攤
    const grading = sum(list.map(c => num(c.gradingFee)));
    const ship = s ? num(s.shippingFee) * ratio : 0, agent = s ? num(s.agentFee) * ratio : 0, other = s ? num(s.otherFee) * ratio : 0;
    const total = grading + ship + agent + other;
    const ps = list.map(cardProgress).filter(p => p.done);
    return { name: s ? s.name : '（未分批）', agentName: s ? (s.agent || '直送') : '—', n: list.length, grading, ship, agent, other, total,
      days: ps.length ? Math.round(sum(ps.map(p => p.total || 0)) / ps.length) : null };
  });
  const tot = k => sum(rows.map(r => r[k]));
  const m = v => (v ? money(v) : '<span class="muted">—</span>');
  // 運費、代送費、其他：全部都是 0 就不顯示那一欄；只剩鑑定費時也不需要「總計」
  const extra = [['ship', '運費'], ['agent', '代送費'], ['other', '其他']].filter(([k]) => tot(k) > 0);
  const showTotal = extra.length > 0;
  const costTable = `<div class="scroll-x"><table class="list num-right"><thead><tr>
      <th>批次</th><th>代送</th><th>張數</th><th>鑑定費</th>${extra.map(([, l]) => `<th>${l}</th>`).join('')}${showTotal ? '<th>總計</th>' : ''}<th>每張平均</th><th>完成平均天數</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.name)}</td><td>${esc(r.agentName)}</td><td>${r.n}</td><td>${showTotal ? m(r.grading) : `<b>${m(r.grading)}</b>`}</td>${extra.map(([k]) => `<td>${m(r[k])}</td>`).join('')}
      ${showTotal ? `<td><b>${m(r.total)}</b></td>` : ''}<td>${m(r.total / r.n)}</td><td>${r.days ?? '<span class="muted">—</span>'}</td></tr>`).join('')}
    </tbody><tfoot><tr><th>合計</th><th></th><th>${tot('n')}</th><th>${m(tot('grading'))}</th>${extra.map(([k]) => `<th>${m(tot(k))}</th>`).join('')}
      ${showTotal ? `<th>${m(tot('total'))}</th>` : ''}<th>${m(tot('total') / tot('n'))}</th><th></th></tr></tfoot></table></div>`;
  const costNote = showTotal ? '鑑定費按每張卡加總；運費、代送費和其他費用填在批次上，按張數平均分攤到每張卡。'
    : '鑑定費按每張卡加總。之後如果在批次填了運費、代送費或其他費用，這裡會自動多出那些欄位。';

  // 依代送的速度
  const byAgent = new Map();
  cards.forEach(c => {
    const a = subOf(c)?.agent || '直送 / 未指定';
    const p = cardProgress(c);
    if (!byAgent.has(a)) byAgent.set(a, { n: 0, done: [], grades: [] });
    const g = byAgent.get(a);
    g.n++;
    if (p.done) g.done.push(p.total || 0);
    const gn = parseFloat(normGrade(c.grade));
    if (!isNaN(gn)) g.grades.push(gn);
  });
  const agentTable = `<table class="list num-right"><thead><tr><th>代送</th><th>張數</th><th>已完成</th><th>完成平均天數</th><th>PSA 10 比例</th></tr></thead><tbody>
    ${[...byAgent.entries()].map(([a, g]) => `<tr><td>${esc(a)}</td><td>${g.n}</td><td>${g.done.length}</td>
      <td>${g.done.length ? Math.round(sum(g.done) / g.done.length) : '<span class="muted">—</span>'}</td>
      <td>${g.grades.length ? Math.round(g.grades.filter(x => x === 10).length / g.grades.length * 100) + '%' : '<span class="muted">—</span>'}</td></tr>`).join('')}
    </tbody></table>`;

  return `<div class="statsview">
    ${filtered ? '<p class="muted">目前只統計符合篩選條件的卡片。</p>' : ''}
    <div class="tiles">
      <div class="tile-stat"><span>已出分</span><b>${graded.length}</b><small>/ ${cards.length} 張</small></div>
      <div class="tile-stat"><span>卡片 PSA 10 比例</span><b>${nums.length ? Math.round(tens / nums.length * 100) + '%' : '—'}</b><small>${tens} 張 10 分</small></div>
      <div class="tile-stat"><span>卡片平均分數</span><b>${nums.length ? (sum(nums) / nums.length).toFixed(1) : '—'}</b><small>不含 AUTH 等非數字</small></div>
      <div class="tile-stat"><span>${showTotal ? '總花費' : '鑑定費合計'}</span><b>${money(totalCost)}</b><small>每張平均 ${money(cards.length ? totalCost / cards.length : 0)}</small></div>
      <div class="tile-stat"><span>未付款</span><b>${money(unpaidCost)}</b><small>${unpaid.length} 張未付 · 已付 ${money(totalCost - unpaidCost)}</small></div>
      <div class="tile-stat"><span>完成平均</span><b>${avgDays ?? '—'}</b><small>天（${done.length} 張已完成）</small></div>
    </div>
    <div class="chart-row">
      <section class="panel"><h3>卡片分數分布</h3>${cardChart}</section>
      ${autoChart ? `<section class="panel"><h3>簽名分數分布 <span class="muted small">（${cards.filter(c => normGrade(c.autoGrade)).length} 張簽名卡）</span></h3>${autoChart}</section>` : ''}
    </div>
    ${pieRow}
    <section class="panel"><h3>${showTotal ? '費用（依批次）' : '鑑定費（依批次）'}</h3>
      <p class="muted small">${costNote}</p>${costTable}</section>
    <section class="panel"><h3>代送比較</h3>${agentTable}</section>
  </div>`;
}

// ---------------------------------------------------------------- dialog helpers
const dlg = $('#dlg');
let dlgOnClose = null;
dlg.addEventListener('close', () => { const f = dlgOnClose; dlgOnClose = null; if (f) f(); });
function openDialog(html) {
  const prev = dlgOnClose; dlgOnClose = null; if (prev) prev(); // 切換內容時，讓前一個對話框收尾
  $('#dlgBody').innerHTML = html;
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
  const first = $('#dlgBody input:not([type=hidden]):not([type=checkbox]):not([type=file]), #dlgBody select');
  if (first && !mobileMQ.matches) setTimeout(() => first.focus(), 0);
  return $('#dlgBody');
}
const closeDialog = () => dlg.close();

function subOptions(selected) {
  return `<option value="">（未分批）</option>` +
    state.data.submissions.map(s => `<option value="${esc(s.id)}"${s.id === selected ? ' selected' : ''}>${esc(s.name)}${s.agent ? ' · ' + esc(s.agent) : ''}</option>`).join('') +
    `<option value="__new">＋ 新增批次…</option>`;
}
function agentDatalist() {
  const agents = [...new Set(state.data.submissions.map(s => s.agent).filter(Boolean))].sort();
  return `<datalist id="agentList">${agents.map(a => `<option value="${esc(a)}">`).join('')}</datalist>`;
}

// ---------------------------------------------------------------- card dialog
function openCard(id, template) {
  const isNew = !id;
  const c = id ? structuredClone(findCard(id)) : Object.assign({
    id: uid('c'), player: '', title: '', year: '', set: '', cardNo: '', limited: '', auto: false,
    submissionId: state.filters.sub && state.filters.sub !== '__none' ? state.filters.sub : '',
    declaredValue: '', gradingFee: '', paid: false, grade: '', autoGrade: '', certNo: '', note: '', dates: {}, photos: [],
  }, template || {});
  const st = stages();
  let photos = [...(c.photos || [])];
  const uploaded = [];  // 這次打開對話框才上傳的
  const removed = [];   // 這次標記刪除的
  let committed = false, busy = 0;

  const root = openDialog(`
    <h2>${isNew ? '新增卡片' : '編輯卡片'}</h2>
    <div class="form-grid">
      <label>球員 *<input name="player" value="${esc(c.player)}" placeholder="例：Shohei Ohtani"></label>
      <label class="span2">卡片名稱<input name="title" value="${esc(c.title)}" placeholder="例：Rookie Auto / Refractor / Superfractor"></label>
      <label>年份<input name="year" value="${esc(c.year)}" inputmode="numeric" placeholder="2024"></label>
      <label>系列<input name="set" value="${esc(c.set)}" placeholder="Topps Chrome"></label>
      <label>卡號<input name="cardNo" value="${esc(c.cardNo)}" placeholder="#1"></label>
      <label>限量編號<input name="limited" value="${esc(c.limited)}" placeholder="23/99（非限量留空）"></label>
      <label class="check"><input type="checkbox" name="auto"${c.auto ? ' checked' : ''}> 簽名卡</label>
      <label>申報價值<input name="declaredValue" value="${esc(c.declaredValue)}" inputmode="decimal" placeholder="USD"></label>
      <label class="span2">送件批次<select name="submissionId">${subOptions(c.submissionId)}</select></label>
      <label>鑑定費（這張）<input name="gradingFee" value="${esc(c.gradingFee)}" inputmode="decimal" placeholder="${esc(state.data.currency)}"></label>
      <label class="check"><input type="checkbox" name="paid"${c.paid ? ' checked' : ''}> 已付款</label>
      <label>卡片分數<input name="grade" value="${esc(c.grade)}" placeholder="10 / 9 / AUTH…"></label>
      <label>簽名分數<input name="autoGrade" value="${esc(c.autoGrade)}" placeholder="簽名卡才需要，例：10"></label>
      <span class="hide-sm"></span>
      <label class="span2">PSA 編號<span class="input-link"><input name="certNo" value="${esc(c.certNo)}" inputmode="numeric"><a class="psa-link" data-certlink target="_blank" rel="noopener" title="在 PSA 網站查看" href="${esc(psaCertUrl(c.certNo) || '#')}"${psaCertUrl(c.certNo) ? '' : ' hidden'}>${LINK_ICON}</a></span></label>
      <div class="psa-fetch"><button type="button" data-k="psa" title="用 PSA 編號從 PSA 帶入資料和圖片">從 PSA 抓取</button></div>
    </div>
    <h3>各階段日期 <span class="muted">（沒記錄到就留空）</span></h3>
    <div class="stage-dates">${st.map(s => `
      <div class="sd-row"><span>${esc(s.name)}</span>
        <input type="date" data-stage="${esc(s.id)}" value="${esc(c.dates[s.id] || '')}">
        <button type="button" class="small" data-today="${esc(s.id)}">今天</button>
        <button type="button" class="small ghost" data-clear="${esc(s.id)}" title="清除">✕</button>
      </div>`).join('')}
    </div>
    <h3>照片</h3>
    ${isGithub() ? `
      <div class="photo-actions">
        ${UPLOAD_KINDS.map(k => `<label class="btn">＋ ${PHOTO_KINDS[k]}<input type="file" accept="image/*" hidden data-upload="${k}"></label>`).join('')}
        <span class="muted small" id="upStatus">每個位置放一張，重新上傳會換掉舊的；會自動縮小後存到私有 repo</span>
      </div>`
    : '<p class="muted small">本機模式不能上傳照片（PSA 圖片只會存成連結），要改用 GitHub 模式才能存檔。</p>'}
    <div class="photos" id="photoGrid"></div>
    <label class="block">備註<textarea name="note" rows="2">${esc(c.note)}</textarea></label>
    <footer class="dlg-foot">
      ${isNew ? '' : '<button type="button" class="danger" data-k="del">刪除</button><button type="button" data-k="dup">複製成新卡片</button>'}
      <span class="spacer"></span>
      <button type="button" data-k="cancel">取消</button>
      <button type="button" class="primary" data-k="ok">${isNew ? '新增' : '確定'}</button>
    </footer>`);

  // 沒按確定就關掉 → 把這次上傳的照片刪掉，避免 repo 裡留下沒人用的檔案
  dlgOnClose = () => { if (!committed && uploaded.length) deletePhotos(uploaded); };

  const certInput = $('[name=certNo]', root), certLink = $('a[data-certlink]', root);
  certInput.addEventListener('input', () => {
    const url = psaCertUrl(certInput.value);
    certLink.hidden = !url;
    if (url) certLink.href = url;
  });

  const grid = $('#photoGrid', root);
  const drawPhotos = () => {
    if (!grid) return;
    const rank = k => { const i = KIND_ORDER.indexOf(k); return i < 0 ? 99 : i; };
    photos.sort((a, b) => rank(a.kind) - rank(b.kind)); // 正面在前、背面在後
    grid.innerHTML = photos.length ? photos.map((p, i) => `<figure>
        ${photoImg(p, `alt="${esc(PHOTO_KINDS[p.kind] || '')}" data-view="${i}"`)}
        <figcaption>${esc(PHOTO_KINDS[p.kind] || '照片')}${p.path ? '' : '（連結）'}</figcaption>
        <button type="button" class="small del" data-delphoto="${i}" title="刪除照片">✕</button></figure>`).join('')
      : '<p class="muted small">還沒有照片。</p>';
    hydratePhotos(grid);
  };
  drawPhotos();

  $$('input[data-upload]', root).forEach(inp => inp.addEventListener('change', async () => {
    const files = [...inp.files];
    inp.value = '';
    if (!files.length) return;
    const status = $('#upStatus', root);
    busy++;
    for (const [i, f] of files.entries()) {
      status.textContent = `上傳中 ${i + 1}/${files.length}…`;
      try {
        const p = await uploadPhoto(c.id, inp.dataset.upload, f);
        // 每個位置（例如「卡片正面」）只放一張：舊的換掉
        for (let j = photos.length - 1; j >= 0; j--) if (photos[j].kind === p.kind) removed.push(...photos.splice(j, 1));
        uploaded.push(p); photos.push(p);
        if (committed || !dlg.open) { deletePhotos([p]); continue; } // 上傳期間對話框被關掉了
        drawPhotos();
      } catch (e) { toast(e.message, 'err', 6000); }
    }
    busy--;
    status.textContent = '上傳完成';
  }));

  const sel = $('select[name=submissionId]', root);
  sel.addEventListener('change', () => {
    if (sel.value !== '__new') return;
    const name = prompt('新批次名稱（例：2026-12 PSA Value 第1批）');
    if (!name || !name.trim()) { sel.value = c.submissionId || ''; return; }
    const agent = prompt('代送是哪一家？（直送就留空）') || '';
    const s = { id: uid('s'), name: name.trim(), agent: agent.trim(), service: '', psaOrderNo: '', shippingFee: '', agentFee: '', otherFee: '', note: '' };
    state.data.submissions.push(s);
    markDirty();
    sel.innerHTML = subOptions(s.id);
    renderFilterOptions();
  });

  const collect = () => {
    const v = n => $(`[name=${n}]`, root).value.trim();
    const out = {
      ...c,
      player: v('player'), title: v('title'), year: v('year'), set: v('set'), cardNo: v('cardNo'), limited: v('limited'),
      auto: $('[name=auto]', root).checked, paid: $('[name=paid]', root).checked, submissionId: sel.value === '__new' ? '' : sel.value,
      declaredValue: v('declaredValue'), gradingFee: v('gradingFee'), grade: v('grade'), autoGrade: v('autoGrade'), certNo: v('certNo'),
      note: $('[name=note]', root).value.trim(), dates: {}, photos: [...photos],
    };
    $$('input[data-stage]', root).forEach(i => { if (i.value) out.dates[i.dataset.stage] = i.value; });
    return out;
  };

  root.onclick = async e => {
    const img = e.target.closest('img[data-view]');
    if (img) { const p = photos[+img.dataset.view]; openLightbox([{ p, cap: PHOTO_KINDS[p.kind] || '' }], cardName(c)); return; }
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.today) { $(`input[data-stage="${CSS.escape(t.dataset.today)}"]`, root).value = todayStr(); return; }
    if (t.dataset.clear) { $(`input[data-stage="${CSS.escape(t.dataset.clear)}"]`, root).value = ''; return; }
    if (t.dataset.delphoto) {
      const [p] = photos.splice(+t.dataset.delphoto, 1);
      removed.push(p); drawPhotos(); return;
    }
    switch (t.dataset.k) {
      case 'psa': {
        if (busy) { toast('還在處理中，請稍等'); return; }
        busy++; t.disabled = true; t.textContent = '抓取中…';
        try {
          const { info, images } = await psaLookup($('[name=certNo]', root).value);
          // 填到表單上（空白欄位才填，分數以 PSA 為準）
          const form = {};
          for (const k of PSA_FIELDS) form[k] = $(`[name=${k}]`, root).value;
          const changed = applyPsaInfo(form, info);
          changed.forEach(k => { $(`[name=${k}]`, root).value = form[k]; });
          const added = await psaSaveImages({ id: c.id, photos }, images);
          added.forEach(p => { photos.push(p); if (p.sha) uploaded.push(p); });
          if (committed || !dlg.open) { deletePhotos(added); return; }
          drawPhotos();
          const linkOnly = added.filter(p => !p.path).length;
          toast(`已帶入 ${changed.length} 個欄位、${added.length} 張圖片` +
            (images.length ? '' : '（PSA 沒有這張的圖片，較舊的證書通常沒有）') +
            (linkOnly && isGithub() ? `；${linkOnly} 張只存了連結` : ''), '', 5000);
        } catch (err) { toast(err.message, 'err', 6000); }
        finally { busy--; t.disabled = false; t.textContent = '從 PSA 抓取'; }
        break;
      }
      case 'cancel': closeDialog(); break;
      case 'ok': {
        if (busy) { toast('照片還在上傳，請稍等'); return; }
        const out = collect();
        if (!out.player && !out.title) { toast('請填球員或卡片名稱', 'err'); $('[name=player]', root).focus(); return; }
        committed = true;
        if (isNew) state.data.cards.push(out);
        else state.data.cards[state.data.cards.findIndex(x => x.id === c.id)] = out;
        markDirty(); closeDialog(); render();
        if (uploaded.length || removed.length) {
          // 照片有變動：馬上存檔，再刪掉被移除的照片檔
          if (await save()) { if (removed.length) deletePhotos(removed); toast('已儲存（含照片）'); }
        } else toast(isNew ? '已新增，記得按「儲存」' : '已更新，記得按「儲存」');
        break;
      }
      case 'del': {
        if (!confirm(`確定刪除「${cardName(c)}」？${photos.length + removed.length ? '\n這張卡的照片也會一起刪除。' : ''}`)) return;
        committed = true;
        const allPhotos = [...photos, ...removed];
        state.data.cards = state.data.cards.filter(x => x.id !== c.id);
        markDirty(); closeDialog(); render();
        if (allPhotos.length && await save()) deletePhotos(allPhotos);
        break;
      }
      case 'dup': {
        if (busy) { toast('照片還在上傳，請稍等'); return; }
        const out = collect();
        openCard(null, { ...out, id: uid('c'), grade: '', autoGrade: '', certNo: '', limited: '', photos: [], dates: { ...out.dates } });
        toast('已複製（不含照片），修改後按「新增」');
        break;
      }
    }
  };
}

// ---------------------------------------------------------------- submissions dialog
function openSubs() {
  const subs = state.data.submissions;
  const count = id => state.data.cards.filter(c => c.submissionId === id).length;
  const root = openDialog(`
    <h2>送件批次</h2>
    <p class="muted">同一次送出去的卡片放在同一個批次，就能一次幫整批填日期和費用。用 ↑ ↓ 調整順序，篩選選單和表格依批次排序都會照這個順序。</p>
    ${subs.length ? `<div class="scroll-x"><table class="list"><thead><tr><th class="order-col">順序</th><th>批次</th><th>代送</th><th>送鑑定方案</th><th>張數</th><th>批次費用</th><th></th></tr></thead><tbody>
      ${subs.map((s, i) => `<tr><td class="order-col nowrap"><button type="button" class="small" data-up="${i}"${i === 0 ? ' disabled' : ''} aria-label="往上移">↑</button>
          <button type="button" class="small" data-down="${i}"${i === subs.length - 1 ? ' disabled' : ''} aria-label="往下移">↓</button></td><td><b>${esc(s.name)}</b>${s.psaOrderNo ? `<div class="sub">PSA #${esc(s.psaOrderNo)}</div>` : ''}</td><td>${esc(s.agent || '直送')}</td><td>${esc(s.service)}</td><td>${count(s.id)}</td>
        <td>${subFees(s) ? money(subFees(s)) : ''}</td>
        <td><button type="button" class="small" data-edit="${esc(s.id)}">編輯</button></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty"><p>還沒有批次。</p></div>'}
    <footer class="dlg-foot"><button type="button" data-k="new">＋ 新增批次</button><span class="spacer"></span><button type="button" data-k="close">關閉</button></footer>`);
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.edit) openSubEdit(t.dataset.edit);
    else if (t.dataset.up || t.dataset.down) {
      const i = +(t.dataset.up ?? t.dataset.down), j = t.dataset.up ? i - 1 : i + 1;
      if (j < 0 || j >= subs.length) return;
      [subs[i], subs[j]] = [subs[j], subs[i]];
      markDirty(); render(); openSubs();
      $(`#dlgBody [data-${t.dataset.up ? 'up' : 'down'}="${j}"]`)?.focus(); // 連續按也方便
    }
    else if (t.dataset.k === 'new') openSubEdit(null);
    else if (t.dataset.k === 'close') closeDialog();
  };
}

function openSubEdit(id) {
  const isNew = !id;
  const s = id ? { ...findSub(id) } : { id: uid('s'), name: '', agent: '', service: '', psaOrderNo: '', shippingFee: '', agentFee: '', otherFee: '', note: '' };
  const n = id ? state.data.cards.filter(c => c.submissionId === id).length : 0;
  const cur = esc(state.data.currency);
  const root = openDialog(`
    <h2>${isNew ? '新增批次' : '編輯批次'}</h2>
    ${agentDatalist()}
    <div class="form-grid">
      <label class="span2">批次名稱 *<input name="name" value="${esc(s.name)}" placeholder="例：2026-12 PSA Value 第1批"></label>
      <label>代送<input name="agent" list="agentList" value="${esc(s.agent)}" placeholder="直送就留空"></label>
      <label>送鑑定方案<input name="service" value="${esc(s.service)}" placeholder="Value / Regular / Express…"></label>
      <label>PSA 訂單號<input name="psaOrderNo" value="${esc(s.psaOrderNo)}"></label>
      <label>代送單號 / 備註<input name="note" value="${esc(s.note)}"></label>
      <label>運費（整批）<input name="shippingFee" value="${esc(s.shippingFee)}" inputmode="decimal" placeholder="${cur}"></label>
      <label>代送費（整批）<input name="agentFee" value="${esc(s.agentFee)}" inputmode="decimal" placeholder="${cur}"></label>
      <label>其他費用（整批）<input name="otherFee" value="${esc(s.otherFee)}" inputmode="decimal" placeholder="關稅、保險…"></label>
      <label class="check span2"><input type="checkbox" name="endAtComplete"${endsAtComplete(s) ? ' checked' : ''}> PSA「Complete」就算完成（eBay 直送等卡片不會寄回來的批次）</label>
    </div>
    <p class="muted small">整批的費用會按張數平均分攤到每張卡。如果代送是按張收費，可以直接把總額填在「代送費」。</p>
    ${isNew ? '' : `
    <h3>一次幫整批填日期 <span class="muted">（這批有 ${n} 張）</span></h3>
    <div class="bulk">
      <label>階段<select name="bStage">${stages().map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label>
      <label>日期<input type="date" name="bDate" value="${todayStr()}"></label>
      <label class="check" style="padding-top:0"><input type="checkbox" name="bOnlyEmpty" checked> 只填還是空白的卡片</label>
      <button type="button" class="primary" data-k="bulk"${n ? '' : ' disabled'}>套用</button>
    </div>
    <p class="muted small">日期留空再套用 = 清除這批卡片在該階段的日期。</p>
    <h3>一次設定每張的鑑定費</h3>
    <div class="bulk">
      <label>每張鑑定費<input name="bFee" inputmode="decimal" placeholder="${cur}"></label>
      <button type="button" class="primary" data-k="bulkFee"${n ? '' : ' disabled'}>套用到這批 ${n} 張</button>
    </div>
    <h3>付款 <span class="muted">（已付款 ${state.data.cards.filter(c => c.submissionId === s.id && c.paid).length} / ${n} 張）</span></h3>
    <div class="bulk">
      <button type="button" data-k="bulkPaid" data-paid="1"${n ? '' : ' disabled'}>整批標成已付款</button>
      <button type="button" data-k="bulkPaid" data-paid=""${n ? '' : ' disabled'}>整批標成未付款</button>
    </div>`}
    <footer class="dlg-foot">
      ${isNew ? '' : '<button type="button" class="danger" data-k="del">刪除批次</button>'}
      <span class="spacer"></span>
      <button type="button" data-k="back">返回</button>
      <button type="button" class="primary" data-k="ok">${isNew ? '新增' : '儲存批次資料'}</button>
    </footer>`);
  const v = name => $(`[name=${name}]`, root).value.trim();
  const endBox = $('[name=endAtComplete]', root);
  let endTouched = s.endAtComplete !== undefined;
  endBox.onchange = () => { endTouched = true; };
  for (const n of ['name', 'agent']) $(`[name=${n}]`, root).oninput = () => { if (!endTouched) endBox.checked = isEbay({ name: v('name'), agent: v('agent') }); };
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    switch (t.dataset.k) {
      case 'back': openSubs(); break;
      case 'ok': {
        const out = { ...s, name: v('name'), agent: v('agent'), service: v('service'), psaOrderNo: v('psaOrderNo'), note: v('note'),
          shippingFee: v('shippingFee'), agentFee: v('agentFee'), otherFee: v('otherFee'), endAtComplete: endBox.checked };
        if (!out.name) { toast('請填批次名稱', 'err'); return; }
        if (isNew) state.data.submissions.push(out);
        else state.data.submissions[state.data.submissions.findIndex(x => x.id === s.id)] = out;
        markDirty(); render(); openSubs();
        break;
      }
      case 'del': {
        if (!confirm(`刪除批次「${s.name}」？\n這批的 ${n} 張卡片不會被刪除，只會變成「未分批」。`)) return;
        state.data.submissions = state.data.submissions.filter(x => x.id !== s.id);
        state.data.cards.forEach(c => { if (c.submissionId === s.id) c.submissionId = ''; });
        markDirty(); render(); openSubs();
        break;
      }
      case 'bulk': {
        const stageId = v('bStage'), date = v('bDate'), onlyEmpty = $('[name=bOnlyEmpty]', root).checked;
        const stageName = stages().find(x => x.id === stageId)?.name;
        let changed = 0;
        state.data.cards.forEach(c => {
          if (c.submissionId !== s.id) return;
          if (onlyEmpty && date && c.dates[stageId]) return;
          if (date) c.dates[stageId] = date; else delete c.dates[stageId];
          changed++;
        });
        if (changed) markDirty();
        render();
        toast(`「${stageName}」已${date ? '填入 ' + date : '清除'}：${changed} 張卡片`);
        break;
      }
      case 'bulkPaid': {
        const paid = !!t.dataset.paid;
        state.data.cards.forEach(c => { if (c.submissionId === s.id) c.paid = paid; });
        markDirty(); render(); openSubEdit(s.id);
        toast(`已把這批 ${n} 張標成${paid ? '已付款' : '未付款'}`);
        break;
      }
      case 'bulkFee': {
        const fee = v('bFee');
        state.data.cards.forEach(c => { if (c.submissionId === s.id) c.gradingFee = fee; });
        markDirty(); render();
        toast(`已設定 ${n} 張卡片的鑑定費：${fee ? money(num(fee)) : '（清除）'}`);
        break;
      }
    }
  };
}

// ---------------------------------------------------------------- stages dialog
function openStages() {
  let list = stages().map(s => ({ ...s }));
  const root = openDialog(`
    <h2>階段設定</h2>
    <p class="muted">可以改名、增加、刪除、調整順序。「目前階段」= 最後一個有填日期的階段；最後一個階段有日期就算完成。</p>
    <div id="stageList"></div>
    <button type="button" data-k="add">＋ 新增階段</button>
    <footer class="dlg-foot">
      <button type="button" class="ghost" data-k="reset">恢復預設</button>
      <span class="spacer"></span>
      <button type="button" data-k="cancel">取消</button>
      <button type="button" class="primary" data-k="ok">確定</button>
    </footer>`);
  const box = $('#stageList', root);
  const draw = () => {
    box.innerHTML = list.map((s, i) => `<div class="stage-row">
      <span class="idx">${i + 1}</span>
      <input data-i="${i}" value="${esc(s.name)}">
      <button type="button" class="small" data-up="${i}"${i === 0 ? ' disabled' : ''}>↑</button>
      <button type="button" class="small" data-down="${i}"${i === list.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" class="small danger" data-del="${i}">刪除</button></div>`).join('');
  };
  draw();
  box.oninput = e => { if (e.target.dataset.i != null) list[+e.target.dataset.i].name = e.target.value; };
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    const swap = (a, b) => { [list[a], list[b]] = [list[b], list[a]]; draw(); };
    if (d.up) return swap(+d.up, +d.up - 1);
    if (d.down) return swap(+d.down, +d.down + 1);
    if (d.del) {
      const s = list[+d.del];
      const used = state.data.cards.filter(c => c.dates[s.id]).length;
      if (used && !confirm(`「${s.name}」有 ${used} 張卡片填了日期，刪除後這些日期也會一起刪掉。確定？`)) return;
      list.splice(+d.del, 1); draw(); return;
    }
    switch (d.k) {
      case 'add': list.push({ id: uid('st'), name: '新階段' }); draw(); $$('input', box).pop().select(); break;
      case 'reset':
        if (confirm('恢復成預設的階段？（自訂階段的日期會被刪除）')) { list = DEFAULT_STAGES.map(s => ({ ...s })); draw(); }
        break;
      case 'cancel': closeDialog(); break;
      case 'ok': {
        list.forEach(s => { s.name = s.name.trim(); });
        if (!list.length || list.some(s => !s.name)) { toast('階段名稱不能空白，至少要有一個階段', 'err'); return; }
        const ids = new Set(list.map(s => s.id));
        state.data.stages = list;
        state.data.cards.forEach(c => Object.keys(c.dates).forEach(k => { if (!ids.has(k)) delete c.dates[k]; }));
        markDirty(); closeDialog(); render();
        break;
      }
    }
  };
}

// ---------------------------------------------------------------- settings dialog
function openSettings(firstRun) {
  const s = settings || { mode: 'github', owner: 'yfanTW', repo: 'mine_psa_tracker_data', branch: 'main', path: 'cards.json', token: '' };
  const root = openDialog(`
    <h2>${firstRun ? '歡迎！先設定資料要存在哪裡' : '設定'}</h2>
    <div class="form-grid">
      <label class="span3">資料存放位置
        <select name="mode">
          <option value="github"${s.mode !== 'local' ? ' selected' : ''}>GitHub 私有 repo（推薦，任何裝置都能用）</option>
          <option value="local"${s.mode === 'local' ? ' selected' : ''}>只存在這個瀏覽器（試用 / 不需要 token）</option>
        </select></label>
    </div>
    <div id="ghFields">
      <div class="form-grid" style="margin-top:10px">
        <label>GitHub 帳號<input name="owner" value="${esc(s.owner)}" placeholder="你的 GitHub 帳號" autocomplete="off"></label>
        <label>私有資料 repo<input name="repo" value="${esc(s.repo)}" autocomplete="off"></label>
        <label>分支<input name="branch" value="${esc(s.branch || 'main')}"></label>
        <label>資料檔路徑<input name="path" value="${esc(s.path || 'cards.json')}"></label>
        <label class="span2">Personal Access Token<input name="token" type="password" value="${esc(s.token)}" placeholder="github_pat_…" autocomplete="off"></label>
      </div>
      <div class="note-box">Token 只會存在<b>這個瀏覽器</b>的 localStorage，不會出現在網頁原始碼或公開的 repo。
        請用 Fine-grained token，只授權資料 repo、只開 <b>Contents：Read and write</b>。在公用電腦用完請按「登出」。</div>
    </div>
    <h3>PSA 官方 API <span class="muted">（選填：用 PSA 編號自動抓資料和圖片）</span></h3>
    <div class="form-grid">
      <label class="span3">PSA API Token<input name="psaToken" type="password" value="${esc(psaToken())}" placeholder="從 psacard.com/publicapi 取得" autocomplete="off"></label>
    </div>
    <p class="muted small">先登入 PSA 網站，到 <a href="https://www.psacard.com/publicapi" target="_blank" rel="noopener">psacard.com/publicapi</a> 產生 access token 再貼到這裡。免費版每天 100 次，抓一張卡用 2 次。<br>
      GitHub 模式下，這個 token 會存在私有資料 repo 的 <code>settings.json</code>，換裝置不用重新輸入（匯出備份時不會包含它）。</p>
    ${state.data ? `<h3>其他</h3>
    <div class="form-grid"><label>金額幣別符號<input name="currency" value="${esc(state.data.currency)}" placeholder="NT$"></label></div>` : ''}
    <h3>備份</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" data-k="exportJson"${state.data ? '' : ' disabled'}>匯出 JSON 備份</button>
      <button type="button" data-k="importJson"${state.data ? '' : ' disabled'}>匯入 JSON…</button>
      <input type="file" name="file" accept=".json,application/json" hidden>
    </div>
    <footer class="dlg-foot">
      ${settings ? '<button type="button" class="danger" data-k="logout">登出</button>' : ''}
      <span class="spacer"></span>
      ${settings ? '<button type="button" data-k="cancel">取消</button>' : ''}
      <button type="button" class="primary" data-k="ok">${settings ? '確定' : '連接並載入'}</button>
    </footer>`);
  const modeSel = $('[name=mode]', root);
  const syncMode = () => { $('#ghFields', root).hidden = modeSel.value === 'local'; };
  modeSel.onchange = syncMode; syncMode();
  const v = n => $(`[name=${n}]`, root).value.trim();
  const ptInitial = psaToken();
  const applyPsa = async pt => {
    if (pt === ptInitial) return;
    try { await setPsaToken(pt); toast(pt ? (isGithub() ? 'PSA token 已存到私有 repo' : 'PSA token 已儲存') : 'PSA token 已清除'); }
    catch (err) { toast('PSA token 儲存失敗：' + err.message, 'err', 6000); }
  };

  $('[name=file]', root).onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const d = normalize(JSON.parse(await f.text()));
      delete d._migrated;
      if (!confirm(`匯入 ${d.cards.length} 張卡片、${d.submissions.length} 個批次，會取代目前的資料。確定？`)) return;
      state.data = d; markDirty(); closeDialog(); render();
      toast('已匯入，按「儲存」寫回');
    } catch (err) { toast('檔案格式不正確：' + err.message, 'err'); }
  };

  root.onclick = async e => {
    const t = e.target.closest('button');
    if (!t) return;
    switch (t.dataset.k) {
      case 'cancel': closeDialog(); break;
      case 'exportJson': download(`psa-cards-${todayStr()}.json`, JSON.stringify(state.data, null, 2), 'application/json'); break;
      case 'importJson': $('[name=file]', root).click(); break;
      case 'logout':
        if (isDirty() && !confirm('還有未儲存的修改，確定要登出？')) return;
        if (settings) { settings = { ...settings, token: '' }; localStorage.setItem(LS.settings, JSON.stringify(settings)); }
        state.data = null; state.rev = state.savedRev = 0;
        repoCfg.data = {}; repoCfg.sha = null; repoCfg.loaded = false;
        setSync(''); render(); openSettings(true);
        break;
      case 'ok': {
        const next = modeSel.value === 'local'
          ? { ...(settings || {}), mode: 'local' }
          : { mode: 'github', owner: v('owner'), repo: v('repo'), branch: v('branch') || 'main', path: v('path') || 'cards.json', token: v('token') };
        const pt = v('psaToken');
        const sameConn = settings && JSON.stringify(next) === JSON.stringify(settings);
        if (state.data && $('[name=currency]', root)) {
          const cur = $('[name=currency]', root).value.trim();
          if (cur !== state.data.currency) { state.data.currency = cur; markDirty(); }
        }
        if (sameConn) { closeDialog(); render(); await applyPsa(pt); return; }
        if (next.mode === 'github') {
          if (!next.owner || !next.repo || !next.token) { toast('請填帳號、repo 和 token', 'err'); return; }
          t.disabled = true; t.textContent = '檢查中…';
          try {
            const repo = await ghCheckRepo(next);
            if (!repo.private && !confirm(`⚠️ ${repo.full_name} 是「公開」repo，任何人都看得到你的卡片資料！\n強烈建議改成私有 repo。仍要繼續？`)) return;
            if (repo.permissions && !repo.permissions.push) toast('注意：這個 token 只有讀取權限，將無法儲存', 'err', 6000);
          } catch (err) { toast(err.message, 'err', 6000); return; }
          finally { t.disabled = false; t.textContent = '確定'; }
        }
        if (isDirty() && !confirm('目前有未儲存的修改，切換後會遺失。確定？')) return;
        settings = next;
        localStorage.setItem(LS.settings, JSON.stringify(settings));
        photoCache.clear();
        closeDialog();
        await load();
        if (state.data) await applyPsa(pt);
        break;
      }
    }
  };
}

// ---------------------------------------------------------------- CSV
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = rows => '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');

// 匯出 / 匯入共用的欄位（第一個名稱是匯出時用的欄名，後面是匯入時也認得的別名）
const CSV_CARD = [
  ['id', ['ID']],
  ['player', ['球員', 'Player']],
  ['title', ['卡片名稱', '名稱', 'Card Name', 'Name']],
  ['year', ['年份', 'Year']],
  ['set', ['系列', 'Set']],
  ['cardNo', ['卡號', 'Card No', 'Card #']],
  ['limited', ['限量編號', '限量', 'Serial']],
  ['auto', ['簽名', 'Auto']],
];
const CSV_SUB = [
  ['subName', ['批次']],
  ['agent', ['代送']],
  ['service', ['送鑑定方案', '服務等級', '方案']],
  ['psaOrderNo', ['PSA 訂單號', 'PSA訂單號']],
];
const CSV_CARD2 = [
  ['declaredValue', ['申報價值', 'Declared Value']],
  ['gradingFee', ['鑑定費', '送件費', 'Grading Fee']],
  ['paid', ['已付款', '付款', 'Paid']],
];
const CSV_TAIL = [
  ['grade', ['卡片分數', '分數', 'Grade', 'Card Grade']],
  ['autoGrade', ['簽名分數', 'Auto Grade', 'Autograph Grade']],
  ['certNo', ['PSA 編號', 'PSA編號', 'PSA 編號', 'Cert', 'Cert No']],
  ['note', ['備註', 'Note']],
];
const CSV_COMPUTED = ['目前階段', '總天數', '總成本'];

function csvHeader() {
  return [...CSV_CARD, ...CSV_SUB, ...CSV_CARD2].map(f => f[1][0])
    .concat(stages().map(s => s.name), CSV_TAIL.map(f => f[1][0]));
}
function exportCsv() {
  const head = [...csvHeader(), ...CSV_COMPUTED];
  const rows = sortCards(filteredCards()).map(c => {
    const s = subOf(c), p = cardProgress(c);
    return [c.id, c.player, c.title, c.year, c.set, c.cardNo, c.limited, c.auto ? 'Y' : '',
      s?.name, s?.agent, s?.service, s?.psaOrderNo, c.declaredValue, c.gradingFee, c.paid ? 'Y' : '',
      ...stages().map(x => c.dates[x.id] || ''), c.grade, c.autoGrade, c.certNo, c.note,
      p.stageName, p.total ?? '', Math.round(cardCost(c) * 100) / 100 || ''];
  });
  download(`psa-cards-${todayStr()}.csv`, toCsv([head, ...rows]), 'text/csv;charset=utf-8');
}
function downloadTemplate() {
  const head = csvHeader();
  const ex = head.map(h => ({ '球員': 'Shohei Ohtani', '卡片名稱': 'Rookie Auto', '年份': '2018', '系列': 'Topps Chrome', '卡號': '#150', '限量編號': '23/99', '簽名': 'Y',
    '批次': '2026-12 Value 第1批', '代送': '代送A', '送鑑定方案': 'Value', '鑑定費': '800' }[h] ?? ''));
  const st = stages();
  if (st[0]) ex[head.indexOf(st[0].name)] = todayStr();
  download('psa-cards-template.csv', toCsv([head, ex]), 'text/csv;charset=utf-8');
}

function parseCsv(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(f); rows.push(row); row = []; f = '';
    } else f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function normDate(v) {
  v = String(v || '').trim();
  if (!v) return '';
  const mk = (y, m, d) => {
    y = +y; m = +m; d = +d;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
  };
  let m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return mk(m[1], m[2], m[3]);
  m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); // Excel 英文格式 M/D/YYYY
  if (m) return mk(m[3], m[1], m[2]);
  return null;
}
const truthy = v => /^(y|yes|true|1|v|是|有|✓|✔|o)$/i.test(String(v || '').trim());

async function importCsvFile(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { text = new TextDecoder('big5').decode(buf); } // 中文 Excel 存的「CSV（逗號分隔）」通常是 Big5
  text = text.replace(/^﻿/, '');
  const rows = parseCsv(text).filter(r => r.some(x => x.trim()));
  if (rows.length < 2) { toast('CSV 裡沒有資料列', 'err'); return; }
  const head = rows[0].map(h => h.trim());
  const findCol = names => head.findIndex(h => names.some(n => n.toLowerCase() === h.toLowerCase()));
  const cols = {};
  [...CSV_CARD, ...CSV_SUB, ...CSV_CARD2, ...CSV_TAIL].forEach(([k, names]) => { const i = findCol(names); if (i >= 0) cols[k] = i; });
  const stageCols = stages().map(s => [s.id, findCol([s.name])]).filter(x => x[1] >= 0);
  if (cols.player == null && cols.title == null && cols.id == null) { toast('找不到「球員」或「卡片名稱」欄位。請先下載 CSV 範本看看格式。', 'err', 6000); return; }
  const known = new Set([...Object.values(cols), ...stageCols.map(x => x[1])]);
  const ignored = head.filter((h, i) => h && !known.has(i) && !CSV_COMPUTED.includes(h));

  const get = (r, k) => (cols[k] != null ? (r[cols[k]] ?? '').trim() : undefined);
  const keyOf = c => [c.player, c.title, c.year, c.set, c.cardNo, c.limited].map(x => String(x || '').trim().toLowerCase()).join('|');
  const existingKeys = new Set(state.data.cards.map(keyOf));
  const plan = [], errors = [];
  const newSubNames = new Set();
  const subByName = name => state.data.submissions.find(s => s.name.trim().toLowerCase() === name.toLowerCase());

  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const id = get(r, 'id');
    const target = id ? findCard(id) : null;
    if (!target && !get(r, 'player') && !get(r, 'title')) { errors.push(`第 ${line} 列：沒有球員也沒有卡片名稱，略過`); return; }
    const fields = {};
    for (const k of ['player', 'title', 'year', 'set', 'cardNo', 'limited', 'declaredValue', 'gradingFee', 'grade', 'autoGrade', 'certNo', 'note']) {
      const v = get(r, k); if (v !== undefined) fields[k] = v;
    }
    if (cols.auto != null) fields.auto = truthy(get(r, 'auto'));
    if (cols.paid != null) fields.paid = truthy(get(r, 'paid'));
    const dates = {};
    for (const [sid, ci] of stageCols) {
      const raw = (r[ci] ?? '').trim();
      const d = normDate(raw);
      if (d === null) { errors.push(`第 ${line} 列：「${raw}」看不懂是什麼日期，該欄留空`); dates[sid] = ''; }
      else dates[sid] = d;
    }
    const subName = get(r, 'subName');
    if (subName && !subByName(subName)) newSubNames.add(subName);
    const sub = { agent: get(r, 'agent'), service: get(r, 'service'), psaOrderNo: get(r, 'psaOrderNo') };
    const dup = !target && existingKeys.has(keyOf({ ...fields }));
    plan.push({ target, fields, dates, subName, sub, dup });
  });

  const nUpd = plan.filter(p => p.target).length;
  const nNew = plan.filter(p => !p.target && !p.dup).length;
  const nDup = plan.filter(p => p.dup).length;
  const root = openDialog(`
    <h2>匯入 CSV：${esc(file.name)}</h2>
    <ul class="import-sum">
      <li>新增 <b>${nNew}</b> 張卡片</li>
      ${nUpd ? `<li>更新 <b>${nUpd}</b> 張既有卡片（用 ID 欄比對；這些列的空白格會<b>清除</b>原本的值）</li>` : ''}
      ${newSubNames.size ? `<li>新建 <b>${newSubNames.size}</b> 個批次：${[...newSubNames].map(esc).join('、')}</li>` : ''}
      <li>認得的階段欄：${stageCols.length ? stageCols.map(([sid]) => esc(stages().find(s => s.id === sid).name)).join('、') : '<span class="muted">（沒有）</span>'}</li>
      ${ignored.length ? `<li class="muted">看不懂、會忽略的欄位：${ignored.map(esc).join('、')}</li>` : ''}
    </ul>
    ${nDup ? `<label class="check" style="padding-top:0"><input type="checkbox" name="skipDup" checked> 略過 ${nDup} 列看起來已經存在的卡片（球員、卡片名稱、年份、系列、卡號、限量都相同）</label>` : ''}
    ${errors.length ? `<div class="note-box"><b>注意：</b><br>${errors.slice(0, 12).map(esc).join('<br>')}${errors.length > 12 ? `<br>…還有 ${errors.length - 12} 項` : ''}</div>` : ''}
    <footer class="dlg-foot"><span class="spacer"></span>
      <button type="button" data-k="cancel">取消</button>
      <button type="button" class="primary" data-k="ok">匯入</button></footer>`);
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.k === 'cancel') { closeDialog(); return; }
    if (t.dataset.k !== 'ok') return;
    const skipDup = $('[name=skipDup]', root)?.checked ?? true;
    let added = 0, updated = 0;
    for (const p of plan) {
      if (p.dup && skipDup) continue;
      // 批次
      let subId;
      if (p.subName !== undefined) {
        if (!p.subName) subId = '';
        else {
          let s = subByName(p.subName);
          if (!s) {
            s = { id: uid('s'), name: p.subName, agent: '', service: '', psaOrderNo: '', shippingFee: '', agentFee: '', otherFee: '', note: '' };
            state.data.submissions.push(s);
          }
          for (const k of ['agent', 'service', 'psaOrderNo']) if (p.sub[k] && !s[k]) s[k] = p.sub[k];
          subId = s.id;
        }
      }
      if (p.target) {
        Object.assign(p.target, p.fields);
        if (subId !== undefined) p.target.submissionId = subId;
        for (const [sid, d] of Object.entries(p.dates)) { if (d) p.target.dates[sid] = d; else delete p.target.dates[sid]; }
        updated++;
      } else {
        const c = { id: uid('c'), player: '', title: '', year: '', set: '', cardNo: '', limited: '', auto: false, submissionId: subId || '',
          declaredValue: '', gradingFee: '', grade: '', autoGrade: '', certNo: '', note: '', dates: {}, photos: [], ...p.fields };
        for (const [sid, d] of Object.entries(p.dates)) if (d) c.dates[sid] = d;
        state.data.cards.push(c);
        added++;
      }
    }
    markDirty(); closeDialog(); render();
    toast(`已匯入：新增 ${added} 張、更新 ${updated} 張。按「儲存」寫回。`, '', 5000);
  };
}

// ---------------------------------------------------------------- sample data (本機試用)
function loadSample() {
  const d = emptyData();
  const s1 = { id: uid('s'), name: '2026-09 Value 第1批', agent: '代送A', service: 'Value', psaOrderNo: '24681357', shippingFee: '600', agentFee: '1500', otherFee: '', note: '' };
  const s2 = { id: uid('s'), name: '2026-11 Regular', agent: '代送B', service: 'Regular', psaOrderNo: '', shippingFee: '400', agentFee: '800', otherFee: '', note: '' };
  d.submissions.push(s1, s2);
  const mk = (player, year, set, cardNo, limited, auto, sub, fee, dates, grade = '', certNo = '', title = '', autoGrade = '') =>
    ({ id: uid('c'), player, title, autoGrade, year, set, cardNo, limited, auto, submissionId: sub, declaredValue: '', gradingFee: fee, grade, certNo, note: '', dates, photos: [] });
  const s1done = { to_agent: '2026-09-02', agent_recv: '2026-09-05', agent_ship: '2026-09-12', arrived: '2026-09-20', grading: '2026-10-28', psa_shipped: '2026-11-10', agent_back: '2026-11-18', received: '2026-11-22' };
  d.cards.push(
    mk('Shohei Ohtani', '2018', 'Topps Chrome', '#150', '', false, s1.id, '800', { ...s1done }, '10', '87654321'),
    mk('Mike Trout', '2011', 'Topps Update', '#US175', '', false, s1.id, '800', { ...s1done }, '9'),
    mk('Ken Griffey Jr.', '1989', 'Upper Deck', '#1', '', false, s1.id, '800', { ...s1done }, '8'),
    mk('Ichiro', '2001', 'Bowman Chrome', '#338', '', false, s1.id, '800', { ...s1done }, '10'),
    mk('Shohei Ohtani', '2018', 'Topps Chrome', '#RA-SO', '/99', true, s1.id, '1500', { ...s1done }, '9', '', 'Rookie Auto Refractor', '10'),
    mk('Yoshinobu Yamamoto', '2024', 'Bowman Chrome', '#CPA-YY', '23/99', true, s2.id, '1500', { to_agent: '2026-11-03', agent_recv: '2026-11-06' }, '', '', 'Chrome Prospect Auto'),
    mk('Pikachu', '2023', 'Pokémon 151', '#173', '', false, s2.id, '800', { to_agent: '2026-11-03' }),
    mk('Elly De La Cruz', '2023', 'Topps Chrome', '#USC1', '/50', true, '', '', {}),
  );
  state.data = d; markDirty(); render();
  toast('已載入範例資料（按「儲存」才會保存）');
}

// ---------------------------------------------------------------- events
function saveFilters() { localStorage.setItem(LS.filters, JSON.stringify(state.filters)); }

$('#viewToggle').onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  state.view = b.dataset.view; localStorage.setItem(LS.view, state.view); render();
};
$('#fSearch').oninput = e => { state.filters.q = e.target.value; saveFilters(); render(); };
$('#fStatus').onchange = e => { state.filters.status = e.target.value; saveFilters(); render(); };
$('#fSub').onchange = e => { state.filters.sub = e.target.value; saveFilters(); render(); };
$('#fAgent').onchange = e => { state.filters.agent = e.target.value; saveFilters(); render(); };

const withData = fn => (...a) => { if (state.data) fn(...a); else openSettings(!settings); };
const pickCsv = withData(() => $('#csvFile').click());
$('#btnAddCard').onclick = withData(() => openCard(null));
$('#btnSubs').onclick = withData(openSubs);
$('#btnSave').onclick = save;
$('#btnReload').onclick = () => {
  if (isDirty() && !confirm('有未儲存的修改，重新載入會遺失。確定？')) return;
  photoCache.clear();
  load();
};
$('#csvFile').onchange = e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importCsvFile(f).catch(err => toast('讀取 CSV 失敗：' + err.message, 'err'));
};

const menu = $('#moreMenu');
menu.addEventListener('click', e => {
  const b = e.target.closest('[data-menu]');
  if (!b) return;
  menu.open = false;
  ({
    stages: withData(openStages),
    importCsv: pickCsv,
    exportCsv: withData(exportCsv),
    template: withData(downloadTemplate),
    psaAll: withData(psaFetchAll),
    settings: () => openSettings(false),
  })[b.dataset.menu]();
});
document.addEventListener('click', e => { for (const m of document.querySelectorAll('details.menu')) if (m.open && !m.contains(e.target)) m.open = false; });

// 「篩選 / 排序」選單
const fpop = $('#filterPop');
fpop.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.f) { state.filters[t.dataset.f] = t.value; saveFilters(); render(); }
  else if ('sortkey' in t.dataset) { const lv = +t.dataset.sortkey || 1; setSort(t.value, (lv === 2 ? state.sort2 : state.sort).dir, lv); }
});
fpop.addEventListener('click', e => {
  const sd = e.target.closest('[data-sortdir]');
  if (sd) { const lv = +sd.dataset.sortdir || 1, so = lv === 2 ? state.sort2 : state.sort; setSort(so.key, so.dir === 'asc' ? 'desc' : 'asc', lv); }
  else if (e.target.closest('[data-clearall]')) { state.filters = { ...EMPTY_FILTERS }; saveFilters(); setSort(undefined, undefined, 2); setSort(); }
});

const main = $('#main');
main.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  if (t.dataset.act === 'date') { // 窄欄位沒有日曆圖示，點格子就打開日曆
    if (t.closest('td.compact, td.noicon')) { try { t.showPicker(); } catch { /* 舊瀏覽器 */ } }
    return;
  }
  switch (t.dataset.act) {
    case 'edit': openCard(t.dataset.id); break;
    case 'add': openCard(null); break;
    case 'importCsv': pickCsv(); break;
    case 'settings': openSettings(!settings); break;
    case 'sample': loadSample(); break;
    case 'copyCert': copyText(t.dataset.cert).then(ok => toast(ok ? `已複製 PSA 編號 ${t.dataset.cert}` : '複製失敗，請手動選取', ok ? '' : 'err')); break;
    case 'extlink': break; // 讓連結自己開新分頁，不要觸發「編輯卡片」
    case 'viewPhotos': { const c = findCard(t.dataset.id); if (c) openViewer(c); break; }
    case 'clearFilters': state.filters = { ...EMPTY_FILTERS }; saveFilters(); render(); break;
    case 'sort': cycleSort(t.dataset.sort); break;
    case 'paid': {
      const c = findCard(t.dataset.id);
      if (!c) break;
      c.paid = !c.paid;
      markDirty();
      if (state.filters.paid) render(); else t.outerHTML = payTag(c);
      break;
    }
  }
});
// 表格內直接改日期
main.addEventListener('change', e => {
  const i = e.target;
  if (i.dataset.act !== 'date') return;
  const c = findCard(i.dataset.id);
  if (!c) return;
  if (i.value) c.dates[i.dataset.stage] = i.value; else delete c.dates[i.dataset.stage];
  i.classList.toggle('empty', !i.value);
  markDirty(); refreshRow(c); renderTopStats();
});

// 看板拖拉：往後拖 = 把該階段日期設成今天
main.addEventListener('dragstart', e => {
  const t = e.target.closest('.tile');
  if (!t) return;
  e.dataTransfer.setData('text/plain', t.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
  t.classList.add('dragging');
});
main.addEventListener('dragend', e => { e.target.closest('.tile')?.classList.remove('dragging'); $$('.col.over').forEach(c => c.classList.remove('over')); });
main.addEventListener('dragover', e => {
  const col = e.target.closest('.col');
  if (!col) return;
  e.preventDefault();
  $$('.col.over').forEach(c => c !== col && c.classList.remove('over'));
  col.classList.add('over');
});
main.addEventListener('drop', e => {
  const col = e.target.closest('.col');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('over');
  const c = findCard(e.dataTransfer.getData('text/plain'));
  if (!c) return;
  const idx = +col.dataset.idx, p = cardProgress(c);
  if (idx === p.lastIdx) return;
  if (idx < p.lastIdx) { toast('要改回之前的階段，請點卡片直接編輯日期'); return; }
  const sg = stages()[idx];
  c.dates[sg.id] = todayStr();
  markDirty(); render();
  toast(`「${cardName(c)}」→ ${sg.name}：${todayStr()}（日期可點卡片修改）`);
});

// 統計圖的滑鼠提示
const tip = $('#tip');
main.addEventListener('mousemove', e => {
  const t = e.target.closest('[data-tip]');
  if (!t) { tip.hidden = true; return; }
  tip.textContent = t.dataset.tip;
  tip.hidden = false;
  const x = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8);
  tip.style.left = x + 'px';
  tip.style.top = (e.clientY - tip.offsetHeight - 10) + 'px';
});
main.addEventListener('mouseleave', () => { tip.hidden = true; hidePreview(); });
main.addEventListener('mouseover', e => {
  const img = e.target.closest('img.zoomable');
  if (!img || !img.src || matchMedia('(hover: none)').matches) return;
  $('img', preview).src = img.src;
  preview.hidden = false;
  placePreview(e);
});
main.addEventListener('mousemove', e => { if (!preview.hidden) placePreview(e); });
main.addEventListener('mouseout', e => { if (e.target.closest('img.zoomable')) hidePreview(); });
main.addEventListener('dragstart', hidePreview);

mobileMQ.addEventListener('change', () => { if (state.view === 'table') render(); });

// 主題：自動（跟系統）→ 淺色 → 深色
const THEMES = { auto: ['🌓', '自動（跟系統）'], light: ['☀️', '淺色'], dark: ['🌙', '深色'] };
function applyTheme(t) {
  if (t === 'light' || t === 'dark') { document.documentElement.dataset.theme = t; localStorage.setItem('psa.theme', t); }
  else { delete document.documentElement.dataset.theme; localStorage.removeItem('psa.theme'); t = 'auto'; }
  const [icon, name] = THEMES[t];
  const b = $('#btnTheme');
  b.textContent = icon;
  b.title = `外觀：${name}（點一下切換）`;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('meta[name=theme-color]').content = dark ? '#1d2027' : '#c8102e';
  return t;
}
let theme = applyTheme(localStorage.getItem('psa.theme') || 'auto');
$('#btnTheme').onclick = () => {
  theme = applyTheme({ auto: 'light', light: 'dark', dark: 'auto' }[theme]);
  toast(`外觀：${THEMES[theme][1]}`);
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(theme));

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
});
window.addEventListener('beforeunload', e => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

// ---------------------------------------------------------------- start
if (settings && settings.mode === 'github' && !settings.token) settings = null;
load();
