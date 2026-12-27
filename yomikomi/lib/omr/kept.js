/* 大きな部品を、一度読み込んだら端末に取っておく */
const KEEP = 'kyoku-omr-1';
export async function fetchKept(url, onBytes = () => {}, want = true) {
  let store = null; try { store = await caches.open(KEEP); } catch {}
  const hit = await store?.match(url).catch(() => null);
  if (hit) { if (!want) { onBytes(+hit.headers.get('content-length') || 0); return null; } return hit.arrayBuffer(); }
  const r = await fetch(url); if (!r.ok) throw new Error('NET ' + r.status);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(value.length); }
  const blob = new Blob(parts); parts.length = 0;
  try { await store?.put(url, new Response(blob, { headers: { 'content-length': n } })); } catch {}
  return want ? blob.arrayBuffer() : null;
}
