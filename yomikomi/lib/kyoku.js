/* 曲の読み込み。MIDI / MusicXML / 音(録音)を、練習用の音符データ「kyoku」形式に変える。
   拍(beat)はいつも4分音符 = 1。手(hand)は R(右) / L(左)。 */
{
const r3 = x => Math.round(x * 1000) / 1000;
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

/* ---------- MIDI ---------- */
function parseMidi(buf) {
  const d = new DataView(buf), u8 = new Uint8Array(buf);
  const str = (p, n) => String.fromCharCode(...u8.subarray(p, p + n));
  let start = 0;
  if (str(0, 4) === 'RIFF') { while (start < u8.length - 4 && str(start, 4) !== 'MThd') start++; }
  if (str(start, 4) !== 'MThd') throw new Error('MIDIファイルとして読めませんでした。');
  const hl = d.getUint32(start + 4), nt = d.getUint16(start + 10), div = d.getUint16(start + 12);
  const smpte = div & 0x8000, tpq = smpte ? (256 - (div >> 8)) * (div & 255) / 2 : div;
  const tempos = [], sigs = [], map = new Map(), warnings = [];
  let key = 0, title = '', p = start + 8 + hl, endTick = 0;
  const text = b => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('shift_jis').decode(b); } };
  for (let t = 0; t < nt && p + 8 <= u8.length; t++) {
    if (str(p, 4) !== 'MTrk') { p += 8 + d.getUint32(p + 4); t--; continue; }
    const end = Math.min(u8.length, p + 8 + d.getUint32(p + 4));
    let q = p + 8, tick = 0, st = 0, name = ''; const open = new Map(), prog = {};
    const vl = () => { let v = 0, b; do { b = u8[q++]; v = v * 128 + (b & 127); } while (b & 128 && q < end); return v; };
    while (q < end) {
      tick += vl();
      if (u8[q] & 0x80) st = u8[q++];
      if (st === 0xff) {
        const ty = u8[q++], n = vl(), b = u8.subarray(q, q + n); q += n;
        if (ty === 3) { name = text(b).replace(/\0/g, '').trim(); if (t === 0) title = name; }
        else if (ty === 0x51 && n >= 3) tempos.push({ beat: tick / tpq, bpm: 6e7 / (b[0] << 16 | b[1] << 8 | b[2]) });
        else if (ty === 0x58) sigs.push({ beat: tick / tpq, len: b[0] * 4 / 2 ** b[1] });
        else if (ty === 0x59) key = b[0] << 24 >> 24;
        else if (ty === 0x2f) break;
      } else if (st === 0xf0 || st === 0xf7) { q += vl(); }
      else {
        const ch = st & 15, op = st >> 4, a = u8[q++], v = op === 12 || op === 13 ? 0 : u8[q++];
        if (op === 12) prog[ch] = a;
        if (op === 9 && v || op === 8 || op === 9) {
          const k = ch * 128 + a;
          if (op === 9 && v) { if (!open.has(k)) open.set(k, []); open.get(k).push([tick, v]); }
          else {
            const s = open.get(k)?.shift();
            if (s) {
              const id = t + '-' + ch;
              if (!map.has(id)) map.set(id, { name: '', ch, notes: [], prog: prog[ch] || 0, t });
              map.get(id).notes.push({ beat: s[0] / tpq, dur: Math.max(tick - s[0], tpq / 32) / tpq, midi: a });
              endTick = Math.max(endTick, tick);
            }
          }
        }
      }
    }
    for (const tr of map.values()) if (tr.t === t) tr.name = name;
    p = end;
  }
  const tracks = [...map.values()].filter(t => t.ch !== 9 && t.notes.length);
  if (!tracks.length) throw new Error('音符が1つも入っていないMIDIファイルです。');
  if (smpte) warnings.push('拍の情報がないMIDIのため、拍の位置は目安です。');
  // 小節の頭
  if (!sigs.length || sigs[0].beat > 0) sigs.unshift({ beat: 0, len: 4 });
  const bars = [], end = endTick / tpq;
  sigs.forEach((s, i) => { const to = sigs[i + 1]?.beat ?? end; for (let b = s.beat; b < to - 1e-6; b += s.len) bars.push(b); });
  const generic = /^(piano|ピアノ|track|untitled|right|left|右手?|左手?|staff)?\s*\d*$/i;
  return { kind: 'MIDI', title: generic.test(title) ? '' : title, tempos, bars, end, beatsPerBar: sigs[0].len, key, tracks, warnings };
}

