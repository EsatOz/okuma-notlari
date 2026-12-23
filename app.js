'use strict';

// ---------- Türler ----------
const TYPES = {
  alinti:  { name: 'Alıntı', many: 'Alıntılar',  c: '#a0522d', text: 'Beğendiğin cümle', note: 'Neden beğendin?' },
  kavram:  { name: 'Kavram', many: 'Kavramlar ve kelimeler',  c: '#0f766e', text: 'Kavram veya kelime', note: 'Anlamı' },
  arastir: { name: 'Araştır', many: 'Araştırılacaklar', c: '#b45309', text: 'Neyi araştıracaksın?', note: 'Bulduğun şey' },
  kisi:    { name: 'Kişi', many: 'Kişiler',    c: '#7c3aad', text: 'İsim', note: 'Kim?' },
  olay:    { name: 'Olay', many: 'Olaylar',    c: '#b8324f', text: 'Ne oldu?', note: 'Açıklama' },
  tablo:   { name: 'Tablo', many: 'Tablolar',   c: '#4b6a1f', text: 'Tablonun adı', note: 'Açıklama' },
  not:     { name: 'Not', many: 'Notlar',     c: '#5b6470', text: 'Notun', note: 'Dipnot' },
};
const SOURCES = {
  kitap:  { name: 'Kitap', loc: 'Sayfa' },
  sure:   { name: 'Sure / Tefsir', loc: 'Ayet' },
  makale: { name: 'Makale', loc: 'Sayfa' },
  dergi:  { name: 'Dergi', loc: 'Sayı / sayfa' },
  diger:  { name: 'Diğer', loc: 'Yer' },
};
const VIEWS = { defter: 'Defter', sema: 'Şema', zaman: 'Zaman' };

// ---------- Yardımcılar ----------
const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const short = (s, n = 60) => (s = s || 'Adsız', s.length > n ? s.slice(0, n - 1) + '…' : s);
const lower = s => String(s || '').toLocaleLowerCase('tr');
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}
const toastEl = $('toast');
let toastTimer;
function toast(msg, label, action) {
  const close = () => toastEl.classList.remove('on');
  (document.querySelector('dialog[open]') || document.body).append(toastEl); // not sayfasinin arkasinda kalmasin
  toastEl.replaceChildren(h('span', {}, msg), ...(label ? [h('button', { onclick: () => { close(); action(); } }, label)] : []));
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(close, label ? 8000 : 4000);
}

// ---------- Cihazdaki veritabanı ----------
// Silinen kayıtlar işaretli kalır; böylece eski bir yedek onları geri getirmez.
let db;
const data = { sources: new Map(), cards: new Map() };
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('okuma-notlari') : null;

