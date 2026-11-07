---
name: create-avatar
description: See-through の分割結果（work/NAME/seed-N/）から、runtime が読めるアバターパッケージ（avatars/NAME/）を組み上げ、preview で確認する。アバターを作る・作り直す・見た目を直すときに使う。
---

# create-avatar

分割結果からアバターパッケージを作り、`preview/` で確認するまでを行う。決まった処理は `scripts/build_avatar.py` が行い、どのシードを使うか、仕上がりが良いか、どう直すかを判断するのが AI の役目。

前提：リポジトリの直下で実行する。分割結果は `skills/see-through` が作った `work/NAME/seed-N/`（形式は `ARCHITECTURE.md`）。

## 1. 分割結果を確かめる

```
uv run skills/create-avatar/scripts/build_avatar.py check work/NAME/seed-*
```

- `NG` のシードは使えない（必須レイヤーの欠け、目が2つに分かれない、口の境目の線が取れない）。**欠けたレイヤーを合成して補ってはいけない。** 全シードが NG なら、`skills/see-through` でシードを足して分割し直す。
- `OK` のシードについて、`work/NAME/seed-N/layers/*.png` と `source.png` を見比べ、次を確かめる（スクリプトでは判定しない）。
  - 目の周りに、元絵にない灰色の縁取りや欠けがないか（eyewhite / irides / eyelash）
  - 首（neck）が襟の下まで途切れずにつながっているか
  - 口（mouth）が元絵の口の形を保っているか
  - 髪の内側（front hair と back hair の重なり）に穴がないか
- 一番良いシードを基本にする。一部のレイヤーだけ別のシードが良いときは、そのレイヤーだけ取り込める。目（eyewhite・irides・eyelash）は同じシードのものをまとめて使い、首を差し替えるときは topwear の深度も同じシードから取る（首と襟の前後を深度で決めているため）。

## 2. 組み上げる

```
uv run skills/create-avatar/scripts/build_avatar.py init NAME --input work/NAME/seed-N \
    [--take neck=work/NAME/seed-M --take-depth topwear=work/NAME/seed-M]
```

`avatars/NAME/build.json`（入力と調整値）を書き、`avatar.json`・`parts/`・`thumb.webp` を作り、`avatars/index.json` を更新する。以後の作り直しは `build.json` を直して次を実行する。

```
uv run skills/create-avatar/scripts/build_avatar.py build NAME
```

## 3. preview で確かめる

1. preview の開発サーバーを起動する（リポジトリ直下で `bun run preview`。初回は先に `bun install`）。Vite の既定の 5173 番で配信する。
2. `http://localhost:5173/?avatar=NAME&sheet=1` を開く。確認シートに、まばたき5段階、口の開き5段階、首振り（1.0×・2.0×）が並ぶ。
3. 次を見る。
   - **まばたき**：閉じかけで目尻がねじれない。閉じたときに白目・黒目が残らない。閉じた線の端が角のように跳ねない。
   - **口**：開いたときの横幅が不自然に広くない。口の中（歯・舌）が唇からはみ出さない。
   - **首振り**：耳が顔から離れない。襟が首の前に浮かない。髪と顔の間に背景が見えない。
   - **動き**：シートを閉じて数秒動かし、髪の揺れが大きすぎないか、全体の動きが自然かを見る。「パーツを色分け」でパーツの分かれ方も確かめられる。
4. 確認シートのスクリーンショットをユーザーに見せる。

## 4. 直す

ユーザーの指示や、自分で見つけた不具合に応じて `build.json` を直し、`build` → preview の再読み込みで確かめる。

```jsonc
{
  "name": "NAME",
  "input": "work/NAME/seed-N",
  "take": { "neck": "work/NAME/seed-M" },          // レイヤー（と深度）を別シードから
  "takeDepth": { "topwear": "work/NAME/seed-M" },  // 深度だけを別シードから
  "tuning": { ... },                                // avatar.json の tuning に重ねる
  "parts": { "ears": { "z": 0 } }                   // パーツごとの設定を上書き
}
```

| 症状 | 直し方 |
|---|---|
| 髪が揺れすぎる・揺れなさすぎる | `tuning.motion.hairGain`（既定 1。male サンプルは 0.55） |
| 全体の動きが大きすぎる・小さすぎる | `tuning.motion.intensity`（既定 1） |
| 口が横に広く開きすぎる | `tuning.mouth.width`（閉じた口の幅のうち開く割合。既定 0.9） |
| 口の開きが大きすぎる・小さすぎる | `tuning.mouth.height`（既定 1） |
| 閉じた目の線が深い U 字になる | `tuning.lid.rise` を上げる（下まぶたが上がる量。既定 0.2） |
| 閉じかけで目尻が残る・ねじれる | `tuning.lid.cornerOut` を上げる（目尻の下がる量の下限。既定 0.45）、`wingTilt` を調整 |
| 閉じた目の端が角のように跳ねる | `tuning.lid.squashCorner` を上げる（目尻側のまつ毛を薄くする量。既定 0.55） |
| 閉じた線が細すぎる | `tuning.lid.squashMid` を下げる（既定 0.15） |
| 首振りで、あるパーツだけずれる | そのパーツの `z`（手前が正、顔の半径単位）と `cyl`（顔の円柱に沿う度合い 0〜1） |
| パーツの変形が粗い | そのパーツの `mesh`（格子の大きさ px）を小さく |

レイヤーそのものに問題がある（欠け・縁取り・途切れ）ときは、調整値では直らない。別シードのレイヤーを `take` で使うか、分割をやり直す。

## 渡すもの

- `avatars/NAME/`（`avatar.json`、`parts/`、`thumb.webp`）と更新された `avatars/index.json`。`build.json` は `work/` を指す作業用の設定なので、コミットしない。
- アプリに組み込むときは、`avatars/NAME/` から `build.json` を除いたものと、`bun run build` で作った `runtime/dist/` をコピーする。
