'use strict';
// PDF ve e-kitap (EPUB) okuyucu. Altı çizilen yerler, "mark" alanı olan sıradan notlardır:
//   PDF:  { p: sayfa, r: [[x, y, en, boy], ...] }  (sayfaya oranla 0-1)
//   EPUB: { c: bölüm, s: başlangıç, e: bitiş }     (bölüm metnindeki harf sırası)
// r / s,e yoksa not sayfanın ya da bölümün geneline aittir.

// ---------- Dosyaların durduğu yer ----------
const FILE_REF = /^[0-9a-f]{64}\.(pdf|epub)$/, MAX_SYNC = 25e6;
const okFile = f => FILE_REF.test(f?.ref) && typeof f.name === 'string' && Number.isFinite(f.size);
const okMark = m => {
  if (!m || typeof m !== 'object') return false;
  if (Number.isInteger(m.p)) return !m.r || (Array.isArray(m.r) && m.r.every(q => Array.isArray(q) && q.length === 4 && q.every(Number.isFinite)));
  return Number.isInteger(m.c) && (m.s == null || (Number.isInteger(m.s) && Number.isInteger(m.e)));
};
let filesDb;
const fileStore = async (mode, act) => {
  filesDb ||= new Promise((ok, no) => {
    const r = indexedDB.open('okuma-dosyalar', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => ok(r.result); r.onerror = () => { filesDb = null; no(r.error); };
  });
  const d = await filesDb;
  return new Promise((ok, no) => { const t = d.transaction('files', mode), r = act(t.objectStore('files')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); });
};
const fileGet = ref => fileStore('readonly', s => s.get(ref));
const filePut = (ref, blob) => fileStore('readwrite', s => s.put(blob, ref));
function dropFile(ref) { // başka kaynak kullanmıyorsa cihazdan sil
  if (![...data.sources.values()].some(s => s.file?.ref === ref)) fileStore('readwrite', s => s.delete(ref)).catch(console.error);
}
const filePicker = done => h('input', { type: 'file', accept: '.pdf,.epub,application/pdf,application/epub+zip', hidden: true, onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (f) done(f); } });

async function addFile(s, file) {
  try {
    const buf = await file.arrayBuffer(), head = new TextDecoder('latin1').decode(buf.slice(0, 1024));
    const kind = head.includes('%PDF-') ? 'pdf' : head.startsWith('PK') && /\.epub$/i.test(file.name) ? 'epub' : null;
    if (!kind) return toast('Bu dosya açılamıyor. Yalnızca PDF ve EPUB eklenebilir.');
    const ref = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join('') + '.' + kind;
    await filePut(ref, new Blob([buf]));
    const now = data.sources.get(s.id) || s, old = now.file?.ref;
    if (old !== ref) now.file = { ref, name: file.name, size: file.size };
    await save('sources', now);
    if (old && old !== ref) dropFile(old);
    render();
    toast(file.size > MAX_SYNC && syncCfg() ? 'Eklendi. Dosya 25 MB’tan büyük, yalnızca bu cihazda kalır.' : 'Dosya eklendi');
    if (kind === 'pdf') loadPdf().catch(() => {}); // internetsiz de açılsın diye okuyucuyu şimdiden indir
  } catch (e) { console.error(e); toast('Dosya kaydedilemedi. Cihazda yer kalmamış olabilir.'); }
}

// Eşitleme: kitap dosyası özel depoda files/ altında durur, öbür cihaz onu kitabı ilk açışta indirir.
const giveUp = new Set();
async function sendFiles(tree) {
  for (const s of sources()) {
    const f = s.file;
    if (!f || f.size > MAX_SYNC || tree.has('files/' + f.ref) || giveUp.has(f.ref)) continue;
    const blob = await fileGet(f.ref);
    if (!blob) continue;
    syncInfo('Kitap gönderiliyor…');
    await gh('/contents/files/' + f.ref, { method: 'PUT', body: { message: 'Kitap', content: await toDataUrl(blob) } }).catch(e => {
      if (e.status !== 422 && e.status !== 413) throw e;
      giveUp.add(f.ref); // zaten var ya da GitHub için fazla büyük
    });
  }
}
async function fetchBook(f) {
  if (!syncCfg()) return null;
  const tree = (await (await gh('/git/trees/HEAD?recursive=1')).json()).tree, hit = tree.find(x => x.path === 'files/' + f.ref);
  if (!hit) return null;
  const blob = await (await gh('/git/blobs/' + hit.sha, { raw: true })).blob();
  await filePut(f.ref, blob);
  return blob;
}

