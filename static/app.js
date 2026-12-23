'use strict';
/* Notlarım – arayüz */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FOLD_MAP = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
const fold = s => String(s || '').replace(/İ/g, 'i').replace(/I/g, 'ı').toLowerCase().replace(/[çğıöşüâîû]/g, c => FOLD_MAP[c]);
const termsOf = q => fold(q).match(/[\p{L}\p{N}_]+/gu) || [];
const ex = (cmd, val = null) => document.execCommand(cmd, false, val);

const VIEWS = [
  { id: 'all', icon: '📝', name: 'Tüm notlar' },
  { id: 'favorites', icon: '⭐', name: 'Favoriler' },
  { id: 'todo', icon: '☑️', name: 'Yapılacaklar' },
  { id: 'reminders', icon: '⏰', name: 'Hatırlatıcılar' },
  { id: 'trash', icon: '🗑️', name: 'Çöp kutusu' },
];
const NOTE_COLORS = [['', 'Renk yok'], ['#ef4444', 'Kırmızı'], ['#f97316', 'Turuncu'], ['#eab308', 'Sarı'], ['#22c55e', 'Yeşil'], ['#3b82f6', 'Mavi'], ['#a855f7', 'Mor'], ['#64748b', 'Gri']];
const TEXT_COLORS = ['#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#6b7280', '#000000', '#ffffff'];
const HL_COLORS = ['#fde68a', '#fed7aa', '#bbf7d0', '#bae6fd', '#e9d5ff', '#fbcfe8', '#e5e7eb'];

const S = {
  view: 'all', folder: null, tag: null, q: '', sort: localStorage.getItem('sort') || 'updated',
  state: null, notes: [], current: null,
  dirty: false, saving: false, saveTimer: null, lastRange: null,
  lastEvent: Date.now(), modalOnClose: null, refreshTimer: null,
};

/* ------------------------------------------------------------ yardımcılar */
async function api(method, url, body, ctype) {
  const opt = { method, headers: {} };
  if (body !== undefined) {
    if (ctype) { opt.body = body; opt.headers['Content-Type'] = ctype; }
    else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  }
  let r;
  try { r = await fetch(url, opt); }
  catch { throw new Error('Uygulama sunucusuna ulaşılamıyor. Notlarım kapatılmış olabilir.'); }
  let data = null;
  try { data = await r.json(); } catch { /* boş yanıt */ }
  if (!r.ok) throw new Error((data && data.error) || ('Hata ' + r.status));
  return data;
}

function toast(msg, type = 'info', opts = {}) {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const span = document.createElement('span');
  span.textContent = msg;
  t.append(span);
  if (opts.action) {
    const b = document.createElement('button');
    b.textContent = opts.action;
    b.onclick = e => { e.stopPropagation(); opts.onAction(); close(); };
    t.append(b);
  }
  if (opts.onClick) t.onclick = () => { opts.onClick(); close(); };
  $('#toasts').append(t);
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 260); };
  setTimeout(close, opts.ms || 3500);
}

const pad = n => String(n).padStart(2, '0');
function fmtDate(ms, full) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  if (full) return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }) + ' ' + hm;
  const day0 = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day0(now) - day0(d)) / 86400000);
  if (diff === 0) return hm;
  if (diff === 1) return 'Dün ' + hm;
  if (diff === -1) return 'Yarın ' + hm;
  if (diff > 1 && diff < 7) return d.toLocaleDateString('tr-TR', { weekday: 'long' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  return d.toLocaleDateString('tr-TR');
}
const toLocalInput = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';

function highlight(text, ts) {
  text = String(text || '');
  if (!ts.length) return esc(text);
  const f = fold(text);
  const mark = new Uint8Array(text.length);
  for (const t of ts) { let i = 0; while ((i = f.indexOf(t, i)) >= 0) { mark.fill(1, i, i + t.length); i += t.length; } }
  let out = '', open = false;
  for (let i = 0; i < text.length; i++) {
    if (mark[i] && !open) { out += '<mark>'; open = true; }
    if (!mark[i] && open) { out += '</mark>'; open = false; }
    out += esc(text[i]);
  }
  return out + (open ? '</mark>' : '');
}

/* Kaydedilmiş HTML'i güvenli hale getirir (script, olay öznitelikleri vb. kaldırılır). */
function sanitize(html) {
  const t = document.createElement('template');
  t.innerHTML = html || '';
  t.content.querySelectorAll('script,iframe,object,embed,style,link,meta,form,input,button,textarea,select,base').forEach(e => e.remove());
  t.content.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'contenteditable') el.removeAttribute(a.name);
      else if ((n === 'href' || n === 'src' || n === 'xlink:href') && /^\s*(javascript|vbscript):/i.test(a.value)) el.removeAttribute(a.name);
    }
  });
  return t.innerHTML;
}
/* Dışarıdan yapıştırılan HTML'den yabancı stilleri temizler, temel biçimi korur. */
function cleanPasted(html) {
  const t = document.createElement('template');
  t.innerHTML = sanitize(html.replace(/<!--[\s\S]*?-->/g, ''));
  t.content.querySelectorAll('*').forEach(el => {
    for (const a of [...el.attributes]) {
      if (a.name === 'class') {
        const keep = a.value.split(/\s+/).filter(c => c === 'checklist' || c === 'done').join(' ');
        keep ? el.setAttribute('class', keep) : el.removeAttribute('class');
      } else if (!['href', 'src', 'alt', 'colspan', 'rowspan'].includes(a.name)) el.removeAttribute(a.name);
    }
  });
  t.content.querySelectorAll('span,font,o\\:p').forEach(el => el.replaceWith(...el.childNodes));
  return t.innerHTML;
}

/* ------------------------------------------------------------ veri yükleme */
async function loadState() {
  S.state = await api('GET', '/api/state');
  renderSidebar();
}

async function loadList() {
  const p = new URLSearchParams({ view: S.view, sort: S.sort });
  if (S.folder !== null) p.set('folder', S.folder);
  if (S.tag) p.set('tag', S.tag);
  if (S.q) p.set('q', S.q);
  S.notes = await api('GET', '/api/notes?' + p);
  renderList();
}

function refreshSoon(delay = 1200) {
  clearTimeout(S.refreshTimer);
  S.refreshTimer = setTimeout(async () => {
    const sc = $('#noteList').scrollTop;
    try { await Promise.all([loadState(), loadList()]); } catch (e) { /* sessiz */ }
    $('#noteList').scrollTop = sc;
  }, delay);
}

/* ------------------------------------------------------------ kenar çubuğu */
function renderSidebar() {
  const st = S.state;
  const base = !S.folder && S.folder !== 0 && !S.tag;
  $('#views').innerHTML = VIEWS.map(v => `
    <div class="nav-item ${base && S.view === v.id ? 'active' : ''}" data-view="${v.id}">
      <span class="ic">${v.icon}</span><span class="lbl">${v.name}</span><span class="count">${st.counts[v.id] || ''}</span>
    </div>`).join('');

  let fh = st.folders.map(f => `
    <div class="nav-item folder ${S.folder === f.id ? 'active' : ''}" data-folder="${f.id}">
      <span class="ic">📁</span><span class="lbl">${esc(f.name)}</span><span class="count">${f.count || ''}</span>
      <span class="acts"><button data-act="rename" title="Yeniden adlandır">✎</button><button data-act="delete" title="Klasörü sil">🗑</button></span>
    </div>`).join('');
  if (st.folders.length && st.counts.nofolder)
    fh += `<div class="nav-item folder ${S.folder === 0 ? 'active' : ''}" data-folder="0"><span class="ic">📂</span><span class="lbl">Klasörsüz</span><span class="count">${st.counts.nofolder}</span></div>`;
  $('#folders').innerHTML = fh || '<div class="empty-mini">Henüz klasör yok. ＋ ile ekleyin.</div>';

  $('#tags').innerHTML = st.tags.map(t => `
    <div class="nav-item ${S.tag === t.tag ? 'active' : ''}" data-tag="${esc(t.tag)}">
      <span class="ic">#</span><span class="lbl">${esc(t.tag)}</span><span class="count">${t.count}</span>
      <span class="acts"><button data-act="rename" title="Etiketi yeniden adlandır">✎</button><button data-act="delete" title="Etiketi tüm notlardan kaldır">✕</button></span>
    </div>`).join('') || '<div class="empty-mini">Etiketler notlara ekledikçe burada görünür.</div>';

  $('#tagList').innerHTML = st.tags.map(t => `<option value="${esc(t.tag)}">`).join('');
  renderFolderSelect();
}

function setScope(view, folder = null, tag = null) {
  S.view = view; S.folder = folder; S.tag = tag;
  renderSidebar();
  loadList().catch(e => toast(e.message, 'error'));
}

/* ------------------------------------------------------------ not listesi */
function listHeading() {
  if (S.folder !== null) return S.folder === 0 ? '📂 Klasörsüz' : '📁 ' + ((S.state.folders.find(f => f.id === S.folder) || {}).name || '');
  if (S.tag) return '# ' + S.tag;
  return VIEWS.find(v => v.id === S.view).icon + ' ' + VIEWS.find(v => v.id === S.view).name;
}

