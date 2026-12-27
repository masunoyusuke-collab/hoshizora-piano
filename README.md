# ほしぞらピアノ

子供向けのピアノ練習画面の試作です。

楽譜の記号には Bravura フォントの一部を使っています(SIL Open Font License 1.1、`LICENSE-Bravura-font.txt`)。

曲は「きょくを えらぶ」から、楽譜データ(MusicXML、MIDI)で追加できます。追加した曲は端末の中だけに保存されます。

最初から入っている曲は、民謡や古い唱歌など、著作権の切れたメロディーです。左手の伴奏はこのアプリ用に付けました。歌詞は入れていません。

`yomikomi/` は、楽譜の写真を曲に変える画面です。読み取りはすべて端末の中で行い、写真は外へ送りません。

Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0. 部品ごとのライセンスは `yomikomi/lib/omr/README.md` にあります。
