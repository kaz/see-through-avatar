# see-through-avatar runtime

See-through で分けたレイヤーから作ったアバターパッケージ（`avatars/NAME/avatar.json`）を、WebGL または CanvasKit の CPU レンダラーで動かして表示するランタイム。

## 取り込み方

リポジトリの直下で `bun install` と `bun run build` を実行して `runtime/dist/` を作り（dist はコミットしない）、それをアプリのリポジトリにそのままコピーする（例：`vendor/see-through-avatar/`）。表示したいアバターのフォルダ（`avatar.json`、`parts/`）も、アプリの静的ファイルとして置く。

```html
<canvas id="avatar" style="width: 480px; height: 480px"></canvas>
<script type="module">
  import { createAvatar } from './vendor/see-through-avatar/see-through-avatar.js';

  const avatar = await createAvatar(document.getElementById('avatar'), '/avatars/female/avatar.json');

  // 口パク：音声を Web Audio で再生し、その音量で口を開閉する
  const ctx = new AudioContext();
  const src = ctx.createBufferSource();
  src.buffer = await ctx.decodeAudioData(await (await fetch('/voice.wav')).arrayBuffer());
  src.connect(ctx.destination);
  avatar.connectAudio(src);
  src.onended = () => avatar.disconnectAudio();
  src.start();
</script>
```

`dist/VERSION` に版番号が入っている。更新するときは `dist/` を丸ごと置き換える。

### CPU で描く

```js
const avatar = await createAvatar(canvas, '/avatars/female/avatar.json', {
  renderer: 'cpu',
  maxFps: 15,
});
```

`renderer` は `'webgl'`（既定）または `'cpu'` です。CPU を選ぶと、ランタイムが同じ配布ディレクトリの `cpu/` から CanvasKit と Wasm を初回に読み込みます。`connectAudio()` による口パクや `dispose()` はどちらでも使えます。

## API

| | |
|---|---|
| `createAvatar(canvas, src, options?)` | パッケージ（`avatar.json` の URL か、読み込み済みのオブジェクト）を読み、canvas に描き始める。canvas の表示サイズに合わせて描画解像度を決め、絵は縦横比を保って中央に収める |
| `avatar.connectAudio(node)` | 渡した `AudioNode` の音量で口を開閉する。音量は直近のピークに合わせて自動で正規化する |
| `avatar.disconnectAudio()` | 音声から外す（口は閉じる） |
| `avatar.setMouthSize({ width, height })` | 口の開き方の大きさ。`width`：閉じた口の幅のうち開く部分の割合（0.3〜1）、`height`：開く高さの倍率（0〜2） |
| `avatar.getMouthSize()` | 今の値（既定は width 0.9、height 1。アバターの調整値があればそれ） |
| `avatar.setMouthSpeed(speed)` | 口が音量に追いつく速さ（0.1〜4）。1 が標準で、開くのに約 35ms、閉じるのに約 75ms。0.5 なら倍の時間をかけてゆっくり動く。どのくらい機敏に見せるかはアプリが決める |
| `avatar.getMouthSpeed()` | 今の値 |
| `avatar.intensity` | 動きの大きさ（1 が標準、0.4〜4 が目安） |
| `avatar.play()` / `avatar.pause()` / `avatar.playing` | 動きの再生・一時停止（一時停止中も口パクは続く） |
| `avatar.maxFps` | 1 秒に描くフレーム数の上限。既定は `Infinity`（上限なし。ディスプレイのリフレッシュレートで描く）。下げても動く速さは変わらず、滑らかさだけが落ちる |
| `avatar.alwaysDraw` | canvas が画面に見えていないあいだも描くか。既定は `false` |
| `avatar.dispose()` | 止めて描画に使った資源を解放する |

`options`：`autoplay`（既定は OS の「視差効果を減らす」が無効なら true）、`intensity`、`maxPixelRatio`（既定 2）、`maxFps`（既定は上限なし）、`alwaysDraw`（既定 false）、`seed`（まばたきなどの間合いを固定）、`baseUrl`（オブジェクトで渡すときの画像の基準 URL）。

canvas が画面に見えていないあいだ（スクロールで外れている、`display: none`、DOM に入れていない）は、描画も動きも止まる。見えない canvas を `captureStream()` などの入力に使うときは、`alwaysDraw` を true にする。ただし、タブが裏にあるあいだはブラウザが描画の合図を止めるので、このときは `alwaysDraw` が true でも描かれない。

`avatar.inspect` は preview のための口（姿勢の固定、パーツの色分け、静止画の書き出し）で、アプリからは使わない。

## 開発

リポジトリ直下の bun workspace（runtime と preview）で開発する。

```
bun install
bun run build      # 型チェック → dist/see-through-avatar.js と型定義を書き出す
bun run preview    # http://localhost:5173/（Vite）で src/ をそのまま使って確認する
```

workspace 内では、パッケージ `see-through-avatar` の入口が `src/index.ts` を指す（preview はビルドなしでソースを使う）。アプリに渡すのは `bun run build` で作る `dist/`。ソースは `src/`。パッケージ形式は `src/format.ts` と `ARCHITECTURE.md` を参照。