function renderList() {
  const ts = termsOf(S.q);
  const folders = Object.fromEntries(S.state.folders.map(f => [f.id, f.name]));
  $('#listTitle').innerHTML = esc(listHeading()) + ` <small>· ${S.notes.length}${S.q ? ' sonuç' : ' not'}</small>`;
  $('#sort').hidden = !!S.q || S.view === 'trash' || S.view === 'reminders';
  const list = $('#noteList');
  let html = '';
  if (S.view === 'trash' && S.notes.length)
    html += `<div class="list-tools"><button class="btn sm danger" id="btnEmptyTrash">Çöp kutusunu boşalt</button> <small style="color:var(--muted)">Notlar 30 gün sonra kendiliğinden silinir.</small></div>`;
  if (!S.notes.length) {
    const msg = S.q ? `“${esc(S.q)}” için sonuç bulunamadı.` :
      S.view === 'trash' ? 'Çöp kutusu boş.' :
      S.view === 'todo' ? 'Açık yapılacak maddesi olan not yok.' :
      S.view === 'reminders' ? 'Hatırlatıcı kurulmuş not yok.<br>Bir notta ⏰ düğmesine basın.' :
      S.view === 'favorites' ? 'Favori not yok.<br>Bir notta ☆ düğmesine basın.' : 'Burada henüz not yok.';
    list.innerHTML = html + `<div class="list-empty"><div class="big">${S.q ? '🔎' : '🗒️'}</div>${msg}</div>`;
    return;
  }
  const now = Date.now();
  html += S.notes.map(n => {
    const meta = [];
    if (S.folder === null && n.folder_id && folders[n.folder_id]) meta.push(`<span class="chip">📁 ${esc(folders[n.folder_id])}</span>`);
    n.tags.forEach(t => meta.push(`<span class="chip">#${highlight(t, ts)}</span>`));
    if (n.todo_total) meta.push(`<span class="chip">☑ ${n.todo_total - n.todo_open}/${n.todo_total}</span>`);
    if (n.remind_at) {
      const late = !n.reminded && n.remind_at < now;
      meta.push(`<span class="chip ${n.reminded || late ? 'warn' : ''}">⏰ ${fmtDate(n.remind_at)}${n.reminded ? ' (geçti)' : ''}</span>`);
    }
    const date = S.view === 'trash' ? n.deleted_at : (S.sort === 'created' ? n.created : n.updated);
    return `<div class="note-item ${S.current && S.current.id === n.id ? 'active' : ''}" data-id="${n.id}" draggable="true">
      ${n.color ? `<span class="strip" style="background:${esc(n.color)}"></span>` : ''}
      <div class="ni-top"><span class="ni-title">${n.pinned ? '📌 ' : ''}${n.favorite ? '⭐ ' : ''}${highlight(n.title || 'Adsız not', ts)}</span><span class="ni-date">${fmtDate(date)}</span></div>
      <div class="ni-snip">${highlight(n.snippet, ts) || '<i>Boş not</i>'}</div>
      <div class="ni-meta">${meta.join('')}</div>
    </div>`;
  }).join('');
  list.innerHTML = html;
}

function markActiveInList() {
  $$('.note-item').forEach(el => el.classList.toggle('active', !!S.current && +el.dataset.id === S.current.id));
}

/* ------------------------------------------------------------ not açma / kaydetme */
function isBlank() {
  const n = S.current;
  return !!n && !n.deleted_at && !n.pinned && !n.favorite && !n.remind_at && !n.color && !n.tags.length && !$('#title').value.trim() &&
    !$('#editor').innerText.trim() && !$('#editor').querySelector('img,table,hr,li');
}

// Hiç yazılmadan bırakılan not listede "Adsız not" olarak birikmesin: çöp kutusuna taşınır
async function dropBlank(nextId) {
  if (!isBlank() || S.current.id === nextId) return;
  try { await api('DELETE', '/api/notes/' + S.current.id); refreshSoon(0); } catch { /* not yerinde kalır */ }
}

async function openNote(id) {
  await flushSave();
  await dropBlank(id);
  try {
    S.current = await api('GET', '/api/notes/' + id);
  } catch (e) { toast(e.message, 'error'); return; }
  localStorage.setItem('lastNote', id);
  renderEditor();
  markActiveInList();
  $('#scroller').scrollTop = 0;
  // Soldaki aramadan açılan notta aranan kelime doğrudan gösterilir
  $('#find').value = S.q;
  runFind(true);
}

function closeEditor() {
  S.current = null;
  renderEditor();
  markActiveInList();
}

function renderEditor() {
  const n = S.current;
  $('#emptyState').hidden = !!n;
  $('#editorWrap').hidden = !n;
  if (!n) return;
  const trashed = !!n.deleted_at;
  $('#trashBar').hidden = !trashed;
  $('#title').value = n.title || '';
  $('#title').readOnly = trashed;
  const ed = $('#editor');
  ed.innerHTML = sanitize(n.html || '');
  ed.contentEditable = trashed ? 'false' : 'true';
  $('#toolbar').classList.toggle('disabled', trashed);
  $('#metaBar').classList.toggle('disabled', trashed);
  renderMeta();
  updateStats();
  setStatus('');
  updateToolbarState();
  runFind(false);
}

function renderFolderSelect() {
  if (!S.state) return;
  const sel = $('#folderSel');
  sel.innerHTML = `<option value="">📂 Klasörsüz</option>` + S.state.folders.map(f => `<option value="${f.id}">📁 ${esc(f.name)}</option>`).join('');
  if (S.current) sel.value = S.current.folder_id || '';
}

function renderMeta() {
  const n = S.current;
  if (!n) return;
  renderFolderSelect();
  $('#btnPin').classList.toggle('on', !!n.pinned);
  $('#btnPin').title = n.pinned ? 'Sabitlemeyi kaldır' : 'Başa sabitle';
  $('#btnFav').textContent = n.favorite ? '★' : '☆';
  $('#btnFav').classList.toggle('on', !!n.favorite);
  $('#btnFav').title = n.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle';
  const rb = $('#btnRemind');
  rb.textContent = n.remind_at ? '⏰ ' + fmtDate(n.remind_at) : '⏰';
  rb.classList.toggle('on', !!n.remind_at);
  rb.classList.toggle('past', !!n.remind_at && (n.reminded || n.remind_at < Date.now()));
  rb.title = n.remind_at ? 'Hatırlatıcı: ' + fmtDate(n.remind_at, true) : 'Hatırlatıcı kur';
  const dot = $('#btnColor .color-dot');
  dot.style.background = n.color || 'transparent';
  dot.style.borderColor = n.color || '';
  $('#tagChips').innerHTML = n.tags.map((t, i) => `<span class="tag">#${esc(t)}<button data-i="${i}" title="Etiketi kaldır">✕</button></span>`).join('');
}

function setStatus(s) { $('#saveStatus').textContent = s; }

function updateStats() {
  const n = S.current;
  if (!n) return;
  const ed = $('#editor');
  const text = ed.innerText || '';
  const words = (text.match(/\S+/g) || []).length;
  const items = $$('ul.checklist > li', ed);
  const done = items.filter(li => li.classList.contains('done')).length;
  $('#stats').textContent = `${words} kelime · ${text.replace(/\s/g, '').length} karakter` + (items.length ? ` · ☑ ${done}/${items.length}` : '');
  $('#dates').textContent = `Oluşturuldu: ${fmtDate(n.created, true)} · Düzenlendi: ${fmtDate(n.updated, true)}`;
}

function collect() {
  const ed = $('#editor');
  const items = $$('ul.checklist > li', ed);
  return {
    title: $('#title').value,
    html: ed.innerHTML,
    text: ed.innerText,
    todo_total: items.length,
    todo_open: items.filter(li => !li.classList.contains('done')).length,
  };
}

let statsTimer = null;
function markDirty() {
  if (!S.current || S.current.deleted_at) return;
  S.dirty = true;
  setStatus('● Kaydediliyor…');
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(saveNow, 700);
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => { updateStats(); if ($('#find').value) runFind(false); }, 300);
}

async function saveNow() {
  clearTimeout(S.saveTimer);
  if (!S.current || !S.dirty) return;
  if (S.saving) { S.saveTimer = setTimeout(saveNow, 150); return; }
  S.saving = true;
  S.dirty = false;
  const id = S.current.id;
  const body = collect();
  try {
    const n = await api('PUT', '/api/notes/' + id, body);
    if (S.current && S.current.id === id) {
      S.current.updated = n.updated;
      S.current.title = n.title;
      if (!S.dirty) setStatus('✓ Kaydedildi');
      updateStats();
    }
    refreshSoon();
  } catch (e) {
    S.dirty = true;
    setStatus('⚠ Kaydedilemedi');
    toast(e.message, 'error');
  } finally {
    S.saving = false;
  }
}

async function flushSave() {
  if (S.dirty) await saveNow();
  while (S.saving) await new Promise(r => setTimeout(r, 40));
}

async function setMeta(fields, msg) {
  if (!S.current) return;
  const id = S.current.id;
  try {
    const n = await api('PUT', '/api/notes/' + id, fields);
    if (S.current && S.current.id === id) {
      for (const k of ['pinned', 'favorite', 'color', 'folder_id', 'remind_at', 'reminded', 'tags', 'updated']) S.current[k] = n[k];
      renderMeta();
      updateStats();
    }
    if (msg) toast(msg);
    refreshSoon(0);
  } catch (e) { toast(e.message, 'error'); }
}

/* ------------------------------------------------------------ notun içinde ara
   Sonuçlar CSS Highlight ile boyanır: not içeriğine etiket eklenmez, kayıt ve geri al bozulmaz. */
const F = { ranges: [], i: -1, exact: false };
// Harf sayısını koruyarak sadeleştirir ("Şükrü" -> "sukru"), böylece konumlar metinle birebir eşleşir
const foldChar = c => {
  if (c === 'İ' || c === 'I' || c === 'ı') return 'i';
  if (/\s/.test(c)) return ' ';
  const f = c.toLowerCase().normalize('NFD')[0];
  return f || c;
};
const foldText = s => s.split('').map(foldChar).join('');

function findRanges(q) {
  const ed = $('#editor');
  const BLOCK = /^(P|DIV|LI|UL|OL|H[1-6]|BLOCKQUOTE|PRE|TABLE|TR|TD|TH|HR|BR)$/;
  let text = '';
  const parts = [];
  (function walk(el) {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { parts.push([text.length, n]); text += foldText(n.data); }
      else if (n.nodeType === 1) {
        const b = BLOCK.test(n.tagName);
        if (b) text += '\n';
        walk(n);
        if (b) text += '\n';
      }
    }
  })(ed);
  const at = (pos, end) => {
    let lo = 0, hi = parts.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (end ? parts[m][0] < pos : parts[m][0] <= pos) lo = m; else hi = m - 1;
    }
    return [parts[lo][1], pos - parts[lo][0]];
  };
  const search = words => {
    const out = [];
    for (const w of words) for (let p = text.indexOf(w); p >= 0; p = text.indexOf(w, p + w.length)) out.push([p, p + w.length]);
    return out.sort((a, b) => a[0] - b[0]);
  };
  const phrase = foldText(q.trim()).replace(/ +/g, ' ');
  if (!phrase) return [];
  let hits = search([phrase]);
  // Tam ifade yoksa kelimeleri ayrı ayrı göster
  F.exact = hits.length > 0;
  if (!hits.length && phrase.includes(' ')) hits = search([...new Set(phrase.split(' '))].filter(w => w.length > 1));
  return hits.map(([a, b]) => {
    const r = document.createRange();
    r.setStart(...at(a, false));
    r.setEnd(...at(b, true));
    return r;
  });
}

