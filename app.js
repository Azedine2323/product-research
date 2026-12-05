'use strict';

/* ---------- constants ---------- */
const STAGES = [
  { key: 'research', name: 'البحث',      icon: '🔎', color: '#7048e8', desc: 'منتجات مقترحة — كل واحد في قسمه' },
  { key: 'study',    name: 'الدراسة',    icon: '📊', color: '#1c7ed6', desc: 'بعد التفاهم: السوق، المنافسون، الهامش' },
  { key: 'approval', name: 'الموافقة',   icon: '✅', color: '#0ca678', desc: 'وافق عليه الطرفان' },
  { key: 'test',     name: 'التجريب',    icon: '🧪', color: '#f59f00', desc: 'عينة أو إعلان تجريبي' },
  { key: 'import',   name: 'الاستيراد',  icon: '🚢', color: '#e8590c', desc: 'طلب الكمية والشحن' },
  { key: 'selling',  name: 'جاهز للبيع', icon: '🚀', color: '#2f9e44', desc: 'تم القبول — بدء البيع' },
];
const REJECTED = 'rejected';
const MEMBER_COLORS = { a: '#3b5bfd', b: '#e8590c' };
const LS_DATA = 'pr-data';
const LS_CFG = 'pr-config';

/* ---------- state ---------- */
let data = emptyData();
let sha = null;
let cfg = Object.assign(
  { me: '', owner: '', repo: '', token: '', branch: 'main', path: 'data.json' },
  safeJSON(localStorage.getItem(LS_CFG)) || {}
);
let filterOwner = 'all';
let query = '';
let pending = [];          // queued mutations not yet on GitHub
let flushing = false;
let editingId = null;
let pickedImage = null;    // dataURL chosen in the dialog
const imgCache = {};       // path -> dataURL (shows new uploads before GitHub serves them)

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
function emptyData() {
  return { version: 1, members: [{ id: 'a', name: 'الشريك 1' }, { id: 'b', name: 'الشريك 2' }], products: [] };
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function nowISO() { return new Date().toISOString(); }
function money(n) { return (n === '' || n == null || isNaN(n)) ? '' : Number(n).toLocaleString('en-US') + ' دج'; }
const dateFmt = new Intl.DateTimeFormat('ar-DZ', { dateStyle: 'medium', timeStyle: 'short' });
function fmtDate(iso) { try { return dateFmt.format(new Date(iso)); } catch { return ''; } }
function stageOf(key) { return STAGES.find(s => s.key === key) || { key: REJECTED, name: 'مرفوض', icon: '🗂️', color: '#868e96' }; }
function member(id) { return data.members.find(m => m.id === id) || { id, name: '؟' }; }
function memberColor(id) { return MEMBER_COLORS[id] || '#868e96'; }
function safeUrl(u) { return /^https?:\/\//i.test(u || '') ? u : ''; }
function synced() { return !!(cfg.owner && cfg.repo && cfg.token); }
function me() { return cfg.me || 'a'; }

// Images uploaded to the (private) data repo are read through the API with the token.
const imgLoading = new Set();
let renderSoon = 0;
function imgSrc(p) {
  if (!p) return '';
  if (imgCache[p]) return imgCache[p];
  if (/^(https?:|data:)/i.test(p)) return p;
  if (synced() && !imgLoading.has(p)) {
    imgLoading.add(p);
    api(`/contents/${p}?ref=${encodeURIComponent(cfg.branch)}`)
      .then(r => r.ok ? r.json() : null)
      .then(j => {
        if (!j || !j.content) return;
        imgCache[p] = 'data:image/jpeg;base64,' + j.content.replace(/\s/g, '');
        clearTimeout(renderSoon);
        renderSoon = setTimeout(render, 50);
      })
      .catch(() => {});
  }
  return '';
}

function normalize(d) {
  const out = emptyData();
  if (d && typeof d === 'object') {
    if (Array.isArray(d.members) && d.members.length >= 2) {
      out.members = [
        { id: 'a', name: String(d.members[0].name || 'الشريك 1') },
        { id: 'b', name: String(d.members[1].name || 'الشريك 2') },
      ];
    }
    if (Array.isArray(d.products)) out.products = d.products.filter(p => p && p.id);
  }
  out.products.forEach(p => { p.notes = p.notes || []; p.history = p.history || []; });
  return out;
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function setSync(kind, text) {
  const el = $('#syncState');
  el.className = 'sync ' + kind;
  el.textContent = text;
}
function persistLocal() { localStorage.setItem(LS_DATA, JSON.stringify(data)); }
function saveCfg() { localStorage.setItem(LS_CFG, JSON.stringify(cfg)); }

/* ---------- base64 (UTF-8 safe) ---------- */
function b64enc(str) {
  const bytes = new TextEncoder().encode(str);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64dec(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

/* ---------- GitHub API ---------- */
function api(path, opt = {}) {
  return fetch(`https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}${path}`, {
    ...opt,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + cfg.token,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opt.headers || {}),
    },
  });
}
async function apiError(r) {
  let m = '';
  try { m = (await r.json()).message || ''; } catch {}
  const e = new Error(
    r.status === 401 ? 'الـ Token غير صحيح أو منتهي' :
    r.status === 403 ? 'الـ Token لا يملك صلاحية الكتابة على المستودع' :
    r.status === 404 ? 'المستودع غير موجود أو الـ Token لا يصل إليه' :
    `خطأ GitHub ${r.status} ${m}`
  );
  e.status = r.status; e.raw = m;
  return e;
}
async function ghGet() {
  const r = await api(`/contents/${cfg.path}?ref=${encodeURIComponent(cfg.branch)}`);
  if (r.status === 404) {
    // 404 can mean "file missing" or "repo missing": check the repo itself
    const rr = await api('');
    if (!rr.ok) throw await apiError(rr);
    return { data: null, sha: null };
  }
  if (!r.ok) throw await apiError(r);
  const j = await r.json();
  return { data: JSON.parse(b64dec(j.content)), sha: j.sha };
}
async function ghPut(path, b64, message, fileSha) {
  const body = { message, content: b64, branch: cfg.branch };
  if (fileSha) body.sha = fileSha;
  const r = await api(`/contents/${path}`, { method: 'PUT', body: JSON.stringify(body) });
  if (!r.ok) throw await apiError(r);
  return r.json();
}

/* ---------- saving: apply locally now, push to GitHub in order ---------- */
function commit(mutate, message) {
  mutate(data);
  persistLocal();
  render();
  if (!synced()) { setSync('local', 'محفوظ في هذا المتصفح فقط'); return; }
  pending.push({ mutate, message });
  flush();
}
async function flush() {
  if (flushing || !pending.length) return;
  flushing = true;
  setSync('busy', 'جارٍ الحفظ…');
  try {
    let conflicts = 0;
    while (pending.length) {
      const batch = pending.length;
      const msg = pending.slice(0, batch).map(p => p.message).join(' + ').slice(0, 200);
      try {
        const res = await ghPut(cfg.path, b64enc(JSON.stringify(data, null, 1)), msg, sha);
        sha = res.content.sha;
        pending.splice(0, batch);
        conflicts = 0;
      } catch (e) {
        // someone else saved first: take their version and replay our changes on top
        if ((e.status === 409 || e.status === 422) && conflicts < 4) {
          conflicts++;
          const fresh = await ghGet();
          sha = fresh.sha;
          data = normalize(fresh.data);
          pending.forEach(p => p.mutate(data));
          persistLocal();
          render();
          continue;
        }
        throw e;
      }
    }
    setSync('ok', 'تمت المزامنة ' + fmtDate(nowISO()));
  } catch (e) {
    console.error(e);
    setSync('err', 'لم يُحفظ على GitHub — ' + e.message);
    toast('⚠️ ' + e.message + ' (اضغط ⟳ لإعادة المحاولة)', 5000);
  } finally {
    flushing = false;
  }
}

async function refresh(manual = false) {
  if (!synced()) {
    setSync('local', 'محفوظ في هذا المتصفح فقط — اضبط GitHub في ⚙️');
    if (manual) toast('المزامنة غير مفعلة: املأ إعدادات GitHub');
    return;
  }
  if (pending.length) { if (manual) flush(); return; }
  if (flushing) return;
  setSync('busy', 'جارٍ التحديث…');
  try {
    const res = await ghGet();
    if (pending.length || flushing) return;        // a local edit started meanwhile
    if (!res.data) {
      // first run: create data.json from what we have locally
      sha = null;
      pending.push({ mutate: () => {}, message: 'إنشاء data.json' });
      await flush();
      return;
    }
    sha = res.sha;
    data = normalize(res.data);
    persistLocal();
    render();
    setSync('ok', 'تمت المزامنة ' + fmtDate(nowISO()));
    if (manual) toast('تم التحديث');
  } catch (e) {
    console.error(e);
    setSync('err', e.message);
    if (manual) toast('⚠️ ' + e.message, 5000);
  }
}

/* ---------- mutations (safe to replay on fresher data) ---------- */
const M = {
  upsert: prod => d => {
    const i = d.products.findIndex(p => p.id === prod.id);
    if (i === -1) { d.products.push(structuredClone(prod)); return; }
    const cur = d.products[i];
    const { notes, history, ...fields } = prod;
    Object.assign(cur, fields);
    // keep notes/history from both sides
    for (const h of history || []) if (!cur.history.some(x => x.id === h.id)) cur.history.push(h);
  },
  move: (id, stage, by) => d => {
    const p = d.products.find(x => x.id === id);
    if (!p || p.stage === stage) return;
    p.stage = stage; p.updatedAt = nowISO();
    p.history.push({ id: uid(), stage, by, at: nowISO() });
  },
  note: (id, note) => d => {
    const p = d.products.find(x => x.id === id);
    if (p && !p.notes.some(n => n.id === note.id)) { p.notes.push(note); p.updatedAt = nowISO(); }
  },
  remove: id => d => { d.products = d.products.filter(p => p.id !== id); },
  members: (n1, n2) => d => { d.members[0].name = n1; d.members[1].name = n2; },
};

/* ---------- rendering ---------- */
function visible(p) {
  if (filterOwner !== 'all' && p.owner !== filterOwner) return false;
  if (query) {
    const q = query.toLowerCase();
    if (!(`${p.name} ${p.description || ''}`.toLowerCase().includes(q))) return false;
  }
  return true;
}
function byRecent(a, b) { return (b.updatedAt || '').localeCompare(a.updatedAt || ''); }

function cardHTML(p) {
  const idx = STAGES.findIndex(s => s.key === p.stage);
  const prev = STAGES[idx - 1], next = STAGES[idx + 1];
  const m = member(p.owner);
  const margin = (p.sellPrice && p.price) ? Number(p.sellPrice) - Number(p.price) : null;
  const img = imgSrc(p.image);
  let move = '';
  if (p.stage === REJECTED) {
    move = `<div class="move"><button data-act="restore" data-id="${p.id}">↩︎ إرجاع للبحث</button></div>`;
  } else if (prev || next) {
    move = `<div class="move">
      ${prev ? `<button data-act="prev" data-id="${p.id}" title="إرجاع">→ ${esc(prev.name)}</button>` : ''}
      ${next ? `<button class="next" data-act="next" data-id="${p.id}" title="نقل للمرحلة التالية">${esc(next.name)} ←</button>` : ''}
    </div>`;
  }
  return `<article class="card" style="--mc:${memberColor(p.owner)}">
    ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" data-act="open" data-id="${p.id}">` : ''}
    <div class="body" data-act="open" data-id="${p.id}">
      <h3>${esc(p.name)}</h3>
      <span class="price">${esc(money(p.price))}</span>
      ${margin != null ? `<span class="margin ${margin < 0 ? 'neg' : ''}">ربح ${esc(money(margin))}</span>` : ''}
      ${p.description ? `<p>${esc(p.description)}</p>` : ''}
      <div class="meta">
        <span class="badge">${esc(m.name)}</span>
        ${p.notes.length ? `<span>💬 ${p.notes.length}</span>` : ''}
        ${safeUrl(p.link) ? `<span>🔗</span>` : ''}
      </div>
    </div>
    ${move}
  </article>`;
}

function render() {
  // owner filter chips
  const chips = [{ id: 'all', name: 'الكل' }, ...data.members];
  $('#ownerFilter').innerHTML = chips.map(c =>
    `<button class="chip ${filterOwner === c.id ? 'on' : ''}" data-owner="${c.id}">
      ${c.id !== 'all' ? `<span class="dot" style="background:${memberColor(c.id)}"></span>` : ''}${esc(c.name)}${c.id === me() ? ' (أنا)' : ''}
    </button>`).join('');

  const list = data.products.filter(visible);
  const active = list.filter(p => p.stage !== REJECTED);

  // pipeline
  $('#pipeline').innerHTML = STAGES.map((s, i) => {
    const n = active.filter(p => p.stage === s.key).length;
    return `<div class="step" style="--c:${s.color}" data-goto="${s.key}">
      <span class="ic">${s.icon}</span><b>${i + 1}. ${esc(s.name)}</b><span class="n">${n}</span></div>`;
  }).join('');

  // board
  $('#board').innerHTML = STAGES.map(s => {
    const items = active.filter(p => p.stage === s.key).sort(byRecent);
    let inner;
    if (s.key === 'research' && filterOwner === 'all') {
      inner = data.members.map(m => {
        const mine = items.filter(p => p.owner === m.id);
        return `<div class="sub" style="--mc:${memberColor(m.id)}">
          <div class="sub-title">بحث ${esc(m.name)} (${mine.length})</div>
          ${mine.length ? mine.map(cardHTML).join('') : `<div class="empty">لا توجد منتجات</div>`}
        </div>`;
      }).join('');
    } else {
      inner = items.length ? items.map(cardHTML).join('') : `<div class="empty">فارغ</div>`;
    }
    return `<section class="col" id="col-${s.key}" style="--c:${s.color}">
      <div class="col-head"><span>${s.icon}</span><h2>${esc(s.name)}</h2><span class="n">${items.length}</span></div>
      <div class="col-desc">${esc(s.desc)}</div>
      ${inner}
    </section>`;
  }).join('');

  // archive
  const rej = list.filter(p => p.stage === REJECTED).sort(byRecent);
  $('#archiveCount').textContent = rej.length;
  $('#archive').innerHTML = rej.length ? rej.map(cardHTML).join('') : `<div class="empty">لا يوجد</div>`;
}

/* ---------- product dialog ---------- */
const dlg = $('#productDlg');

function fillSelects() {
  $('#fOwner').innerHTML = data.members.map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  $('#fStage').innerHTML = STAGES.map(s => `<option value="${s.key}">${s.icon} ${esc(s.name)}</option>`).join('')
    + `<option value="${REJECTED}">🗂️ مرفوض</option>`;
}

function showImage(src) {
  const im = $('#imgPreview');
  if (src) { im.src = src; im.hidden = false; } else { im.removeAttribute('src'); im.hidden = true; }
}

function openProduct(id) {
  const p = id ? data.products.find(x => x.id === id) : null;
  editingId = p ? p.id : null;
  pickedImage = null;
  fillSelects();
  $('#productTitle').textContent = p ? 'تعديل المنتج' : 'منتج جديد';
  $('#fName').value = p?.name || '';
  $('#fPrice').value = p?.price ?? '';
  $('#fSell').value = p?.sellPrice ?? '';
  $('#fDesc').value = p?.description || '';
  $('#fLink').value = p?.link || '';
  $('#fOwner').value = p?.owner || me();
  $('#fStage').value = p?.stage || 'research';
  $('#fImage').value = p && p.image && /^https?:/i.test(p.image) && !p.image.includes('raw.githubusercontent') ? p.image : '';
  $('#imgFile').value = '';
  showImage(p ? imgSrc(p.image) : '');
  $('#btnDelete').hidden = !p;
  $('#btnReject').hidden = !p || p.stage === REJECTED;
  $('#extra').hidden = !p;
  if (p) renderExtra(p);
  dlg.showModal();
  if (!p) $('#fName').focus();
}

function renderExtra(p) {
  $('#notes').innerHTML = p.notes.length ? p.notes.map(n =>
    `<li style="--mc:${memberColor(n.by)}"><span class="who">${esc(member(n.by).name)}:</span> ${esc(n.text)}<small>${esc(fmtDate(n.at))}</small></li>`
  ).join('') : '<li class="hint">لا توجد ملاحظات بعد</li>';
  $('#history').innerHTML = [...p.history].reverse().map(h =>
    `<li>${stageOf(h.stage).icon} ${esc(stageOf(h.stage).name)} — ${esc(member(h.by).name)}<small>${esc(fmtDate(h.at))}</small></li>`
  ).join('');
}

function resizeImage(file, max = 640, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('تعذر قراءة الصورة')); };
    img.src = url;
  });
}

$('#imgFile').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  try { pickedImage = await resizeImage(f); showImage(pickedImage); $('#fImage').value = ''; }
  catch (err) { toast(err.message); }
});
$('#fImage').addEventListener('input', e => {
  const u = safeUrl(e.target.value.trim());
  if (u) { pickedImage = null; showImage(u); }
});

$('#productForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#fName').value.trim();
  const price = $('#fPrice').value;
  if (!name || price === '') { toast('الاسم والسعر مطلوبان'); return; }
  const old = editingId ? data.products.find(x => x.id === editingId) : null;
  const id = old ? old.id : uid();
  const stage = $('#fStage').value;
  const submitBtn = e.submitter || $('#productForm [type=submit]');
  submitBtn.disabled = true;

  try {
    let image = old ? old.image || '' : '';
    const urlField = safeUrl($('#fImage').value.trim());
    if (pickedImage) {
      if (synced()) {
        const path = `images/${id}-${Date.now().toString(36)}.jpg`;
        setSync('busy', 'جارٍ رفع الصورة…');
        await ghPut(path, pickedImage.split(',')[1], `صورة: ${name}`);
        imgCache[path] = pickedImage;
        image = path;
      } else {
        image = pickedImage;   // local mode: keep it inside the browser
      }
    } else if (urlField) {
      image = urlField;
    }

    const prod = {
      id, name, image,
      price: Number(price),
      sellPrice: $('#fSell').value === '' ? '' : Number($('#fSell').value),
      description: $('#fDesc').value.trim(),
      link: safeUrl($('#fLink').value.trim()),
      owner: $('#fOwner').value,
      stage: old ? old.stage : stage,
      createdAt: old ? old.createdAt : nowISO(),
      createdBy: old ? old.createdBy : me(),
      updatedAt: nowISO(),
      notes: [],
      history: old ? [] : [{ id: uid(), stage, by: me(), at: nowISO() }],
    };
    const mutations = [M.upsert(prod)];
    if (old && old.stage !== stage) mutations.push(M.move(id, stage, me()));
    commit(d => mutations.forEach(m => m(d)), old ? `تعديل: ${name}` : `إضافة: ${name}`);
    dlg.close();
    toast(old ? 'تم الحفظ' : 'تمت إضافة المنتج');
  } catch (err) {
    console.error(err);
    toast('⚠️ ' + err.message, 5000);
    setSync('err', err.message);
  } finally {
    submitBtn.disabled = false;
  }
});

$('#btnNote').addEventListener('click', () => {
  const text = $('#noteText').value.trim();
  if (!text || !editingId) return;
  const note = { id: uid(), by: me(), text, at: nowISO() };
  commit(M.note(editingId, note), 'ملاحظة');
  $('#noteText').value = '';
  renderExtra(data.products.find(x => x.id === editingId));
});
$('#noteText').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); $('#btnNote').click(); }
});

$('#btnDelete').addEventListener('click', () => {
  const p = data.products.find(x => x.id === editingId);
  if (!p || !confirm(`حذف "${p.name}" نهائياً؟`)) return;
  commit(M.remove(p.id), `حذف: ${p.name}`);
  dlg.close();
  toast('تم الحذف');
});
$('#btnReject').addEventListener('click', () => {
  const p = data.products.find(x => x.id === editingId);
  if (!p) return;
  commit(M.move(p.id, REJECTED, me()), `رفض: ${p.name}`);
  dlg.close();
  toast('نُقل إلى المرفوضة');
});

/* ---------- settings dialog ---------- */
const sdlg = $('#settingsDlg');

function guessRepo() {
  // on https://USER.github.io/REPO/ we can fill the repo fields automatically
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    const site = location.pathname.split('/').filter(Boolean)[0] || h;
    return { owner: h.split('.')[0], repo: site + '-data' };
  }
  return { owner: '', repo: '' };
}
function fillMeSelect() {
  const n1 = $('#sM1').value.trim() || 'الشريك 1', n2 = $('#sM2').value.trim() || 'الشريك 2';
  const cur = $('#sMe').value || me();
  $('#sMe').innerHTML = `<option value="a">${esc(n1)}</option><option value="b">${esc(n2)}</option>`;
  $('#sMe').value = cur;
}
function openSettings() {
  const g = guessRepo();
  $('#sM1').value = data.members[0].name;
  $('#sM2').value = data.members[1].name;
  $('#sMe').value = me();
  fillMeSelect();
  $('#sOwner').value = cfg.owner || g.owner;
  $('#sRepo').value = cfg.repo || g.repo;
  $('#sToken').value = cfg.token;
  $('#sTest').textContent = '';
  sdlg.showModal();
}
$('#sM1').addEventListener('input', fillMeSelect);
$('#sM2').addEventListener('input', fillMeSelect);

$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const n1 = $('#sM1').value.trim(), n2 = $('#sM2').value.trim();
  const next = {
    ...cfg,
    me: $('#sMe').value,
    owner: $('#sOwner').value.trim(),
    repo: $('#sRepo').value.trim(),
    token: $('#sToken').value.trim(),
  };
  const wasSynced = synced();
  const remoteChanged = next.owner !== cfg.owner || next.repo !== cfg.repo || next.token !== cfg.token;

  if (next.owner && next.repo && next.token && remoteChanged) {
    $('#sTest').textContent = 'جارٍ التحقق من الاتصال…';
    const prevCfg = cfg;
    cfg = next;
    try {
      const res = await ghGet();
      // merge: remote wins, plus anything only this browser has
      const local = data;
      if (res.data) {
        data = normalize(res.data);
        sha = res.sha;
        const extra = local.products.filter(p => !data.products.some(r => r.id === p.id));
        if (extra.length) pending.push({ mutate: d => extra.forEach(p => M.upsert(p)(d)), message: 'دمج منتجات محلية' });
      } else {
        sha = null;
        pending.push({ mutate: () => {}, message: 'إنشاء data.json' });
      }
    } catch (err) {
      cfg = prevCfg;
      $('#sTest').textContent = '⚠️ ' + err.message;
      return;
    }
  } else {
    cfg = next;
  }
  saveCfg();
  sdlg.close();
  if (n1 && n2 && (n1 !== data.members[0].name || n2 !== data.members[1].name)) {
    commit(M.members(n1, n2), 'تغيير الأسماء');
  } else {
    persistLocal();
    render();
  }
  if (synced()) { flush(); if (!pending.length && !wasSynced) refresh(); }
  else setSync('local', 'محفوظ في هذا المتصفح فقط — اضبط GitHub في ⚙️');
  toast('تم حفظ الإعدادات');
});

$('#btnExport').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `products-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

/* ---------- global events ---------- */
document.addEventListener('click', e => {
  const close = e.target.closest('[data-close]');
  if (close) { close.closest('dialog').close(); return; }

  const chip = e.target.closest('[data-owner]');
  if (chip) { filterOwner = chip.dataset.owner; render(); return; }

  const step = e.target.closest('[data-goto]');
  if (step) { $('#col-' + step.dataset.goto)?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' }); return; }

  const act = e.target.closest('[data-act]');
  if (!act) return;
  const id = act.dataset.id;
  const p = data.products.find(x => x.id === id);
  if (!p) return;
  const idx = STAGES.findIndex(s => s.key === p.stage);
  if (act.dataset.act === 'open') openProduct(id);
  else if (act.dataset.act === 'next' && STAGES[idx + 1]) {
    commit(M.move(id, STAGES[idx + 1].key, me()), `${p.name} ← ${STAGES[idx + 1].name}`);
    toast(`نُقل إلى ${STAGES[idx + 1].name}`);
  } else if (act.dataset.act === 'prev' && STAGES[idx - 1]) {
    commit(M.move(id, STAGES[idx - 1].key, me()), `${p.name} → ${STAGES[idx - 1].name}`);
  } else if (act.dataset.act === 'restore') {
    commit(M.move(id, 'research', me()), `إرجاع: ${p.name}`);
  }
});

// close dialogs by clicking the backdrop
for (const d of [dlg, sdlg]) {
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
}

$('#btnAdd').addEventListener('click', () => openProduct(null));
$('#btnSettings').addEventListener('click', openSettings);
$('#btnRefresh').addEventListener('click', () => refresh(true));
$('#btnArchive').addEventListener('click', () => { const a = $('#archive'); a.hidden = !a.hidden; });
$('#search').addEventListener('input', e => { query = e.target.value.trim(); render(); });

document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 45000);
window.addEventListener('beforeunload', e => { if (pending.length) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- start ---------- */
(async function init() {
  const local = safeJSON(localStorage.getItem(LS_DATA));
  data = normalize(local);
  render();
  if (synced()) {
    await refresh();
  } else {
    setSync('local', 'محفوظ في هذا المتصفح فقط — اضبط GitHub في ⚙️');
  }
  if (!cfg.me) openSettings();
})();