const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('okuma-notlari', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('sources', { keyPath: 'id' }); r.result.createObjectStore('cards', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
// Eski sürümün kayıtlarını yeni biçime çevirir.
const upgrade = c => {
  if (c.type === 'kelime') c.type = 'kavram';
  if (c.image) { c.images = [c.image, ...(c.images || [])]; delete c.image; }
  return c;
};
const loadAll = async () => {
  for (const s of ['sources', 'cards']) {
    const rows = await new Promise((ok, no) => {
      const r = db.transaction(s).objectStore(s).getAll();
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
    data[s] = new Map(rows.map(x => [x.id, s === 'cards' ? upgrade(x) : x]));
  }
};
function write(rows, quiet) { // rows: [[store, kayıt], ...]
  for (const [s, x] of rows) data[s].set(x.id, x);
  return new Promise((ok, no) => {
    const t = db.transaction(['sources', 'cards'], 'readwrite');
    for (const [s, x] of rows) t.objectStore(s).put(x);
    t.oncomplete = () => { channel?.postMessage(1); if (!quiet) syncSoon(); ok(true); };
    t.onerror = t.onabort = () => no(t.error);
  }).catch(e => { console.error(e); toast('Kaydedilemedi! Cihazda yer kalmamış olabilir. Hemen yedek al.'); return false; });
}
// Aynı milisaniyede ya da saati geri kalmış cihazda bile yeni sürüm eskisinden büyük olsun.
const stamp = x => (x.updated = Math.max(Date.now(), (x.updated || 0) + 1), x);
const save = (store, x) => write([[store, stamp(x)]]);

const isImg = s => String(s || '').startsWith('data:image/');
const sources = () => [...data.sources.values()].filter(s => !s.deleted).sort((a, b) => b.created - a.created);
const cardsOf = id => [...data.cards.values()].filter(c => !c.deleted && (id === 'all' ? !data.sources.get(c.sourceId)?.deleted : c.sourceId === id));
const card = id => { const c = data.cards.get(id); return c && !c.deleted ? c : null; };
const kidsOf = id => cardsOf(card(id).sourceId).filter(c => c.parentId === id).sort((a, b) => a.created - b.created);
const isRoot = c => !card(c.parentId);
function pathTo(id) {
  const out = [];
  for (let c = card(id); c && !out.includes(c); c = card(c.parentId)) out.unshift(c);
  return out;
}
const within = (id, top) => pathTo(id).some(c => c.id === top);

// ---------- Durum ----------
const st = Object.assign({ cur: null, view: 'defter', type: 'alinti', closed: [], map: 'agac', zoom: 1 }, JSON.parse(localStorage.getItem('durum') || '{}'), { focus: null, q: '' });
if (!VIEWS[st.view]) st.view = 'defter';
if (!TYPES[st.type]) st.type = 'kavram';
const remember = () => localStorage.setItem('durum', JSON.stringify({ cur: st.cur, view: st.view, type: st.type, closed: st.closed, map: st.map, zoom: st.zoom }));
const into = () => st.cur !== 'all' && st.view !== 'zaman' ? card(st.focus) : null;
const toggle = key => { st.closed = st.closed.includes(key) ? st.closed.filter(k => k !== key) : [...st.closed, key]; remember(); renderView(); };

// ---------- Ekran ----------
function render() {
  if (st.cur !== 'all' && !sources().some(s => s.id === st.cur)) st.cur = sources()[0]?.id || 'all';
  if (st.cur === 'all') st.view = 'defter';
  if (!card(st.focus) || card(st.focus).sourceId !== st.cur) st.focus = null;
  remember();
  const src = data.sources.get(st.cur), all = st.cur === 'all';
  applyTheme(src?.theme);
  document.body.classList.toggle('wide', st.view === 'sema');

  const item = (id, name, n, theme, cover) => h('button', { 'aria-current': String(st.cur === id), onclick: () => { st.cur = id; st.focus = null; document.body.classList.remove('side-open'); render(); scrollTo(0, 0); } }, isImg(cover) ? h('img', { class: 'bubble', src: cover, alt: '' }) : THEMES[theme] && h('span', { class: 'dot', 'data-theme': theme }), h('span', { class: 'grow' }, name), h('small', {}, n));
  $('sources').replaceChildren(...Object.entries(SOURCES).flatMap(([k, t]) => {
    const list = sources().filter(s => s.type === k);
    return list.length ? [h('h2', {}, t.name), ...list.map(s => item(s.id, s.title, cardsOf(s.id).length, s.theme, s.cover))] : [];
  }), h('hr'), item('all', 'Tüm notlar', cardsOf('all').length));

  $('title').textContent = all ? 'Tüm notlar' : src.title;
  $('subtitle').textContent = all ? (sources().length ? '' : 'Başlamak için soldan bir kaynak ekle.') : src.author || '';
  $('cover').hidden = !isImg(src?.cover);
  if (isImg(src?.cover)) $('cover').src = src.cover; else $('cover').removeAttribute('src');
  $('editSource').hidden = all;
  $('capture').hidden = all;
  $('tabs').hidden = all;
  $('tabs').replaceChildren(...Object.entries(VIEWS).map(([k, n]) => h('button', { 'aria-pressed': String(st.view === k), onclick: () => { st.view = k; render(); } }, n)));

  $('types').replaceChildren(...Object.entries(TYPES).map(([k, t]) => h('button', { type: 'button', 'aria-pressed': String(st.type === k), onclick: () => { st.type = k; render(); $('capText').focus(); } }, t.name)));
  capLabel();
  $('capNote').placeholder = TYPES[st.type].note;
  if (src) $('capLoc').placeholder = SOURCES[src.type].loc;

  const path = into() ? pathTo(st.focus) : [];
  $('crumbs').hidden = !path.length;
  $('crumbs').replaceChildren(h('button', { onclick: () => go(null) }, '‹ Bütün notlar'),
    ...path.slice(0, -1).flatMap(c => ['/', h('button', { onclick: () => go(c.id) }, c.text || 'Adsız')]));
  renderView();
}
const capLabel = () => {
  $('capText').placeholder = $('capture').classList.contains('open') ? TYPES[st.type].text : into() ? `“${short(into().text, 30)}” içine not yaz` : 'Yeni not yaz';
};
function go(id) { st.focus = id; if (st.view === 'zaman') st.view = 'defter'; render(); scrollTo(0, 0); }
function renderView() {
  const old = $('view').querySelector('.map'), x = old?.scrollLeft, y = old?.scrollTop;
  $('view').replaceChildren(st.q ? viewSearch() : { defter: viewBook, sema: viewMap, zaman: viewTime }[st.view]());
  const map = $('view').querySelector('.map');
  if (!map) return;
  if (old && old.dataset.key === map.dataset.key) { map.scrollLeft = x; map.scrollTop = y; }
  else { map.scrollLeft = map.dataset.x * st.zoom - map.clientWidth / 2; map.scrollTop = map.dataset.y * st.zoom - map.clientHeight / 2; }
}
const empty = t => h('p', { class: 'empty' }, t);

// Tek not: düz bir satır. Tıklayınca açılır.
function row(c, showType) {
  const t = TYPES[c.type], src = data.sources.get(c.sourceId), kids = kidsOf(c.id), open = !st.closed.includes(c.id);
  const extra = [showType && h('span', { class: 'k', style: '--c:' + t.c }, t.name), st.cur === 'all' && src.title, c.when,
    c.rows && c.type === 'tablo' && `${c.rows.length} satır`, c.foots?.length && `${c.foots.length} dipnot`, c.urls?.length && `${c.urls.length} web bağlantısı`].filter(Boolean);
  return h('li', { class: `t-${c.type} ${c.done ? 'done' : ''}` },
    h('div', { class: 'line' },
      kids.length ? h('button', { class: 'fold', 'aria-expanded': String(open), 'aria-label': open ? 'İçini kapat' : 'İçini aç', onclick: () => toggle(c.id) }, '›') : h('span', { class: 'fold' }),
      c.type === 'arastir' && h('input', { type: 'checkbox', checked: !!c.done, 'aria-label': 'Araştırdım', onchange: async e => { c.done = e.target.checked; await save('cards', c); renderView(); } }),
      h('button', { class: 'open', onclick: () => editCard(c.id) },
        h('span', { class: 'text', dir: 'auto' }, c.text || 'Adsız'),
        c.note && h('span', { class: 'note', dir: 'auto' }, c.note),
        extra.length > 0 && h('span', { class: 'meta' }, extra.map(x => typeof x === 'string' ? h('span', {}, x) : x)),
        c.images?.length > 0 && h('span', { class: 'thumbs' }, c.images.map(i => h('img', { src: i, alt: '' })))),
      c.loc && h('span', { class: 'loc', title: SOURCES[src.type].loc }, c.loc)),
    kids.length > 0 && open && h('ul', { class: 'notes' }, kids.map(k => row(k, k.type !== c.type))));
}

function viewBook() {
  const f = into();
  if (f) return h('div', {},
    h('button', { class: 'lead', onclick: () => editCard(f.id) }, h('span', { class: 'text', dir: 'auto' }, f.text || 'Adsız'), f.note && h('span', { class: 'note', dir: 'auto' }, f.note)),
    kidsOf(f.id).length ? h('ul', { class: 'notes' }, kidsOf(f.id).map(c => row(c, true))) : empty('İçi henüz boş. Aşağıya yazdığın notlar buraya girer.'));
  const roots = cardsOf(st.cur).filter(isRoot).sort((a, b) => a.created - b.created);
  if (!roots.length) return empty(st.cur === 'all' ? 'Henüz not yok.' : 'Bu sayfa boş. İlk notunu aşağıya yaz.');
  return h('div', {}, Object.entries(TYPES).map(([k, t]) => {
    const list = roots.filter(c => c.type === k), key = st.cur + ':' + k, open = !st.closed.includes(key);
    if (k === 'olay') list.sort((a, b) => (a.order || 0) - (b.order || 0));
    return list.length > 0 && h('section', {},
      h('h2', {}, h('button', { 'aria-expanded': String(open), onclick: () => toggle(key) }, t.many, h('small', {}, list.length))),
      open && h('ul', { class: 'notes' }, list.map(c => row(c))));
  }));
}

function viewSearch() {
  const q = lower(st.q);
  const list = cardsOf(st.cur).filter(c => lower([c.text, c.note, c.loc, c.when, ...(c.foots || []).map(f => f.text), ...(c.rows || []).flat(), ...(c.urls || []).flatMap(u => [u.title, u.url])].join(' ')).includes(q)).sort((a, b) => a.created - b.created);
  return list.length ? h('ul', { class: 'notes flat' }, list.map(c => row(c, true))) : empty('Buna uyan not yok.');
}

const MAPS = { agac: 'Ağaç', yatay: 'Yana doğru', zihin: 'Zihin haritası' };
function viewMap() {
  if (!MAPS[st.map]) st.map = 'agac';
  const W = 170, H = 60, P = 24, down = st.map === 'agac', GX = down ? W + 26 : W + 74, GY = down ? H + 58 : H + 18;
  const all = cardsOf(st.cur), own = new Set(all.map(c => c.id));
  const linked = new Set(all.flatMap(c => (c.links || []).filter(l => own.has(l.to)).flatMap(l => [c.id, l.to])));
  const roots = st.focus ? [card(st.focus)] : all.filter(c => isRoot(c) && (kidsOf(c.id).length || linked.has(c.id))).sort((a, b) => a.created - b.created);
  if (!roots.length) return empty('Şema, içine not eklediğin ya da birbirine bağladığın notlardan kendiliğinden oluşur. Bir notu açıp “İçine not ekle”ye basarak başla.');
  const key = c => 'm:' + c.id, shut = c => st.closed.includes(key(c));
  const count = c => kidsOf(c.id).reduce((n, k) => n + 1 + count(k), 0);

  // b: yan yana sıra, d: derinlik, side: köke göre yön
  const pos = new Map(), edges = [];
  const place = (c, d, side, ctr) => {
    const p = { c, d, side, b: 0 };
    pos.set(c.id, p);
    const kids = shut(c) ? [] : kidsOf(c.id).map(k => place(k, d + 1, side, ctr));
    p.b = kids.length ? (kids[0].b + kids[kids.length - 1].b) / 2 : ctr.n++;
    kids.forEach(k => edges.push([p, k]));
    return p;
  };
  let next = 0;
  for (const r of roots) {
    if (st.map !== 'zihin') { const ctr = { n: next }; place(r, 0, 1, ctr); next = ctr.n + (down ? .25 : 0); continue; }
    const p = { c: r, d: 0, side: 1, b: 0 }, kids = shut(r) ? [] : kidsOf(r.id), half = Math.ceil(kids.length / 2);
    pos.set(r.id, p);
    const sides = [[kids.slice(0, half), 1], [kids.slice(half), -1]].map(([list, side]) => {
      const before = new Set(pos.keys()), ctr = { n: 0 };
      list.forEach(k => edges.push([p, place(k, 1, side, ctr)]));
      return { n: ctr.n, ids: [...pos.keys()].filter(i => !before.has(i)) };
    });
    const tall = Math.max(1, ...sides.map(x => x.n));
    sides.forEach(x => x.ids.forEach(i => { pos.get(i).b += next + (tall - x.n) / 2; }));
    p.b = next + (tall - 1) / 2;
    next += tall + .5;
  }
  const nodes = [...pos.values()], left = Math.max(0, ...nodes.map(p => p.side < 0 ? p.d : 0));
  for (const p of nodes) {
    p.x = P + (down ? p.b : p.side * p.d + left) * GX;
    p.y = P + (down ? p.d : p.b) * GY;
  }
  const w = Math.max(...nodes.map(p => p.x)) + W + P + 70, ht = Math.max(...nodes.map(p => p.y)) + H + P + 40;

  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', w); svg.setAttribute('height', ht);
  const draw = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; svg.append(e); };
  for (const [a, b] of edges) {
    if (down) {
      const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, m = (y1 + b.y) / 2;
      draw('path', { d: `M${x1} ${y1}C${x1} ${m} ${x2} ${m} ${x2} ${b.y}` });
    } else {
      const r = b.side > 0, x1 = a.x + (r ? W : 0), x2 = b.x + (r ? 0 : W), y1 = a.y + H / 2, y2 = b.y + H / 2, m = (x1 + x2) / 2;
      draw('path', { d: `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}` });
    }
  }
  const labels = [];
  for (const { c } of nodes) for (const l of c.links || []) {
    const a = pos.get(c.id), b = pos.get(l.to);
    if (!b || a === b) continue;
    let q;
    if (down || a.side !== b.side) { // alttan dolaşır
      const [f, g] = a.x <= b.x ? [a, b] : [b, a], y1 = f.y + H, y2 = g.y + H, m = Math.max(y1, y2) + 44;
      q = [f.x + W * .8, y1, m, g.x + W * .2, y2];
      draw('path', { class: 'rel', d: `M${q[0]} ${y1}C${q[0]} ${m} ${q[3]} ${m} ${q[3]} ${y2}` });
      labels.push([(q[0] + q[3]) / 2, (y1 + y2 + 6 * m) / 8 + 4, l.label]);
    } else { // yandan dolaşır
      const r = a.side > 0, e = r ? W : 0, x1 = a.x + e, x2 = b.x + e, y1 = a.y + H / 2 + 14, y2 = b.y + H / 2 + 14, m = r ? Math.max(x1, x2) + 46 : Math.min(x1, x2) - 46;
      draw('path', { class: 'rel', d: `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}` });
      labels.push([(x1 + x2 + 6 * m) / 8, (y1 + y2) / 2 + 4, l.label]);
    }
  }
  labels.forEach(([x, y, t]) => t && draw('text', { x, y, 'text-anchor': 'middle' }, short(t, 18)));

  const fold = p => {
    const n = count(p.c); if (!n) return null;
    const x = down || (st.map === 'zihin' && !p.d) ? p.x + W / 2 : p.x + (p.side > 0 ? W : 0), y = down || (st.map === 'zihin' && !p.d) ? p.y + H + 10 : p.y + H / 2;
    return h('button', { class: 'knob', style: `left:${x}px;top:${y}px`, 'aria-expanded': String(!shut(p.c)), 'aria-label': `${short(p.c.text, 40)}: ${shut(p.c) ? n + ' notu aç' : 'kapat'}`, onclick: () => toggle(key(p.c)) }, shut(p.c) ? '+' + n : '−');
  };
  const inTree = roots.flatMap(function walk(c) { return [c, ...kidsOf(c.id).flatMap(walk)]; }), parents = inTree.filter(c => kidsOf(c.id).length).map(key);
  const setAll = close => { st.closed = [...st.closed.filter(k => !parents.includes(k)), ...(close ? parents : [])]; remember(); renderView(); };
  const zoom = z => { st.zoom = Math.min(1.6, Math.max(.3, z)); remember(); renderView(); };
  const first = pos.get(roots[0].id);
  return h('div', {},
    h('div', { class: 'maptools' },
      h('div', { role: 'group', 'aria-label': 'Şema biçimi' }, Object.entries(MAPS).map(([k, n]) => h('button', { class: 'plain', 'aria-pressed': String(st.map === k), onclick: () => { st.map = k; remember(); renderView(); } }, n))),
      h('div', {}, h('button', { class: 'plain', onclick: () => setAll(false) }, 'Hepsini aç'), h('button', { class: 'plain', onclick: () => setAll(true) }, 'Hepsini kapat'),
        h('button', { class: 'plain', 'aria-label': 'Uzaklaştır', onclick: () => zoom(st.zoom / 1.2) }, '−'), h('button', { class: 'plain', onclick: () => zoom(Math.min(1, ($('view').clientWidth - 4) / w)) }, 'Sığdır'), h('button', { class: 'plain', 'aria-label': 'Yakınlaştır', onclick: () => zoom(st.zoom * 1.2) }, '+'))),
    h('div', { class: 'map', tabindex: 0, role: 'region', 'aria-label': 'Şema', 'data-key': [st.cur, st.focus, st.map].join(), 'data-x': first.x + W / 2, 'data-y': first.y + H / 2 },
      h('div', { style: `width:${w}px;height:${ht}px;zoom:${st.zoom}` }, svg,
        nodes.map(p => h('button', { class: 'node', style: `left:${p.x}px;top:${p.y}px;width:${W}px;height:${H}px`, title: p.c.text, onclick: () => editCard(p.c.id) },
          h('small', { class: 'k', style: '--c:' + TYPES[p.c.type].c }, TYPES[p.c.type].name), h('span', {}, p.c.text || 'Adsız'))), nodes.map(fold).filter(Boolean))));
}

function viewTime() {
  const list = cardsOf(st.cur).filter(c => c.type === 'olay').sort((a, b) => (a.order || 0) - (b.order || 0) || a.created - b.created);
  if (!list.length) return empty('Olay türünde eklediğin notlar burada sırayla dizilir.');
  const move = async (i, d) => {
    [list[i], list[i + d]] = [list[i + d], list[i]];
    const changed = list.filter((c, n) => c.order !== n + 1 && (c.order = n + 1));
    await write(changed.map(c => ['cards', stamp(c)]));
    render();
  };
  return h('ol', { class: 'time' }, list.map((c, i) => h('li', {}, h('div', { class: 'line' },
    h('button', { class: 'open', onclick: () => editCard(c.id) },
      (c.when || c.loc) && h('span', { class: 'when' }, c.when || `${SOURCES[data.sources.get(c.sourceId).type].loc} ${c.loc}`),
      h('span', { class: 'text', dir: 'auto' }, c.text || 'Adsız'), c.note && h('span', { class: 'note', dir: 'auto' }, c.note)),
    h('button', { class: 'plain', disabled: i === 0, 'aria-label': 'Öne al', onclick: () => move(i, -1) }, '↑'),
    h('button', { class: 'plain', disabled: i === list.length - 1, 'aria-label': 'Sonraya al', onclick: () => move(i, 1) }, '↓')))));
}

// ---------- Not sayfası: yazdıkça kaydeder ----------
let pending = null, pendingTimer;
function flush() { clearTimeout(pendingTimer); const c = pending; pending = null; return c ? save('cards', c) : Promise.resolve(true); }
function webUrl(s) {
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : null; } catch { return null; }
}
const isVideo = u => /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com)$/.test(new URL(u).hostname) || /\.(mp4|webm)$/i.test(new URL(u).pathname);
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹', sup = n => String(n).replace(/\d/g, d => SUP[d]);
const fit = el => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 2 + 'px'; };