function paintFind() {
  const q = $('#find').value.trim(), n = F.ranges.length;
  if (window.Highlight && CSS.highlights) {
    CSS.highlights.delete('bulunan');
    CSS.highlights.delete('secili');
    if (n) {
      CSS.highlights.set('bulunan', new Highlight(...F.ranges));
      const cur = new Highlight(F.ranges[F.i]);
      cur.priority = 1;
      CSS.highlights.set('secili', cur);
    }
  }
  $('#findCount').textContent = !q ? '' : n ? `${F.i + 1} / ${n}` : foldText($('#title').value).includes(foldText(q)) ? 'Yalnızca başlıkta' : 'Bulunamadı';
  $('#findCount').classList.toggle('none', $('#findCount').textContent === 'Bulunamadı');
  $('#findPrev').disabled = $('#findNext').disabled = n < 2;
  $('#replOne').disabled = $('#replAll').disabled = !n || !F.exact || !!S.current.deleted_at;
  $('#findClear').hidden = !$('#find').value;
}

function showFound() {
  const r = F.ranges[F.i];
  if (!r) return;
  const sc = $('#scroller'), b = r.getBoundingClientRect(), s = sc.getBoundingClientRect();
  if (b.top < s.top + 30 || b.bottom > s.bottom - 30) sc.scrollTop += b.top - s.top - s.height / 3;
}

function runFind(jump) {
  F.ranges = S.current ? findRanges($('#find').value) : [];
  F.i = F.ranges.length ? (jump ? 0 : Math.min(Math.max(F.i, 0), F.ranges.length - 1)) : -1;
  paintFind();
  if (jump) showFound();
}

function stepFind(d) {
  if (!F.ranges.length) return;
  F.i = (F.i + d + F.ranges.length) % F.ranges.length;
  paintFind();
  showFound();
}

/* Değiştirme tarayıcının kendi düzenleme komutuyla yapılır: Ctrl+Z ile geri alınır. */
function putText(r, text) {
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  document.execCommand(text ? 'insertText' : 'delete', false, text);
}

function replaceOne() {
  const r = F.ranges[F.i];
  if (!r || $('#replOne').disabled) return;
  const top = $('#scroller').scrollTop, text = $('#repl').value, i = F.i;
  $('#editor').focus({ preventScroll: true });
  putText(r.cloneRange(), text);
  $('#scroller').scrollTop = top;
  runFind(false);
  // Yeni metin aranan kelimeyi içeriyorsa aynı yerde dönüp durma
  const inNew = foldText(text).includes(foldText($('#find').value.trim()));
  if (F.ranges.length) { F.i = (i + (inNew ? 1 : 0)) % F.ranges.length; paintFind(); showFound(); }
  $('#repl').focus();
}

function replaceAll() {
  if ($('#replAll').disabled) return;
  const l = F.ranges.map(r => r.cloneRange()), top = $('#scroller').scrollTop;
  $('#editor').focus({ preventScroll: true });
  for (const r of l.reverse()) putText(r, $('#repl').value);
  $('#scroller').scrollTop = top;
  runFind(false);
  toast(`${l.length} yerde değiştirildi. Nota tıklayınca her Ctrl+Z bir değişikliği geri alır.`);
}

function toggleReplace(open) {
  $('#replBar').hidden = !open;
  $('#replToggle').setAttribute('aria-expanded', open);
  if (open) ($('#find').value ? $('#repl') : $('#find')).focus();
}

function clearFind() { $('#find').value = ''; runFind(false); }

function focusFind() {
  if (!S.current) return;
  // Notta seçili kısa bir metin varsa onu ara
  const sel = window.getSelection(), t = sel.toString().trim();
  if (t && t.length < 60 && !t.includes('\n') && $('#editor').contains(sel.anchorNode)) { $('#find').value = t; runFind(true); }
  $('#find').focus();
  $('#find').select();
}

/* ------------------------------------------------------------ not işlemleri */
async function newNote(templateId) {
  await flushSave();
  if (!templateId && isBlank()) { $('#title').focus(); return; }
  await dropBlank();
  const body = { folder_id: S.folder > 0 ? S.folder : null, tags: S.tag ? [S.tag] : [] };
  if (templateId) body.template_id = templateId;
  if (S.view !== 'all') S.view = 'all';
  if (S.q) { S.q = ''; $('#search').value = ''; }
  try {
    const n = await api('POST', '/api/notes', body);
    await Promise.all([loadState(), loadList()]);
    await openNote(n.id);
    const t = $('#title');
    t.focus();
    if (templateId) t.select();
  } catch (e) { toast(e.message, 'error'); }
}

async function trashNote() {
  const n = S.current;
  if (!n) return;
  await flushSave();
  await api('DELETE', '/api/notes/' + n.id);
  closeEditor();
  refreshSoon(0);
  toast('Not çöp kutusuna taşındı', 'info', {
    action: 'Geri al', ms: 6000,
    onAction: async () => { await api('POST', `/api/notes/${n.id}/restore`); refreshSoon(0); openNote(n.id); },
  });
}

async function cleanBlanks() {
  await flushSave();
  const all = await api('GET', '/api/notes?view=all');
  const blanks = [];
  for (const n of all.filter(n => !(n.title || '').trim() && !(n.snippet || '').trim() && !n.tags.length && !n.pinned && !n.favorite && !n.remind_at && !n.color && !n.todo_total)) {
    const f = await api('GET', '/api/notes/' + n.id);
    const t = document.createElement('template');
    t.innerHTML = f.html || '';
    if (!t.content.textContent.trim() && !t.content.querySelector('img,table,hr,li')) blanks.push(n.id);
  }
  if (!blanks.length) { toast('Boş not yok'); return; }
  if (!await confirmBox('Boş notları temizle', `İçinde hiçbir şey yazmayan ${blanks.length} not çöp kutusuna taşınsın mı? 30 gün içinde geri alabilirsiniz.`, 'Taşı', false)) return;
  if (S.current && blanks.includes(S.current.id)) closeEditor();
  for (const id of blanks) await api('DELETE', '/api/notes/' + id);
  await Promise.all([loadState(), loadList()]);
  if (!S.current && S.notes[0]) await openNote(S.notes[0].id);
  toast(`${blanks.length} boş not çöp kutusuna taşındı`);
}

/* ------------------------------------------------------------ İşlerim'e gönderme */
async function sendToIslerim(ne) {
  await flushSave();
  const ed = $('#editor'), n = S.current, title = $('#title').value.trim();
  const d = new Date(), today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const text = ed.innerText.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const kaynak = title ? 'Notlarım: ' + title : 'Notlarım';
  // İç içe listede alt maddelerin metni üst maddeye karışmasın
  const own = li => { const c = li.cloneNode(true); c.querySelectorAll('ul,ol').forEach(x => x.remove()); return c.textContent.trim(); };
  let kayitlar;
  if (ne === 'todo') kayitlar = $$('ul.checklist > li', ed).filter(li => !li.classList.contains('done')).map(own).filter(Boolean)
    .map(t => ({ tarih: today, yapilan: t, durum: 'Devam Ediyor', aciklama: kaynak }));
  else if (ne === 'is') kayitlar = title || text ? [{ tarih: today, yapilan: title || text.split('\n')[0].slice(0, 200), durum: 'Devam Ediyor', aciklama: title ? text.slice(0, 2000) : kaynak }] : [];
  else kayitlar = text ? [{ tur: 'not', baslik: title || text.split('\n')[0].slice(0, 120), etiket: n.tags.join(', '), icerik: text }] : [];
  if (!kayitlar.length) { toast(ne === 'todo' ? 'Bu notta işaretlenmemiş yapılacak yok' : 'Bu not boş'); return; }
  try {
    const r = await api('POST', '/api/islerim', { ne: ne === 'bilgi' ? 'bilgi' : 'is', kayitlar });
    toast(`${r.adet} kayıt İşlerim'e gönderildi. İşlerim açıksa birkaç saniyede, değilse açılınca görünür.`, 'info', { ms: 6000 });
  } catch (e) {
    toast(e.message === 'Bulunamadı' ? 'Bu özellik için önce ⚙️ menüsünden Notlarım\'ı tamamen kapatıp masaüstünden yeniden açın.' : e.message, 'error', { ms: 9000 });
  }
}

async function restoreNote() {
  const n = await api('POST', `/api/notes/${S.current.id}/restore`);
  toast('Not geri yüklendi');
  S.current = null;
  await Promise.all([loadState(), loadList()]);
  openNote(n.id);
}

async function deleteForever() {
  if (!await confirmBox('Kalıcı olarak sil', `“${S.current.title || 'Adsız not'}” kalıcı olarak silinecek. Bu işlem geri alınamaz.`, 'Kalıcı olarak sil')) return;
  await api('DELETE', `/api/notes/${S.current.id}?permanent=1`);
  closeEditor();
  refreshSoon(0);
  toast('Not kalıcı olarak silindi');
}

async function duplicateNote() {
  await flushSave();
  const n = await api('POST', `/api/notes/${S.current.id}/duplicate`);
  await Promise.all([loadState(), loadList()]);
  openNote(n.id);
  toast('Notun kopyası oluşturuldu');
}

async function saveAsTemplate() {
  await flushSave();
  const name = await ask('Şablon olarak kaydet', 'Şablon adı', S.current.title || '');
  if (!name || !name.trim()) return;
  // Yapılacak maddelerinin işaretlerini temizleyerek kaydet
  const t = document.createElement('template');
  t.innerHTML = $('#editor').innerHTML;
  t.content.querySelectorAll('li.done').forEach(li => li.classList.remove('done'));
  await api('POST', '/api/templates', { name: name.trim(), html: t.innerHTML });
  await loadState();
  toast('Şablon kaydedildi: ' + name.trim());
}

async function exportNote(fmt) {
  await flushSave();
  const url = `/api/notes/${S.current.id}/export?fmt=${fmt}`;
  if (fmt === 'print') { window.open(url, '_blank'); return; }
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.append(a); a.click(); a.remove();
}

