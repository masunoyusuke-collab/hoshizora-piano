/* 楽譜の画像を MusicXML に変える係。画面とは別の場所(Worker)で動く。画像は外へ送らない。 */
import { fetchKept } from './kept.js';
let CDN = { py: 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/', ort: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/' };
const base = new URL('.', import.meta.url).href;
const SIZES = { segnet: 28676, encoder: 26456, decoder: 47253, numbers: 7118, pieces: 695, relations: 792 }; // KB
let ort, py, ready, small = {};
const say = (step, p = 0) => postMessage({ type: 'progress', step, p });

async function start(opt) {
  if (opt?.cdn) CDN = opt.cdn;
  const total = Object.values(SIZES).reduce((a, b) => a + b) * 1000; let got = 0;
  const count = n => say('load', Math.min(.85, (got += n) / total * .85));
  say('load', 0);
  const down = (async () => { for (const k in SIZES) await fetchKept(base + k + '.onnx', count, false); })(); down.catch(() => {});
  const { loadPyodide } = await import(CDN.py + 'pyodide.mjs');
  const p = await loadPyodide({ indexURL: CDN.py });
  await p.loadPackage(['numpy', 'opencv-python', 'pillow', 'typing-extensions'], { messageCallback() {} });
  await down; say('load', .9);
  ort = await import(CDN.ort + 'ort.wasm.min.mjs'); Object.assign(ort.env.wasm, { wasmPaths: CDN.ort, numThreads: 1 }); ort.env.logLevel = 'error';
  for (const k of ['numbers', 'pieces', 'relations']) small[k] = await ort.InferenceSession.create(new Uint8Array(await fetchKept(base + k + '.onnx')), { executionProviders: ['wasm'] });
  const get = async n => { const r = await fetch(base + n); if (!r.ok) throw new Error('NET ' + r.status); return r; };
  p.unpackArchive(await (await get('homr.zip')).arrayBuffer(), 'zip', { extractDir: '/home/pyodide' });
  p.runPython(await (await get('driver.py')).text());
  py = p; say('load', 1);
}
/* 重い計算の係を雇い、終わったら閉じる */
class Crew {
  constructor(models, n) { this.free = []; this.wait = []; this.all = Array.from({ length: n }, () => { const w = new Worker(base + 'helper.js', { type: 'module' }); this.ask(w, { models, ort: CDN.ort }).then(() => this.give(w), e => this.bad(e)); return w; }); this.left = n; }
  ask(w, msg, tick, move = []) { return new Promise((ok, ng) => { w.onmessage = ({ data: d }) => 'tick' in d ? tick?.(d.tick) : d.err ? ng(new Error(d.err)) : ok(d.out); w.onerror = e => ng(new Error('memory ' + (e.message || ''))); w.postMessage(msg, move); }); }
  give(w) { const n = this.wait.shift(); n ? n.ok(w) : this.free.push(w); }
  bad(e) { if (--this.left <= 0) { this.err = e; this.wait.splice(0).forEach(n => n.ng(e)); } }
  async run(msg, tick) {
    if (this.err) throw this.err;
    const w = this.free.pop() ?? await new Promise((ok, ng) => this.wait.push({ ok, ng }));
    try { return await this.ask(w, msg, tick); } finally { this.give(w); }
  }
  close() { this.all.forEach(w => w.terminate()); }
}
let crew;
let LANES = 1;
// ここから下は Python から呼ばれる
const stage = name => { crew?.close(); crew = name === 'seg' ? new Crew(['segnet'], LANES) : name === 'decode' ? new Crew(['encoder', 'decoder'], 1) : null; };
const floats = a => { const f = a.astype('float32', 'C'), b = f.getBuffer('f32'), d = b.data.slice(), s = b.shape; b.release(); f.destroy(); return [d, s]; };
const seg = async a => crew.run({ seg: floats(a)[0] });
const decode = async (a, tick) => { const t = tick.copy?.() ?? tick; return py.toPy(await crew.run({ decode: floats(a)[0] }, p => t(p))); };
async function call(name, inputs) {
  const feed = {}; for (const k of inputs.keys()) { const a = inputs.get(k), [d, s] = floats(a); feed[k] = new ort.Tensor('float32', d, s); a.destroy(); }
  const o = await small[name].run(feed), np = py.pyimport('numpy');
  return py.toPy(small[name].outputNames.map(n => np.array(o[n].data).reshape(o[n].dims)));
}
onmessage = async ({ data: m }) => {
  try {
    LANES = m.lanes || 1; await (ready ??= start(m.opt)); if (m.type === 'warm') return;
    const out = [], read = py.globals.get('read_page');
    for (let i = 0; i < m.pages.length; i++) {
      const { data, width, height } = m.pages[i]; m.pages[i] = null;
      py.globals.set('_raw', py.toPy(new Uint8Array(data)));
      const bgr = py.runPython(`_a = np.frombuffer(_raw, dtype=np.uint8).reshape(${height}, ${width}, 4)[:, :, 2::-1].copy(); del _raw; _a`);
      py.runPython('del _a');
      out.push(await read(bgr, i === 0, { stage, seg, decode, call }, LANES, say)); bgr.destroy();
    }
    stage(); postMessage({ type: 'done', id: m.id, xml: out });
  } catch (e) {
    stage(); const t = String(e?.message || e); if (!py) ready = null;
    postMessage({ type: 'fail', id: m.id, code: /NoStaffDetected/.test(t) ? 'nostaff' : !py ? 'load' : /memory|allocat|Aborted/i.test(t) ? 'memory' : 'read', detail: t.slice(-900) });
  }
};