/* ---------- MusicXML ---------- */
const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const UNIT = { whole: 4, half: 2, quarter: 1, eighth: .5, '16th': .25, '32nd': .125 };
function parseMusicXML(src) {
  const doc = new DOMParser().parseFromString(src, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('MusicXMLとして読めませんでした。ファイルが壊れている可能性があります。');
  if (doc.documentElement.tagName === 'score-timewise') throw new Error('この並び方(timewise)のMusicXMLには未対応です。');
  const T = (e, s) => e.querySelector(s)?.textContent.trim() ?? '';
  const N = (e, s, f = 0) => { const v = parseFloat(T(e, s)); return isFinite(v) ? v : f; };
  const names = {}; doc.querySelectorAll('part-list > score-part').forEach(p => names[p.id] = T(p, 'part-name'));
  const parts = [...doc.querySelectorAll('score-partwise > part')];
  if (!parts.length) throw new Error('楽譜の中身が見つかりませんでした。');
  const warnings = [], ms = []; let key = null, sig = null, grace = 0, jump = false, orn = 0;
  parts.forEach((part, pi) => {
    let div = 1, tr = 0, len = 4;
    [...part.children].filter(e => e.tagName === 'measure').forEach((m, mi) => {
      const M = ms[mi] ??= { notes: [], tempos: [], len: 0, nominal: 4, fwd: false, back: 0, ends: null, endStop: false };
      let pos = 0, last = 0;
      for (const e of m.children) {
        const tag = e.tagName;
        if (tag === 'attributes') {
          div = N(e, 'divisions', div); 
          if (e.querySelector('key > fifths') && key === null) key = N(e, 'key > fifths');
          if (e.querySelector('transpose')) tr = N(e, 'transpose > chromatic') + 12 * N(e, 'transpose > octave-change');
          const ti = e.querySelector('time');
          if (ti?.querySelector('beats')) {
            const b = T(ti, 'beats').split('+').reduce((s, x) => s + (parseFloat(x) || 0), 0), bt = N(ti, 'beat-type', 4);
            if (b > 0 && bt > 0) len = b * 4 / bt; 
            if (!sig) sig = len;
          }
        } else if (tag === 'backup') pos -= N(e, 'duration') / div;
        else if (tag === 'forward') pos += N(e, 'duration') / div;
        else if (tag === 'note') {
          if (e.querySelector(':scope > grace')) { grace++; continue; }
          const dur = N(e, ':scope > duration') / div, ch = e.querySelector(':scope > chord'), at = ch ? last : pos;
          if (!ch) { last = pos; pos += dur; }
          M.len = Math.max(M.len, pos);
          if (e.querySelector('ornaments > trill-mark, ornaments > mordent, ornaments > inverted-mordent, ornaments > turn')) orn++;
          const pt = e.querySelector(':scope > pitch'); if (!pt || e.querySelector(':scope > cue') || !dur) continue;
          const midi = 12 * (N(pt, 'octave') + 1) + STEP[T(pt, 'step')] + Math.round(N(pt, 'alter')) + tr;
          const ties = [...e.querySelectorAll(':scope > tie')].map(x => x.getAttribute('type'));
          const f = N(e, 'technical > fingering', 0);
          M.notes.push({ at, dur, midi, part: pi, staff: N(e, ':scope > staff', 1), stop: ties.includes('stop'), start: ties.includes('start'), ...(f >= 1 && f <= 5 ? { finger: f } : {}) });
        } else if (tag === 'barline') {
          const r = e.querySelector('repeat'), en = e.querySelector('ending');
          if (r?.getAttribute('direction') === 'forward') M.fwd = true;
          if (r?.getAttribute('direction') === 'backward') M.back = +(r.getAttribute('times') || 2);
          if (en?.getAttribute('type') === 'start') M.ends = (en.getAttribute('number') || '1').split(/[ ,]+/).map(Number);
          if (en && en.getAttribute('type') !== 'start') M.endStop = true;
        }
        const snd = tag === 'sound' ? e : tag === 'direction' ? e.querySelector('sound') : null;
        if (snd && ['dacapo', 'dalsegno', 'tocoda'].some(a => snd.hasAttribute(a))) jump = true;
        if (tag === 'direction' || snd) {
          let bpm = parseFloat(snd?.getAttribute('tempo'));
          const mm = e.querySelector('metronome');
          if (!(bpm > 0) && mm) { const u = UNIT[T(mm, 'beat-unit')] || 1, dots = mm.querySelectorAll('beat-unit-dot').length; bpm = parseFloat(T(mm, 'per-minute')) * u * (dots ? 1.5 : 1); }
          if (bpm > 0) M.tempos.push({ at: Math.max(0, pos + N(e, ':scope > offset') / div), bpm });
        }
      }
      M.nominal = len;
      if (pi === 0) M.implicit = m.getAttribute('implicit') === 'yes';
    });
  });
  // くり返しを開いて、弾く順番の小節の列にする
  const order = []; let cur = null; ms.forEach(m => { if (m.ends) cur = m.ends; m.inEnd = cur; if (m.endStop) cur = null; });
  let from = 0, pass = 1, i = 0, guard = 0;
  while (i < ms.length && guard++ < 5000) {
    const m = ms[i];
    if (m.fwd && i !== from) { from = i; pass = 1; }
    if (m.inEnd && !m.inEnd.includes(pass)) { i++; continue; }
    order.push(i);
    if (m.back && pass < Math.max(m.back, 1)) { pass++; i = from; continue; }
    if (m.back) { from = i + 1; pass = 1; }
    i++;
  }
  const tracks = new Map(), bars = [], tempos = [], open = new Map(); let b = 0;
  for (const k of order) {
    const m = ms[k]; bars.push(b);
    m.tempos.forEach(t => tempos.push({ beat: b + t.at, bpm: t.bpm }));
    for (const n of [...m.notes].sort((x, y) => x.at - y.at)) {
      const id = n.part + '-' + n.staff, tk = id + ':' + n.midi;
      if (!tracks.has(id)) tracks.set(id, { name: names[parts[n.part].id] || '', part: n.part, staff: n.staff, notes: [] });
      const o = open.get(tk), at = b + n.at;
      if (n.stop && o && Math.abs(o.beat + o.dur - at) < .02) { o.dur += n.dur; if (!n.start) open.delete(tk); continue; }
      const x = { beat: at, dur: n.dur, midi: n.midi, ...(n.finger ? { finger: n.finger } : {}) };
      tracks.get(id).notes.push(x); if (n.start) open.set(tk, x);
    }
    b += m.len || m.nominal;
  }
  if (!tracks.size) throw new Error('音符が1つも見つかりませんでした。');
  if (grace) warnings.push(`飾りの小さな音符 ${grace}個は、はぶきました。`);
  if (orn) warnings.push(`トリルなどの飾り ${orn}か所は、ふつうの音符として読みました。`);
  if (jump) warnings.push('「D.C.」「D.S.」などの戻る記号は未対応です。書かれた順に1回だけ並べています。');
  if (order.length > ms.length) warnings.push('くり返し記号は、弾く順に開いて並べました。');
  if (!tempos.length) warnings.push('速さの指定がないため、1分間に100拍と仮に決めました。');
  const title = T(doc, 'work > work-title') || T(doc, 'movement-title');
  return { kind: 'MusicXML', title, tempos, bars, end: b, beatsPerBar: sig || 4, key: key || 0, tracks: [...tracks.values()].sort((x, y) => x.part - y.part || x.staff - y.staff), warnings };
}

/* .mxl(圧縮されたMusicXML)から楽譜本体を取り出す */
async function unzipMxl(buf) {
  const d = new DataView(buf), u = new Uint8Array(buf); let e = u.length - 22;
  while (e >= 0 && d.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('圧縮された楽譜ファイルを開けませんでした。');
  const files = {}; let p = d.getUint32(e + 16, true);
  for (let i = d.getUint16(e + 10, true); i--;) {
    const m = d.getUint16(p + 10, true), cs = d.getUint32(p + 20, true), nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true), lo = d.getUint32(p + 42, true);
    files[new TextDecoder().decode(u.subarray(p + 46, p + 46 + nl))] = { m, cs, lo }; p += 46 + nl + xl + cl;
  }
  const get = async n => {
    const f = files[n]; if (!f) return '';
    const s = f.lo + 30 + d.getUint16(f.lo + 26, true) + d.getUint16(f.lo + 28, true), raw = u.subarray(s, s + f.cs);
    const out = f.m === 0 ? raw : new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    return decodeText(out);
  };
  const root = (await get('META-INF/container.xml')).match(/full-path="([^"]+)"/)?.[1];
  const name = root && files[root] ? root : Object.keys(files).find(n => /\.(musicxml|xml)$/i.test(n) && !n.startsWith('META-INF'));
  if (!name) throw new Error('中に楽譜が見つかりませんでした。');
  return get(name);
}
const decodeText = u => new TextDecoder(u[0] === 0xff && u[1] === 0xfe ? 'utf-16le' : u[0] === 0xfe && u[1] === 0xff ? 'utf-16be' : 'utf-8').decode(u);