/* ------------------------------------------------------------ etiketler */
function addTag(raw) {
  const parts = String(raw || '').split(',').map(s => s.trim().replace(/^#+/, '')).filter(Boolean);
  if (!parts.length || !S.current) return;
  const tags = [...S.current.tags];
  for (const p of parts) if (!tags.some(t => fold(t) === fold(p))) tags.push(p);
  setMeta({ tags });
}
function removeTag(i) {
  const tags = [...S.current.tags];
  tags.splice(i, 1);
  setMeta({ tags });
}

/* ------------------------------------------------------------ açılır menü */
function showMenu(anchor, items) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => {
    if (it.sep) return '<div class="menu-sep"></div>';
    if (it.header) return `<div class="menu-h">${esc(it.header)}</div>`;
    if (it.swatches) return `<div class="swatches">${it.swatches.map((s, j) =>
      `<button class="sw" data-i="${i}" data-j="${j}" title="${esc(s.title || '')}" style="background:${s.color || 'transparent'}">${s.color ? '' : '∅'}</button>`).join('')}</div>`;
    return `<button class="menu-item ${it.danger ? 'danger' : ''} ${it.checked ? 'checked' : ''}" data-i="${i}">${it.icon ? `<span class="mi-ic">${it.icon}</span>` : ''}<span>${esc(it.label)}</span></button>`;
  }).join('');
  m._items = items;
  m.hidden = false;
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  m.style.left = '0px'; m.style.top = '0px';
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x = r.left, y = r.bottom + 4;
  if (x + mw > innerWidth - 8) x = Math.max(8, innerWidth - mw - 8);
  if (y + mh > innerHeight - 8) y = Math.max(8, r.top - mh - 4);
  m.style.left = x + 'px'; m.style.top = y + 'px';
}
function hideMenu() { $('#menu').hidden = true; }

/* ------------------------------------------------------------ pencereler */
function openModal(title, html, wide) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('#modalBox').classList.toggle('wide', !!wide);
  $('#modal').hidden = false;
  return $('#modalBody');
}
function closeModal() {
  if ($('#modal').hidden) return;
  $('#modal').hidden = true;
  $('#modalBody').innerHTML = '';
  const f = S.modalOnClose;
  S.modalOnClose = null;
  if (f) f();
}
function ask(title, label, value = '') {
  return new Promise(res => {
    const b = openModal(title, `<label class="fld"><span>${esc(label)}</span><input id="askInput" type="text"></label>
      <div class="modal-actions"><button class="btn" data-act="cancel">Vazgeç</button><button class="btn primary" data-act="ok">Tamam</button></div>`);
    const inp = $('#askInput');
    inp.value = value;
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    let done = false;
    const finish = v => { if (done) return; done = true; S.modalOnClose = null; closeModal(); res(v); };
    S.modalOnClose = () => finish(null);
    b.querySelector('[data-act=cancel]').onclick = () => finish(null);
    b.querySelector('[data-act=ok]').onclick = () => finish(inp.value);
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); finish(inp.value); } };
  });
}
function confirmBox(title, msg, okLabel = 'Tamam', danger = true) {
  return new Promise(res => {
    const b = openModal(title, `<p>${esc(msg)}</p><div class="modal-actions"><button class="btn" data-act="cancel">Vazgeç</button>
      <button class="btn ${danger ? 'danger solid' : 'primary'}" data-act="ok">${esc(okLabel)}</button></div>`);
    let done = false;
    const finish = v => { if (done) return; done = true; S.modalOnClose = null; closeModal(); res(v); };
    S.modalOnClose = () => finish(false);
    b.querySelector('[data-act=cancel]').onclick = () => finish(false);
    const ok = b.querySelector('[data-act=ok]');
    ok.onclick = () => finish(true);
    setTimeout(() => ok.focus(), 0);
  });
}

function reminderModal() {
  const n = S.current;
  const d = new Date();
  const at = (days, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(h, m, 0, 0); return x.getTime(); };
  const nextMonday = () => { const x = new Date(); const add = ((8 - x.getDay()) % 7) || 7; x.setDate(x.getDate() + add); x.setHours(9, 0, 0, 0); return x.getTime(); };
  const quick = [
    ['1 saat sonra', Date.now() + 3600e3],
    ['3 saat sonra', Date.now() + 3 * 3600e3],
    ...(d.getHours() < 17 ? [['Bugün 17:00', at(0, 17)]] : []),
    ['Yarın 09:00', at(1, 9)],
    ['Pazartesi 09:00', nextMonday()],
    ['1 hafta sonra', at(7, 9)],
  ];
  const b = openModal('⏰ Hatırlatıcı', `
    <p>Zamanı gelince Windows bildirimi gösterilir. Uygulama penceresi kapalı olsa da arka planda çalışan Notlarım hatırlatır.</p>
    <div class="quick">${quick.map((q, i) => `<button class="btn sm" data-q="${i}">${q[0]}</button>`).join('')}</div>
    <label class="fld"><span>Tarih ve saat</span><input type="datetime-local" id="remInput"></label>
    <div class="modal-actions">
      ${n.remind_at ? '<button class="btn danger" data-act="remove" style="margin-right:auto">Hatırlatıcıyı kaldır</button>' : ''}
      <button class="btn" data-act="cancel">Vazgeç</button><button class="btn primary" data-act="ok">Kaydet</button>
    </div>`);
  const inp = $('#remInput');
  inp.value = toLocalInput(n.remind_at && n.remind_at > Date.now() ? n.remind_at : Date.now() + 3600e3);
  b.querySelectorAll('[data-q]').forEach(btn => btn.onclick = () => { inp.value = toLocalInput(quick[+btn.dataset.q][1]); });
  b.querySelector('[data-act=cancel]').onclick = closeModal;
  const rm = b.querySelector('[data-act=remove]');
  if (rm) rm.onclick = () => { closeModal(); setMeta({ remind_at: null }, 'Hatırlatıcı kaldırıldı'); };
  b.querySelector('[data-act=ok]').onclick = () => {
    const ms = new Date(inp.value).getTime();
    if (!ms) { toast('Geçerli bir tarih seçin', 'error'); return; }
    if (ms < Date.now() - 60000) { toast('Geçmiş bir zaman seçtiniz', 'error'); return; }
    closeModal();
    setMeta({ remind_at: ms }, 'Hatırlatıcı kuruldu: ' + fmtDate(ms, true));
  };
}

async function showVersions() {
  await flushSave();
  const id = S.current.id;
  const vs = await api('GET', `/api/notes/${id}/versions`);
  if (!vs.length) {
    openModal('🕘 Sürüm geçmişi', '<p>Bu not için henüz kaydedilmiş eski sürüm yok.</p><p>Not düzenlendikçe en fazla 10 dakikada bir önceki hali saklanır (not başına son 50 sürüm).</p>');
    return;
  }
  const b = openModal('🕘 Sürüm geçmişi', `<div class="ver-wrap">
      <div class="ver-list">${vs.map((v, i) => `<button class="ver-item ${i === 0 ? 'active' : ''}" data-v="${v.id}">${fmtDate(v.saved_at, true)}<small>${esc(v.title || 'Adsız not')} · ${fmtSize(v.size || 0)}</small></button>`).join('')}</div>
      <div class="ver-prev"><div class="ver-actions"><span style="color:var(--muted)">Önizleme</span><button class="btn primary" id="btnVerRestore">Bu sürümü geri yükle</button></div><div id="verBody"></div></div>
    </div>`, true);
  let sel = vs[0].id;
  const show = async vid => {
    sel = vid;
    b.querySelectorAll('.ver-item').forEach(x => x.classList.toggle('active', +x.dataset.v === vid));
    const v = await api('GET', '/api/versions/' + vid);
    if (!$('#verBody') || sel !== vid) return;
    $('#verBody').innerHTML = `<h2 class="vt">${esc(v.title || 'Adsız not')}</h2><div class="editor">${sanitize(v.html)}</div>`;
  };
  b.querySelectorAll('.ver-item').forEach(x => x.onclick = () => show(+x.dataset.v));
  $('#btnVerRestore').onclick = async () => {
    const n = await api('POST', `/api/versions/${sel}/restore`);
    closeModal();
    S.current = n;
    renderEditor();
    refreshSoon(0);
    toast('Sürüm geri yüklendi (önceki hali de geçmişe kaydedildi)');
  };
  show(sel);
}

async function templatesModal() {
  await loadState();
  const ts = S.state.templates;
  const b = openModal('🧩 Şablonlar', `
    <p>Şablonlar, sık kullandığınız not düzenleri içindir. Bir notu şablon yapmak için notun ⋯ menüsünden <b>Şablon olarak kaydet</b>i seçin.</p>
    <div class="rows">${ts.map(t => `<div class="row" data-t="${t.id}"><span class="grow">🧩 ${esc(t.name)}</span>
      <button class="btn sm primary" data-act="use">Yeni not</button><button class="btn sm" data-act="rename">Ad değiştir</button><button class="btn sm danger" data-act="delete">Sil</button></div>`).join('')
      || '<p>Henüz şablon yok.</p>'}</div>`);
  b.querySelectorAll('.row').forEach(row => {
    const t = ts.find(x => x.id === +row.dataset.t);
    row.querySelector('[data-act=use]').onclick = () => { closeModal(); newNote(t.id); };
    row.querySelector('[data-act=rename]').onclick = async () => {
      const name = await ask('Şablonu yeniden adlandır', 'Yeni ad', t.name);
      if (name && name.trim()) await api('PUT', '/api/templates/' + t.id, { name: name.trim() });
      templatesModal();
    };
    row.querySelector('[data-act=delete]').onclick = async () => {
      if (await confirmBox('Şablonu sil', `“${t.name}” şablonu silinsin mi? Bu şablondan oluşturulan notlar etkilenmez.`, 'Sil')) {
        await api('DELETE', '/api/templates/' + t.id);
      }
      templatesModal();
    };
  });
}

