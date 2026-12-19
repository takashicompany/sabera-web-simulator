/*
 * simulator.js — アプリ（sabase）の代わり。iframe のプラグインと sabera.js のメッセージでやりとりし、
 * Glass モデルに命令を渡す。タップ・頭の向き・マイク・電池などの入力をプラグインへ流す。
 */
import { Glass } from './glass.js';

const $ = (id) => document.getElementById(id);
const PROTOCOL = 1;

// ---------- ログ ----------
const logEl = $('log');
const MAX_LOG = 400;
function log(level, msg) {
  if (level === 'call' && $('logHideFrames').checked && /^sendCanvasAnimationFrame|^sendImage/.test(msg)) return;
  if (level === 'call' && !$('logCalls').checked) return;
  const row = document.createElement('div');
  row.className = `log-row log-${level}`;
  const t = new Date();
  row.textContent = `${t.toLocaleTimeString('ja-JP', { hour12: false })}.${String(t.getMilliseconds()).padStart(3, '0')}  ${msg}`;
  logEl.appendChild(row);
  while (logEl.childElementCount > MAX_LOG) logEl.firstChild.remove();
  logEl.scrollTop = logEl.scrollHeight;
}
$('logClear').onclick = () => (logEl.textContent = '');

// ---------- 頭の向き（IMU） ----------
const imu = { yaw: 0, pitch: 0, sample: null, started: false, startAt: 0, timer: null, prev: null };

function getImu() { return imu; }

// ---------- 接続状態 ----------
const sim = {
  connected: true, // グラスと BLE でつながっているか
  paused: false, // pauseConnection で接続を公式アプリなどに譲っているか（SDK 1.2.1）
  battery: 80,
  charging: false,
  micStreaming: false,
};

// ---------- グラス ----------
const glass = new Glass($('display'), {
  log,
  getImu,
  getStatus: () => ({ connected: sim.connected, battery: sim.battery }),
  emit: (event, data) => emitEvent(event, data),
});

/** プラグインがグラスと話せるか */
function appConnected() { return sim.connected && !sim.paused; }

// ---------- iframe との橋渡し ----------
const frame = $('app');
function sendToApp(msg) {
  if (frame.contentWindow) frame.contentWindow.postMessage(Object.assign({ sabera: PROTOCOL }, msg), '*');
}
function emitEvent(event, data) {
  if (!appConnected() && event !== 'connection' && event !== 'state') return;
  sendToApp({ kind: 'event', event, data });
}
function stateSnapshot() {
  return { connected: appConnected(), paused: sim.paused, batteryLevel: sim.battery, charging: sim.charging, firmware: glass.firmware, host: 'simulator' };
}

// ---------- 通信路（Bluetooth の遅さの真似） ----------
const link = { queue: [], busy: false, sentBytes: 0, windowStart: performance.now() };

function estimateBytes(method, args) {
  let bytes = 12;
  const img = (w, h) => Math.ceil((w * h * 3) / 8 * 0.6); // 3bit + RLE を雑に見積もる
  for (const [k, v] of Object.entries(args || {})) {
    if (typeof v === 'string' && k !== 'grayscale') bytes += new TextEncoder().encode(v).length + 3;
    else if (typeof v === 'number' || typeof v === 'boolean') bytes += 5;
  }
  if (args && args.grayscale) bytes += img(args.width, args.height);
  if (args && args.map) bytes += img(args.map.width, args.map.height);
  if (args && args.elements) bytes += args.elements.reduce((s, e) => s + 16 + new TextEncoder().encode(String(e.text ?? '')).length, 0);
  if (args && args.texts) bytes += Object.values(args.texts).reduce((s, t) => s + 4 + new TextEncoder().encode(String(t)).length, 0);
  return bytes;
}

function enqueue(method, args, done) {
  const bytes = estimateBytes(method, args);
  link.queue.push({ method, args, bytes, done });
  pumpLink();
}

