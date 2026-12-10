# ARCHITECTURE

1枚のアニメ調キャラクター画像（バストアップの正面絵）を See-through でレイヤーに分け、Web 上で動くアバターとして表示する仕組み。

- アバターを作るのは **AI** が基本で、決まった手順で済む処理はスクリプトとして用意する。AI がスクリプトを使って組み上げ、`preview/` で確認する。微修正は、人が AI に指示して行う。
- アプリへの組み込みは、`bun run build` で作る `runtime/dist/` を vendor としてコピーして使う。

## 構成

```
ARCHITECTURE.md              この文書
package.json                 bun workspace（runtime, preview）
runtime/                     表示ランタイム（TypeScript、パッケージ名 see-through-avatar）
  src/                       ソース
  dist/                      取り込み用のビルド結果（bun run build で作る。コミットしない）
skills/see-through/          See-through で画像をレイヤーに分けるスキル（GCP の GPU VM で実行）
skills/create-avatar/        分割結果から、ランタイムが読めるアバターパッケージを作るスキル
preview/                     アバターを開いて確認する場所（Vite。runtime を workspace 依存として使う）
.github/workflows/pages.yml  preview を静的ビルドして GitHub Pages に公開する
avatars/                     アバターパッケージ（female, male はサンプル）
  index.json                 preview の一覧（create-avatar のスクリプトが更新する）
work/                        作業データ（コミットしない）
  inputs/                    入力画像（生成 AI の来歴情報などを含むことがあるので、リポジトリに入れない）
  NAME/seed-N/               分割結果
  _raw/                      See-through の生の出力
```

## 流れ

```mermaid
flowchart LR
  A[入力画像] -->|skills/see-through| B[work/NAME/seed-N/<br/>分割結果]
  B -->|skills/create-avatar| C[avatars/NAME/<br/>アバターパッケージ]
  C --> D[preview/ で確認]
  D -->|人が AI に修正を指示| C
  C -->|コピー| E[アプリ<br/>vendor/see-through-avatar + アバター]
```

1. **分割**（`skills/see-through`）：GCP に GPU の VM（g2-standard-4、Spot が基本）を作り、See-through を複数のシードで実行し、結果を `work/` に置いて VM を消す。
2. **組み上げ**（`skills/create-avatar`）：分割結果を確かめ、パーツを整形してアバターパッケージを書き出す。必要なレイヤーがそろっていなければ、別のシードの結果を使うか、分割をやり直す。
3. **確認**：`preview/` でアバターを開き、まばたき・口・首振りの確認シートを見る。
4. **修正**：人の指示を受けて、AI が `avatars/NAME/build.json`（調整値やパーツごとの設定）を直し、組み上げ直す。

## 分割結果の形式（see-through → create-avatar）

`skills/see-through/scripts/export_layers.py` が、See-through の出力を次の形にそろえる。

```
work/NAME/seed-N/
  meta.json            元画像、シード、解像度、ステップ数
  source.png           See-through に入った元画像（出力と同じ大きさ）
  layers/TAG.png       レイヤー（PSD から取り出したもの、出力と同じ大きさの RGBA）。TAG の空白は _ にする
  depth/TAG.png        レイヤーごとの深度
```

PSD のレイヤーを使うのは、See-through が PSD を書くときに口や鼻の色を元画像から補正していて、生の `TAG.png` より元絵に近いため。

### 必須のレイヤー

次のレイヤーが**すべて**含まれていることを要求する。足りなければ組み上げを止める（白目などを合成して補うことはしない）。

| レイヤー | 使い道 |
|---|---|
| face, nose | 顔、首振り |
| eyewhite, irides, eyelash | まばたき、視線 |
| eyebrow | まばたきにつられる動き |
| mouth | 口パク（上唇と下唇に分ける） |
| neck, topwear（深度も必須） | 首と体、襟の内側の分離 |
| front hair, back hair | 髪の揺れ |

ears, headwear, eyewear, earwear, neckwear はあれば使う。それ以外のタグ（handwear など）が含まれていたら、体と一緒に呼吸で動かすだけにし、警告を出す。

ほかに次の場合も止める：目が2つに分かれて見つからない、口の唇の境目の線が取れない（口が開いた絵など）。

## アバターパッケージの形式（create-avatar → runtime）