// ---------- PDF programı ----------
// İlk kullanımda iner, içeriği doğrulanır ve cihazda saklanır.
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
let pdfLib;
const loadPdf = () => pdfLib ||= (async () => {
  const get = async (path, integrity) => {
    const box = 'caches' in window ? await caches.open('okuma-okuyucu') : null, url = PDFJS + path;
    let r = await box?.match(url);
    if (!r) { r = await fetch(url, { integrity }); if (!r.ok) throw new Error('pdf.js ' + r.status); await box?.put(url, r.clone()); }
    return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'text/javascript' }));
  };
  const [lib, worker] = await Promise.all([get('legacy/build/pdf.min.mjs', 'sha256-ROxvARAn7nd5E4a2bBSHal/CniC/BDPAfGcm//chK3I='), get('legacy/build/pdf.worker.min.mjs', 'sha256-vYiAUXiibHKduMAQeltjDLkA7AcPTYx1KaPkVTCv1B0=')]);
  const m = await import(lib);
  m.GlobalWorkerOptions.workerSrc = worker;
  return m;
})().catch(e => { pdfLib = null; throw e; });

// ---------- Okuyucu penceresi ----------
let RD = null; // açık kitap
const HL = { alinti: '#ffd23f', kavram: '#5fd0b8', arastir: '#ffa95e' };
const hlOf = c => '--h:' + (HL[c.type] || '#b9a5f5');
const marksOf = test => cardsOf(RD.s.id).filter(c => c.mark && test(c.mark));

async function openReader(s, mark) {
  const dlg = $('reader');
  if (dlg.open && RD?.s.id === s.id) { if (mark) RD.jump?.(mark, true); return; }
  if (RD) await endReader();
  const run = RD = { s, z: +localStorage.getItem('okuyucu') || 1, clean: [], ref: s.file.ref };
  const body = run.body = h('div', { class: 'rbody', tabindex: 0 }, h('p', { class: 'empty' }, 'Kitap açılıyor…'));
  run.where = h('div', { class: 'rwhere' });
  const zoom = k => () => { run.z = clamp(run.z * k, .6, 3); localStorage.setItem('okuyucu', run.z); run.resize?.(); };
  run.bar = h('div', { class: 'rbar', hidden: true },
    [['Altını çiz', () => mark_('alinti')], ['Not yaz', () => noteBox(run.picked)], ['Kavram', () => mark_('kavram')], ['Araştır', () => mark_('arastir')]].map(([n, f]) => h('button', { onpointerdown: e => e.preventDefault(), onclick: f }, n)));
  dlg.replaceChildren(h('div', { class: 'rtop' }, h('button', { class: 'plain', onclick: () => dlg.close() }, '‹ Notlar'), run.where, h('span', { class: 'grow' }),
    h('button', { class: 'plain', 'aria-label': 'Küçült', onclick: zoom(1 / 1.15) }, '−'), h('button', { class: 'plain', 'aria-label': 'Büyüt', onclick: zoom(1.15) }, '+'), h('button', { class: 'plain strong', onclick: () => noteBox() }, 'Not al')), body, run.bar);
  dlg.showModal(); body.focus();
  const fail = t => { if (RD === run) body.replaceChildren(h('p', { class: 'empty' }, t)); };
  try {
    let blob = await fileGet(s.file.ref);
    if (!blob) { fail('Kitap bu cihaza indiriliyor…'); blob = await fetchBook(s.file); }
    if (RD !== run) return;
    if (!blob) return fail(`“${s.file.name}” bu cihazda yok. Eklediğin cihazda bir kez eşitle ya da kitaplıkta kaynağa basılı tutup Düzenle’den dosyayı burada da ekle.`);
    const buf = await blob.arrayBuffer();
    await (s.file.ref.endsWith('.pdf') ? pdfView : epubView)(run, buf);
    if (RD !== run) return;
    run.jump(mark || s.file.at || (run.pages ? { p: 1 } : { c: 0 }), !!mark);
  } catch (e) {
    console.error(e);
    fail(e.name === 'PasswordException' ? 'Bu PDF şifreli, açılamıyor.' : e.say || (e.status ? e.message : navigator.onLine ? 'Bu dosya açılamadı. Bozuk ya da desteklenmeyen bir dosya olabilir.' : 'Kitabı ilk kez açmak için internet gerekiyor.'));
  }
}
async function savePlace() { // kalınan yer kaynakla birlikte öbür cihaza da gider
  const at = RD?.place?.(), s = RD && data.sources.get(RD.s.id);
  if (!at || s?.file?.ref !== RD.ref || JSON.stringify(s.file.at) === JSON.stringify(at)) return;
  s.file = { ...s.file, at };
  await save('sources', s);
}
async function endReader() {
  const run = RD;
  if (!run) return;
  const saved = savePlace().catch(console.error); // yer, pencere boşalmadan okunur
  RD = null;
  run.clean.forEach(f => f());
  if (!$('reader').open) $('reader').replaceChildren();
  await saved;
}
document.addEventListener('visibilitychange', () => { if (document.hidden && RD) savePlace(); });

