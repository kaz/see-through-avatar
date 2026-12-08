// Preview page for the avatars in avatars/. Draws with the see-through-avatar runtime (public API + avatar.inspect).
import { createAvatar, type Avatar, type InspectPose, type Landmarks, type Rect } from 'see-through-avatar';

interface Entry { name: string; avatar: string; thumb: string | null; sample: boolean }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
// '/' in the dev server, './' in the static build (so it works under any path, e.g. GitHub Pages)
const BASE = import.meta.env.BASE_URL;
const canvas = $<HTMLCanvasElement>('stage');

let avatar: Avatar | null = null;
let entries: Entry[] = [];
const audio: { ctx: AudioContext | null; src: AudioNode | null; stream: MediaStream | null } = { ctx: null, src: null, stream: null };

// ---------- avatar list ----------
async function loadIndex(): Promise<Entry[]> {
  const res = await fetch(`${BASE}avatars/index.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error('avatars/index.json を読み込めませんでした。');
  return (await res.json()).avatars ?? [];
}

function renderList(current: string): void {
  $('avatarList').replaceChildren(...entries.map(e => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(e.name === current));
    if (e.thumb) {
      const img = document.createElement('img');
      img.src = `${BASE}avatars/${e.thumb}`; img.alt = '';
      b.append(img);
    } else {
      b.append(document.createElement('span'));
    }
    const label = document.createElement('span');
    label.textContent = e.name;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = e.sample ? 'サンプル' : '作成したアバター';
    label.append(tag);
    b.append(label);
    b.addEventListener('click', () => void open(e.name));
    li.append(b);
    return li;
  }));
}

// ---------- opening an avatar ----------
async function open(name: string): Promise<void> {
  const entry = entries.find(e => e.name === name);
  if (!entry) return;
  stopAudio();
  avatar?.dispose(); avatar = null;
  renderList(name);
  const loading = $('loading');
  loading.hidden = false; loading.textContent = '読み込み中…';
  $('avatarName').textContent = name;
  const url = new URL(location.href); url.searchParams.set('avatar', name); history.replaceState(null, '', url);
  try {
    const seed = params.has('seed') ? Number(params.get('seed')) : undefined;
    avatar = await createAvatar(canvas, `${BASE}avatars/${entry.avatar}`, { seed, autoplay: true });
  } catch (err) {
    loading.textContent = `開けませんでした：${(err as Error).message}`;
    return;
  }
  loading.hidden = true;
  $('partCount').textContent = `${avatar.inspect.parts.length} パーツ`;
  // controls start from the avatar's tuned values
  const m = avatar.getMouthSize();
  setRange('mouthWidth', m.width, 2); setRange('mouthHeight', m.height, 2);
  avatar.setMouthSpeed(Number($<HTMLInputElement>('mouthSpeed').value));
  if (params.has('intensity')) avatar.intensity = Number(params.get('intensity'));
  setRange('intensity', avatar.intensity, 1, '×');
  avatar.inspect.setTint($<HTMLInputElement>('tint').checked);
  applyFps();
  updatePlay();
  renderLegend();
  if (!$('sheet').hidden) renderSheet();
}

function setRange(id: string, v: number, digits: number, unit = ''): void {
  $<HTMLInputElement>(id).value = String(v);
  $(id + 'Out').textContent = v.toFixed(digits) + unit;
}

// ---------- controls ----------
function updatePlay(): void {
  const on = !!avatar && avatar.playing;
  $('play').setAttribute('aria-pressed', String(on));
  $('playLabel').textContent = on ? '一時停止' : '再生';
}
const num = (e: Event) => Number((e.target as HTMLInputElement).value);
// The frame-rate cap is off by default (the runtime then draws at the display's refresh rate).
function applyFps(): void {
  const on = $<HTMLInputElement>('fpsLimit').checked, range = $<HTMLInputElement>('maxFps');
  range.disabled = !on;
  $('maxFpsOut').textContent = `${range.value} fps`;
  if (avatar) avatar.maxFps = on ? Number(range.value) : Infinity;
}
$('fpsLimit').addEventListener('change', applyFps);
$('maxFps').addEventListener('input', applyFps);
$('play').addEventListener('click', () => { if (!avatar) return; if (avatar.playing) avatar.pause(); else avatar.play(); updatePlay(); });
$('intensity').addEventListener('input', e => { const v = num(e); if (avatar) avatar.intensity = v; setRange('intensity', v, 1, '×'); });
$('tint').addEventListener('change', e => {
  avatar?.inspect.setTint((e.target as HTMLInputElement).checked);
  renderLegend();
  if (!$('sheet').hidden) renderSheet();
});
$('mouthWidth').addEventListener('input', e => { const v = num(e); avatar?.setMouthSize({ width: v }); setRange('mouthWidth', v, 2); });
$('mouthHeight').addEventListener('input', e => { const v = num(e); avatar?.setMouthSize({ height: v }); setRange('mouthHeight', v, 2); });
// How fast the mouth follows the voice is the app's choice; the preview runs it slower than the runtime default (1).
$('mouthSpeed').addEventListener('input', e => { const v = num(e); avatar?.setMouthSpeed(v); setRange('mouthSpeed', v, 2); });

function renderLegend(): void {
  const ul = $('legend');
  ul.hidden = !$<HTMLInputElement>('tint').checked || !avatar;
  if (!avatar) return;
  ul.replaceChildren(...avatar.inspect.parts.map(p => {
    const li = document.createElement('li');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = p.color;
    li.append(sw, `${p.name}（${p.role}）`);
    return li;
  }));
}

// ---------- read-outs ----------
type Pose = Required<InspectPose>;
const deg = (r: number) => `${r >= 0 ? '+' : '−'}${Math.abs((r * 180) / Math.PI).toFixed(1)}°`;
const READ: { label: string; bi: boolean; fmt: (P: Pose) => [string, number] }[] = [
  { label: '呼吸', bi: false, fmt: P => [`${Math.round(P.breath * 100)}%`, P.breath] },
  { label: '首の傾き', bi: true, fmt: P => [deg(P.roll), P.roll / 0.13] },
  { label: '顔の向き', bi: true, fmt: P => [deg(P.yaw), P.yaw / 0.25] },
  { label: '目の開き', bi: false, fmt: P => [`${Math.round((1 - P.blink) * 100)}%`, 1 - P.blink] },
  { label: '口の開き', bi: false, fmt: P => [`${Math.round(P.mouthOpen * 100)}%`, P.mouthOpen] },
];
const readEls = READ.map(r => {
  const div = document.createElement('div');
  div.innerHTML = `<dt>${r.label}</dt><dd>–</dd><div class="meter${r.bi ? ' bi' : ''}"><i></i></div>`;
  $('readouts').append(div);
  return { ...r, dd: div.querySelector('dd')!, bar: div.querySelector('i')! };
});
setInterval(() => {
  if (!avatar) return;
  const P = avatar.inspect.pose;
  for (const r of readEls) {
    const [txt, v] = r.fmt(P);
    r.dd.textContent = txt;
    if (r.bi) { const c = Math.max(-1, Math.min(1, v)); r.bar.style.left = (c < 0 ? 50 + c * 50 : 50) + '%'; r.bar.style.width = Math.abs(c) * 50 + '%'; }
    else { r.bar.style.left = '0'; r.bar.style.width = Math.max(0, Math.min(1, v)) * 100 + '%'; }
  }
}, 100);

// ---------- lip-sync sources ----------
function audioCtx(): AudioContext {
  audio.ctx ??= new AudioContext();
  if (audio.ctx.state === 'suspended') void audio.ctx.resume();
  return audio.ctx;
}
const setAudioStatus = (msg: string) => { $('audioStatus').textContent = msg; };
const stopBtn = $<HTMLButtonElement>('stopAudio');

function stopAudio(msg?: string): void {
  const src = audio.src;
  if (src) {
    if (src instanceof AudioBufferSourceNode) { src.onended = null; try { src.stop(); } catch { /* already stopped */ } }
    try { src.disconnect(); } catch { /* ignore */ }
  }
  audio.stream?.getTracks().forEach(t => t.stop());
  audio.src = null; audio.stream = null;
  avatar?.disconnectAudio();
  stopBtn.disabled = true;
  if (msg) setAudioStatus(msg);
}

function playBuffer(buf: AudioBuffer, label: string): void {
  stopAudio();
  const ctx = audioCtx(), src = ctx.createBufferSource();
  src.buffer = buf; src.connect(ctx.destination);
  avatar?.connectAudio(src);
  src.onended = () => { if (audio.src === src) stopAudio(`${label}の再生が終わりました。`); };
  audio.src = src;
  stopBtn.disabled = false;
  src.start();
  setAudioStatus(`${label}を再生中（${buf.duration.toFixed(1)} 秒）`);
}

// Sample voice: "こんにちは、お元気ですか" by Gemini TTS (preview/public/sample-voice.wav).
$('sampleVoice').addEventListener('click', async () => {
  const ctx = audioCtx(); // create / resume inside the click so the browser lets it play
  stopAudio();
  setAudioStatus('サンプル音声を読み込み中…');
  try {
    const res = await fetch(`${BASE}sample-voice.wav`, { cache: 'no-store' });
    if (!res.ok) throw new Error(await res.text());
    playBuffer(await ctx.decodeAudioData(await res.arrayBuffer()), 'サンプル音声（こんにちは、お元気ですか）');
  } catch (err) {
    setAudioStatus(`サンプル音声を再生できませんでした：${(err as Error).message}`);
  }
});
$('audioFile').addEventListener('change', async e => {
  const input = e.target as HTMLInputElement, f = input.files?.[0];
  input.value = '';
  if (!f) return;
  stopAudio();
  setAudioStatus(`${f.name} を読み込み中…`);
  try { playBuffer(await audioCtx().decodeAudioData(await f.arrayBuffer()), `${f.name} `); }
  catch { setAudioStatus(`${f.name} は音声として読み込めませんでした。`); }
});
$('mic').addEventListener('click', async () => {
  stopAudio();
  const ctx = audioCtx();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const src = ctx.createMediaStreamSource(stream);
    avatar?.connectAudio(src);
    audio.src = src; audio.stream = stream;
    stopBtn.disabled = false;
    setAudioStatus('マイクの声で口を動かしています。');
  } catch {
    setAudioStatus('マイクを使えませんでした。ブラウザのマイクの許可を確認してください。');
  }
});
stopBtn.addEventListener('click', () => stopAudio('止めました。'));

// ---------- check sheet ----------
function regions(L: Landmarks, size: [number, number]): Record<'eyes' | 'mouth' | 'head' | 'full', Rect> {
  const eyes = L.eyes;
  const ex0 = Math.min(...eyes.map(e => e.x0)) - 45, ex1 = Math.max(...eyes.map(e => e.x1)) + 45;
  const ey0 = Math.min(...eyes.flatMap(e => e.yu)) - 40, ey1 = Math.max(...eyes.flatMap(e => e.yl)) + 25;
  const ml = L.mouthLine, mid = ml.ys[ml.ys.length >> 1];
  const [fx0, fy0, fx1, fy1] = L.face, fw = fx1 - fx0, fh = fy1 - fy0;
  const fit = ([x, y, w, h]: Rect): Rect => {
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    return [x0, y0, Math.min(size[0], x + w) - x0, Math.min(size[1], y + h) - y0];
  };
  return {
    eyes: fit([ex0, ey0, ex1 - ex0, ey1 - ey0]),
    mouth: fit([ml.x0 - 40, mid - 40, ml.x1 - ml.x0 + 80, 95]),
    head: fit([fx0 - 0.2 * fw, fy0 + 0.33 * fh, 1.4 * fw, 0.52 * fh]),
    full: [0, 0, size[0], size[1]],
  };
}

interface SheetRow { title: string; rect: Rect; scale: number; cols?: number; tiles: [string, InspectPose][] }

function renderSheet(): void {
  if (!avatar) return;
  const I = avatar.inspect, R = regions(I.landmarks, I.size);
  const turn = (k: number, sgn: number): InspectPose => ({ yaw: 0.06 * k * sgn, pitch: 0.024 * k * sgn, roll: 0.03 * k * sgn });
  const steps = [0, 0.25, 0.5, 0.75, 1];
  const rows: SheetRow[] = [
    { title: 'まばたき（目の開き）', rect: R.eyes, scale: 1, tiles: steps.map(b => [`${Math.round((1 - b) * 100)}%`, { blink: b }]) },
    { title: '口の開き', rect: R.mouth, scale: 1.5, tiles: steps.map(o => [`${Math.round(o * 100)}%`, { mouthOpen: o }]) },
    { title: '首振り（耳と輪郭）', rect: R.head, scale: 0.6, tiles: [
      ['正面', {}], ['1.0× 右下', turn(1, 1)], ['1.0× 左上', turn(1, -1)], ['2.0× 右下', turn(2, 1)], ['2.0× 左上', turn(2, -1)],
    ] },
    { title: '全体', rect: R.full, scale: 0.3, cols: 3, tiles: [['正面', {}], ['2.0× 右下', turn(2, 1)], ['2.0× 左上', turn(2, -1)]] },
  ];
  $('sheetRows').replaceChildren(...rows.map(row => {
    const sec = document.createElement('section'); sec.className = 'sheet-row';
    const h = document.createElement('h3'); h.textContent = row.title;
    const grid = document.createElement('div'); grid.className = 'tiles'; grid.style.setProperty('--cols', String(row.cols ?? 5));
    for (const [label, pose] of row.tiles) {
      const fig = document.createElement('figure'); fig.className = 'tile';
      const cap = document.createElement('figcaption'); cap.textContent = label;
      fig.append(I.snapshot(pose, row.rect, row.scale), cap);
      grid.append(fig);
    }
    sec.append(h, grid);
    return sec;
  }));
}

$('sheetBtn').addEventListener('click', () => {
  $('sheet').hidden = false;
  renderSheet();
  const url = new URL(location.href); url.searchParams.set('sheet', '1'); history.replaceState(null, '', url);
  $('sheet').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- start ----------
(async () => {
  if (params.get('tint') === '1') $<HTMLInputElement>('tint').checked = true;
  const note = $('listNote');
  try { entries = await loadIndex(); }
  catch (err) { note.hidden = false; note.textContent = (err as Error).message; $('loading').textContent = note.textContent; return; }
  if (!entries.length) { note.hidden = false; note.textContent = 'avatars/ にアバターがありません。skills/create-avatar で作ってください。'; return; }
  const name = params.get('avatar');
  if (params.get('sheet') === '1') $('sheet').hidden = false;
  await open(name && entries.some(e => e.name === name) ? name : entries[0].name);
})();