async function backupsModal() {
  const r = await api('GET', '/api/backups');
  const b = openModal('💾 Yedekler', `
    <p>Notlarınız (resimler dahil) her gün otomatik yedeklenir; son ${20} yedek saklanır. Yedek dosyalarını harici diske ya da buluta kopyalayarak ek güvenlik sağlayabilirsiniz.</p>
    <div class="quick"><button class="btn primary" id="bkNow">Şimdi yedekle</button><button class="btn" id="bkOpen">Yedek klasörünü aç</button><button class="btn" id="bkExport">Tümünü dışa aktar (.zip)</button></div>
    <div class="rows">${r.backups.map(x => `<div class="row" data-n="${esc(x.name)}"><span class="grow">🗂️ ${fmtDate(x.time, true)} <small>· ${x.name.includes('otomatik') ? 'otomatik' : x.name.includes('oncesi') ? 'geri yükleme öncesi' : 'elle'} · ${fmtSize(x.size)}</small></span>
      <button class="btn sm" data-act="restore">Geri yükle</button></div>`).join('') || '<p>Henüz yedek yok.</p>'}</div>`);
  $('#bkNow').onclick = async () => { await api('POST', '/api/backups'); toast('Yedek alındı'); backupsModal(); };
  $('#bkOpen').onclick = () => api('POST', '/api/open-folder?which=yedekler');
  $('#bkExport').onclick = () => { location.href = '/api/export-all'; };
  b.querySelectorAll('[data-act=restore]').forEach(btn => btn.onclick = async () => {
    const name = btn.closest('.row').dataset.n;
    if (!await confirmBox('Yedekten geri yükle', 'Tüm notlar seçilen yedekteki haline döndürülecek. Güvenlik için önce şu anki durumun yedeği alınır.', 'Geri yükle')) return;
    await api('POST', '/api/backups/restore', { name });
    location.reload();
  });
}

function shortcutsModal() {
  const rows = [
    ['Alt+N', 'Yeni not'], ['Ctrl+K', 'Bütün notlarda ara'], ['Ctrl+F', 'Açık notun içinde ara'], ['Ctrl+H', 'Bul ve değiştir'], ['Enter / Shift+Enter', 'Aramada sonraki / önceki sonuç'], ['Ctrl+S', 'Hemen kaydet'], ['Esc', 'Aramayı temizle / pencereyi kapat'],
    ['Ctrl+B / I / U', 'Kalın / İtalik / Altı çizili'], ['Ctrl+Enter', 'Yapılacak maddesini işaretle'],
    ['Tab / Shift+Tab', 'Liste girintisi · tabloda hücre geçişi'], ['Ctrl+tık', 'Bağlantıyı aç'],
    ['- veya * + boşluk', 'Madde listesi'], ['1. + boşluk', 'Numaralı liste'], ['[] + boşluk', 'Yapılacaklar listesi'],
    ['# / ## / ### + boşluk', 'Başlık 1 / 2 / 3'], ['> + boşluk', 'Alıntı'], ['``` + boşluk', 'Kod bloğu'],
  ];
  openModal('⌨️ Klavye kısayolları', `<table class="keys">${rows.map(r => `<tr><td><kbd>${esc(r[0])}</kbd></td><td>${esc(r[1])}</td></tr>`).join('')}</table>`);
}

/* ------------------------------------------------------------ düzenleyici komutları */
function inEditor(node) { return node && $('#editor').contains(node); }
function closestInEditor(sel) {
  const s = getSelection();
  if (!s.rangeCount) return null;
  let n = s.anchorNode;
  if (!inEditor(n)) return null;
  if (n.nodeType === 3) n = n.parentElement;
  const el = n.closest(sel);
  return el && inEditor(el) && el !== $('#editor') ? el : null;
}
function ensureEditorSelection() {
  const s = getSelection();
  if (s.rangeCount && inEditor(s.anchorNode)) return;
  $('#editor').focus();
  if (S.lastRange) { s.removeAllRanges(); s.addRange(S.lastRange); }
}

function toggleChecklist() {
  const ul = closestInEditor('ul');
  if (ul) { ul.classList.toggle('checklist'); return; }
  if (closestInEditor('ol')) ex('insertOrderedList');
  ex('insertUnorderedList');
  const u2 = closestInEditor('ul');
  if (u2) u2.classList.add('checklist');
}

function tableHtml(r, c) {
  const head = '<tr>' + Array.from({ length: c }, (_, i) => `<th>Başlık ${i + 1}</th>`).join('') + '</tr>';
  const row = '<tr>' + '<td><br></td>'.repeat(c) + '</tr>';
  return `<table><thead>${head}</thead><tbody>${row.repeat(r - 1)}</tbody></table><p><br></p>`;
}

function tableOp(op) {
  const cell = closestInEditor('td,th');
  if (!cell) return;
  const tr = cell.parentElement, table = cell.closest('table');
  const idx = [...tr.children].indexOf(cell);
  if (op === 'row+') {
    const nr = document.createElement('tr');
    nr.innerHTML = '<td><br></td>'.repeat(tr.children.length);
    if (tr.parentElement.tagName === 'THEAD') {
      let tb = table.tBodies[0];
      if (!tb) { tb = document.createElement('tbody'); table.append(tb); }
      tb.prepend(nr);
    } else tr.after(nr);
  } else if (op === 'col+') {
    [...table.rows].forEach(row => {
      const c = row.cells[Math.min(idx, row.cells.length - 1)];
      const n = document.createElement(c ? c.tagName : 'td');
      n.innerHTML = '<br>';
      c ? c.after(n) : row.append(n);
    });
  } else if (op === 'row-') {
    table.rows.length > 1 ? tr.remove() : table.remove();
  } else if (op === 'col-') {
    if (tr.cells.length > 1) [...table.rows].forEach(row => row.cells[idx] && row.cells[idx].remove());
    else table.remove();
  } else if (op === 'tdel') table.remove();
  markDirty();
  updateToolbarState();
}

const TOOLS = [
  ['undo', '↶', 'Geri al (Ctrl+Z)'], ['redo', '↷', 'Yinele (Ctrl+Y)'], '|',
  ['h1', 'H1', 'Başlık 1'], ['h2', 'H2', 'Başlık 2'], ['h3', 'H3', 'Başlık 3'], ['p', '¶', 'Normal metin'], '|',
  ['bold', '<b>B</b>', 'Kalın (Ctrl+B)'], ['italic', '<i>I</i>', 'İtalik (Ctrl+I)'], ['underline', '<u>U</u>', 'Altı çizili (Ctrl+U)'],
  ['strike', '<s>S</s>', 'Üstü çizili'], ['inlinecode', '‹›', 'Satır içi kod'], ['color', '<span style="color:#dc2626;font-weight:700">A</span>', 'Yazı rengi'], ['highlight', '🖍', 'Vurgula'], '|',
  ['ul', '•', 'Madde listesi'], ['ol', '1.', 'Numaralı liste'], ['check', '☑', 'Yapılacaklar listesi'], ['quote', '❝', 'Alıntı'], ['code', '{ }', 'Kod bloğu'], '|',
  ['link', '🔗', 'Bağlantı ekle'], ['image', '🖼', 'Resim ekle'], ['attach', '📎', 'Dosya ekle (PDF, Word, Excel…)'], ['table', '▦', 'Tablo ekle'], ['hr', '―', 'Ayırıcı çizgi'], ['date', '📅', 'Tarih ve saat ekle'], '|',
  ['clear', '⌫', 'Biçimlendirmeyi temizle'],
];
const TABLE_TOOLS = [['row+', '+ Satır', 'Alta satır ekle'], ['col+', '+ Sütun', 'Sağa sütun ekle'], ['row-', '− Satır', 'Satırı sil'], ['col-', '− Sütun', 'Sütunu sil'], ['tdel', '✕ Tablo', 'Tabloyu sil']];

function buildToolbar() {
  const tb = $('#toolbar');
  tb.innerHTML = TOOLS.map(t => t === '|' ? '<span class="tb-sep"></span>' : `<button class="tb" data-cmd="${t[0]}" title="${t[2]}">${t[1]}</button>`).join('') +
    `<span class="tb-group" id="tableTools" hidden>${TABLE_TOOLS.map(t => `<button class="tb" data-cmd="${t[0]}" title="${t[2]}">${t[1]}</button>`).join('')}</span>`;
  tb.addEventListener('mousedown', e => { if (e.target.closest('.tb')) e.preventDefault(); });
  tb.addEventListener('click', e => { const b = e.target.closest('.tb'); if (b) runCmd(b.dataset.cmd, b); });
}

function runCmd(cmd, btn) {
  if (!S.current || S.current.deleted_at) return;
  ensureEditorSelection();
  switch (cmd) {
    case 'undo': ex('undo'); break;
    case 'redo': ex('redo'); break;
    case 'h1': case 'h2': case 'h3': ex('formatBlock', closestInEditor(cmd) ? '<p>' : `<${cmd}>`); break;
    case 'p': ex('formatBlock', '<p>'); break;
    case 'bold': ex('bold'); break;
    case 'italic': ex('italic'); break;
    case 'underline': ex('underline'); break;
    case 'strike': ex('strikeThrough'); break;
    case 'inlinecode': {
      const c = closestInEditor('code');
      if (c) c.replaceWith(...c.childNodes);
      else {
        const t = getSelection().toString();
        ex('insertHTML', `<code>${esc(t || 'kod')}</code>&#8203;`);
      }
      break;
    }
    case 'color':
      showMenu(btn, [{ header: 'Yazı rengi' }, { swatches: [{ color: '', title: 'Varsayılan renk', action: () => { ex('removeFormat'); markDirty(); } }, ...TEXT_COLORS.map(c => ({ color: c, title: c, action: () => { ex('foreColor', c); markDirty(); } }))] }]);
      return;
    case 'highlight':
      showMenu(btn, [{ header: 'Vurgu rengi' }, { swatches: [{ color: '', title: 'Vurguyu kaldır', action: () => { ex('hiliteColor', 'transparent'); markDirty(); } }, ...HL_COLORS.map(c => ({ color: c, title: c, action: () => { ex('hiliteColor', c); markDirty(); } }))] }]);
      return;
    case 'ul': {
      const ul = closestInEditor('ul');
      if (ul && ul.classList.contains('checklist')) ul.classList.remove('checklist');
      else ex('insertUnorderedList');
      break;
    }
    case 'ol': ex('insertOrderedList'); break;
    case 'check': toggleChecklist(); break;
    case 'quote': ex('formatBlock', closestInEditor('blockquote') ? '<p>' : '<blockquote>'); break;
    case 'code': ex('formatBlock', closestInEditor('pre') ? '<p>' : '<pre>'); break;
    case 'link': insertLink(); return;
    case 'image': $('#fileInput').click(); return;
    case 'attach': $('#attachInput').click(); return;
    case 'table': ex('insertHTML', tableHtml(3, 3)); break;
    case 'hr': ex('insertHorizontalRule'); break;
    case 'date': ex('insertText', new Date().toLocaleString('tr-TR', { dateStyle: 'long', timeStyle: 'short' })); break;
    case 'clear': ex('removeFormat'); ex('formatBlock', '<p>'); break;
    case 'row+': case 'col+': case 'row-': case 'col-': case 'tdel': tableOp(cmd); return;
  }
  markDirty();
  updateToolbarState();
}

