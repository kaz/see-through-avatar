# see-through-avatar

1枚のアニメ調キャラクター画像（バストアップの正面絵）から、Web 上で動くアバターを作る仕組みです。[See-through](https://github.com/shitagaki-lab/see-through) で画像をパーツのレイヤーに分け、呼吸・まばたき・視線・髪の揺れ・音量に合わせた口パクをつけて、WebGL または CPU で描きます。

デモ：https://kaz.github.io/see-through-avatar/

## アプリで使う

[Bun](https://bun.sh/) でランタイムをビルドし、できたファイルをアプリにコピーします。

```sh
bun install
bun run build          # runtime/dist/ に see-through-avatar.js と型定義ができる
```

`runtime/dist/` をアプリにコピーし（例：`vendor/see-through-avatar/`）、表示したいアバターのフォルダ（`avatars/NAME/` の `avatar.json`、`parts/`）を静的ファイルとして置きます。CPU 描画に使う CanvasKit の JavaScript と Wasm は `runtime/dist/cpu/` に含まれます。

```js
import { createAvatar } from './vendor/see-through-avatar/see-through-avatar.js';

const avatar = await createAvatar(document.querySelector('canvas'), '/avatars/female/avatar.json');

// 口パク：再生中の音声（Web Audio の AudioNode）の音量で口を開閉する
avatar.connectAudio(audioNode);
avatar.setMouthSize({ width: 0.9, height: 1 });  // 口の開き方の大きさ
avatar.setMouthSpeed(1);                          // 口が音量に追いつく速さ
```

GPU のない環境では、第3引数に `{ renderer: 'cpu', maxFps: 15 }` を渡すと CPU で描画できます。描画方式の既定は `webgl` です。

API の一覧は [runtime/README.md](runtime/README.md) にあります。

## プレビュー

```sh
bun run preview          # 開発サーバー http://localhost:5173/
bun run preview:build    # 静的ビルド（preview/dist/）
```

`avatars/` のアバターを開いて、動き・口パク・まばたきを確かめられます。`?avatar=NAME&sheet=1` を付けると、まばたき・口・首振りを並べた確認シートを表示します。`main` に push すると GitHub Pages に公開されます。

## アバターを作る

AI エージェントが `skills/` の手順書に沿って作り、人はプレビューを見て修正を指示する前提です。

1. [skills/see-through](skills/see-through/SKILL.md)：GCP の GPU VM（g2-standard-4、Spot）で See-through を実行し、画像をレイヤーに分ける。
2. [skills/create-avatar](skills/create-avatar/SKILL.md)：分割結果からアバターパッケージ（`avatars/NAME/`）を組み上げる。必要なツールは [uv](https://docs.astral.sh/uv/)。

全体の構成とデータ形式は [ARCHITECTURE.md](ARCHITECTURE.md) にまとめています。

## ライセンス

[MIT](LICENSE)