/* ---------- 左右の手 ---------- */
/* 1つにまとまった音を左右に分ける。手の移動が少なく、片手で届く分け方を選ぶ。 */
function splitHands(notes) {
  const g = []; for (const n of [...notes].sort((a, b) => a.beat - b.beat || a.midi - b.midi)) { const l = g.at(-1); l && Math.abs(l[0].beat - n.beat) < .03 ? l.push(n) : g.push([n]); }
  g.forEach(x => x.sort((a, b) => a.midi - b.midi));
  let S = [{ c: 0, L: 50, R: 69, prev: null, k: 0 }]; const hist = [];
  for (const x of g) {
    const next = [];
    for (let k = 0; k <= x.length; k++) {
      const lo = x.slice(0, k).map(n => n.midi), hi = x.slice(k).map(n => n.midi); let own = 0;
      if (lo.length) own += Math.max(0, lo.at(-1) - lo[0] - 12) * 4 + Math.max(0, mean(lo) - 60) * .6;
      if (hi.length) own += Math.max(0, hi.at(-1) - hi[0] - 12) * 4 + Math.max(0, 60 - mean(hi)) * .6;
      let best = null;
      for (const s of S) {
        const c = s.c + own + (lo.length ? Math.abs(mean(lo) - s.L) : 0) + (hi.length ? Math.abs(mean(hi) - s.R) : 0);
        if (!best || c < best.c) best = { c, L: lo.length ? mean(lo) * .6 + s.L * .4 : s.L, R: hi.length ? mean(hi) * .6 + s.R * .4 : s.R, prev: s, k };
      }
      next.push(best);
    }
    S = next; hist.push(x);
  }
  let s = S.reduce((a, b) => b.c < a.c ? b : a); const out = new Map();
  for (let i = g.length - 1; i >= 0; i--) { g[i].forEach((n, j) => out.set(n, j < s.k ? 'L' : 'R')); s = s.prev; }
  return out;
}
/* トラックごとの担当を決める: R / L / split(自動で分ける) / off(使わない) */
function guessHands(raw) {
  const t = raw.tracks, avg = t.map(x => mean(x.notes.map(n => n.midi))), low = x => Math.min(...x.notes.map(n => n.midi)), high = x => Math.max(...x.notes.map(n => n.midi));
  if (t.length === 1) return [low(t[0]) < 57 && high(t[0]) - low(t[0]) > 14 ? 'split' : avg[0] < 55 ? 'L' : 'R'];
  const byName = t.map(x => /right|右|\brh\b/i.test(x.name) ? 'R' : /left|左|\blh\b/i.test(x.name) ? 'L' : '');
  if (byName.includes('R') && byName.includes('L')) return byName.map(h => h || 'off');
  if (t.length === 2) { if (t[0].staff && t[0].part === t[1].part) return ['R', 'L']; return avg[0] >= avg[1] ? ['R', 'L'] : ['L', 'R']; }
  const pno = t.map((x, i) => /piano|ピアノ|klavier/i.test(x.name) || raw.kind === 'MIDI' && x.prog < 8 && t.some(y => y.prog >= 8) ? i : -1).filter(i => i >= 0);
  const pool = pno.length ? pno : t.map((_, i) => i), res = t.map(() => 'off');
  if (pool.length === 1) { res[pool[0]] = 'split'; return res; }
  const o = [...pool].sort((a, b) => avg[b] - avg[a]); res[o[0]] = 'R'; res[o.at(-1)] = 'L';
  return res;
}
function build(raw, hands = guessHands(raw), file = '') {
  const notes = [];
  raw.tracks.forEach((t, i) => {
    const h = hands[i]; if (h === 'off') return;
    const sp = h === 'split' ? splitHands(t.notes) : null;
    t.notes.forEach(n => notes.push({ beat: r3(n.beat), dur: r3(n.dur), midi: n.midi, hand: sp ? sp.get(n) : h, ...(n.finger ? { finger: n.finger } : {}) }));
  });
  notes.sort((a, b) => a.beat - b.beat || a.midi - b.midi);
  const tempos = (raw.tempos.length ? raw.tempos : [{ beat: 0, bpm: 100 }]).map(t => ({ beat: r3(t.beat), bpm: Math.round(t.bpm * 10) / 10 })).sort((a, b) => a.beat - b.beat).filter((t, i, a) => a[i + 1]?.beat !== t.beat).filter((t, i, a) => t.bpm !== a[i - 1]?.bpm);
  if (tempos[0].beat > 0) tempos.unshift({ beat: 0, bpm: tempos[0].bpm });
  return {
    format: 'kyoku', version: 1, title: raw.title.replace(/\.(mxl|musicxml|xml|midi?)$/i, '') || file.replace(/\.[^.]+$/, '') || '名前のない曲', bpm: tempos[0].bpm, beatsPerBar: raw.beatsPerBar, key: raw.key,
    notes, tempos, bars: raw.bars.map(r3), end: r3(raw.end), source: { type: raw.kind, file },
  };
}