function editCard(id) {
  flush();
  const c = card(id), dlg = $('cardDlg');
  if (!c) return;
  const src = data.sources.get(c.sourceId), t = TYPES[c.type];
  const peers = cardsOf(c.sourceId).filter(o => o.id !== id).sort((a, b) => lower(a.text).localeCompare(lower(b.text), 'tr'));
  const later = () => { pending = c; clearTimeout(pendingTimer); pendingTimer = setTimeout(flush, 300); };
  const set = k => e => { c[k] = e.target.value; later(); };
  const redo = () => { later(); flush(); const y = dlg.scrollTop, d = !!dlg.querySelector('details')?.open; editCard(id); dlg.querySelector('details').open = d; dlg.scrollTop = y; };
  const opt = (v, n, sel) => h('option', { value: v, selected: sel }, n);
  const field = (label, el) => h('label', {}, label, el);
  let caret = null; // dipnot işareti imlecin olduğu yere konur
  const area = (k, cls, ph) => h('textarea', { class: cls, rows: 1, dir: 'auto', value: c[k] || '', placeholder: ph, 'aria-label': ph, oninput: e => { set(k)(e); fit(e.target); }, onblur: e => { caret = [k, e.target.selectionEnd]; } });
  const drop = (key, i, msg) => () => { const [x] = c[key].splice(i, 1); redo(); toast(msg, 'Geri al', async () => { c[key].splice(i, 0, x); await save('cards', c); dlg.open ? editCard(id) : render(); }); };
  if (c.type === 'tablo' && !c.rows) c.rows = [['', ''], ['', '']];

  const photo = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: async e => {
    let bad = 0;
    for (const f of [...e.target.files]) { try { (c.images ||= []).push(await shrink(f)); } catch { bad++; } }
    await save('cards', c);
    if (dlg.open) redo();
    if (bad) toast(`${bad} fotoğraf açılamadı.`);
  } });
  const addFoot = () => {
    const n = Math.max(0, ...(c.foots || []).map(f => f.n)) + 1, [k, at] = caret || [c.note ? 'note' : 'text', Infinity], v = c[k] || '';
    c[k] = v.slice(0, at) + sup(n) + (at < v.length ? v.slice(at) : '');
    (c.foots ||= []).push({ n, text: '' });
    redo();
    dlg.querySelector('.foots li:last-child textarea').focus();
  };
  const dropFoot = i => () => {
    const [f] = c.foots.splice(i, 1), was = { text: c.text, note: c.note };
    for (const k of ['text', 'note']) c[k] = (c[k] || '').replace(new RegExp(`(?<![${SUP}])${sup(f.n)}(?![${SUP}])`), '');
    redo();
    toast('Dipnot kaldırıldı.', 'Geri al', async () => { c.foots.splice(i, 0, f); Object.assign(c, was); await save('cards', c); dlg.open ? editCard(id) : render(); });
  };
  const readPhoto = im => async e => {
    const btn = e.currentTarget, fig = btn.closest('figure');
    btn.disabled = true;
    const text = await readText(im, m => { btn.textContent = m; });
    btn.disabled = false; btn.textContent = 'Yazıya çevir';
    if (text == null || !fig.isConnected) return;
    fig.querySelector('.ocr')?.remove();
    const out = h('textarea', { dir: 'auto', value: text, 'aria-label': 'Fotoğraftaki yazı', oninput: e => fit(e.target) });
    const part = () => (out.value.slice(out.selectionStart, out.selectionEnd) || out.value).trim();
    fig.append(h('div', { class: 'ocr adder' }, h('small', {}, 'Yanlışları düzelt. Yalnızca bir bölümünü almak için onu seç.'), out, h('div', { class: 'tools' },
      h('button', { class: 'plain', onclick: () => { if (part()) { c.note = [c.note, part()].filter(Boolean).join('\n'); redo(); } } }, 'Açıklamaya ekle'),
      h('button', { class: 'plain', onclick: async () => {
        if (!part()) return;
        const q = { id: uid(), sourceId: c.sourceId, type: 'alinti', text: part(), note: '', loc: c.loc || '', parentId: c.id, created: Date.now() };
        if (await save('cards', q)) { redo(); toast('Alıntı bu notun içine eklendi.', 'Aç', () => editCard(q.id)); }
      } }, 'Alıntı yap'))));
    out.setSelectionRange(0, 0); fit(out);
  };
  // Ekleme alanları düğmesine basılınca görünür.
  const enter = f => e => { if (e.key === 'Enter') { e.preventDefault(); f(); } };
  const url = h('input', { type: 'url', placeholder: 'Adresi yapıştır', 'aria-label': 'Web adresi', onkeydown: e => enter(addUrl)(e) }), urlName = h('input', { placeholder: 'Adı (isteğe bağlı)', 'aria-label': 'Bağlantının adı', onkeydown: e => enter(addUrl)(e) });
  const addUrl = () => { const u = webUrl(url.value.trim()); if (!u) { toast('Bu bir web adresine benzemiyor.'); return url.focus(); } (c.urls ||= []).push({ url: u, title: urlName.value.trim() }); redo(); };
  const urlBox = h('div', { class: 'adder', hidden: true }, url, urlName, h('button', { onclick: addUrl }, 'Ekle'));
  const rel = h('input', { placeholder: 'İlişki: babası, sebebi… (isteğe bağlı)', 'aria-label': 'İlişki' });
  const others = cardsOf('all').filter(o => o.id !== id), srcName = o => data.sources.get(o.sourceId).title;
  const hits = h('div'), find = h('input', { type: 'search', placeholder: 'Bağlanacak notu ara', 'aria-label': 'Bağlanacak notu ara', oninput: () => {
    const q = lower(find.value.trim());
    const list = q ? others.filter(o => lower(o.text).includes(q)).sort((a, b) => (b.sourceId === c.sourceId) - (a.sourceId === c.sourceId)).slice(0, 8) : [];
    hits.replaceChildren(...list.map(o => h('button', { class: 'ref', onclick: () => { (c.links ||= []).push({ to: o.id, label: rel.value.trim() }); redo(); } }, h('small', {}, `${TYPES[o.type].name}, ${srcName(o)}`), short(o.text, 80))), ...(q && !list.length ? [empty('Bulunamadı.')] : []));
  } });
  const relBox = h('div', { class: 'adder', hidden: true }, rel, find, hits);
  const show = (box, el) => () => { box.hidden = !box.hidden; if (!box.hidden) el.focus(); };
  const jump = (o, l) => { const m = [l, o.sourceId !== c.sourceId && srcName(o)].filter(Boolean).join(', '); return h('button', { class: 'ref', onclick: () => editCard(o.id) }, m && h('small', {}, m), short(o.text, 80)); };
  const back = others.flatMap(o => (o.links || []).filter(l => l.to === id).map(l => [o, l.label])), kids = kidsOf(id);
  // Aynı ad başka kaynakta da geçiyorsa kendiliğinden gösterilir.
  const name = lower(c.text).trim(), known = new Set([...(c.links || []).map(l => l.to), ...back.map(([o]) => o.id)]);
  const same = name && c.type !== 'alinti' ? others.filter(o => o.sourceId !== c.sourceId && !known.has(o.id) && lower(o.text).trim() === name) : [];
  const links = (c.links || []).map((l, i) => [card(l.to), l.label, i]).filter(([o]) => o);

  dlg.replaceChildren(...[
    h('div', { class: 'sheet-top' }, h('span', { class: 'k grow', style: '--c:' + t.c }, t.name + (c.loc ? `, ${lower(SOURCES[src.type].loc)} ${c.loc}` : '')), h('button', { class: 'plain', onclick: () => dlg.close() }, 'Kapat')),
    area('text', 'big t-' + c.type, t.text), area('note', 'body', t.note),
    c.type === 'tablo' && h('div', {},
      h('div', { class: 'tbl' }, h('table', {}, c.rows.map((r, i) => h('tr', {}, r.map((x, j) => h('td', {}, h('textarea', { rows: 1, dir: 'auto', value: x, 'aria-label': `${i + 1}. satır ${j + 1}. sütun`, oninput: e => { r[j] = e.target.value; later(); fit(e.target); } }))))))),
      h('div', { class: 'tools' },
        h('button', { class: 'plain', onclick: () => { c.rows.push(c.rows[0].map(() => '')); redo(); } }, 'Satır ekle'),
        h('button', { class: 'plain', onclick: () => { c.rows.forEach(r => r.push('')); redo(); } }, 'Sütun ekle'),
        c.rows.length > 1 && !c.rows.at(-1).some(Boolean) && h('button', { class: 'plain', onclick: () => { c.rows.pop(); redo(); } }, 'Boş satırı sil'),
        c.rows[0].length > 1 && !c.rows.some(r => r.at(-1)) && h('button', { class: 'plain', onclick: () => { c.rows.forEach(r => r.pop()); redo(); } }, 'Boş sütunu sil'))),
    c.foots?.length > 0 && h('div', { class: 'group' }, h('h2', {}, 'Dipnotlar'), h('ol', { class: 'foots' }, c.foots.map((f, i) => h('li', {}, h('span', {}, f.n + '.'),
      h('textarea', { rows: 1, dir: 'auto', value: f.text, placeholder: 'Dipnotu yaz', 'aria-label': f.n + '. dipnot', oninput: e => { f.text = e.target.value; later(); fit(e.target); } }), h('button', { class: 'plain', onclick: dropFoot(i) }, 'Kaldır'))))),
    (c.images || []).map((im, i) => h('figure', {}, h('img', { src: im, alt: `${i + 1}. fotoğraf` }), h('div', { class: 'row' }, h('button', { class: 'plain', onclick: readPhoto(im) }, 'Yazıya çevir'), h('button', { class: 'plain', onclick: drop('images', i, 'Fotoğraf kaldırıldı.') }, 'Kaldır')))),
    c.urls?.length > 0 && h('div', { class: 'group' }, h('h2', {}, 'Web ve video'), c.urls.map((u, i) => h('div', { class: 'item' },
      h('a', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, h('small', {}, (isVideo(u.url) ? 'Video, ' : '') + new URL(u.url).hostname.replace(/^www\./, '')), u.title || short(u.url, 60)),
      h('button', { class: 'plain', onclick: drop('urls', i, 'Bağlantı kaldırıldı.') }, 'Kaldır')))),
    links.length + back.length + same.length > 0 && h('div', { class: 'group' }, h('h2', {}, 'İlgili notlar'),
      links.map(([o, l, i]) => h('div', { class: 'item' }, jump(o, l), h('button', { class: 'plain', onclick: drop('links', i, 'Bağ kaldırıldı.') }, 'Kaldır'))), back.map(([o, l]) => h('div', { class: 'item' }, jump(o, l))), same.map(o => h('div', { class: 'item' }, jump(o, 'Aynı ad')))),
    kids.length > 0 && h('div', { class: 'group' }, h('h2', {}, 'İçindekiler'), kids.map(k => h('div', { class: 'item' }, jump(k)))),
    photo, h('div', { class: 'tools' },
      h('button', { class: 'plain', onclick: () => { st.cur = c.sourceId; dlg.close(); go(id); openCapture(); $('capText').focus(); } }, 'İçine not ekle'),
      h('button', { class: 'plain', onclick: addFoot }, 'Dipnot ekle'),
      h('button', { class: 'plain', onclick: () => photo.click() }, 'Fotoğraf ekle'),
      h('button', { class: 'plain', onclick: show(urlBox, url) }, 'Web / video ekle'),
      h('button', { class: 'plain', onclick: show(relBox, rel) }, 'Nota bağla')), urlBox, relBox,
    h('details', {}, h('summary', {}, 'Tür, yer ve silme'), h('div', { class: 'form' },
      h('div', { class: 'two' },
        field('Tür', h('select', { onchange: e => { c.type = e.target.value; if (c.type === 'olay' && !c.order) c.order = nextOrder(c.sourceId); redo(); } }, Object.entries(TYPES).map(([k, x]) => opt(k, x.name, k === c.type)))),
        field(SOURCES[src.type].loc, h('input', { value: c.loc || '', dir: 'auto', oninput: set('loc') }))),
      c.type === 'olay' && field('Ne zaman?', h('input', { value: c.when || '', placeholder: '1453, çocukluğu, kıtlık yılları…', oninput: set('when') })),
      field('Hangi notun içinde?', h('select', { onchange: e => { c.parentId = e.target.value || null; later(); } }, opt('', 'Hiçbiri, en üstte'), peers.filter(o => !within(o.id, id)).map(o => opt(o.id, short(o.text, 50), o.id === c.parentId)))),
      h('div', {}, h('button', { class: 'danger', onclick: () => { dlg.close(); removeCard(c); } }, 'Notu sil'))))].flat().filter(Boolean));
  if (!dlg.open) { dlg.showModal(); dlg.focus(); }
  dlg.scrollTop = 0;
  dlg.querySelectorAll('textarea').forEach(fit);
}
const nextOrder = src => Math.max(0, ...cardsOf(src).map(c => c.order || 0)) + 1;

