/* 楽譜の写真・画像・PDFを読む。kyoku.js のあとに読み込む。
   使い方: const song = await Kyoku.readImage(file か [file, file…], ({step, p, text}) => …)
   Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0 */
{
const here = new URL('.', document.currentScript.src).href, PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const TEXT = { load: '読み取りの準備をしています', lines: '五線を探しています', staffs: '段をまとめています', notes: '音符を読んでいます' };
let worker, seq = 0;
const get = () => worker ??= new Worker(here + 'omr/worker.js', { type: 'module' });
// iPad や iPhone はメモリーの上限が低いので、分担せずに1つずつ進める
const lanes = () => navigator.maxTouchPoints > 1 || (navigator.hardwareConcurrency || 2) < 4 ? 1 : 2;
const opt = () => window.KYOKU_OMR_OPT;
const pixels = (src, w, h) => {
  const k = Math.min(1, 2600 / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height); c.width = c.height = 0; return { data: d.data.buffer, width: d.width, height: d.height };
};
async function pagesOf(f) {
  if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
    const lib = await import(PDFJS + 'pdf.min.mjs'); lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([`import "${PDFJS}pdf.worker.min.mjs"`], { type: 'text/javascript' }));
    const doc = await lib.getDocument({ data: await f.arrayBuffer(), cMapUrl: PDFJS + '../cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + '../standard_fonts/' }).promise, out = [];
    for (let i = 1; i <= Math.min(doc.numPages, 8); i++) { const p = await doc.getPage(i), v0 = p.getViewport({ scale: 1 }), v = p.getViewport({ scale: 2400 / Math.max(v0.width, v0.height) }), c = document.createElement('canvas'); c.width = v.width; c.height = v.height; await p.render({ canvasContext: c.getContext('2d'), viewport: v }).promise; out.push(pixels(c, c.width, c.height)); }
    return out;
  }
  const u = URL.createObjectURL(f), im = new Image(); im.src = u;
  try { await im.decode(); } catch { throw new Error('この画像は開けませんでした。JPEGかPNGの写真でお試しください。'); }
  const p = pixels(im, im.naturalWidth, im.naturalHeight); URL.revokeObjectURL(u); return [p];
}
const FAIL = {
  nostaff: '五線が見つかりませんでした。楽譜が画面いっぱいに入るように、明るい所でまっすぐ撮り直してください。',
  load: '読み取りの準備ができませんでした。通信を確認して、もう一度お試しください。',
  memory: 'この端末のメモリーが足りませんでした。ほかのアプリやタブを閉じて、1ページずつお試しください。',
  read: 'この楽譜は読み取れませんでした。1ページずつ、明るい所でまっすぐ撮った写真でお試しください。',
};
function run(pages, onProgress) {
  return new Promise((ok, ng) => {
    const w = get(), id = ++seq; let page = 0, last = '';
    const end = () => { w.removeEventListener('message', on); w.removeEventListener('error', bad); };
    const bad = () => { end(); worker?.terminate(); worker = null; ng(new Error(FAIL.memory)); };
    const on = ({ data: m }) => {
      if (m.type === 'progress') { if (m.step === 'lines' && last && last !== 'lines' && last !== 'load') page++; last = m.step; onProgress({ step: m.step, p: m.p, page, pages: pages.length, text: TEXT[m.step] + (pages.length > 1 && m.step !== 'load' ? `(${page + 1}/${pages.length}ページ)` : '') }); return; }
      if (m.id !== id) return; end();
      if (m.type === 'done') ok(m.xml); else { console.error(m.detail); const e = new Error(FAIL[m.code]); e.code = m.code; ng(e); }
    };
    w.addEventListener('message', on); w.addEventListener('error', bad);
    w.postMessage({ type: 'read', id, pages, lanes: lanes(), opt: opt() }, pages.map(p => p.data));
  });
}
/* 複数ページを1曲につなぐ */
function join(raws) {
  const a = raws[0]; for (const b of raws.slice(1)) {
    const at = a.end; b.tracks.forEach((t, i) => { const n = t.notes.map(x => ({ ...x, beat: x.beat + at })); a.tracks[i] ? a.tracks[i].notes.push(...n) : a.tracks.push({ ...t, notes: n }); });
    a.bars.push(...b.bars.map(x => x + at)); a.tempos.push(...b.tempos.map(t => ({ ...t, beat: t.beat + at }))); a.end += b.end; a.warnings.push(...b.warnings);
  }
  a.warnings = [...new Set(a.warnings)]; return a;
}
async function readImageRaw(files, onProgress = () => {}) {
  files = Array.isArray(files) || files instanceof FileList ? [...files] : [files];
  onProgress({ step: 'load', p: 0, page: 0, pages: files.length, text: TEXT.load });
  const pages = []; for (const f of files) pages.push(...await pagesOf(f));
  const xml = await run(pages, onProgress), raws = [];
  for (const x of xml) try { raws.push(Kyoku.parseMusicXML(x)); } catch {}
  if (!raws.length) throw new Error(FAIL.nostaff);
  const raw = join(raws); raw.kind = '楽譜の画像'; raw.title = '';
  raw.warnings.unshift('写真からの読み取りには、間違いが混ざることがあります。もとの楽譜と見比べてください。');
  return raw;
}
async function readImage(files, onProgress) {
  const raw = await readImageRaw(files, onProgress), f = Array.isArray(files) || files instanceof FileList ? files[0] : files;
  const s = Kyoku.build(raw, undefined, f.name); if (/^(image|img_?\d*|photo|写真)/i.test(s.title)) s.title = 'しゃしんの きょく'; s.warnings = raw.warnings; return s;
}
Object.assign(Kyoku, { readImage, readImageRaw, isImage: f => /^image\/|^application\/pdf$/.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif|bmp|pdf)$/i.test(f.name), warmImage: () => get().postMessage({ type: 'warm', opt: opt() }) });
}
