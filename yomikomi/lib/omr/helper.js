/* 重い計算の係。使い終わったら丸ごと閉じて、メモリーを返す。
   役目は2つ: 五線や記号の場所を探す(seg)、1段分の画像を記号の列にする(decode)。 */
import { fetchKept } from './kept.js';
const base = new URL('.', import.meta.url).href, S = {}; let ort;
const argmax = a => { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; };
const f32 = (d, s) => new ort.Tensor('float32', d, s);
async function decode(data) {
  const ctx = (await S.encoder.run({ input: f32(data, [1, 1, 256, 1280]) })).output, one = f32(ctx.data.slice(0, 512), [1, 1, 512]);
  const i64 = (v, s = [1, 1]) => new ort.Tensor('int64', BigInt64Array.from([BigInt(v)]), s), rows = [];
  let cur = [1, 0, 0, 0, 0], kv = Array.from({ length: 32 }, () => f32(new Float32Array(0), [1, 8, 0, 64]));
  for (let s = 0; s < 608; s++) {
    const feed = { rhythms: i64(cur[0]), pitchs: i64(cur[1]), lifts: i64(cur[2]), articulations: i64(cur[3]), slurs: i64(cur[4]), context: s ? one : ctx, cache_len: i64(s, [1]) };
    kv.forEach((t, i) => feed['cache_in' + i] = t);
    const o = await S.decoder.run(feed); kv = kv.map((_, i) => o['cache_out' + i]);
    const id = ['rhythms', 'pitchs', 'lifts', 'articulations', 'slurs', 'positions'].map(k => argmax(o['out_' + k].data));
    if (id[0] === 2) break;
    rows.push([id, [...o.attention.data]]); cur = id.slice(0, 5); if (s % 8 === 0) postMessage({ tick: Math.min(.95, s / 150) });
  }
  return rows;
}
onmessage = async ({ data: m }) => {
  try {
    if (m.models) {
      ort = await import(m.ort + 'ort.wasm.min.mjs'); Object.assign(ort.env.wasm, { wasmPaths: m.ort, numThreads: 1 }); ort.env.logLevel = 'error';
      for (const n of m.models) S[n] = await ort.InferenceSession.create(new Uint8Array(await fetchKept(base + n + '.onnx')), { executionProviders: ['wasm'], enableCpuMemArena: false });
      return postMessage({ out: true });
    }
    if (m.decode) return postMessage({ out: await decode(m.decode) });
    const o = await S.segnet.run({ input: f32(m.seg, [1, 3, 320, 320]) }), a = o.output.data, n = 102400, c = new Uint8Array(n); // 6種類のうち一番それらしいもの
    for (let i = 0; i < n; i++) { let b = 0; for (let k = 1; k < 6; k++) if (a[k * n + i] > a[b * n + i]) b = k; c[i] = b; }
    o.output.dispose?.(); postMessage({ out: c }, [c.buffer]);
  } catch (e) { postMessage({ err: String(e?.message || e) }); }
};