async function shrink(file, max = 2000) {
  const img = await createImageBitmap(file), k = Math.min(1, max / Math.max(img.width, img.height));
  const cv = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) }), g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', .82);
}

// ---------- Fotoğraftan yazı ----------
// Tanıma bu cihazda yapılır; internetten yalnızca tanıma programı ve dil dosyası iner.
const LANGS = { tur: 'Türkçe', ara: 'Arapça', eng: 'İngilizce', 'tur+ara': 'Türkçe ve Arapça' };
const lang = () => LANGS[localStorage.getItem('dil')] ? localStorage.getItem('dil') : 'tur';
let ocrLib;
const loadOcr = () => ocrLib ||= new Promise((ok, no) => document.head.append(h('script', {
  src: 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js', crossorigin: 'anonymous',
  integrity: 'sha384-2BQ3U3OdKOb0Uczxqr41I9UvZkzr4V9Hv8uSzMMZAlmhsFClvdZX5wi5fDCzG+tM', onload: ok, onerror: no }))).catch(e => { ocrLib = null; throw e; });
async function readText(image, say) {
  let worker;
  try {
    say('Hazırlanıyor…');
    await loadOcr();
    worker = await Tesseract.createWorker(lang().split('+'), 1, { logger: m => say(m.status === 'recognizing text' ? `Okunuyor %${Math.round(m.progress * 100)}` : 'Hazırlanıyor…'), errorHandler: console.error });
    const text = (await worker.recognize(image)).data.text.replace(/(\p{L})-\n(\p{Ll})/gu, '$1$2').replace(/([^\n])\n(?!\n)/g, '$1 ').trim();
    if (!text) toast('Bu fotoğrafta yazı bulunamadı.');
    return text || null;
  } catch (e) { console.error(e); toast('Yazı okunamadı. İlk kullanımda internet gerekir.'); return null; } finally { worker?.terminate(); }
}