function updateToolbarState() {
  const tb = $('#toolbar');
  if (!tb.firstChild) return;
  const s = getSelection();
  const inside = s.rangeCount && inEditor(s.anchorNode);
  const st = c => { try { return document.queryCommandState(c); } catch { return false; } };
  const set = (cmd, on) => { const b = tb.querySelector(`[data-cmd="${cmd}"]`); if (b) b.classList.toggle('on', !!(inside && on)); };
  set('bold', st('bold')); set('italic', st('italic')); set('underline', st('underline')); set('strike', st('strikeThrough'));
  ['h1', 'h2', 'h3'].forEach(h => set(h, closestInEditor(h)));
  const ul = closestInEditor('ul');
  set('ul', ul && !ul.classList.contains('checklist'));
  set('check', ul && ul.classList.contains('checklist'));
  set('ol', closestInEditor('ol'));
  set('quote', closestInEditor('blockquote'));
  set('code', closestInEditor('pre'));
  set('inlinecode', closestInEditor('code'));
  $('#tableTools').hidden = !(inside && closestInEditor('td,th'));
}

async function insertLink() {
  const s = getSelection();
  const range = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
  const a = closestInEditor('a');
  const url = await ask('🔗 Bağlantı', 'Adres (boş bırakırsanız bağlantı kaldırılır)', a ? a.getAttribute('href') : 'https://');
  if (url === null) return;
  $('#editor').focus();
  if (range) { s.removeAllRanges(); s.addRange(range); }
  let u = url.trim();
  if (!u || u === 'https://') {
    if (a) { s.selectAllChildren(a); ex('unlink'); }
  } else {
    if (!/^(https?:|mailto:|file:|tel:)/i.test(u)) u = (/^[a-z]:\\/i.test(u) || u.startsWith('\\\\')) ? 'file:///' + u.replace(/\\/g, '/') : 'https://' + u;
    if (a) a.setAttribute('href', u);
    else if (s.isCollapsed) ex('insertHTML', `<a href="${esc(u)}">${esc(url.trim())}</a>&nbsp;`);
    else ex('createLink', u);
  }
  markDirty();
}

async function uploadImage(file) {
  const r = await api('POST', '/api/upload', file, file.type || 'image/png');
  return r.url;
}
/* Resim olmayan dosyaları nota ek olarak koyar; resimler her zamanki gibi eklenir. */
async function insertFiles(files, asAttachment = false) {
  files = [...files];
  const others = asAttachment ? files : files.filter(f => !f.type.startsWith('image/'));
  if (!asAttachment) await insertImages(files);
  if (!others.length) return;
  setStatus('Dosya ekleniyor…');
  for (const f of others) {
    if (f.size > 25 * 1024 * 1024) { toast(`${f.name}: 25 MB'tan büyük dosyalar eklenemez`, 'error'); continue; }
    try {
      const r = await api('POST', '/api/attach?name=' + encodeURIComponent(f.name), f, 'application/octet-stream');
      ex('insertHTML', `<a class="ek" href="${r.url}" title="Açmak için tıklayın">📎 ${esc(r.name)} (${fmtSize(r.size)})</a>&nbsp;`);
    } catch (e) { toast(e.message, 'error'); }
  }
  markDirty();
}
function openAttachment(a, folder = false) {
  api('POST', '/api/open-file', { url: a.getAttribute('href'), folder }).catch(e => toast(e.message, 'error'));
}

/* ---- İçe aktarma: .txt / .md / .html dosyalarından not oluşturur */
function mdInline(t) {
  return esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => `<b>${a || b}</b>`)
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/!\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
}
function mdToHtml(md) {
  const out = [], lines = md.replace(/\r/g, '').split('\n');
  let list = null, para = [], code = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(mdInline).join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`</${list.split(' ')[0]}>`); list = null; } };
  const openList = (tag) => { if (list !== tag) { flushList(); out.push(tag === 'ul class="checklist"' ? '<ul class="checklist">' : `<${tag}>`); list = tag; } };
  for (const ln of lines) {
    if (code !== null) {
      if (/^```/.test(ln)) { out.push(`<pre>${esc(code.join('\n'))}</pre>`); code = null; } else code.push(ln);
      continue;
    }
    let m;
    if (/^```/.test(ln)) { flushPara(); flushList(); code = []; }
    else if (!ln.trim()) { flushPara(); flushList(); }
    else if ((m = ln.match(/^(#{1,6})\s+(.*)/))) { flushPara(); flushList(); const l = Math.min(m[1].length, 3); out.push(`<h${l}>${mdInline(m[2])}</h${l}>`); }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(ln)) { flushPara(); flushList(); out.push('<hr>'); }
    else if ((m = ln.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)/))) { flushPara(); openList('ul class="checklist"'); out.push(`<li${m[1] === ' ' ? '' : ' class="done"'}>${mdInline(m[2])}</li>`); }
    else if ((m = ln.match(/^\s*[-*+]\s+(.*)/))) { flushPara(); openList('ul'); out.push(`<li>${mdInline(m[1])}</li>`); }
    else if ((m = ln.match(/^\s*\d+[.)]\s+(.*)/))) { flushPara(); openList('ol'); out.push(`<li>${mdInline(m[1])}</li>`); }
    else if ((m = ln.match(/^>\s?(.*)/))) { flushPara(); flushList(); out.push(`<blockquote>${mdInline(m[1])}</blockquote>`); }
    else { flushList(); para.push(ln); }
  }
  if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
  flushPara(); flushList();
  return out.join('');
}
function txtToHtml(t) {
  return t.replace(/\r/g, '').split(/\n{2,}/).filter(p => p.trim()).map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}
async function importNotes(files) {
  let ok = 0;
  for (const f of files) {
    try {
      const raw = await f.text(), ext = (f.name.split('.').pop() || '').toLowerCase();
      let title = f.name.replace(/\.[^.]+$/, ''), html;
      if (ext === 'html' || ext === 'htm') {
        const d = new DOMParser().parseFromString(raw, 'text/html');
        if (d.title) title = d.title;
        html = cleanPasted(d.body ? d.body.innerHTML : raw);
      } else if (ext === 'md' || ext === 'markdown') {
        const m = raw.match(/^\s*#\s+(.+)\n/);
        if (m) title = m[1].trim();
        html = mdToHtml(m ? raw.slice(m[0].length) : raw);
      } else html = txtToHtml(raw);
      await api('POST', '/api/notes', { title, html, folder_id: S.folder > 0 ? S.folder : null, tags: S.tag ? [S.tag] : [] });
      ok++;
    } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
  }
  if (ok) {
    await Promise.all([loadState(), loadList()]);
    toast(`${ok} not içe aktarıldı`);
  }
}

async function insertImages(files) {
  const imgs = [...files].filter(f => f.type.startsWith('image/'));
  if (!imgs.length) return;
  setStatus('Resim yükleniyor…');
  for (const f of imgs) {
    try { ex('insertHTML', `<img src="${await uploadImage(f)}" alt="">`); }
    catch (e) { toast(e.message, 'error'); }
  }
  markDirty();
}

/* Satır başında "- ", "1. ", "[] ", "# " vb. yazınca biçime çevirir. */
const MD_TRIGGERS = { '-': 'ul', '*': 'ul', '1.': 'ol', '[]': 'check', '[ ]': 'check', '#': 'h1', '##': 'h2', '###': 'h3', '>': 'quote', '```': 'code' };
function markdownShortcut() {
  const s = getSelection();
  if (!s.isCollapsed || !s.rangeCount) return false;
  const node = s.anchorNode;
  if (!node || node.nodeType !== 3 || !inEditor(node)) return false;
  const before = node.textContent.slice(0, s.anchorOffset);
  const m = before.match(/^(.+)[  ]$/);
  const cmd = m && MD_TRIGGERS[m[1]];
  if (!cmd) return false;
  const block = node.parentElement.closest('p,div,li,h1,h2,h3,blockquote,pre,td,th') || $('#editor');
  if (/^(TD|TH|PRE)$/.test(block.tagName)) return false;
  if (block.tagName === 'LI' && cmd !== 'check') return false;
  const pre = document.createRange();
  pre.selectNodeContents(block);
  pre.setEnd(node, s.anchorOffset);
  if (pre.toString() !== before) return false;
  node.deleteData(0, s.anchorOffset);
  if (block.tagName === 'LI') { block.parentElement.classList.add('checklist'); placeCaret(node, block); markDirty(); return true; }
  let target = block;
  if (block === $('#editor')) {           // satır bir blok içinde değilse önce paragrafa al
    target = document.createElement('p');
    node.before(target);
    target.append(node);
  }
  const blockTag = { h1: 'H1', h2: 'H2', h3: 'H3', quote: 'BLOCKQUOTE', code: 'PRE' }[cmd];
  let newEl, holder;
  if (blockTag) newEl = holder = document.createElement(blockTag);
  else {
    newEl = document.createElement(cmd === 'ol' ? 'ol' : 'ul');
    if (cmd === 'check') newEl.className = 'checklist';
    holder = document.createElement('li');
    newEl.append(holder);
  }
  while (target.firstChild) holder.append(target.firstChild);
  target.replaceWith(newEl);
  placeCaret(node, holder);
  markDirty();
  updateToolbarState();
  return true;
}
function placeCaret(node, holder) {
  if (!holder.textContent) holder.innerHTML = '<br>';
  const r = document.createRange();
  if (node.isConnected && holder.contains(node)) r.setStart(node, 0); else r.setStart(holder, 0);
  r.collapse(true);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}

function bindEditor() {
  const ed = $('#editor');
  ex('defaultParagraphSeparator', 'p');

  ed.addEventListener('input', e => {
    if (e.inputType === 'insertText' && e.data === ' ') markdownShortcut();
    markDirty();
  });
  $('#title').addEventListener('input', markDirty);
  $('#title').addEventListener('keydown', e => {
    if (e.key === 'Enter' || (e.key === 'ArrowDown')) { e.preventDefault(); ed.focus(); const s = getSelection(); s.selectAllChildren(ed); s.collapseToStart(); }
  });

  ed.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      const li = closestInEditor('ul.checklist > li');
      if (li) { e.preventDefault(); li.classList.toggle('done'); markDirty(); }
      return;
    }
    if (e.key === 'Tab') {
      const cell = closestInEditor('td,th');
      if (cell) {
        e.preventDefault();
        const cells = $$('td,th', cell.closest('table'));
        let i = cells.indexOf(cell) + (e.shiftKey ? -1 : 1);
        if (i >= cells.length) { tableOp('row+'); i = cells.length; }
        const next = $$('td,th', cell.closest('table'))[Math.max(0, i)];
        if (next) { const s = getSelection(); s.selectAllChildren(next); s.collapseToEnd(); }
        return;
      }
      e.preventDefault();
      if (closestInEditor('li')) ex(e.shiftKey ? 'outdent' : 'indent');
      else if (!e.shiftKey) ex('insertText', '    ');
      markDirty();
    }
  });
  ed.addEventListener('keyup', e => {
    if (e.key === 'Enter') {
      const li = closestInEditor('li');
      if (li && li.classList.contains('done') && !li.textContent.trim()) li.classList.remove('done');
    }
  });

  ed.addEventListener('click', e => {
    if (ed.contentEditable !== 'true') return;
    const t = e.target;
    if (t.tagName === 'IMG') {
      const sizes = [['Küçük (%25)', '25%'], ['Orta (%50)', '50%'], ['Büyük (%75)', '75%'], ['Tam genişlik', '100%'], ['Orijinal boyut', '']];
      showMenu({ x: e.clientX, y: e.clientY }, [{ header: 'Resim boyutu' },
        ...sizes.map(([l, w]) => ({ label: l, checked: (t.style.width || '') === w, action: () => { t.style.width = w; markDirty(); } })),
        { sep: true },
        { icon: '↗', label: 'Resmi yeni pencerede aç', action: () => window.open(t.src, '_blank') },
        { icon: '🗑', label: 'Resmi sil', danger: true, action: () => { t.remove(); markDirty(); } }]);
      return;
    }
    const a = t.closest('a');
    if (a && a.classList.contains('ek')) {
      e.preventDefault();
      showMenu({ x: e.clientX, y: e.clientY }, [{ header: a.textContent.replace(/^📎\s*/, '') },
        { icon: '📂', label: 'Dosyayı aç', action: () => openAttachment(a) },
        { icon: '🗂', label: 'Klasöründe göster', action: () => openAttachment(a, true) },
        { sep: true },
        { icon: '🗑', label: 'Eki nottan kaldır', danger: true, action: () => { a.remove(); markDirty(); } }]);
      return;
    }
    if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); window.open(a.href, '_blank'); return; }
    const li = t.closest('ul.checklist > li');
    if (li && t === li) {
      const r = li.getBoundingClientRect();
      const fs = parseFloat(getComputedStyle(li).fontSize);
      if (e.clientX - r.left < fs * 1.6) { li.classList.toggle('done'); markDirty(); }
    }
  });

  ed.addEventListener('paste', async e => {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...cd.items].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); await insertFiles(files); return; }
    const html = cd.getData('text/html');
    if (html) { e.preventDefault(); ex('insertHTML', cleanPasted(html)); }
  });

  ed.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
  ed.addEventListener('drop', async e => {
    if (e.dataTransfer.types.includes('text/note-id')) { e.preventDefault(); return; }
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    const r = document.caretRangeFromPoint && document.caretRangeFromPoint(e.clientX, e.clientY);
    if (r) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    await insertFiles(e.dataTransfer.files);
  });

  document.addEventListener('selectionchange', () => {
    const s = getSelection();
    if (s.rangeCount && inEditor(s.anchorNode)) S.lastRange = s.getRangeAt(0).cloneRange();
    updateToolbarState();
  });

  $('#fileInput').addEventListener('change', async e => {
    ensureEditorSelection();
    await insertImages(e.target.files);
    e.target.value = '';
  });
  $('#attachInput').addEventListener('change', async e => {
    ensureEditorSelection();
    await insertFiles(e.target.files, true);
    e.target.value = '';
  });
  $('#importInput').addEventListener('change', async e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) { await flushSave(); await importNotes(files); }
  });
}