async function pumpLink() {
  if (link.busy) return;
  link.busy = true;
  while (link.queue.length) {
    const item = link.queue[0];
    const kbps = Number($('throughput').value);
    if (!$('instant').checked) {
      await new Promise((r) => setTimeout(r, (item.bytes / (kbps * 1024)) * 1000));
    }
    link.queue.shift();
    link.sentBytes += item.bytes;
    if (!appConnected()) {
      log('warn', `${item.method}: 送信中に切断された。捨てられた`);
      if (item.done) item.done(undefined);
      continue;
    }
    let value;
    try {
      value = glass.apply(item.method, item.args);
      // ホーム画面アニメーションのフレームは BUSY の再送を待つ（その間ほかの送信も止まる）
      if (value && typeof value.then === 'function') value = await value;
    } catch (err) {
      log('error', `${item.method}: ${err.message}`);
    }
    if (item.done) item.done(value);
  }
  link.busy = false;
}

// グラスに届いて結果が返るまで待つ命令（SDK の suspend 関数）。未接続のときの値も決めておく
const AWAITED = {
  // グラスの設定（読むだけ）と、キャンバスのうち見える範囲。未接続なら読めない（見える範囲は全体 576×360 を「読めなかった」として返す）
  readSettings: { offline: null },
  getVisibleCanvas: { offline: { x: 0, y: 0, width: 576, height: 360, source: 'fallback' } },
  transferHomeLayoutImage: { offline: false }, // Boolean: 全チャンクを書き込めたか
  sendHomeLayoutAnimationFrame: { offline: 'BUSY' }, // HomeLayoutFrameResult（実物のグラスで送れたときは SENT。上限まで BUSY なら BUSY）
};

// スマホ側の状態を変えるだけの命令（グラスに届く前にシミュレーターが扱う）
const LOCAL = {
  startImuData() { startImu(); },
  stopImuData() { stopImu(); },
  startMicStreaming() { startMic(); },
  stopMicStreaming() { stopMic(); },
  requestSystemStatus() {
    emitEvent('battery', { level: sim.battery });
    emitEvent('charging', { charging: sim.charging });
  },
};

function summarize(method, args) {
  const parts = [];
  for (const [k, v] of Object.entries(args || {})) {
    if (k === 'grayscale') { parts.push(`${args.width}x${args.height}画像`); continue; }
    if (k === 'width' || k === 'height') continue;
    if (v && typeof v === 'object' && v.grayscale) { parts.push(`${k}=${v.width}x${v.height}画像`); continue; }
    let s = typeof v === 'string' ? JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…' : v) : JSON.stringify(v);
    if (s && s.length > 80) s = s.slice(0, 80) + '…';
    parts.push(`${k}=${s}`);
  }
  return `${method}(${parts.join(', ')})`;
}

window.addEventListener('message', (e) => {
  if (e.source !== frame.contentWindow) return;
  const msg = e.data;
  if (!msg || msg.sabera !== PROTOCOL) return;
  if (msg.kind === 'hello') {
    sendToApp({ kind: 'event', event: 'state', data: stateSnapshot() });
    log('info', 'プラグインが接続を確認した（hello）');
    return;
  }
  if (msg.kind !== 'call') return;
  const { id, method, args } = msg;
  log('call', summarize(method, args));
  if (!(('cmd_' + method) in glass)) {
    sendToApp({ kind: 'result', id, ok: false, error: `unknown method: ${method}` });
    log('error', `未対応のメソッド: ${method}`);
    return;
  }
  const awaited = AWAITED[method];
  const reply = (value) => sendToApp({ kind: 'result', id, ok: true, value });
  // SDK と同じく投げっぱなし（待つ命令だけはグラスに届いてから返す）。未接続なら捨てる
  if (!awaited) reply();
  if (!appConnected()) {
    log('warn', `${method}: ${sim.paused ? '接続を一時停止中' : '未接続'}なので捨てられた`);
    if (awaited) reply(awaited.offline);
    return;
  }
  // ファーム未対応の命令は、シミュレーター側の入力（IMU など）も動かさない
  if (LOCAL[method] && glass.supports(method)) LOCAL[method](args);
  enqueue(method, args, awaited ? (v) => reply(v === undefined ? awaited.offline : v) : null);
});