/* ---------- 録音から起こした音(秒)を拍にそろえる ---------- */
function findBeat(on) {
  let best = { s: -1 };
  const vec = (bpm, m) => { let x = 0, y = 0; for (const t of on) { const a = 2 * Math.PI * m * t * bpm / 60; x += Math.cos(a); y += Math.sin(a); } return [Math.hypot(x, y) / on.length, Math.atan2(y, x)]; };
  for (let bpm = 50; bpm <= 180; bpm += .1) {
    const [a, ph] = vec(bpm, 1), [b] = vec(bpm, 2);
    const s = (a * .55 + b * .45) * Math.exp(-(Math.log2(bpm / 104) ** 2) / (2 * .55 ** 2));
    if (s > best.s) best = { s, bpm, ph };
  }
  return best;
}
/* ev: [{t,d,midi}] 秒。bpm を渡すとその速さで、なければ推定する */
function fromSeconds(ev, { bpm = 0, beatsPerBar = 4, title = '' } = {}) {
  ev = [...ev].sort((a, b) => a.t - b.t); if (!ev.length) throw new Error('音符を見つけられませんでした。ピアノだけの録音でお試しください。');
  const on = ev.map(e => e.t), f = findBeat(on); const B = bpm || Math.round(f.bpm * 10) / 10, T = 60 / B;
  let t0 = on[0]; const q = [];
  for (let i = 0; i < ev.length;) { // 弾き手の揺れに少しずつ合わせながら、16分音符の位置へ
    let j = i; while (j < ev.length && ev[j].t - ev[i].t < .06) j++;
    const at = mean(on.slice(i, j)), b = (at - t0) / T, s = Math.round(b * 4) / 4, err = b - s;
    t0 += err * T * .3; for (let k = i; k < j; k++) q.push({ beat: s, dur: ev[k].d / T, midi: ev[k].midi }); i = j;
  }
  const first = q[0].beat; q.forEach(n => n.beat -= first);
  const uniq = [...new Map(q.map(n => [n.beat + ':' + n.midi, n])).values()];
  const hand = splitHands(uniq);
  for (const n of uniq) { // 次の音の直前まで伸びている音は、次の音までつなぐ
    const nx = uniq.filter(m => hand.get(m) === hand.get(n) && m.beat > n.beat + .01).reduce((s, m) => Math.min(s, m.beat), Infinity) - n.beat;
    n.dur = n.dur > nx * .7 && n.dur < nx * 1.35 ? nx : Math.max(.25, Math.round(n.dur * 2) / 2 || .25);
  }
  const end = Math.max(...uniq.map(n => n.beat + n.dur)), bars = []; for (let b = 0; b < end - .01; b += beatsPerBar) bars.push(b);
  return { kind: '録音', title, tempos: [{ beat: 0, bpm: B }], bars, end: bars.length * beatsPerBar, beatsPerBar, key: guessKey(uniq), tracks: [{ name: '録音', notes: uniq }], warnings: [] };
}
function guessKey(notes) {
  const w = Array(12).fill(0); notes.forEach(n => w[n.midi % 12] += 1); let best = 0, bs = -1;
  for (let f = -6; f <= 6; f++) { const r = ((f * 7) % 12 + 12) % 12, s = [0, 2, 4, 5, 7, 9, 11].reduce((a, d) => a + w[(r + d) % 12], 0) - Math.abs(f) * .01; if (s > bs) { bs = s; best = f; } }
  return best;
}
/* モデルの出力から音符を選ぶ。しきい値は試験曲4つで調整した値。
   ピアノは高い響き(倍音)も一緒に鳴るため、低い音と同時に出た弱い倍音は、弾いた音ではないとみなして除く。 */