/* ------------------------------------------------------------ olay bağlama */
function bindUI() {
  $('#btnNew').onclick = () => newNote();
  $('#btnEmptyNew').onclick = () => newNote();
  $('#btnNewMenu').onclick = e => showMenu(e.currentTarget, [
    { icon: '📝', label: 'Boş not', action: () => newNote() },
    { sep: true }, { header: 'Şablondan' },
    ...S.state.templates.map(t => ({ icon: '🧩', label: t.name, action: () => newNote(t.id) })),
    { sep: true }, { icon: '⚙️', label: 'Şablonları yönet…', action: templatesModal },
  ]);

  $('#views').addEventListener('click', e => {
    const it = e.target.closest('[data-view]');
    if (it) setScope(it.dataset.view);
  });

  $('#folders').addEventListener('click', async e => {
    const it = e.target.closest('[data-folder]');
    if (!it) return;
    const id = +it.dataset.folder;
    const act = e.target.closest('[data-act]');
    if (act) {
      e.stopPropagation();
      const f = S.state.folders.find(x => x.id === id);
      if (act.dataset.act === 'rename') {
        const name = await ask('Klasörü yeniden adlandır', 'Klasör adı', f.name);
        if (name && name.trim()) { await api('PUT', '/api/folders/' + id, { name: name.trim() }); await loadState(); renderList(); }
      } else if (await confirmBox('Klasörü sil', `“${f.name}” klasörü silinsin mi? İçindeki ${f.count} not silinmez, “Klasörsüz”e taşınır.`, 'Klasörü sil')) {
        await api('DELETE', '/api/folders/' + id);
        if (S.folder === id) S.folder = null;
        if (S.current && S.current.folder_id === id) S.current.folder_id = null;
        await loadState(); await loadList();
      }
      return;
    }
    setScope('all', id);
  });
  // Notu sürükleyip klasöre bırakma
  $('#folders').addEventListener('dragover', e => {
    const it = e.target.closest('[data-folder]');
    if (it && e.dataTransfer.types.includes('text/note-id')) { e.preventDefault(); $$('.nav-item.drop').forEach(x => x.classList.remove('drop')); it.classList.add('drop'); }
  });
  $('#folders').addEventListener('dragleave', e => { const it = e.target.closest('[data-folder]'); if (it) it.classList.remove('drop'); });
  $('#folders').addEventListener('drop', async e => {
    const it = e.target.closest('[data-folder]');
    $$('.nav-item.drop').forEach(x => x.classList.remove('drop'));
    if (!it) return;
    e.preventDefault();
    const nid = +e.dataTransfer.getData('text/note-id');
    const fid = +it.dataset.folder || null;
    await api('PUT', '/api/notes/' + nid, { folder_id: fid });
    if (S.current && S.current.id === nid) { S.current.folder_id = fid; renderMeta(); }
    refreshSoon(0);
    toast('Not taşındı: ' + (fid ? S.state.folders.find(f => f.id === fid).name : 'Klasörsüz'));
  });

  $('#tags').addEventListener('click', async e => {
    const it = e.target.closest('[data-tag]');
    if (!it) return;
    const tag = it.dataset.tag;
    const act = e.target.closest('[data-act]');
    if (act) {
      e.stopPropagation();
      if (act.dataset.act === 'rename') {
        const nn = await ask('Etiketi yeniden adlandır', 'Yeni ad (tüm notlarda değişir)', tag);
        if (!nn || !nn.trim() || nn.trim() === tag) return;
        await api('POST', '/api/tags/rename', { old: tag, new: nn.trim() });
        if (S.tag === tag) S.tag = nn.trim().replace(/^#+/, '');
      } else {
        if (!await confirmBox('Etiketi kaldır', `#${tag} etiketi tüm notlardan kaldırılsın mı? Notlar silinmez.`, 'Kaldır')) return;
        await api('POST', '/api/tags/rename', { old: tag, new: '' });
        if (S.tag === tag) S.tag = null;
      }
      if (S.current) { const n = await api('GET', '/api/notes/' + S.current.id); S.current.tags = n.tags; renderMeta(); }
      await loadState(); await loadList();
      return;
    }
    setScope('all', null, S.tag === tag ? null : tag);
  });

  $('#btnAddFolder').onclick = async () => {
    const name = await ask('Yeni klasör', 'Klasör adı');
    if (!name || !name.trim()) return;
    const f = await api('POST', '/api/folders', { name: name.trim() });
    await loadState();
    setScope('all', f.id);
  };

  // Liste
  $('#noteList').addEventListener('click', async e => {
    if (e.target.id === 'btnEmptyTrash') {
      if (await confirmBox('Çöp kutusunu boşalt', `Çöp kutusundaki ${S.notes.length} not kalıcı olarak silinecek. Bu işlem geri alınamaz.`, 'Boşalt')) {
        await api('POST', '/api/trash/empty');
        if (S.current && S.current.deleted_at) closeEditor();
        refreshSoon(0);
      }
      return;
    }
    const it = e.target.closest('.note-item');
    if (it) openNote(+it.dataset.id);
  });
  $('#noteList').addEventListener('contextmenu', async e => {
    const it = e.target.closest('.note-item');
    if (!it) return;
    e.preventDefault();
    await openNote(+it.dataset.id);
    const n = S.current;
    if (!n) return;
    if (n.deleted_at) {
      showMenu({ x: e.clientX, y: e.clientY }, [{ icon: '↩', label: 'Geri yükle', action: restoreNote }, { icon: '🗑', label: 'Kalıcı olarak sil', danger: true, action: deleteForever }]);
      return;
    }
    showMenu({ x: e.clientX, y: e.clientY }, [
      { icon: '📌', label: n.pinned ? 'Sabitlemeyi kaldır' : 'Başa sabitle', action: () => setMeta({ pinned: !n.pinned }) },
      { icon: n.favorite ? '★' : '☆', label: n.favorite ? 'Favorilerden çıkar' : 'Favorilere ekle', action: () => setMeta({ favorite: !n.favorite }) },
      { icon: '📄', label: 'Kopyasını oluştur', action: duplicateNote },
      { sep: true },
      { icon: '🗑️', label: 'Çöp kutusuna taşı', danger: true, action: trashNote },
    ]);
  });
  $('#noteList').addEventListener('dragstart', e => {
    const it = e.target.closest('.note-item');
    if (!it) return;
    e.dataTransfer.setData('text/note-id', it.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
  });

  // Arama
  let searchTimer;
  $('#search').addEventListener('input', e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { S.q = e.target.value.trim(); loadList().catch(err => toast(err.message, 'error')); }, 180);
  });
  $('#search').addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.target.value = ''; S.q = ''; loadList(); }
    if (e.key === 'Enter' && S.notes[0]) openNote(S.notes[0].id);
  });
  $('#sort').value = S.sort;
  $('#sort').onchange = e => { S.sort = e.target.value; localStorage.setItem('sort', S.sort); loadList(); };

  // Notun içinde ara
  $('#find').addEventListener('input', () => runFind(true));
  $('#find').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); clearFind(); $('#editor').focus({ preventScroll: true }); }
  });
  $('#findNext').onclick = () => stepFind(1);
  $('#findPrev').onclick = () => stepFind(-1);
  $('#replToggle').onclick = () => toggleReplace($('#replBar').hidden);
  $('#replOne').onclick = replaceOne;
  $('#replAll').onclick = replaceAll;
  $('#repl').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); replaceOne(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggleReplace(false); $('#find').focus(); }
  });
  $('#findClear').onclick = () => { clearFind(); $('#find').focus(); };

  // Meta çubuğu
  $('#folderSel').onchange = e => setMeta({ folder_id: e.target.value ? +e.target.value : null });
  $('#btnPin').onclick = () => setMeta({ pinned: !S.current.pinned });
  $('#btnFav').onclick = () => setMeta({ favorite: !S.current.favorite });
  $('#btnRemind').onclick = reminderModal;
  $('#btnColor').onclick = e => showMenu(e.currentTarget, [{ header: 'Not rengi' },
    { swatches: NOTE_COLORS.map(([c, t]) => ({ color: c, title: t, action: () => setMeta({ color: c }) })) }]);
  $('#btnMore').onclick = e => showMenu(e.currentTarget, [
    { icon: '📄', label: 'Kopyasını oluştur', action: duplicateNote },
    { icon: '🧩', label: 'Şablon olarak kaydet', action: saveAsTemplate },
    { icon: '🕘', label: 'Sürüm geçmişi', action: showVersions },
    { sep: true }, { header: 'İşlerim\'e gönder' },
    { icon: '☑️', label: 'Açık yapılacakları iş olarak ekle', action: () => sendToIslerim('todo') },
    { icon: '📋', label: 'Notu tek iş olarak ekle', action: () => sendToIslerim('is') },
    { icon: '📚', label: 'Bilgi bankasına ekle', action: () => sendToIslerim('bilgi') },
    { sep: true }, { header: 'Dışa aktar' },
    { icon: '🖨️', label: 'PDF olarak kaydet / Yazdır', action: () => exportNote('print') },
    { icon: '📝', label: 'Word belgesi (.doc)', action: () => exportNote('doc') },
    { icon: 'Ⓜ', label: 'Markdown (.md)', action: () => exportNote('md') },
    { icon: '🌐', label: 'Web sayfası (.html)', action: () => exportNote('html') },
    { sep: true },
    { icon: '🗑️', label: 'Çöp kutusuna taşı', danger: true, action: trashNote },
  ]);
  $('#tagInput').addEventListener('keydown', e => {
    const inp = e.target;
    if ((e.key === 'Enter' || e.key === ',') && inp.value.trim()) { e.preventDefault(); addTag(inp.value); inp.value = ''; }
    else if (e.key === 'Backspace' && !inp.value && S.current.tags.length) removeTag(S.current.tags.length - 1);
  });
  $('#tagInput').addEventListener('change', e => {
    // Öneri listesinden seçim
    if (S.state.tags.some(t => t.tag === e.target.value)) { addTag(e.target.value); e.target.value = ''; }
  });
  $('#tagInput').addEventListener('blur', e => { if (e.target.value.trim()) { addTag(e.target.value); e.target.value = ''; } });
  $('#tagChips').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) removeTag(+b.dataset.i); });
  $('#btnRestore').onclick = restoreNote;
  $('#btnDeleteForever').onclick = deleteForever;

  // Alt düğmeler
  $('#btnTemplates').onclick = templatesModal;
  $('#btnBackups').onclick = () => backupsModal().catch(e => toast(e.message, 'error'));
  $('#btnSettings').onclick = async e => {
    const btn = e.currentTarget;
    const st = S.state.exe ? await api('GET', '/api/startup').catch(() => null) : null;
    const dark = document.documentElement.dataset.theme === 'dark';
    showMenu(btn, [
      { icon: dark ? '☀️' : '🌙', label: dark ? 'Açık tema' : 'Koyu tema', action: toggleTheme },
      { icon: '⌨️', label: 'Klavye kısayolları', action: shortcutsModal },
      { icon: '🧹', label: 'Boş notları temizle', action: cleanBlanks },
      { icon: '📥', label: 'Notları içe aktar (.txt, .md, .html)', action: () => $('#importInput').click() },
      { icon: '📦', label: 'Tüm notları dışa aktar (.zip)', action: () => { location.href = '/api/export-all'; } },
      { icon: '📂', label: 'Veri klasörünü aç', action: () => api('POST', '/api/open-folder?which=veri') },
      ...(st ? [{ icon: st.on ? '✅' : '🚀', label: st.on ? 'Windows açılınca başlıyor (kapat)' : 'Windows açılınca başlat', action: async () => {
        const r = await api('POST', '/api/startup', { on: !st.on });
        toast(r.on ? 'Windows açılınca arka planda başlayacak' : 'Windows açılınca başlamayacak');
      } }] : []),
      { sep: true },
      { icon: '⏻', label: 'Notlarım\'ı tamamen kapat', danger: true, action: shutdown },
    ]);
  };

  // Menü ve pencere
  const menu = $('#menu');
  menu.addEventListener('mousedown', e => e.preventDefault());
  menu.addEventListener('click', e => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const it = menu._items[+b.dataset.i];
    hideMenu();
    const fn = b.dataset.j !== undefined ? it.swatches[+b.dataset.j].action : it.action;
    if (fn) Promise.resolve(fn()).catch(err => toast(err.message, 'error'));
  });
  document.addEventListener('mousedown', e => { if (!menu.hidden && !menu.contains(e.target)) hideMenu(); });
  window.addEventListener('resize', hideMenu);
  $('#noteList').addEventListener('scroll', hideMenu);
  $('#scroller').addEventListener('scroll', hideMenu);
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('mousedown', e => { if (e.target.id === 'modal') closeModal(); });

  // Genel kısayollar
  document.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if (!menu.hidden) { hideMenu(); return; }
      if (!$('#modal').hidden) { closeModal(); return; }
    }
    if (e.altKey && k === 'n') { e.preventDefault(); newNote(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'k') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === 'f') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'h' && S.current && $('#modal').hidden) { e.preventDefault(); focusFind(); toggleReplace(true); }
    else if ((e.ctrlKey || e.metaKey) && k === 'f' && S.current && $('#modal').hidden) { e.preventDefault(); focusFind(); }
    else if ((e.ctrlKey || e.metaKey) && k === 's') { e.preventDefault(); S.dirty = S.dirty || !!S.current; saveNow(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'p' && S.current) { e.preventDefault(); exportNote('print'); }
  });

  // Pencere kapanırken kaydedilmemiş değişiklikleri gönder
  const flushOnLeave = () => {
    if (!S.dirty || !S.current) return;
    S.dirty = false;
    fetch('/api/notes/' + S.current.id, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collect()) });
  };
  window.addEventListener('beforeunload', flushOnLeave);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushOnLeave(); else refreshSoon(0); });
}