```
avatars/NAME/
  avatar.json     ランタイムが読む本体
  parts/*.webp    パーツ画像（透明でない範囲で切り出したもの）
  thumb.webp      一覧用の縮小画像
  build.json      組み上げの入力と調整値（AI が直す場所。work/ を指すのでコミットしない）
```

### avatar.json

```jsonc
{
  "format": "see-through-avatar/1",
  "name": "female",
  "size": [1280, 1280],                       // 座標系＝分割結果の画素
  "parts": [                                  // 描く順
    { "name": "back hair", "file": "parts/back_hair.webp", "rect": [x, y, w, h],
      "role": "hair", "hair": "back", "cyl": 0, "z": -0.3, "mesh": [16, 16] },
    { "name": "face", "file": "parts/face.webp", "rect": [x, y, w, h],
      "role": "head", "cyl": 1, "z": 0, "jaw": true, "lidSkin": true, "mesh": [6, 6] },
    { "name": "ears", "file": "parts/ears.webp", "rect": [x, y, w, h],
      "role": "head", "cyl": 1, "z": 0, "followOutline": true, "mesh": [8, 8] }
    // …
  ],
  "landmarks": {
    "face": [x0, y0, x1, y1], "frontHair": [...], "backHair": [...], "topwear": [...],
    "eyes": [{ "x0": 0, "x1": 0, "yu": [/*24点*/], "yl": [/*24点*/] }],   // 白目＋黒目の開いた部分の上端・下端
    "mouthLine": { "x0": 0, "x1": 0, "ys": [/*28点*/] },                // 唇の境目の線
    "faceOutline": { "y0": 0, "left": [/*行ごと*/], "right": [/*行ごと*/] } // 顔の左右端
  },
  "tuning": {
    "motion": { "intensity": 1, "hairGain": 1 },
    "mouth": { "width": 0.9, "height": 1 },
    "lid": { "rise": 0.2, "cornerOut": 0.45, "cornerIn": 0.2, "wingTilt": 0.15,
             "band": 22, "squashMid": 0.15, "squashCorner": 0.55 }
  }
}
```

- **role**：`torso`（呼吸）、`neck`（体と頭をつなぐ）、`head`（頭と一緒に動く）、`hair`（頭＋揺れ）、`eye` / `iris`（まぶた、iris は視線も）、`brow`、`lipU` / `lipL`（口パク）。
- **cyl / z**：首振りのときに顔の円柱にどれだけ沿うか（cyl）と、手前・奥の位置（z、顔の半径を1とした値、手前が正）。
- **jaw / lidSkin / followOutline**：あごの下がり、目尻の肌がまぶたについていく動き、顔の輪郭への追従（耳）。
- ランタイムはレイヤー名を見ない。役割と設定はすべて `parts[]` に書く。既定値は create-avatar がタグから決め、`build.json` で上書きできる。

### build.json

```jsonc
{
  "name": "male",
  "input": "work/male/seed-2",                    // 基本にする分割結果
  "take": { "neck": "work/male/seed-42" },        // このレイヤー（と深度）だけ別のシードから取る
  "takeDepth": { "topwear": "work/male/seed-42" },
  "tuning": { "motion": { "hairGain": 0.55 } },   // avatar.json の tuning に重ねる
  "parts": { "ears": { "z": 0 } }                 // パーツごとの設定の上書き
}
```

## ランタイム

`runtime/dist/see-through-avatar.js`（ES モジュール）、型定義、CPU 描画用の `cpu/`（CanvasKit と Wasm）。`bun run build` で作る。

```ts
import { createAvatar } from './vendor/see-through-avatar/see-through-avatar.js';

const avatar = await createAvatar(canvas, '/avatars/female/avatar.json');
avatar.connectAudio(audioNode);              // この音の音量で口を開閉する
avatar.setMouthSize({ width: 0.9, height: 1 });
avatar.setMouthSpeed(1);                      // 口が音量に追いつく速さ（アプリが決める）
avatar.intensity = 1;                         // 動きの大きさ
avatar.maxFps = 30;                           // 描くフレーム数の上限（既定は上限なし）
avatar.pause(); avatar.play();
avatar.dispose();
```