// Seçilen yazı
const tidy = t => t.replace(/(\p{L})[-\u00ad]\s*\n\s*(\p{Ll})/gu, '$1$2').replace(/\s+/g, ' ').trim();
let pickTimer;
document.addEventListener('selectionchange', () => {
  const run = RD;
  if (!run?.pick) return;
  clearTimeout(pickTimer);
  const sel = getSelection(), rg = sel.rangeCount && !sel.isCollapsed && sel.getRangeAt(0);
  if (rg && run.body.contains(rg.commonAncestorContainer) && sel.toString().trim()) pickTimer = setTimeout(() => { // seçim oturunca hesapla
    if (RD !== run || !rg.startContainer.isConnected) return;
    const p = run.pick(rg);
    if (p) { run.picked = p; run.bar.hidden = false; }
  }, 120);
  else pickTimer = setTimeout(() => { run.bar.hidden = true; }, 250);
});
async function addMark(type, p, note = '') {
  const run = RD, c = { id: uid(), sourceId: run.s.id, type, text: p.text, note, loc: p.loc, parentId: null, created: Date.now(), mark: p.mark };
  if (!await save('cards', c)) { data.cards.delete(c.id); return null; }
  getSelection().removeAllRanges();
  run.bar.hidden = true;
  run.paint?.();
  return c;
}
async function mark_(type) { if (RD?.picked && await addMark(type, RD.picked)) toast({ alinti: 'Alıntılara eklendi', kavram: 'Kavramlara eklendi', arastir: 'Araştırılacaklara eklendi' }[type]); }
function noteBox(picked) {
  const run = RD, dlg = $('noteDlg'), spot = picked || run.spot?.();
  if (!spot) return;
  const box = h('textarea', { rows: 4, dir: 'auto', placeholder: picked ? 'Bu cümle için notun' : 'Notun', 'aria-label': 'Notun' });
  const ocr = !picked && run.shot && h('button', { type: 'button', class: 'plain', onclick: async e => {
    const btn = e.currentTarget, img = run.shot();
    if (!img) return;
    btn.disabled = true;
    const t = await readText(img, m => { btn.textContent = m; });
    btn.disabled = false; btn.textContent = 'Sayfanın yazısını al';
    if (t) box.value = [box.value.trim(), t].filter(Boolean).join('\n');
  } }, 'Sayfanın yazısını al');
  dlg.replaceChildren(h('form', { class: 'form', onsubmit: async e => {
    e.preventDefault();
    const v = box.value.trim();
    if (!v && !picked) return box.focus();
    if (await (picked ? addMark('alinti', picked, v) : addMark('not', { ...spot, text: v }))) { dlg.close(); toast('Kaydedildi'); }
  } }, h('p', { class: 'cap' }, spot.mark.p ? `Sayfa ${spot.loc}` : spot.loc), picked && h('blockquote', { dir: 'auto' }, short(picked.text, 220)), box,
    h('div', { class: 'foot' }, ocr || h('span'), h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Vazgeç'), h('button', { class: 'primary' }, 'Kaydet')))));
  dlg.showModal();
  if (touch.matches) dlg.focus(); else box.focus();
}

// ---------- PDF ----------
async function pdfView(run, buf) {
  const lib = await loadPdf(), task = lib.getDocument({ data: buf, isEvalSupported: false, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + 'standard_fonts/' });
  run.clean.push(() => task.destroy());
  const doc = await task.promise;
  if (RD !== run) return;
  const first = (await doc.getPage(1)).getViewport({ scale: 1 }), { body } = run;
  const wide = () => Math.round(Math.min(body.clientWidth - (phone.matches ? 0 : 40), 900) * run.z);
  const pages = run.pages = Array.from({ length: doc.numPages }, (_, i) => ({ n: i + 1, ratio: first.height / first.width, el: h('div', { class: 'rpage', 'data-n': i + 1 }) }));
  const size = pg => { const w = wide(); pg.el.style.width = w + 'px'; pg.el.style.height = Math.round(w * pg.ratio) + 'px'; };
  pages.forEach(size);
  const num = h('input', { inputmode: 'numeric', 'aria-label': 'Sayfa numarası', onchange: e => { const n = clamp(parseInt(e.target.value, 10) || 1, 1, pages.length); e.target.blur(); run.jump({ p: n }); }, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); } });
  run.where.replaceChildren(num, h('span', {}, '/ ' + pages.length));

  let told = false;
  const paintPage = pg => {
    pg.el.querySelectorAll('.hl').forEach(x => x.remove());
    if (pg.w) for (const c of marksOf(m => m.p === pg.n && m.r)) for (const [x, y, w, ht] of c.mark.r)
      pg.el.append(h('div', { class: 'hl', 'data-id': c.id, style: `${hlOf(c)};left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${ht * 100}%` }));
  };
  run.paint = () => pages.forEach(paintPage);
  const wipe = pg => { pg.job?.cancel(); pg.job = null; pg.w = 0; pg.turn = (pg.turn || 0) + 1; pg.el.replaceChildren(); };
  const draw = async pg => {
    const w = wide();
    if (pg.w === w) return;
    wipe(pg); pg.w = w;
    const turn = pg.turn, live = () => RD === run && pg.turn === turn;
    try {
      const page = await doc.getPage(pg.n); if (!live()) return;
      const one = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: w / one.width });
      if (Math.abs(pg.ratio - one.height / one.width) > .001) { const at = run.place(); pg.ratio = one.height / one.width; size(pg); if (at.p > pg.n) run.jump(at); }
      const k = Math.min(devicePixelRatio || 1, 2.5, Math.sqrt(12e6 / (vp.width * vp.height))), cv = h('canvas', { width: Math.floor(vp.width * k), height: Math.floor(vp.height * k) });
      pg.el.append(cv);
      pg.job = page.render({ canvasContext: cv.getContext('2d'), viewport: vp, transform: [k, 0, 0, k, 0, 0] });
      await pg.job.promise; if (!live()) return;
      const content = await page.getTextContent(); if (!live()) return;
      const layer = h('div', { class: 'tl', style: `--scale-factor:${vp.scale}` });
      await new lib.TextLayer({ textContentSource: content, container: layer, viewport: vp }).render(); if (!live()) return;
      layer.append(h('div', { class: 'tl-end' }));
      pg.el.append(layer);
      paintPage(pg);
      if (!told && !content.items.some(i => i.str?.trim()) && pg.n === run.place().p) { told = true; toast('Bu sayfa taranmış bir resim, yazısı seçilemez. “Not al” ile sayfaya not yazabilirsin.'); }
    } catch (e) { if (e.name !== 'RenderingCancelledException' && live()) console.error(e); }
  };
  const near = new Set(), io = new IntersectionObserver(es => { for (const e of es) { const pg = pages[e.target.dataset.n - 1]; if (e.isIntersecting) { near.add(pg); draw(pg); } else { near.delete(pg); wipe(pg); } } }, { root: body, rootMargin: '70% 0px' });
  run.clean.push(() => io.disconnect());

  const cur = () => { // ekranın üst üçte birindeki sayfa
    const y = body.scrollTop + body.clientHeight / 3;
    let a = 0, b = pages.length - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (pages[m].el.offsetTop <= y) a = m; else b = m - 1; }
    return pages[a];
  };
  run.place = () => { if (!body.clientHeight) return run.last; const pg = cur(); return run.last = { p: pg.n, f: Math.round((body.scrollTop - pg.el.offsetTop) / pg.el.offsetHeight * 1000) / 1000 }; };
  run.jump = (m, show) => {
    const pg = pages[clamp(m.p || 1, 1, pages.length) - 1], y = m.r ? m.r[0][1] : null;
    body.scrollTop = pg.el.offsetTop + (y != null ? y * pg.el.offsetHeight - body.clientHeight / 3 : show ? 0 : (m.f || 0) * pg.el.offsetHeight);
    tick();
  };
  const tick = () => { run.place(); if (document.activeElement !== num) num.value = cur().n; };
  body.onscroll = tick;
  let from;
  run.resize = () => { from ||= run.place(); pages.forEach(size); run.jump(from); from = null; near.forEach(draw); };
  let lastW = body.clientWidth;
  const ro = new ResizeObserver(() => { if (body.clientWidth && Math.abs(body.clientWidth - lastW) > 2) { lastW = body.clientWidth; run.resize(); } });
  run.clean.push(() => ro.disconnect());
  run.spot = () => ({ loc: String(cur().n), mark: { p: cur().n } });
  run.shot = () => cur().el.querySelector('canvas')?.toDataURL('image/jpeg', .9);
  run.pick = rg => {
    const el = (rg.startContainer.nodeType === 1 ? rg.startContainer : rg.startContainer.parentElement).closest('.rpage');
    if (!el) return null;
    const b = el.getBoundingClientRect(), lines = [];
    for (const r of rg.getClientRects()) { // aynı satırdaki parçaları birleştir
      if (r.width < 2 || r.height < 2 || r.height > b.height / 3 || r.top < b.top - 2 || r.bottom > b.bottom + 2) continue;
      const l = lines.at(-1);
      if (l && Math.abs((l.t + l.b) / 2 - (r.top + r.bottom) / 2) < r.height / 2 && r.left - l.r < r.height * 2 && l.l - r.right < r.height * 2) { l.l = Math.min(l.l, r.left); l.r = Math.max(l.r, r.right); l.t = Math.min(l.t, r.top); l.b = Math.max(l.b, r.bottom); }
      else lines.push({ l: r.left, r: r.right, t: r.top, b: r.bottom });
    }
    const f = v => Math.round(v * 1e5) / 1e5, text = tidy(getSelection().toString());
    if (!lines.length || !text) return null;
    return { text, loc: el.dataset.n, mark: { p: +el.dataset.n, r: lines.map(l => [f((l.l - b.left) / b.width), f((l.t - b.top) / b.height), f((l.r - l.l) / b.width), f((l.b - l.t) / b.height)]) } };
  };
  body.onpointerdown = e => e.target.closest('.tl')?.classList.add('selecting');
  body.onpointerup = body.onpointercancel = () => body.querySelectorAll('.selecting').forEach(x => x.classList.remove('selecting'));
  body.onclick = e => {
    if (!getSelection().isCollapsed) return;
    const hit = [...body.querySelectorAll('.hl')].find(x => { const r = x.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    if (hit) editCard(hit.dataset.id);
  };
  body.classList.add('pdf');
  body.replaceChildren(...pages.map(p => p.el));
  pages.forEach(p => io.observe(p.el)); ro.observe(body);
}

// ---------- EPUB ----------
async function unzip(buf) {
  const v = new DataView(buf), dec = new TextDecoder(), files = new Map();
  let i = buf.byteLength - 22;
  while (i >= 0 && v.getUint32(i, true) !== 0x06054b50) i--;
  if (i < 0) throw new Error('zip');
  for (let n = v.getUint16(i + 10, true), p = v.getUint32(i + 16, true); n--;) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('zip');
    const len = v.getUint16(p + 28, true);
    files.set(dec.decode(new Uint8Array(buf, p + 46, len)), { how: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  const blob = async (name, type) => {
    const f = files.get(name); if (!f) return null;
    const at = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), raw = new Blob([new Uint8Array(buf, at, f.size)], { type });
    return f.how ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw')), { headers: { 'Content-Type': type || 'application/octet-stream' } }).blob() : raw;
  };
  return { blob, text: async name => (await blob(name))?.text() };
}
// Kitabın içindeki sayfalar olduğu gibi gösterilmez: yalnızca bu etiketler, niteliksiz olarak yeniden kurulur.
const EPUB_TAGS = new Set('p h1 h2 h3 h4 h5 h6 em i b strong u s small sub sup blockquote q cite ul ol li dl dt dd br hr table thead tbody tfoot tr td th caption figure figcaption pre code div section article aside span ruby rt rp'.split(' '));
const EPUB_SKIP = new Set('script style head title iframe object embed form input button select textarea audio video link meta template noscript'.split(' '));
const IMG_TYPE = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
async function epubView(run, buf) {
  const zip = await unzip(buf), xml = t => new DOMParser().parseFromString(t || '', 'application/xml');
  const all = (d, name) => [...d.getElementsByTagNameNS('*', name)];
  const path = (href, base) => { try { return decodeURIComponent(new URL(href, 'http://x/' + base.split('/').map(encodeURIComponent).join('/')).pathname.slice(1)); } catch { return ''; } };
  if (/\.x?html/i.test(await zip.text('META-INF/encryption.xml') || '')) throw Object.assign(new Error('drm'), { say: 'Bu e-kitap kopya korumalı (DRM), burada açılamaz.' });
  const opf = all(xml(await zip.text('META-INF/container.xml')), 'rootfile')[0]?.getAttribute('full-path'), pkg = xml(await zip.text(opf));
  const items = new Map(all(pkg, 'item').map(i => [i.getAttribute('id'), { path: path(i.getAttribute('href'), opf), prop: i.getAttribute('properties') || '', type: i.getAttribute('media-type') || '' }]));
  const spine = all(pkg, 'itemref').map(i => items.get(i.getAttribute('idref'))?.path).filter(Boolean);
  if (!spine.length) throw new Error('epub');
  const names = new Map(), nav = [...items.values()].find(i => i.prop.split(' ').includes('nav')), ncx = [...items.values()].find(i => i.type === 'application/x-dtbncx+xml');
  const name = (href, base, t) => { const p = path(href, base); if (t?.trim() && !names.has(p)) names.set(p, t.replace(/\s+/g, ' ').trim()); };
  if (nav) for (const a of all(xml(await zip.text(nav.path)), 'a')) name(a.getAttribute('href') || '', nav.path, a.textContent);
  if (!names.size && ncx) for (const p of all(xml(await zip.text(ncx.path)), 'navPoint')) name(all(p, 'content')[0]?.getAttribute('src') || '', ncx.path, all(p, 'text')[0]?.textContent);
  if (RD !== run) return;

  const { body } = run, urls = [], pageEl = h('article', { class: 'rtext' }), label = i => `${i + 1}. bölüm`;
  run.clean.push(() => urls.forEach(u => URL.revokeObjectURL(u)));
  const pick = h('select', { 'aria-label': 'Bölüm', onchange: e => { e.target.blur(); run.jump({ c: +e.target.value }); } }, spine.map((p, i) => h('option', { value: i }, short(names.get(p) || label(i), 48))));
  run.where.replaceChildren(pick);
  const build = async (node, base) => {
    const out = [];
    for (const n of node.childNodes) {
      if (n.nodeType === 3 || n.nodeType === 4) { out.push(document.createTextNode(n.data)); continue; }
      if (n.nodeType !== 1) continue;
      const tag = n.localName.toLowerCase();
      if (EPUB_SKIP.has(tag)) continue;
      if (tag === 'img' || tag === 'image') {
        const p = path(n.getAttribute('src') || n.getAttribute('href') || n.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '', base), type = IMG_TYPE[p.split('.').pop().toLowerCase()], b = type && await zip.blob(p, type);
        if (b) { const u = URL.createObjectURL(b); urls.push(u); out.push(h('img', { src: u, alt: n.getAttribute('alt') || '' })); }
        continue;
      }
      const kids = await build(n, base);
      if (!EPUB_TAGS.has(tag)) { out.push(...kids); continue; }
      const dir = n.getAttribute('dir');
      out.push(h(tag, { dir: /^(rtl|ltr)$/.test(dir) ? dir : null }, kids));
    }
    return out;
  };
  const wrap = c => {
    const walk = document.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT), hits = [];
    for (let at = 0, n; (n = walk.nextNode()); at += n.length) { const a = Math.max(c.mark.s - at, 0), b = Math.min(c.mark.e - at, n.length); if (a < b) hits.push([n, a, b]); }
    for (let [n, a, b] of hits) { if (!n.data.slice(a, b).trim()) continue; if (b < n.length) n.splitText(b); if (a) n = n.splitText(a); const m = h('mark', { 'data-id': c.id, style: hlOf(c) }); n.replaceWith(m); m.append(n); }
  };
  let at = -1;
  run.paint = () => {
    pageEl.querySelectorAll('mark').forEach(m => m.replaceWith(...m.childNodes));
    pageEl.normalize();
    marksOf(m => m.c === at && m.s != null).forEach(wrap);
  };
  const frac = () => body.scrollTop / Math.max(1, body.scrollHeight - body.clientHeight);
  run.jump = async (m, show) => {
    const c = clamp(m.c || 0, 0, spine.length - 1), id = run.turn = (run.turn || 0) + 1;
    if (c !== at) {
      const t = await zip.text(spine[c]) || '';
      let d = new DOMParser().parseFromString(t, 'application/xhtml+xml');
      if (d.getElementsByTagName('parsererror').length) d = new DOMParser().parseFromString(t, 'text/html');
      const kids = await build(all(d, 'body')[0] || d, spine[c]);
      if (RD !== run || run.turn !== id) return;
      at = c; pick.value = c;
      pageEl.replaceChildren(...kids);
      run.paint();
      body.replaceChildren(pageEl, h('div', { class: 'rnext' }, c > 0 ? h('button', { onclick: () => run.jump({ c: c - 1 }) }, '‹ Önceki bölüm') : h('span'), c < spine.length - 1 && h('button', { class: 'primary', onclick: () => run.jump({ c: c + 1 }) }, 'Sonraki bölüm ›')));
      enter(pageEl);
    }
    const hit = show && m.s != null && [...pageEl.querySelectorAll('mark')].find(x => marksOf(k => k.c === c && k.s === m.s).some(k => k.id === x.dataset.id));
    if (hit) hit.scrollIntoView({ block: 'center' }); else body.scrollTop = (m.f || 0) * (body.scrollHeight - body.clientHeight);
  };
  body.onscroll = () => run.place();
  run.place = () => at < 0 || !body.clientHeight ? run.last : run.last = { c: at, f: Math.round(frac() * 1000) / 1000 };
  run.resize = () => { const f = frac(); pageEl.style.fontSize = 1.12 * run.z + 'rem'; body.scrollTop = f * (body.scrollHeight - body.clientHeight); };
  pageEl.style.fontSize = 1.12 * run.z + 'rem';
  run.spot = () => ({ loc: label(at), mark: { c: at } });
  run.pick = rg => {
    if (!pageEl.contains(rg.commonAncestorContainer)) return null;
    const pre = document.createRange();
    pre.selectNodeContents(pageEl); pre.setEnd(rg.startContainer, rg.startOffset);
    const s = pre.toString().length, e = s + rg.toString().length, text = tidy(getSelection().toString());
    return text && e > s ? { text, loc: label(at), mark: { c: at, s, e } } : null;
  };
  body.onclick = e => { const m = e.target.closest('mark'); if (m && getSelection().isCollapsed) editCard(m.dataset.id); };
}
