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

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

// ---------------------------------------------------------------- constants & state
const LS = { settings: 'psa.settings', local: 'psa.localData', view: 'psa.view', filters: 'psa.filters' };

const DEFAULT_STAGES = [
  { id: 'to_agent', name: '寄給代送' },
  { id: 'agent_recv', name: '代送收件' },
  { id: 'agent_ship', name: '代送寄出 PSA' },
  { id: 'arrived', name: 'PSA 收件' },
  { id: 'research', name: 'Research & ID' },
  { id: 'grading', name: 'Grading' },
  { id: 'assembly', name: 'Assembly' },
  { id: 'qa', name: 'QA Checks' },
  { id: 'psa_shipped', name: 'PSA 寄回' },
  { id: 'agent_back', name: '代送收回' },
  { id: 'received', name: '收到' },
];

let settings = readJSON(LS.settings);
const state = {
  data: null,
  sha: null,
  rev: 0,          // 每次修改 +1
  savedRev: 0,     // 已儲存的版本
  saving: false,
  view: localStorage.getItem(LS.view) || 'table',
  filters: Object.assign({ q: '', status: '', sub: '', agent: '' }, readJSON(LS.filters) || {}),
};
const isDirty = () => state.rev !== state.savedRev;

function readJSON(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

function emptyData() {
  return { version: 1, stages: DEFAULT_STAGES.map(s => ({ ...s })), submissions: [], cards: [] };
}
function normalize(d) {
  d = d && typeof d === 'object' ? d : emptyData();
  d.version ??= 1;
  if (!Array.isArray(d.stages) || !d.stages.length) d.stages = DEFAULT_STAGES.map(s => ({ ...s }));
  if (!Array.isArray(d.submissions)) d.submissions = [];
  if (!Array.isArray(d.cards)) d.cards = [];
  d.cards.forEach(c => { if (!c.dates || typeof c.dates !== 'object') c.dates = {}; });
  return d;
}

// ---------------------------------------------------------------- GitHub storage
function ghHeaders() {
  return {
    Authorization: `Bearer ${settings.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}
function contentsUrl(withRef) {
  const s = settings;
  const path = s.path.split('/').map(encodeURIComponent).join('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/contents/${path}`;
  return withRef ? `${base}?ref=${encodeURIComponent(s.branch)}` : base;
}
async function ghError(r) {
  let msg = '';
  try { msg = (await r.json()).message || ''; } catch { /* ignore */ }
  const hint = {
    401: 'Token 無效或已過期',
    403: 'Token 權限不足（需要該 repo 的 Contents 讀寫權限）',
    404: '找不到 repo，請檢查帳號 / repo 名稱，以及 token 是否有授權這個 repo',
  }[r.status] || '';
  return new Error(`GitHub ${r.status}${hint ? '：' + hint : ''}${msg ? `（${msg}）` : ''}`);
}
async function ghGet() {
  const r = await fetch(contentsUrl(true), { headers: ghHeaders(), cache: 'no-store' });
  if (r.status === 404) {
    // 檔案不存在？還是 repo 不存在？確認一下
    const rr = await fetch(`https://api.github.com/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`, { headers: ghHeaders(), cache: 'no-store' });
    if (!rr.ok) throw await ghError(rr);
    return { data: null, sha: null };
  }
  if (r.status === 409) return { data: null, sha: null }; // 空的 repo
  if (!r.ok) throw await ghError(r);
  const j = await r.json();
  let content = j.content;
  if (!content && j.sha) { // 超過 1MB 時 contents API 不回內容，改用 blob API
    const br = await fetch(`https://api.github.com/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}/git/blobs/${j.sha}`, { headers: ghHeaders(), cache: 'no-store' });
    if (!br.ok) throw await ghError(br);
    content = (await br.json()).content;
  }
  return { data: JSON.parse(b64decode(content || '')), sha: j.sha };
}
async function ghPut(data, sha) {
  const body = {
    message: `更新卡片資料 ${new Date().toLocaleString('zh-TW', { hour12: false })}`,
    content: b64encode(JSON.stringify(data, null, 2) + '\n'),
    branch: settings.branch,
  };
  if (sha) body.sha = sha;
  const r = await fetch(contentsUrl(false), { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) {
    let msg = '';
    try { msg = (await r.json()).message || ''; } catch { /* ignore */ }
    const e = new Error(`GitHub 上的資料已經在別的地方被修改過。請先「匯出 JSON」備份，再重新載入。（${msg}）`);
    e.conflict = true;
    throw e;
  }
  if (!r.ok) throw await ghError(r);
  return (await r.json()).content.sha;
}
async function ghCheckRepo(s) {
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`, {
    headers: { Authorization: `Bearer ${s.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    cache: 'no-store',
  });
  if (!r.ok) {
    const saved = settings; settings = s;
    try { throw await ghError(r); } finally { settings = saved; }
  }
  return r.json();
}

// ---------------------------------------------------------------- load / save
async function load() {
  if (!settings) { state.data = null; render(); openSettings(true); return; }
  setSync('載入中…');
  try {
    if (settings.mode === 'local') {
      state.data = normalize(readJSON(LS.local));
      state.sha = null;
    } else {
      const r = await ghGet();
      state.data = normalize(r.data);
      state.sha = r.sha;
      if (!r.data) toast('私有 repo 裡還沒有資料檔，第一次儲存時會自動建立');
    }
    state.rev = state.savedRev = 0;
    setSync(settings.mode === 'local' ? '本機模式' : '已同步', 'ok');
  } catch (e) {
    console.error(e);
    setSync('載入失敗', 'err');
    toast(e.message, 'err', 6000);
  }
  render();
}

async function save() {
  if (!state.data || !isDirty() || state.saving) return;
  state.saving = true;
  const rev = state.rev;
  setSync('儲存中…');
  updateSaveBtn();
  try {
    if (settings.mode === 'local') {
      localStorage.setItem(LS.local, JSON.stringify(state.data));
    } else {
      state.sha = await ghPut(state.data, state.sha);
    }
    state.savedRev = rev;
    setSync(isDirty() ? '有未儲存的修改' : `已儲存 ${new Date().toLocaleTimeString('zh-TW', { hour12: false })}`, isDirty() ? 'dirty' : 'ok');
  } catch (e) {
    console.error(e);
    setSync('儲存失敗', 'err');
    toast(e.message, 'err', 8000);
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
const cardSub = c => [c.year, c.set, c.cardNo].filter(Boolean).join(' · ');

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
  const done = st.length > 0 && !!c.dates[st[st.length - 1].id];
  const today = todayStr();
  return {
    lastIdx, done, first, last,
    total: first ? dayDiff(first, done ? last : today) : null,
    sinceLast: last && !done ? dayDiff(last, today) : null,
    status: done ? 'done' : lastIdx < 0 ? 'notstarted' : 'active',
    stageName: lastIdx < 0 ? '尚未開始' : st[lastIdx].name,
  };
}

function filteredCards() {
  const f = state.filters, q = f.q.trim().toLowerCase();
  return state.data.cards.filter(c => {
    const p = cardProgress(c), s = subOf(c);
    if (f.status && p.status !== f.status) return false;
    if (f.sub && (f.sub === '__none' ? !!s : c.submissionId !== f.sub)) return false;
    if (f.agent && (f.agent === '__direct' ? !!(s && s.agent) : (s?.agent || '') !== f.agent)) return false;
    if (q) {
      const hay = [c.title, c.year, c.set, c.cardNo, c.limited, c.certNo, c.grade, c.note, c.auto ? '簽名 auto' : '', s?.name, s?.psaOrderNo, s?.agent, s?.service]
        .join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// ---------------------------------------------------------------- render
function render() {
  // 記住捲動位置
  const wrap = $('.table-wrap') || $('.board');
  const scroll = wrap ? [wrap.scrollLeft, wrap.scrollTop] : null;
  const prevView = wrap ? (wrap.classList.contains('board') ? 'board' : 'table') : null;

  $$('#viewToggle button').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
  updateSaveBtn();
  const main = $('#main');

  if (!state.data) {
    $('#stats').innerHTML = '';
    main.innerHTML = `<div class="empty"><p>還沒有連接資料。</p><button class="primary" data-act="settings">開啟設定</button></div>`;
    return;
  }
  renderStats();
  renderFilterOptions();

  const cards = filteredCards();
  if (!state.data.cards.length) {
    main.innerHTML = `<div class="empty"><p>還沒有任何卡片。</p>
      <button class="primary" data-act="add">＋ 新增第一張卡片</button>
      ${settings?.mode === 'local' ? ' <button data-act="sample">載入範例資料</button>' : ''}</div>`;
    return;
  }
  main.innerHTML = state.view === 'board' ? renderBoard(cards) : renderTable(cards);

  if (scroll && prevView === state.view) {
    const w = $('.table-wrap') || $('.board');
    if (w) { w.scrollLeft = scroll[0]; w.scrollTop = scroll[1]; }
  }
}

function renderStats() {
  const ps = state.data.cards.map(cardProgress);
  const done = ps.filter(p => p.done);
  const avg = done.length ? Math.round(done.reduce((a, p) => a + (p.total || 0), 0) / done.length) : null;
  $('#stats').innerHTML =
    `<span>共 <b>${ps.length}</b> 張</span>` +
    `<span>進行中 <b>${ps.filter(p => p.status === 'active').length}</b></span>` +
    `<span>已完成 <b>${done.length}</b></span>` +
    (avg != null ? `<span>完成平均 <b>${avg}</b> 天</span>` : '');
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

function noMatch() {
  return `<div class="empty"><p>沒有符合篩選條件的卡片。</p><button data-act="clearFilters">清除篩選</button></div>`;
}

function renderTable(cards) {
  if (!cards.length) return noMatch();
  const st = stages();
  let h = `<div class="table-wrap"><table class="grid"><thead><tr>
    <th class="sticky-col">卡片</th><th>限量</th><th>簽名</th><th>批次 / 代送</th>
    ${st.map(s => `<th class="date-col">${esc(s.name)}</th>`).join('')}
    <th>天數</th><th>分數</th><th>證書號碼</th></tr></thead><tbody>`;
  for (const c of cards) h += tableRow(c);
  return h + '</tbody></table></div>';
}

function tableRow(c) {
  const p = cardProgress(c), s = subOf(c);
  return `<tr class="st-${p.status}" data-id="${esc(c.id)}">
    <td class="sticky-col"><button class="link" data-act="edit" data-id="${esc(c.id)}">${esc(c.title || '(未命名)')}</button><div class="sub">${esc(cardSub(c))}</div></td>
    <td>${esc(c.limited)}</td>
    <td>${c.auto ? '<span class="badge auto">簽名</span>' : ''}</td>
    <td>${s ? `${esc(s.name)}<div class="sub">${esc(s.agent || '直送')}</div>` : '<span class="muted">—</span>'}</td>
    ${stages().map((sg, i) => {
      const v = c.dates[sg.id] || '';
      return `<td class="date-col${i === p.lastIdx ? ' current' : ''}"><input type="date" class="${v ? '' : 'empty'}" data-act="date" data-id="${esc(c.id)}" data-stage="${esc(sg.id)}" value="${esc(v)}" title="${esc(sg.name)}"></td>`;
    }).join('')}
    <td class="num c-days">${daysCell(p)}</td>
    <td>${c.grade ? `<span class="badge grade">${esc(c.grade)}</span>` : ''}</td>
    <td>${esc(c.certNo)}</td>
  </tr>`;
}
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
    <div class="t-title">${esc(c.title || '(未命名)')}</div>
    <div class="sub">${esc(cardSub(c))}</div>
    <div class="badges">${c.limited ? `<span class="badge">${esc(c.limited)}</span>` : ''}${c.auto ? '<span class="badge auto">簽名</span>' : ''}${c.grade ? `<span class="badge grade">PSA ${esc(c.grade)}</span>` : ''}</div>
    <div class="t-foot"><span>${s ? esc(s.name) + ' · ' + esc(s.agent || '直送') : ''}</span>
      <span>${cur ? esc(cur.slice(5).replace('-', '/')) : ''}${p.sinceLast != null ? ` · <span class="${stale ? 'stale' : ''}">${p.sinceLast} 天</span>` : ''}</span></div>
  </article>`;
}

// ---------------------------------------------------------------- dialog helpers
const dlg = $('#dlg');
function openDialog(html) {
  $('#dlgBody').innerHTML = html;
  if (!dlg.open) dlg.showModal();
  const first = $('#dlgBody input:not([type=hidden]):not([type=checkbox]), #dlgBody select');
  if (first) setTimeout(() => first.focus(), 0);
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
    id: uid('c'), title: '', year: '', set: '', cardNo: '', limited: '', auto: false,
    submissionId: state.filters.sub && state.filters.sub !== '__none' ? state.filters.sub : '',
    declaredValue: '', grade: '', certNo: '', note: '', dates: {},
  }, template || {});
  const st = stages();
  const root = openDialog(`
    <h2>${isNew ? '新增卡片' : '編輯卡片'}</h2>
    <div class="form-grid">
      <label class="span2">卡片名稱 *<input name="title" value="${esc(c.title)}" placeholder="例：Shohei Ohtani"></label>
      <label>年份<input name="year" value="${esc(c.year)}" inputmode="numeric" placeholder="2024"></label>
      <label>系列<input name="set" value="${esc(c.set)}" placeholder="Topps Chrome"></label>
      <label>卡號<input name="cardNo" value="${esc(c.cardNo)}" placeholder="#1"></label>
      <label>限量編號<input name="limited" value="${esc(c.limited)}" placeholder="23/99（非限量留空）"></label>
      <label class="check"><input type="checkbox" name="auto"${c.auto ? ' checked' : ''}> 簽名卡</label>
      <label>送件批次<select name="submissionId">${subOptions(c.submissionId)}</select></label>
      <label>申報價值<input name="declaredValue" value="${esc(c.declaredValue)}" inputmode="decimal" placeholder="USD"></label>
      <label>分數<input name="grade" value="${esc(c.grade)}" placeholder="10 / 9 / AUTH…"></label>
      <label class="span2">證書號碼<input name="certNo" value="${esc(c.certNo)}"></label>
    </div>
    <h3>各階段日期 <span class="muted">（沒記錄到就留空）</span></h3>
    <div class="stage-dates">${st.map(s => `
      <div class="sd-row"><span>${esc(s.name)}</span>
        <input type="date" data-stage="${esc(s.id)}" value="${esc(c.dates[s.id] || '')}">
        <button type="button" class="small" data-today="${esc(s.id)}">今天</button>
        <button type="button" class="small ghost" data-clear="${esc(s.id)}" title="清除">✕</button>
      </div>`).join('')}
    </div>
    <label class="block">備註<textarea name="note" rows="2">${esc(c.note)}</textarea></label>
    <footer class="dlg-foot">
      ${isNew ? '' : '<button type="button" class="danger" data-k="del">刪除</button><button type="button" data-k="dup">複製成新卡片</button>'}
      <span class="spacer"></span>
      <button type="button" data-k="cancel">取消</button>
      <button type="button" class="primary" data-k="ok">${isNew ? '新增' : '確定'}</button>
    </footer>`);

  const sel = $('select[name=submissionId]', root);
  sel.addEventListener('change', () => {
    if (sel.value !== '__new') return;
    const name = prompt('新批次名稱（例：2026-12 PSA Value 第1批）');
    if (!name || !name.trim()) { sel.value = c.submissionId || ''; return; }
    const agent = prompt('代送是哪一家？（直送就留空）') || '';
    const s = { id: uid('s'), name: name.trim(), agent: agent.trim(), service: '', psaOrderNo: '', note: '' };
    state.data.submissions.push(s);
    markDirty();
    sel.innerHTML = subOptions(s.id);
    renderFilterOptions();
  });

  const collect = () => {
    const v = n => $(`[name=${n}]`, root).value.trim();
    const out = {
      ...c,
      title: v('title'), year: v('year'), set: v('set'), cardNo: v('cardNo'), limited: v('limited'),
      auto: $('[name=auto]', root).checked, submissionId: sel.value === '__new' ? '' : sel.value,
      declaredValue: v('declaredValue'), grade: v('grade'), certNo: v('certNo'), note: $('[name=note]', root).value.trim(),
      dates: {},
    };
    $$('input[data-stage]', root).forEach(i => { if (i.value) out.dates[i.dataset.stage] = i.value; });
    return out;
  };

  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.today) { $(`input[data-stage="${CSS.escape(t.dataset.today)}"]`, root).value = todayStr(); return; }
    if (t.dataset.clear) { $(`input[data-stage="${CSS.escape(t.dataset.clear)}"]`, root).value = ''; return; }
    switch (t.dataset.k) {
      case 'cancel': closeDialog(); break;
      case 'ok': {
        const out = collect();
        if (!out.title) { toast('請填卡片名稱', 'err'); $('[name=title]', root).focus(); return; }
        if (isNew) state.data.cards.push(out);
        else state.data.cards[state.data.cards.findIndex(x => x.id === c.id)] = out;
        markDirty(); closeDialog(); render();
        toast(isNew ? '已新增，記得按「儲存」' : '已更新，記得按「儲存」');
        break;
      }
      case 'del':
        if (!confirm(`確定刪除「${c.title}」？`)) return;
        state.data.cards = state.data.cards.filter(x => x.id !== c.id);
        markDirty(); closeDialog(); render();
        break;
      case 'dup': {
        const out = collect();
        openCard(null, { ...out, id: uid('c'), title: out.title, grade: '', certNo: '', limited: '', dates: { ...out.dates } });
        toast('已複製，修改後按「新增」');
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
    <p class="muted">同一次送出去的卡片放在同一個批次，就能一次幫整批填日期。</p>
    ${subs.length ? `<table class="list"><thead><tr><th>批次</th><th>代送</th><th>服務等級</th><th>PSA 訂單號</th><th>張數</th><th></th></tr></thead><tbody>
      ${subs.map(s => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.agent || '直送')}</td><td>${esc(s.service)}</td><td>${esc(s.psaOrderNo)}</td><td>${count(s.id)}</td>
        <td><button type="button" class="small" data-edit="${esc(s.id)}">編輯 / 批次填日期</button></td></tr>`).join('')}
    </tbody></table>` : '<div class="empty"><p>還沒有批次。</p></div>'}
    <footer class="dlg-foot"><button type="button" data-k="new">＋ 新增批次</button><span class="spacer"></span><button type="button" data-k="close">關閉</button></footer>`);
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.edit) openSubEdit(t.dataset.edit);
    else if (t.dataset.k === 'new') openSubEdit(null);
    else if (t.dataset.k === 'close') closeDialog();
  };
}

function openSubEdit(id) {
  const isNew = !id;
  const s = id ? { ...findSub(id) } : { id: uid('s'), name: '', agent: '', service: '', psaOrderNo: '', note: '' };
  const n = id ? state.data.cards.filter(c => c.submissionId === id).length : 0;
  const root = openDialog(`
    <h2>${isNew ? '新增批次' : '編輯批次'}</h2>
    ${agentDatalist()}
    <div class="form-grid">
      <label class="span2">批次名稱 *<input name="name" value="${esc(s.name)}" placeholder="例：2026-12 PSA Value 第1批"></label>
      <label>代送<input name="agent" list="agentList" value="${esc(s.agent)}" placeholder="直送就留空"></label>
      <label>服務等級<input name="service" value="${esc(s.service)}" placeholder="Value / Regular / Express…"></label>
      <label>PSA 訂單號<input name="psaOrderNo" value="${esc(s.psaOrderNo)}"></label>
      <label>代送單號 / 備註<input name="note" value="${esc(s.note)}"></label>
    </div>
    ${isNew ? '' : `
    <h3>一次幫整批填日期 <span class="muted">（這批有 ${n} 張）</span></h3>
    <div class="bulk">
      <label>階段<select name="bStage">${stages().map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select></label>
      <label>日期<input type="date" name="bDate" value="${todayStr()}"></label>
      <label class="check" style="padding-top:0"><input type="checkbox" name="bOnlyEmpty" checked> 只填還是空白的卡片</label>
      <button type="button" class="primary" data-k="bulk"${n ? '' : ' disabled'}>套用</button>
    </div>
    <p class="muted" style="font-size:12px">日期留空再套用 = 清除這批卡片在該階段的日期。</p>`}
    <footer class="dlg-foot">
      ${isNew ? '' : '<button type="button" class="danger" data-k="del">刪除批次</button>'}
      <span class="spacer"></span>
      <button type="button" data-k="back">返回</button>
      <button type="button" class="primary" data-k="ok">${isNew ? '新增' : '儲存批次資料'}</button>
    </footer>`);
  const v = name => $(`[name=${name}]`, root).value.trim();
  root.onclick = e => {
    const t = e.target.closest('button');
    if (!t) return;
    switch (t.dataset.k) {
      case 'back': openSubs(); break;
      case 'ok': {
        const out = { ...s, name: v('name'), agent: v('agent'), service: v('service'), psaOrderNo: v('psaOrderNo'), note: v('note') };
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
    <h3>備份</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" data-k="exportJson"${state.data ? '' : ' disabled'}>匯出 JSON 備份</button>
      <button type="button" data-k="importJson"${state.data ? '' : ' disabled'}>匯入 JSON…</button>
      <input type="file" name="file" accept=".json,application/json" hidden>
    </div>
    <footer class="dlg-foot">
      ${settings ? '<button type="button" class="danger" data-k="logout">登出（清除 token）</button>' : ''}
      <span class="spacer"></span>
      ${settings ? '<button type="button" data-k="cancel">取消</button>' : ''}
      <button type="button" class="primary" data-k="ok">連接並載入</button>
    </footer>`);
  const modeSel = $('[name=mode]', root);
  const syncMode = () => { $('#ghFields', root).hidden = modeSel.value === 'local'; };
  modeSel.onchange = syncMode; syncMode();
  const v = n => $(`[name=${n}]`, root).value.trim();

  $('[name=file]', root).onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const d = normalize(JSON.parse(await f.text()));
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
        setSync(''); render(); openSettings(true);
        break;
      case 'ok': {
        const next = modeSel.value === 'local'
          ? { ...(settings || {}), mode: 'local' }
          : { mode: 'github', owner: v('owner'), repo: v('repo'), branch: v('branch') || 'main', path: v('path') || 'cards.json', token: v('token') };
        if (next.mode === 'github') {
          if (!next.owner || !next.repo || !next.token) { toast('請填帳號、repo 和 token', 'err'); return; }
          t.disabled = true; t.textContent = '檢查中…';
          try {
            const repo = await ghCheckRepo(next);
            if (!repo.private && !confirm(`⚠️ ${repo.full_name} 是「公開」repo，任何人都看得到你的卡片資料！\n強烈建議改成私有 repo。仍要繼續？`)) return;
            if (repo.permissions && !repo.permissions.push) toast('注意：這個 token 只有讀取權限，將無法儲存', 'err', 6000);
          } catch (err) { toast(err.message, 'err', 6000); return; }
          finally { t.disabled = false; t.textContent = '連接並載入'; }
        }
        if (isDirty() && !confirm('目前有未儲存的修改，切換後會遺失。確定？')) return;
        settings = next;
        localStorage.setItem(LS.settings, JSON.stringify(settings));
        closeDialog();
        await load();
        break;
      }
    }
  };
}

// ---------------------------------------------------------------- export
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportCsv() {
  if (!state.data) return;
  const st = stages();
  const q = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['卡片名稱', '年份', '系列', '卡號', '限量編號', '簽名', '批次', '代送', '服務等級', 'PSA 訂單號', '申報價值', ...st.map(s => s.name), '目前階段', '總天數', '分數', '證書號碼', '備註'];
  const rows = filteredCards().map(c => {
    const s = subOf(c), p = cardProgress(c);
    return [c.title, c.year, c.set, c.cardNo, c.limited, c.auto ? 'Y' : '', s?.name, s?.agent, s?.service, s?.psaOrderNo, c.declaredValue,
      ...st.map(x => c.dates[x.id] || ''), p.stageName, p.total ?? '', c.grade, c.certNo, c.note];
  });
  download(`psa-cards-${todayStr()}.csv`, '﻿' + [head, ...rows].map(r => r.map(q).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}

// ---------------------------------------------------------------- sample data (本機試用)
function loadSample() {
  const d = emptyData();
  const s1 = { id: uid('s'), name: '2026-09 Value 第1批', agent: '代送A', service: 'Value', psaOrderNo: '24681357', note: '' };
  const s2 = { id: uid('s'), name: '2026-11 Regular', agent: '代送B', service: 'Regular', psaOrderNo: '', note: '' };
  d.submissions.push(s1, s2);
  const mk = (title, year, set, cardNo, limited, auto, sub, dates, grade = '', certNo = '') =>
    ({ id: uid('c'), title, year, set, cardNo, limited, auto, submissionId: sub, declaredValue: '', grade, certNo, note: '', dates });
  d.cards.push(
    mk('Shohei Ohtani', '2018', 'Topps Chrome', '#150', '', false, s1.id,
      { to_agent: '2026-09-02', agent_recv: '2026-09-05', agent_ship: '2026-09-12', arrived: '2026-09-20', grading: '2026-10-28', psa_shipped: '2026-11-10', agent_back: '2026-11-18', received: '2026-11-22' }, '10', '87654321'),
    mk('Mike Trout', '2011', 'Topps Update', '#US175', '', false, s1.id,
      { to_agent: '2026-09-02', agent_recv: '2026-09-05', agent_ship: '2026-09-12', arrived: '2026-09-20', grading: '2026-10-28', psa_shipped: '2026-11-10' }, '9'),
    mk('Yoshinobu Yamamoto', '2024', 'Bowman Chrome', '#CPA-YY', '23/99', true, s2.id,
      { to_agent: '2026-11-03', agent_recv: '2026-11-06' }),
    mk('Pikachu', '2023', 'Pokémon 151', '#173', '', false, s2.id, { to_agent: '2026-11-03' }),
    mk('Elly De La Cruz', '2023', 'Topps Chrome', '#USC1', '/50', true, '', {}),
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

const needData = fn => () => { if (state.data) fn(); else openSettings(!settings); };
$('#btnAddCard').onclick = needData(() => openCard(null));
$('#btnSubs').onclick = needData(openSubs);
$('#btnStages').onclick = needData(openStages);
$('#btnExport').onclick = needData(exportCsv);
$('#btnSettings').onclick = () => openSettings(false);
$('#btnSave').onclick = save;
$('#btnReload').onclick = () => {
  if (isDirty() && !confirm('有未儲存的修改，重新載入會遺失。確定？')) return;
  load();
};

const main = $('#main');
main.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  switch (t.dataset.act) {
    case 'edit': openCard(t.dataset.id); break;
    case 'add': openCard(null); break;
    case 'settings': openSettings(!settings); break;
    case 'sample': loadSample(); break;
    case 'clearFilters': state.filters = { q: '', status: '', sub: '', agent: '' }; saveFilters(); render(); break;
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
  markDirty(); refreshRow(c); renderStats();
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
  toast(`「${c.title}」→ ${sg.name}：${todayStr()}（日期可點卡片修改）`);
});

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
});
window.addEventListener('beforeunload', e => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

// ---------------------------------------------------------------- start
if (settings && settings.mode === 'github' && !settings.token) settings = null;
load();