- **動き**：呼吸、首の揺れ（傾き・首振り・うなずき）、まばたき（ときどき2回続ける）、視線の移動、髪の揺れ（ばねとそよ風）。動きは一定の式から作り、間合いは乱数で毎回変わる。
- **口パク**：`connectAudio()` に渡した音の音量だけで開閉する（自動で感度を合わせる）。調整できるのは口の開き方の大きさ（`width`：閉じた口の幅のうち開く部分の割合、`height`：開く高さの倍率）と、口が音量に追いつく速さ（`setMouthSpeed`。1 で開くのに約 35ms、閉じるのに約 75ms）だけ。速さはアプリの見せ方の問題なので、アバターの調整値には入れず、使う側が決める。音節や母音の推定はしない。口の中（歯と舌）はシェーダーで描く。
- **CPU 描画**：`createAvatar()` の `renderer: 'cpu'` で選ぶ。`runtime/src/cpu/` で頂点を変形し、CanvasKit のソフトウェアサーフェスに描く。モーション、音量による口パク、描画ループは WebGL 版と共通。
- **WebGL の変形**：パーツごとに格子状のメッシュを作り、読み込み時に一度だけ GPU に送る。毎フレーム送るのは姿勢の値だけで、頂点は頂点シェーダー（`runtime/src/deform.ts`）が動かす。WebGL 2、なければ 1 で描く。首振りは顔を円柱とみなした視差。まぶたは「閉じた線」まで上まぶたを下ろし、目尻の外のまつ毛も一緒に下ろす。耳は同じ高さの顔の輪郭と同じだけ動かす。
- **確認用の口**（`avatar.inspect`）：姿勢を固定した描画、パーツの色分けなど。preview のためのもので、アプリからは使わない。
- **描くタイミング**：既定では、ディスプレイのリフレッシュレートで毎フレーム描く。`maxFps` で 1 秒に描くフレーム数に上限を付けられる。canvas が画面に見えていないあいだ（スクロールで外れている、`display: none` など）は描かず、動きも進めない（`alwaysDraw` を true にすると描き続ける）。一時停止中で口も動いていないときは、設定が変わったときだけ描き直す。
- OS の「視差効果を減らす」設定が有効なときは、止まった状態で始める。

## preview

Vite で動かす。リポジトリの直下で `bun install` のあと、次を実行する。

- `bun run preview`：開発サーバー（`http://localhost:5173/`）。runtime と同じ bun workspace にあり、`see-through-avatar`（`runtime/src`）を import して描くので、runtime のソースを直せば、ビルドし直さなくても反映される。`avatars/` はキャッシュなしで配るので、組み上げ直したアバターも再読み込みで反映される。
- `bun run preview:build`：静的ビルド（`preview/dist/`）。ランタイムをまとめた JS と、`avatars/`（`build.json` を除く）、サンプル音声を含む。URL はすべて相対なので、どのパスに置いても動く。
- GitHub Pages：`main` に push すると `.github/workflows/pages.yml` がビルドして公開する（リポジトリの設定で Pages のソースを「GitHub Actions」にしておく）。公開されるのは preview の画面、サンプルのアバター、サンプル音声。

- `avatars/index.json` にあるアバターを選んで開く（`?avatar=NAME`）。
- 再生・一時停止、動きの大きさ、口の大きさと速さ（preview では速さを 0.5 にして、標準よりゆっくり動かす）、パーツの色分け。
- 口パクの確認：サンプル音声、音声ファイル、マイク。サンプル音声は「こんにちは、お元気ですか」を Gemini TTS（`gemini-3.8-flash-tts`、声は Kore）で読ませたもので、`preview/public/sample-voice.wav` としてリポジトリに含める。
- 確認シート（`?sheet=1`）：まばたき5段階、口の開き5段階、首振り（1.0×・2.0×）を並べて描く。AI はこれを見て仕上がりを確かめる。

## 決めていること

- 対象はバストアップの正面絵、口を閉じた絵。
- 白目などの欠けたレイヤーを合成して補わない。必須レイヤーが欠けたら、別シードか分割のやり直しで対応する。
- 灰色の縁取りの検出など、特定の画像向けの品質チェックは標準の手順に含めない。分割結果の良し悪しは、AI が preview と分割結果の画像を見て判断する。
- 分割の VM は g2-standard-4、Spot が基本。使い終わったら必ず消す。
