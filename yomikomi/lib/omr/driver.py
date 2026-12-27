"""homr を、ブラウザの中(Pyodide)で動かすための橋渡し。

homr 本体(homr.zip)は変更していない。計算の重い部分(重みを使う推論)だけを JavaScript 側に頼む。
頼んだ結果を覚えておき、同じ処理をもう一度たどることで、待ち時間のある呼び出しを普通の関数の中から使えるようにしている。
"""
import asyncio, copy, os, sys, types
import xml.etree.ElementTree as ET
from concurrent.futures import Future
import numpy as np

for name in ("rapidocr", "rapidocr.utils", "rapidocr.utils.output", "requests", "pypdfium2"):
    mod = types.ModuleType(name); mod.RapidOCR = mod.RapidOCROutput = mod.PdfDocument = object; sys.modules[name] = mod


class Need(BaseException):
    def __init__(self, key, model, inputs): self.key, self.model, self.inputs = key, model, inputs


class Store:
    """1ページ分の推論の結果"""
    def __init__(self): self.done, self.n = {}, 0
    def begin(self): self.n = 0
    def ask(self, model, inputs):
        key = self.n; self.n += 1
        if key not in self.done: raise Need(key, model, inputs)
        return self.done[key]


store = Store()
ort = types.ModuleType("onnxruntime")
class InferenceSession:
    def __init__(self, path, *a, **k):
        b = os.path.basename(path)
        self.name = "numbers" if b.startswith("numbers") else "pieces" if b.startswith("staff_pieces") else "relations"
    def run(self, names, inputs): return store.ask(self.name, inputs)
ort.InferenceSession, ort.SessionOptions = InferenceSession, object
ort.get_available_providers = lambda: ["CPUExecutionProvider"]
ort.preload_dlls = lambda *a, **k: None
sys.modules["onnxruntime"] = ort

import cv2
from homr import main as M, number_recognition, staff_parsing as SP
from homr.debug import Debug
from homr.segmentation import inference_segnet as SEG
from homr.transformer.configs import Config
from homr.transformer.staff2score import _transform
from homr.transformer.vocabulary import EncodedSymbol, is_upper_or_has_no_position
from homr.music_xml_generator import XmlGeneratorArguments, generate_xml, last_time_signatures
from homr.system_repair import repair_systems

number_recognition._get_reader = lambda: _reader
_reader = number_recognition.NumberReader()
Debug.write_teaser = lambda *a, **k: None
cfg = Config()
vocabs = [{v: k for k, v in d.items()} for d in (cfg.rhythm_vocab, cfg.pitch_vocab, cfg.lift_vocab, cfg.articulation_vocab, cfg.slur_vocab, cfg.position_vocab)]
CONF = M.ProcessingConfig(False, False, False, False, -1, False, False, False, False)
WIN, STEP = 320, 320


async def replay(fn, call):
    store.done = {}
    while True:
        store.begin()
        try: return fn()
        except Need as q: store.done[q.key] = await call(q.model, q.inputs)


async def segment(gray, js, lanes, tick):
    img = np.transpose(cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR), (2, 0, 1)).astype(np.float32); _, h, w = img.shape
    spots = [(min(y, h - WIN), min(x, w - WIN)) for y in range(0, max(h, WIN), STEP) for x in range(0, max(w, WIN), STEP)]
    soft = cv2.GaussianBlur(gray, (0, 0), 1.5); out, count = [None] * len(spots), 0

    async def one(i, y, x):
        nonlocal count
        near = soft[max(y, 0):y + WIN, max(x, 0):x + WIN]
        # 線も記号もない所は計算を省く(背景とみなす)。影で暗いだけの所は、近くの明るさとの差で見分ける
        if (cv2.blur(near, (31, 31)).astype(np.int16) - near).max() < 12: out[i] = np.zeros((WIN, WIN), dtype=np.int64)
        else: out[i] = np.array((await js.seg(SEG.extract_patch(img, y, x, WIN))).to_py(), dtype=np.int64).reshape(WIN, WIN)
        count += 1; tick(count / len(spots))

    todo = iter([(i, y, x) for i, (y, x) in enumerate(spots)])
    async def lane():
        for t in todo: await one(*t)
    await asyncio.gather(*[lane() for _ in range(lanes)])
    m = SEG.merge_patches(out, (h, w), WIN, STEP)
    k = [(m == i).astype(np.uint8) for i in range(6)]
    return SEG.ExtractResult("page", gray, k[4], k[5], k[1], k[2], k[3])


def to_symbols(rows, grand):
    out = []
    for ids, xy in rows:
        t = [v[i] for i, v in zip(ids, vocabs)]
        out.append(EncodedSymbol(rhythm=t[0], pitch=t[1], lift=t[2], articulation=t[3], slur=t[4], position=t[5], coordinates=np.array(xy, dtype=np.float32)))
    return out if grand else [s for s in out if is_upper_or_has_no_position(s.position)]


times = None
async def read_page(bgr, first, js, lanes, progress):
    """bgr: 画像(高さ x 幅 x 3)。MusicXML の文字列を返す。"""
    global times
    if first: times = None
    call = js.call; js.stage("seg")
    cv2.imwrite("/tmp/page.png", bgr, [cv2.IMWRITE_PNG_COMPRESSION, 0])
    image, _ = M.autocrop_with_offset(bgr)
    gray = M.color_adjust.apply_clahe(M.resize_image(image))
    seg = await segment(gray, js, lanes, lambda p: progress("lines", p)); js.stage("decode")
    M.extract = lambda *a, **k: seg
    single = M.detect_single_staffs("/tmp/page.png", CONF)
    progress("staffs", 0)
    rows = await replay(lambda: M.group_staffs(copy.copy(single.predictions), copy.deepcopy(single.staffs)), call)
    rows = repair_systems(single.debug, rows)
    page = single.predictions.preprocessed

    memo, results = {}, {}
    prepare = SP_prepare
    def cached(debug, index, *a, **k):
        if index not in memo: memo[index] = prepare(debug, index, *a, **k)
        return memo[index]
    SP.prepare_staff_image = cached
    order = []
    def collect(staff, staff_image, config): order.append((staff.is_grandstaff, staff_image)); return []
    SP.parse_staff_tromr = collect
    numbers, SP.read_numbers = SP.read_numbers, lambda image, symbols, staff: symbols
    try: SP.parse_staffs(single.debug, copy.deepcopy(rows), page, cfg)
    finally: SP.read_numbers = numbers
    for i, (grand, im) in enumerate(order):
        progress("notes", i / max(1, len(order)))
        results[id(im)] = await js.decode(_transform(image=im), lambda p, i=i: progress("notes", (i + p) / len(order)))
    SP.parse_staff_tromr = lambda staff, staff_image, config: to_symbols(results[id(staff_image)], staff.is_grandstaff)
    js.stage("")
    voices = await replay(lambda: SP.parse_staffs(single.debug, copy.deepcopy(rows), page, cfg), call)
    xml = generate_xml(XmlGeneratorArguments(None, None, None), voices, "", times)
    try: times = last_time_signatures(voices, times)
    except Exception: times = None
    return ET.tostring(xml, encoding="unicode")

SP_prepare = SP.prepare_staff_image