// ---------- プラグインの読み込み ----------
function loadApp(url) {
  frame.src = url;
  $('appUrl').value = url;
  const u = new URL(location.href);
  u.searchParams.set('app', url);
  history.replaceState(null, '', u);
  stopMic();
  stopImu();
  log('info', `プラグインを読み込む: ${url}`);
}
$('loadApp').onclick = () => loadApp($('appUrl').value.trim());
$('appUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadApp($('appUrl').value.trim()); });
$('reloadApp').onclick = () => loadApp($('appUrl').value.trim());
$('examples').onchange = (e) => { if (e.target.value) loadApp(e.target.value); e.target.value = ''; };

// ---------- 接続・ファーム・電池 ----------
function notifyConnection() {
  sendToApp({ kind: 'event', event: 'connection', data: { connected: appConnected(), paused: sim.paused } });
}
$('connected').onchange = (e) => {
  sim.connected = e.target.checked;
  if (!sim.connected) glass.onDisconnected();
  notifyConnection();
  if (sim.connected) emitEvent('visibleCanvas', glass.visibleCanvas());
  log('info', sim.connected ? 'グラスと接続した' : 'グラスとの接続が切れた');
};
// pauseConnection / resumeConnection（SDK 1.2.1）。アプリが接続を公式アプリに譲る・取り戻す操作の真似。
// 一時停止中はプラグインの命令は届かず、入力も来ない。グラス自体はほかのアプリとつながったまま
$('paused').onchange = (e) => {
  sim.paused = e.target.checked;
  if (sim.paused) { stopMic(); stopImu(); }
  notifyConnection();
  log('info', sim.paused
    ? '接続を一時停止した（pauseConnection）。グラスは公式アプリなどに譲った'
    : '接続を再開した（resumeConnection）。公式アプリと両方つながっている');
};
// グラスの設定（表示の高さ・距離）。変えたらキャンバスの位置が動き、プラグインに visibleCanvas を送る（sabase と同じ）
function applyDisplayLevels() {
  glass.heightLevel = Number($('heightLevel').value) || 0;
  glass.distanceLevel = Number($('distanceLevel').value) || 0;
  const v = glass.visibleCanvas();
  $('visibleCanvas').textContent = `x ${v.x} y ${v.y} ${v.width}×${v.height}`;
  return v;
}
$('heightLevel').onchange = $('distanceLevel').onchange = () => {
  const v = applyDisplayLevels();
  log('info', `表示の高さ ${glass.heightLevel}・距離 ${glass.distanceLevel}（見える範囲 ${v.width}×${v.height}）`);
  emitEvent('visibleCanvas', v);
};
applyDisplayLevels();

$('firmware').onchange = (e) => { glass.firmware = e.target.value; log('info', `ファームを ${glass.firmware} にした`); };
$('battery').oninput = (e) => {
  sim.battery = Number(e.target.value);
  $('batteryVal').textContent = `${sim.battery}%`;
  emitEvent('battery', { level: sim.battery });
};
$('charging').onchange = (e) => { sim.charging = e.target.checked; emitEvent('charging', { charging: sim.charging }); };
$('throughput').oninput = (e) => ($('throughputVal').textContent = `${e.target.value} KB/s`);
$('resetGlass').onclick = () => { glass.reset(); log('info', 'グラスの表示をリセットした'); };
$('userHome').onclick = () => glass.userGoHome();

// ---------- ジェスチャー ----------
function gesture(type) {
  if (!appConnected()) { log('warn', `ジェスチャー ${type}: ${sim.paused ? '一時停止中' : '未接続'}なので届かない`); return; }
  emitEvent('gesture', { type });
  log('input', `ジェスチャー: ${type}`);
  flash();
}
function flash() {
  const pad = $('touchpad');
  pad.classList.add('hit');
  setTimeout(() => pad.classList.remove('hit'), 150);
}
document.querySelectorAll('[data-gesture]').forEach((b) => (b.onclick = () => gesture(b.dataset.gesture)));

// タッチパッド: 1回=タップ、2回=ダブルタップ、長押し=ホールド
(() => {
  const pad = $('touchpad');
  const HOLD_MS = 600;
  const DOUBLE_MS = 300;
  let holdTimer = null;
  let held = false;
  let tapTimer = null;
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    held = false;
    holdTimer = setTimeout(() => { held = true; gesture('HOLD'); }, HOLD_MS);
  });
  pad.addEventListener('pointerup', () => {
    clearTimeout(holdTimer);
    if (held) return;
    if (tapTimer) {
      clearTimeout(tapTimer);
      tapTimer = null;
      gesture('DOUBLE_TAP');
    } else {
      tapTimer = setTimeout(() => { tapTimer = null; gesture('SINGLE_TAP'); }, DOUBLE_MS);
    }
  });
  pad.addEventListener('pointerleave', () => clearTimeout(holdTimer));
})();