async function removeCard(c) {
  await flush();
  const kids = kidsOf(c.id); // içindekiler silinmez, bir üste çıkar
  c.deleted = true;
  kids.forEach(k => { k.parentId = c.parentId || null; });
  await write([c, ...kids].map(x => ['cards', stamp(x)]));
  render();
  toast(kids.length ? 'Not silindi, içindekiler bir üste taşındı.' : 'Not silindi.', 'Geri al', async () => {
    c.deleted = false;
    kids.forEach(k => { k.parentId = c.id; });
    await write([c, ...kids].map(x => ['cards', stamp(x)]));
    render();
  });
}

// ---------- Kaynak penceresi ----------
function editSource(s) {
  const dlg = $('srcDlg');
  const title = h('input', { value: s?.title || '', required: true, dir: 'auto' }), author = h('input', { value: s?.author || '', dir: 'auto' });
  let cover = isImg(s?.cover) ? s.cover : null;
  const pick = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async e => {
    if (!e.target.files[0]) return;
    try { cover = await shrink(e.target.files[0], 700); showCover(); } catch { toast('Bu fotoğraf açılamadı.'); }
  } });
  const coverBox = h('div', { class: 'row' });
  const showCover = () => coverBox.replaceChildren(...[cover && h('img', { class: 'bubble big', src: cover, alt: 'Seçilen fotoğraf' }),
    h('button', { type: 'button', onclick: () => pick.click() }, cover ? 'Değiştir' : 'Fotoğraf ekle'),
    cover && h('button', { type: 'button', class: 'plain', onclick: () => { cover = null; pick.value = ''; showCover(); } }, 'Kaldır')].filter(Boolean));
  showCover();
  let theme = THEMES[s?.theme] ? s.theme : '';
  const colors = h('div', { class: 'swatches' });
  const paint = () => colors.replaceChildren(...swatches(theme, 'Genel ayar', k => { theme = k; paint(); }));
  paint();
  const type = h('select', {}, Object.entries(SOURCES).map(([k, x]) => h('option', { value: k, selected: s?.type === k }, x.name)));
  dlg.replaceChildren(h('form', { class: 'form', onsubmit: async e => {
    e.preventDefault();
    if (!title.value.trim()) return title.focus();
    const x = s || { id: uid(), created: Date.now() };
    Object.assign(x, { title: title.value.trim(), author: author.value.trim(), type: type.value, theme });
    if (cover) x.cover = cover; else delete x.cover;
    dlg.close();
    await save('sources', x);
    if (!s) { st.cur = x.id; st.focus = st.filter = null; document.body.classList.remove('side-open'); }
    render();
  } }, h('h2', {}, s ? 'Kaynağı düzenle' : 'Yeni kaynak'),
    h('label', {}, 'Ne okuyorsun?', type), h('label', {}, 'Adı', title), h('label', {}, 'Yazar, müfessir veya yayın', author),
    h('div', {}, h('p', { class: 'cap' }, 'Kapak fotoğrafı'), pick, coverBox),
    h('div', {}, h('p', { class: 'cap' }, 'Bu kaynağın rengi'), colors),
    h('div', { class: 'foot' }, s ? h('button', { type: 'button', class: 'quiet danger', onclick: async () => {
      const cs = cardsOf(s.id);
      if (!confirm(`“${s.title}” ve içindeki ${cs.length} not silinsin mi?`)) return;
      dlg.close();
      const mark = async v => { s.deleted = v; cs.forEach(c => { c.deleted = v; }); await write([['sources', stamp(s)], ...cs.map(c => ['cards', stamp(c)])]); render(); };
      await mark(true);
      toast('Kaynak silindi.', 'Geri al', () => mark(false));
    } }, 'Kaynağı sil') : h('span'),
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Vazgeç'), h('button', { class: 'primary' }, 'Kaydet')))));
  dlg.showModal();
  title.focus();
}

// ---------- Yedek ----------
async function exportAll() {
  await flush();
  const body = JSON.stringify({ app: 'okuma-notlari', version: 1, sources: [...data.sources.values()], cards: [...data.cards.values()] });
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
  h('a', { href: url, download: `okuma-notlari-${new Date().toLocaleDateString('sv')}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  localStorage.setItem('yedek', Date.now());
  $('setDlg').close();
}
async function importAll(file) {
  let j;
  try { j = JSON.parse(await file.text()); } catch { /* aşağıda bildirilir */ }
  if (j?.app !== 'okuma-notlari' || !Array.isArray(j.sources) || !Array.isArray(j.cards)) return toast('Bu dosya bir Okuma Notları yedeği değil.');
  const n = await mergeIn(j);
  if (n == null) return;
  render();
  toast(n ? `Yedek birleştirildi: ${n} kayıt güncellendi.` : 'Bu yedekte yeni bir şey yok.');
}
// Birleştirir: iki tarafta da olan kayıtta en son değişen kalır. Güncellenen kayıt sayısını, yazılamazsa null döner.
const newer = (s, x) => !(data[s].get(x?.id)?.updated >= x?.updated);
async function mergeIn(j, quiet) {
  const ok = x => x && typeof x.id === 'string' && Number.isFinite(x.updated) && Number.isFinite(x.created);
  const list = (a, test) => !a || (Array.isArray(a) && a.every(test));
  const srcs = j.sources.filter(s => ok(s) && SOURCES[s.type] && newer('sources', s));
  for (const s of srcs) if (s.cover && !isImg(s.cover)) delete s.cover;
  const known = new Set([...data.sources.keys(), ...srcs.map(s => s.id)]);
  const cs = j.cards.filter(ok).map(upgrade).filter(c => TYPES[c.type] && known.has(c.sourceId) && newer('cards', c)
    && list(c.images, i => String(i).startsWith('data:image/')) && list(c.urls, u => webUrl(u?.url)) && list(c.links, l => typeof l?.to === 'string')
    && list(c.foots, f => Number.isInteger(f?.n) && typeof f.text === 'string') && (!c.rows || (c.rows.length && list(c.rows, Array.isArray))));
  if (!srcs.length && !cs.length) return 0;
  if (!await write([...srcs.map(s => ['sources', s]), ...cs.map(c => ['cards', c])], quiet)) return null;
  // İki cihazda ayrı ayrı taşınan notlar birbirinin içine girdiyse döngüyü kır.
  for (const c of cardsOf('all')) if (card(c.parentId) && within(c.parentId, c.id)) { c.parentId = null; await save('cards', c); }
  return srcs.length + cs.length;
}

// ---------- GitHub ile eşitleme ----------
// Kullanıcının özel deposunda notlar.json ve images/ durur. Fotoğraflar içeriğinin özetiyle adlandırılır, bir kez yüklenir.
const syncCfg = () => JSON.parse(localStorage.getItem('esitleme') || 'null');
const syncErr = (msg, status) => Object.assign(new Error(msg), { status });
async function gh(path, { method, body, raw, cfg = syncCfg() } = {}) {
  const r = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, { method, cache: 'no-store', body: body && JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + cfg.token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' } });
  if (!r.ok) throw syncErr({ 401: 'GitHub anahtarı geçersiz ya da süresi dolmuş.', 403: 'GitHub izin vermedi. Anahtarın “Contents: Read and write” iznini kontrol et.', 404: 'Depo bulunamadı ya da anahtar bu depoyu görmüyor.' }[r.status] || `GitHub hatası (${r.status}).`, r.status);
  return r;
}
const toB64 = s => { const b = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < b.length; i += 32768) o += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(o); };
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif' }, refs = new Map();
async function refOf(img) {
  if (!refs.has(img)) {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(img)))].map(b => b.toString(16).padStart(2, '0')).join('');
    refs.set(img, `${hash}.${EXT[img.slice(11, img.indexOf(';'))] || 'jpg'}`);
  }
  return refs.get(img);
}
const toDataUrl = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = no; r.readAsDataURL(blob); });

async function syncOnce() {
  await flush();
  const tree = new Map();
  try { for (const f of (await (await gh('/git/trees/HEAD?recursive=1')).json()).tree) tree.set(f.path, f.sha); } catch (e) { if (e.status !== 409 && e.status !== 404) throw e; } // boş depo
  const sha = tree.get('notlar.json');
  const remote = sha ? JSON.parse(await (await gh('/git/blobs/' + sha, { raw: true })).text()) : { app: 'okuma-notlari', sources: [], cards: [] };
  if (remote.app !== 'okuma-notlari') throw syncErr('Depodaki notlar.json bu uygulamaya ait değil.');

  // 1. Uzaktaki yenilikleri al
  const have = new Map();
  for (const c of data.cards.values()) for (const i of c.images || []) have.set(await refOf(i), i);
  for (const s of data.sources.values()) if (isImg(s.cover)) have.set(await refOf(s.cover), s.cover);
  const fetchImg = async ref => {
    if (!have.has(ref)) {
      const m = /^[0-9a-f]{64}\.(jpg|png|webp|gif)$/.exec(ref), f = m && tree.get('images/' + ref);
      if (!f) throw syncErr('Depoda bir fotoğraf eksik, eşitleme durduruldu.');
      const type = Object.keys(EXT).find(k => EXT[k] === m[1]);
      have.set(ref, `data:image/${type};base64,` + await toDataUrl(await (await gh('/git/blobs/' + f, { raw: true })).blob()));
    }
    return have.get(ref);
  };
  const fresh = [], freshSrc = [];
  for (const c of remote.cards) {
    if (!newer('cards', c)) continue;
    const images = [];
    for (const ref of c.images || []) images.push(await fetchImg(ref));
    fresh.push(c.images ? { ...c, images } : c);
  }
  for (const s of remote.sources) if (newer('sources', s)) freshSrc.push(s.cover ? { ...s, cover: await fetchImg(s.cover) } : s);
  // Uygulamanın eski sürümü kapağı indirmeden yalnızca adını kaydetmiş olabilir.
  const late = [...data.sources.values()].filter(s => s.cover && !isImg(s.cover) && !s.deleted);
  for (const s of late) s.cover = await fetchImg(s.cover);
  if (late.length) { await write(late.map(s => ['sources', s]), true); if (!dialogs.some(d => d.open)) render(); }
  const got = await mergeIn({ sources: freshSrc, cards: fresh }, true);
  if (got == null) throw syncErr('Gelen notlar bu cihaza yazılamadı.');
  if (got) { if (dialogs.some(d => d.open)) stale = true; else render(); }

  // 2. Buradaki yenilikleri gönder. Tanınmayan ya da daha yeni uzak kayıtlar olduğu gibi kalır.
  const out = { app: 'okuma-notlari', version: 1 }, pics = new Map();
  let changed = !sha;
  for (const s of ['sources', 'cards']) {
    const all = new Map(remote[s].map(x => [x.id, x]));
    for (const x of structuredClone([...data[s].values()])) {
      if (all.get(x.id)?.updated >= x.updated) continue;
      changed = true;
      if (x.deleted) { delete x.images; delete x.cover; }
      if (isImg(x.cover)) { const ref = await refOf(x.cover); pics.set(ref, x.cover); x.cover = ref; }
      for (const [i, img] of (x.images || []).entries()) { const ref = await refOf(img); pics.set(ref, img); x.images[i] = ref; }
      all.set(x.id, x);
    }
    out[s] = [...all.values()];
  }
  if (!changed) return;
  for (const [ref, img] of pics) {
    if (tree.has('images/' + ref)) continue;
    await gh('/contents/images/' + ref, { method: 'PUT', body: { message: 'Fotoğraf', content: img.slice(img.indexOf(',') + 1) } }).catch(e => { if (e.status !== 422) throw e; }); // 422: başka cihaz yüklemiş
  }
  await gh('/contents/notlar.json', { method: 'PUT', body: { message: 'Notlar', content: toB64(JSON.stringify(out)), ...(sha && { sha }) } });
}

let syncing = null, syncAgain = false, syncTimer;
function sync() {
  if (!syncCfg()) return Promise.resolve(false);
  if (syncing) { syncAgain = true; return syncing; }
  clearTimeout(syncTimer);
  syncInfo('Eşitleniyor…');
  return syncing = (async () => {
    try {
      for (let n = 0; ; n++) {
        try { await syncOnce(); break; } catch (e) { if (n > 2 || (e.status !== 409 && e.status !== 422)) throw e; } // başka cihaz araya girdi: yeniden birleştir
      }
      const cfg = syncCfg();
      if (cfg) localStorage.setItem('esitleme', JSON.stringify({ ...cfg, at: Date.now() }));
      syncInfo();
      return true;
    } catch (e) {
      if (e instanceof TypeError && !e.status) syncInfo('İnternet yok, sonra eşitlenecek'); else { console.error(e); syncInfo('Eşitlenemedi: ' + e.message); }
      return false;
    } finally { syncing = null; if (syncAgain) { syncAgain = false; syncSoon(); } }
  })();
}
function syncSoon() { if (!syncCfg()) return; clearTimeout(syncTimer); syncTimer = setTimeout(sync, 5000); }
function syncInfo(msg) {
  const cfg = syncCfg();
  $('syncInfo').textContent = msg || (cfg?.at ? 'Eşitlendi, ' + new Date(cfg.at).toLocaleTimeString('tr', { hour: '2-digit', minute: '2-digit' }) : '');
}
function syncBox() {
  const cfg = syncCfg();
  if (cfg) return h('div', { class: 'form' }, h('p', {}, `Bu cihaz ${cfg.repo} deposuna bağlı.`), h('div', { class: 'row' },
    h('button', { type: 'button', onclick: async e => { e.target.disabled = true; const ok = await sync(); toast(ok ? 'Eşitlendi.' : $('syncInfo').textContent); e.target.disabled = false; } }, 'Şimdi eşitle'),
    h('button', { type: 'button', onclick: () => { localStorage.removeItem('esitleme'); syncInfo(); settings(); toast('Bağlantı kesildi. Notların bu cihazda duruyor.'); } }, 'Bağlantıyı kes')));
  const repo = h('input', { placeholder: 'kullanıcı-adın/notlarim', autocapitalize: 'off', spellcheck: 'false' }), token = h('input', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' });
  return h('form', { class: 'form', onsubmit: async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button'), c = { repo: repo.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), token: token.value.trim() };
    if (!/^[\w.-]+\/[\w.-]+$/.test(c.repo)) { toast('Depoyu “kullanıcı-adın/depo-adı” biçiminde yaz.'); return repo.focus(); }
    if (!c.token) return token.focus();
    btn.disabled = true;
    try {
      const r = await (await gh('', { cfg: c })).json();
      if (!r.private) throw syncErr('Bu depo herkese açık. Notların için özel (Private) bir depo kullan.');
      localStorage.setItem('esitleme', JSON.stringify(c));
      const ok = await sync();
      settings();
      toast(ok ? 'Bağlandı, notların eşitlendi.' : $('syncInfo').textContent);
    } catch (x) { toast(x.status || !(x instanceof TypeError) ? x.message : 'GitHub’a ulaşılamadı. İnternetini kontrol et.'); btn.disabled = false; }
  } }, h('label', {}, 'Özel depo', repo), h('label', {}, 'Anahtar', token), h('div', {}, h('button', {}, 'Bağla')));
}

// ---------- Örnek ----------
async function seed() {
  const S = 'ornek-yusuf', rows = [['sources', { id: S, type: 'sure', title: 'Yusuf Suresi (örnek)', author: 'Kendi tefsirinle karşılaştır', created: 1, updated: 1 }]];
  let n = 0;
  const add = (id, type, text, note, loc, more) => rows.push(['cards', { id: 'ornek-' + id, sourceId: S, type, text, note, loc, parentId: null, created: ++n, updated: 1, ...more }]);
  const inside = id => ({ parentId: 'ornek-' + id });
  add('sabir', 'kavram', 'Sabır', 'Surenin başından sonuna uzanan ana kavramlardan biri.', '');
  add('cemil', 'kavram', 'Sabr-ı cemîl', 'Güzel sabır. Hz. Yakub iki ayrı yerde bu ifadeyi kullanır.', '18, 83', inside('sabir'));
  add('sikayet', 'arastir', 'Üzüntüyü Allah’a açmak sabra aykırı mı?', '', '86', inside('cemil'));
  add('yakub', 'kisi', 'Hz. Yakub', 'Hz. Yusuf’un babası', '');
  add('yusuf', 'kisi', 'Hz. Yusuf', 'Rüyası sureyi başlatan olaydır', '4', inside('yakub'));
  add('bunyamin', 'kisi', 'Bünyamin', 'Adı ayette geçmez, tefsirlerde verilir', '', { ...inside('yakub'), links: [{ to: 'ornek-yusuf', label: 'öz kardeşi' }] });
  add('kasas', 'kavram', 'Ahsenü’l-kasas', 'Kıssaların en güzeli', '3');
  [['Yusuf rüyasını babasına anlatır', 'On bir yıldız, güneş ve ay', '4-6', 'Çocukluğu'], ['Kardeşleri onu kuyuya bırakır', '', '15', ''],
    ['Mısır’da satılır', '', '19-21', ''], ['Zindana girer', '', '35', ''], ['Kralın rüyasını yorumlar', 'Yedi bolluk, yedi kıtlık yılı', '43-49', ''],
    ['Hazinelerin başına geçer', '', '54-56', ''], ['Ailesi Mısır’da bir araya gelir', '', '99-100', '']]
    .forEach(([t, d, l, w], i) => add('olay' + i, 'olay', t, d, l, { when: w, order: i + 1 }));
  add('ruyalar', 'tablo', 'Suredeki rüyalar', '', '', { rows: [['Kim gördü', 'Ne gördü', 'Ayet'], ['Hz. Yusuf', 'On bir yıldız, güneş ve ay', '4'], ['Zindandaki iki genç', 'Şarap sıkmak; başının üstünde ekmek taşımak', '36'], ['Kral', 'Yedi semiz, yedi zayıf inek; yedi yeşil, diğerleri kuru başak', '43']] });
  await write(rows);
}

// ---------- Ayarlar ----------
const THEMES = { '': 'Otomatik', beyaz: 'Beyaz', krem: 'Krem', yesil: 'Yeşil', mavi: 'Mavi', gul: 'Gül', mor: 'Mor', turkuaz: 'Turkuaz', gri: 'Gri', gece: 'Gece', lacivert: 'Lacivert' };
const mainTheme = () => localStorage.getItem('tema') || '';
function applyTheme(own) { // kaynağın kendi rengi yoksa genel ayar geçerli
  const k = THEMES[own] && own || mainTheme();
  if (THEMES[k] && k) document.documentElement.dataset.theme = k; else delete document.documentElement.dataset.theme;
}
applyTheme();
const swatches = (now, none, pick) => Object.entries(THEMES).map(([k, n]) => h('button', { type: 'button', 'data-theme': k || null, 'aria-pressed': String(k === now), onclick: () => pick(k) }, k ? n : none));
function settings() {
  const last = +localStorage.getItem('yedek'), langSel = h('select', { onchange: e => localStorage.setItem('dil', e.target.value) }, Object.entries(LANGS).map(([k, n]) => h('option', { value: k, selected: k === lang() }, n)));
  $('setDlg').replaceChildren(h('div', { class: 'form' },
    h('h2', {}, 'Genel renk'), h('p', { class: 'cap' }, 'Bir kaynağa ayrı renk vermek için onun sayfasında Düzenle’ye bas.'),
    h('div', { class: 'swatches' }, swatches(mainTheme(), 'Otomatik', k => { localStorage.setItem('tema', k); render(); settings(); })),
    h('label', {}, 'Fotoğraftan yazı çıkarma dili', langSel),
    h('h2', {}, 'Telefon ve bilgisayarı eşitle'), syncBox(),
    h('h2', {}, 'Yedek'),
    h('p', {}, 'Notların bu tarayıcıda kayıtlı. ' + (last ? 'Son yedek: ' + new Date(last).toLocaleDateString('tr') + '.' : 'Henüz yedek almadın.')),
    h('div', { class: 'row' }, h('button', { onclick: exportAll }, 'Yedek al'), h('button', { onclick: () => $('importFile').click() }, 'Yedek yükle')),
    h('div', { class: 'foot' }, h('span'), h('button', { class: 'primary', onclick: () => $('setDlg').close() }, 'Tamam'))));
  if (!$('setDlg').open) $('setDlg').showModal();
}

// ---------- Başlangıç ----------
const CAP = ['capText', 'capNote', 'capLoc'];
const draft = () => localStorage.setItem('taslak', JSON.stringify(CAP.map(i => $(i).value)));
const openCapture = () => { $('capture').classList.add('open'); capLabel(); };
const closeCapture = () => { $('capture').classList.remove('open'); capLabel(); };
$('capture').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('capText').value.trim();
  if (!text) return $('capText').focus();
  const c = { id: uid(), sourceId: st.cur, type: st.type, text, note: $('capNote').value.trim(), loc: $('capLoc').value.trim(), parentId: into()?.id || null, created: Date.now() };
  if (c.type === 'olay') c.order = nextOrder(st.cur);
  if (!await save('cards', c)) return data.cards.delete(c.id); // yazı kutuda kalır
  $('capText').value = $('capNote').value = '';
  draft();
  st.closed = st.closed.filter(k => ![c.sourceId + ':' + c.type, c.parentId, 'm:' + c.parentId].includes(k));
  render();
  if (c.type === 'tablo') return editCard(c.id);
  $('capText').focus();
  toast('Kaydedildi.', 'Notu aç', () => editCard(c.id));
});
$('capture').addEventListener('focusin', openCapture);
$('capture').addEventListener('input', draft);
$('capture').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('capture').requestSubmit(); }
  if (e.key === 'Escape') { document.activeElement.blur(); closeCapture(); }
});
document.addEventListener('pointerdown', e => { if (!e.target.closest('#capture, #toast') && !$('capText').value.trim() && !$('capNote').value.trim()) closeCapture(); });
$('capPhoto').onclick = () => $('capFile').click();
$('capFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const btn = $('capPhoto');
  btn.disabled = true;
  try {
    const text = await readText(await shrink(f), m => { btn.textContent = m; });
    if (text) { openCapture(); $('capText').value = [$('capText').value.trim(), text].filter(Boolean).join('\n'); draft(); toast('Yazı kutuya kondu. İstemediğin yerleri silip Ekle’ye bas.'); }
  } catch { toast('Bu fotoğraf açılamadı.'); }
  btn.disabled = false; btn.textContent = 'Fotoğraftan yaz';
};
$('searchBtn').onclick = () => { const s = $('search'); s.hidden = !s.hidden; if (s.hidden) { s.value = st.q = ''; renderView(); } else s.focus(); };
$('search').addEventListener('input', e => { st.q = e.target.value.trim(); renderView(); });
$('newSource').onclick = () => editSource();
$('editSource').onclick = () => editSource(data.sources.get(st.cur));
$('settings').onclick = settings;
$('openSide').onclick = () => document.body.classList.add('side-open');
$('importFile').onchange = async e => { const f = e.target.files[0]; if (f) { $('setDlg').close(); await importAll(f); } e.target.value = ''; };
let stale = false;
const refresh = async () => { stale = false; await loadAll(); render(); };
const dialogs = [...document.querySelectorAll('dialog')];
for (const d of dialogs) d.addEventListener('pointerdown', e => { const r = d.getBoundingClientRect(); if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) d.close(); });
$('cardDlg').addEventListener('close', async () => { await flush(); if (stale) await refresh(); else render(); });
document.addEventListener('visibilitychange', async () => { if (document.hidden) await flush(); if (db) sync(); });
addEventListener('online', () => { if (db) sync(); });
setInterval(() => { if (db && !document.hidden) sync(); }, 180000);
addEventListener('pagehide', flush);
if (channel) channel.onmessage = () => { if (dialogs.some(d => d.open)) stale = true; else refresh(); };

(async () => {
  try {
    db = await openDb();
    await loadAll();
    if (!data.sources.size) await seed();
    JSON.parse(localStorage.getItem('taslak') || '[]').forEach((v, i) => { $(CAP[i]).value = v; });
    if (matchMedia('(max-width: 760px)').matches) document.body.classList.add('side-open'); // telefonda önce kitaplık
    render();
    syncInfo(); sync();
    navigator.storage?.persist?.();
  } catch (e) {
    console.error(e);
    document.body.classList.remove('side-open');
    $('title').textContent = 'Notlar açılamadı';
    $('subtitle').textContent = 'Tarayıcı bu sayfanın cihaza kayıt yapmasına izin vermiyor. Gizli pencerede olmadığından emin ol.';
  }
  if (location.protocol.startsWith('http') && 'serviceWorker' in navigator) {
    document.head.append(h('link', { rel: 'manifest', href: 'manifest.webmanifest' }), h('link', { rel: 'apple-touch-icon', href: 'icon-192.png' }));
    navigator.serviceWorker.register('sw.js').catch(console.error);
  }
})();