function toggleTheme() {
  const dark = document.documentElement.dataset.theme !== 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : '';
  localStorage.setItem('theme', dark ? 'dark' : 'light');
}

async function shutdown() {
  if (!await confirmBox('Notlarım\'ı kapat', 'Uygulama tamamen kapatılacak. Kapalıyken hatırlatıcı bildirimleri gösterilmez. Tekrar açmak için masaüstündeki Notlarım kısayolunu kullanın.', 'Kapat', false)) return;
  await flushSave();
  await api('POST', '/api/shutdown');
  document.body.innerHTML = '<div style="height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;font-family:Segoe UI;color:#6b7280"><div style="font-size:40px">👋</div><div>Notlarım kapatıldı. Bu pencereyi kapatabilirsiniz.</div></div>';
}

async function pollEvents() {
  try {
    const r = await api('GET', '/api/events?since=' + S.lastEvent);
    for (const ev of r.events) {
      S.lastEvent = Math.max(S.lastEvent, ev.ts);
      toast('⏰ Hatırlatma: ' + ev.title, 'remind', { ms: 15000, onClick: () => openNote(ev.note_id) });
      if (S.current && S.current.id === ev.note_id) { S.current.reminded = 1; renderMeta(); }
    }
    if (r.events.length) refreshSoon(0);
  } catch { /* sunucu kapalı olabilir */ }
}

/* ------------------------------------------------------------ başlangıç */
async function init() {
  const theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
  buildToolbar();
  bindEditor();
  bindUI();
  try {
    await loadState();
    await loadList();
  } catch (e) { toast(e.message, 'error', { ms: 10000 }); return; }
  const last = +localStorage.getItem('lastNote');
  if (last && S.notes.some(n => n.id === last)) openNote(last);
  else if (S.notes[0]) openNote(S.notes[0].id);
  else renderEditor();
  setInterval(pollEvents, 15000);
  setInterval(() => { if (S.current && !S.dirty) renderMeta(); }, 60000);
}

init();