// キーボード（シミュレーター側にフォーカスがあるとき）
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  const step = e.shiftKey ? 15 : 5;
  switch (e.key) {
    case ' ': gesture('SINGLE_TAP'); break;
    case 'd': case 'D': gesture('DOUBLE_TAP'); break;
    case 'h': case 'H': gesture('HOLD'); break;
    case 'ArrowLeft': setHead(imu.yaw - step, imu.pitch); break;
    case 'ArrowRight': setHead(imu.yaw + step, imu.pitch); break;
    case 'ArrowUp': setHead(imu.yaw, imu.pitch + step); break;
    case 'ArrowDown': setHead(imu.yaw, imu.pitch - step); break;
    case '0': setHead(0, 0); break;
    default: return;
  }
  e.preventDefault();
});

// ---------- 頭の向き ----------
// UI の「右を向く」を正とする。SDK のヨーは右を向くと減る（公式サンプルの記述）ので反転して渡す
function setHead(turnRight, pitch) {
  imu.yaw = Math.max(-180, Math.min(180, turnRight));
  imu.pitch = Math.max(-90, Math.min(90, pitch));
  $('yaw').value = imu.yaw;
  $('pitch').value = imu.pitch;
  $('yawVal').textContent = `${imu.yaw.toFixed(0)}°`;
  $('pitchVal').textContent = `${imu.pitch.toFixed(0)}°`;
}
$('yaw').oninput = (e) => setHead(Number(e.target.value), imu.pitch);
$('pitch').oninput = (e) => setHead(imu.yaw, Number(e.target.value));
$('headReset').onclick = () => setHead(0, 0);

// 表示部をドラッグして頭を動かす
(() => {
  const el = $('display');
  let drag = null;
  el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, yaw: imu.yaw, pitch: imu.pitch }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    setHead(drag.yaw + (e.clientX - drag.x) * 0.4, drag.pitch - (e.clientY - drag.y) * 0.4);
  });
  el.addEventListener('pointerup', () => (drag = null));
})();

function makeImuSample() {
  const now = performance.now();
  const yawDegrees = -imu.yaw;
  const pitchDegrees = imu.pitch;
  const prev = imu.prev;
  const dt = prev ? (now - prev.t) / 1000 : 0;
  const rate = (a, b) => (dt > 0 ? (a - b) / dt : 0);
  const p = (pitchDegrees * Math.PI) / 180;
  const sample = {
    timestampMs: Math.round(now - imu.startAt),
    accelXMilliG: 0,
    accelYMilliG: Math.round(-Math.sin(p) * 1000),
    accelZMilliG: Math.round(Math.cos(p) * 1000),
    gyroXDps: prev ? rate(pitchDegrees, prev.pitch) : 0,
    gyroYDps: 0,
    gyroZDps: prev ? rate(yawDegrees, prev.yaw) : 0,
    pitchDegrees,
    yawDegrees,
  };
  imu.prev = { t: now, yaw: yawDegrees, pitch: pitchDegrees };
  return sample;
}

