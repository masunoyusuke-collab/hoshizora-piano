# 楽譜の写真を読み取る部品

Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0

| 部品 | もと | ライセンス |
|---|---|---|
| `homr.zip` | homr 1.0.0 の `homr/` フォルダー。Pythonのソースのままで、変更なし(重みは別ファイル) | AGPL-3.0 と homr app permission(zipの中の `homr/licenses/`) |
| `driver.py` | homr をブラウザで動かすための橋渡し。このアプリ用に作成し、homr の処理の一部を書き直したもの | AGPL-3.0 と homr app permission |
| `segnet.onnx` `encoder.onnx` `decoder.onnx` `numbers.onnx` `pieces.onnx` `relations.onnx` | homr の重み。大きさを減らすため、一部を半精度で保存し直した | CC BY-SA 4.0 |
| `worker.js` `helper.js` `kept.js` | このアプリ用に作成。`helper.js` の読み取り手順は homr の `decoder_inference.py` を書き直したもの | AGPL-3.0 と homr app permission |

実行時に、次の部品を cdn.jsdelivr.net から読み込みます。Pyodide(MPL-2.0)、NumPy(BSD-3-Clause)、OpenCV(Apache-2.0)、Pillow(MIT-CMU)、ONNX Runtime Web(MIT)、PDF.js(Apache-2.0、PDFのときだけ)。

`homr.zip` と、このフォルダーのファイルが、対応するソースコードです。