function pickNotes(fr, os) {
  const on = os.map(r => r.slice());
  const ns = BasicPitchNotes.outputToNotesPoly(fr, os, .6, .3, 6, false, null, null, false).map(n => {
    let o = 0; for (let f = Math.max(0, n.startFrame - 2); f <= n.startFrame + 2 && f < on.length; f++) o = Math.max(o, on[f][n.pitchMidi - 21]);
    const { startTimeSeconds: t, durationSeconds: d } = BasicPitchNotes.noteFramesToTime([n])[0];
    return { t, d, midi: n.pitchMidi, amp: n.amplitude, on: o };
  });
  return ns.filter(e => !ns.some(x => [12, 19, 24, 28, 31].includes(e.midi - x.midi) && Math.abs(x.t - e.t) < .06 && e.amp < x.amp * .65 && e.on < x.on));
}
/* 録音 → 音符(秒)。Spotify の Basic Pitch をこの端末の中で動かす。samples: 22050Hz モノラル */
async function transcribe(samples, model, onProgress = () => {}) {
  const tf = window.tf, W = 22050 * 2 - 256, OV = 30 * 256, HOP = W - OV, x = new Float32Array(samples.length + OV / 2); x.set(samples, OV / 2);
  const fr = [], os = [], want = Math.floor(samples.length * 86 / 22050), n = Math.ceil(x.length / HOP);
  for (let i = 0; i < n && fr.length < want; i++) {
    const w = new Float32Array(W); w.set(x.subarray(i * HOP, Math.min(x.length, i * HOP + W)));
    const inp = tf.tensor(w, [1, W, 1]), out = model.execute(inp, ['Identity_1', 'Identity_2']);
    const [a, b] = await Promise.all(out.map(o => o.array())); inp.dispose(); out.forEach(o => o.dispose());
    fr.push(...a[0].slice(15, -15)); os.push(...b[0].slice(15, -15)); onProgress((i + 1) / n); await new Promise(r => setTimeout(r));
  }
  fr.length = os.length = Math.min(fr.length, want);
  return pickNotes(fr, os);
}
async function loadModel(url) {
  const j = await (await fetch(url)).json(), bin = Uint8Array.from(atob(j.weightDataB64), c => c.charCodeAt(0));
  return tf.loadGraphModel({ load: async () => ({ modelTopology: j.modelTopology, weightSpecs: j.weightSpecs, weightData: bin.buffer }) });
}
/* ファイルの中身を見て、MIDIかMusicXMLかを判断して読む */
async function readScore(buf) {
  const h = String.fromCharCode(...new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
  if (h === 'MThd' || h === 'RIFF') return parseMidi(buf);
  if (h.startsWith('PK')) return parseMusicXML(await unzipMxl(buf));
  return parseMusicXML(decodeText(new Uint8Array(buf)));
}
window.Kyoku = { readScore, parseMidi, parseMusicXML, guessHands, build, splitHands, fromSeconds, transcribe, pickNotes, loadModel, guessKey };
}