function startImu() {
  stopImu();
  imu.started = true;
  imu.startAt = performance.now();
  imu.prev = null;
  const hz = Math.max(1, Number($('imuHz').value) || 20);
  imu.timer = setInterval(() => {
    imu.sample = makeImuSample();
    // 通信が詰まっているときは実物のグラスと同じくサンプルを捨てる
    if (link.queue.length > 4 && !$('instant').checked) return;
    emitEvent('imu', imu.sample);
  }, 1000 / hz);
  $('imuState').textContent = `送信中 ${hz}Hz`;
}
function stopImu() {
  clearInterval(imu.timer);
  imu.timer = null;
  imu.started = false;
  imu.sample = null;
  $('imuState').textContent = '停止';
}
$('imuHz').onchange = () => { if (imu.started) startImu(); };

// ---------- マイク ----------
const mic = { ctx: null, stream: null, node: null, src: null, buf: [], level: 0 };
const WORKLET = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('sabera-tap', Tap);
`;

async function startMic() {
  stopMic();
  sim.micStreaming = true;
  const source = $('micSource').value;
  try {
    mic.ctx = new AudioContext();
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await mic.ctx.audioWorklet.addModule(url);
    if (source === 'pc') {
      mic.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      mic.src = mic.ctx.createMediaStreamSource(mic.stream);
    } else {
      const osc = mic.ctx.createOscillator();
      osc.frequency.value = 440;
      const gain = mic.ctx.createGain();
      gain.gain.value = source === 'tone' ? 0.3 : 0;
      osc.connect(gain);
      osc.start();
      mic.src = gain;
    }
    mic.node = new AudioWorkletNode(mic.ctx, 'sabera-tap');
    const ratio = mic.ctx.sampleRate / 16000;
    let pos = 0;
    mic.node.port.onmessage = (ev) => {
      const input = ev.data;
      // 16kHz へ間引き（線形補間）
      for (; pos < input.length; pos += ratio) {
        const i = Math.floor(pos);
        const f = pos - i;
        const a = input[i];
        const b = i + 1 < input.length ? input[i + 1] : a;
        mic.buf.push(a + (b - a) * f);
      }
      pos -= input.length;
      // 320 サンプル（640 バイト = 20ms）ずつ送る
      while (mic.buf.length >= 320) {
        const chunk = mic.buf.splice(0, 320);
        const pcm = new Int16Array(320);
        let peak = 0;
        for (let i = 0; i < 320; i++) {
          const v = Math.max(-1, Math.min(1, chunk[i]));
          pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
          peak = Math.max(peak, Math.abs(v));
        }
        mic.level = Math.max(peak, mic.level * 0.9);
        const u8 = new Uint8Array(pcm.buffer);
        let s = '';
        for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
        emitEvent('mic', { pcm: btoa(s) });
      }
    };
    mic.src.connect(mic.node);
    $('micState').textContent = `送信中（${{ pc: 'PCマイク', tone: '440Hz', silence: '無音' }[source]}）`;
  } catch (err) {
    log('error', `マイクを開けない: ${err.message}`);
    stopMic();
  }
}
function stopMic() {
  sim.micStreaming = false;
  if (mic.stream) mic.stream.getTracks().forEach((t) => t.stop());
  if (mic.ctx) mic.ctx.close();
  Object.assign(mic, { ctx: null, stream: null, node: null, src: null, buf: [], level: 0 });
  $('micState').textContent = '停止';
}

// ---------- 状態表示 ----------
setInterval(() => {
  $('statusLine').textContent =
    `ページ: ${glass.page}   ファーム: ${glass.firmware}   送信待ち: ${link.queue.length}件${sim.paused ? '   一時停止中' : ''}`;
  const kb = link.sentBytes / 1024;
  const sec = (performance.now() - link.windowStart) / 1000;
  if (sec >= 1) {
    $('linkRate').textContent = `${(kb / sec).toFixed(1)} KB/s`;
    link.sentBytes = 0;
    link.windowStart = performance.now();
  }
  $('micMeter').style.width = `${Math.round(mic.level * 100)}%`;
}, 250);

// ---------- 起動 ----------
setHead(0, 0);
$('batteryVal').textContent = `${sim.battery}%`;
$('throughputVal').textContent = `${$('throughput').value} KB/s`;
loadApp(new URL(location.href).searchParams.get('app') || 'examples/showcase/');
