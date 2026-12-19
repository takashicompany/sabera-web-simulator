/*
 * glass.js — SABERA グラス側の振る舞いと描画を真似るモデル。
 * 振る舞いは公開ドキュメント（sdk.sabera.glass）の記述に合わせている。
 * 置き場所・文字の大きさは、実物のグラスの画面の取得（640×480）と見比べて合わせた値。
 * 確かめていない画面の細部は推測。
 */

export const DISPLAY_W = 640;
export const DISPLAY_H = 480;
export const CANVAS_W = 576;
export const CANVAS_H = 360;
// 表示の位置はグラスの設定「表示の高さ（DISPLAY_HEIGHT_LEVEL）」「表示の距離（DISPLAY_DISTANCE_LEVEL）」で決まる（実物のグラスで確かめた）:
//   キャンバス（576x360）の左上 = 画面の (32 + 距離, 60 + 高さ)。はみ出した分は見えない（高さ 60〜90・距離 25〜29 で確認）
//   ホーム画面の配置座標の原点 = 画面の (距離, 高さ)（既定の配置のアイコンの位置から。高さ 60 と 90 で確認）
//   汎用テキスト・分割レイアウト・画像のページも、キャンバスの左上から決まった位置に出る（下の draw…）
// 既定は高さ 60・距離 27（高さ 60 ならキャンバス 576×360 が全部見える）
export const DEFAULT_HEIGHT_LEVEL = 60;
export const DEFAULT_DISTANCE_LEVEL = 27;
// 互換のため残す（既定の値のときのキャンバスの左上）
export const CANVAS_X = 32 + DEFAULT_DISTANCE_LEVEL;
export const CANVAS_Y = 60 + DEFAULT_HEIGHT_LEVEL;

/** 設定の値から、キャンバスの左上（画面の座標）と見える範囲（キャンバスの座標）を出す */
export function placement(heightLevel, distanceLevel) {
  const ox = 32 + distanceLevel;
  const oy = 60 + heightLevel;
  const x0 = Math.max(0, -ox), y0 = Math.max(0, -oy);
  const x1 = Math.min(CANVAS_W, DISPLAY_W - ox), y1 = Math.min(CANVAS_H, DISPLAY_H - oy);
  return { originX: ox, originY: oy, visible: { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) } };
}

// キャンバスの文字: 字の大きさ 28px、1 行 38px、ベースラインは行の上端 + 30。全角 28px、ASCII は下の表
export const TEXT_SIZE = 28;
export const TEXT_LINE = 38;
const TEXT_BASELINE = 30;
// ASCII（空白〜~）の 1 字の幅（実物のグラスの画面で測った px）
const ASCII_ADVANCE = [
  6, 9, 13, 15, 15, 25, 19, 7, 9, 9, 13, 15, 7, 9, 7, 11, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 7, 7, 15, 15, 15, 13,
  26, 17, 18, 17, 19, 16, 15, 19, 20, 8, 15, 18, 15, 22, 20, 20, 17, 20, 17, 16, 16, 20, 16, 24, 16, 14, 16, 9, 11, 9, 15, 15,
  16, 15, 17, 14, 17, 15, 9, 15, 17, 7, 7, 15, 7, 25, 17, 16, 17, 17, 10, 13, 10, 17, 14, 22, 13, 14, 13, 9, 7, 9, 15,
];
function scaledIcon(g, x, y, k, fn) { g.ctx.save(); g.ctx.translate(x, y); g.ctx.scale(k, k); fn(); g.ctx.restore(); }
/** 1 字の幅（28px のとき）。ASCII は表、それ以外は全角 28 */
function advance(ch, size = TEXT_SIZE) {
  const c = ch.codePointAt(0);
  const w = c >= 32 && c <= 126 ? ASCII_ADVANCE[c - 32] : 28;
  return (w * size) / TEXT_SIZE;
}
const isAsciiWordChar = (ch) => /[\x21-\x7e]/.test(ch);
/** 実物のグラスと同じ折り返し: 日本語などは字の途中で、英数の単語は単語ごと次の行へ（単語が 1 行より長ければ字で切る） */
function wrapMeasured(text, maxWidth, size = TEXT_SIZE) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    let w = 0;
    const chars = [...para];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (isAsciiWordChar(ch) && (i === 0 || !isAsciiWordChar(chars[i - 1]))) {
        // 単語の始まり: 単語ごと入らなければ改行
        let j = i, ww = 0;
        while (j < chars.length && isAsciiWordChar(chars[j])) ww += advance(chars[j++], size);
        if (w + ww > maxWidth && line && ww <= maxWidth) { lines.push(line); line = ''; w = 0; }
      }
      const a = advance(ch, size);
      if (w + a > maxWidth && line) {
        lines.push(line);
        line = ch === ' ' ? '' : ch;
        w = ch === ' ' ? 0 : a;
      } else {
        line += ch;
        w += a;
      }
    }
    lines.push(line);
  }
  return lines;
}

export const LIMITS = {
  packetTextBytes: 190, // ペイロード合計（TLV の見出しを含む）
  canvasIds: 8,
  canvasImageBufferBytes: 380000,
  imageDisplaySize: 196,
  naviMapSize: 255,
};

const FW_REQUIRED = {
  sendLayout: '1.2.0', sendLayoutTexts: '1.2.0', closeLayout: '1.2.0',
  sendCanvas: '1.2.0', sendCanvasElements: '1.2.0', sendCanvasImage: '1.2.0', removeCanvasImage: '1.2.0',
  clearCanvas: '1.2.0', closeCanvas: '1.2.0', startCanvasAnimation: '1.2.0',
  sendCanvasAnimationFrame: '1.2.0', stopCanvasAnimation: '1.2.0',
  startImuData: '1.2.0', stopImuData: '1.2.0',
  clearAiChat: '1.1.0',
  // ホーム画面の配置・コンテンツ（SDK 1.2.0 で追加。ファーム 1.5.0 以上）
  requestHomeLayout: '1.5.0', sendHomeLayout: '1.5.0', resetHomeLayout: '1.5.0', clearHomeLayoutContent: '1.5.0',
  sendHomeLayoutImage: '1.5.0', transferHomeLayoutImage: '1.5.0', removeHomeLayoutImage: '1.5.0',
  sendHomeLayoutText: '1.5.0', removeHomeLayoutText: '1.5.0',
  startHomeLayoutAnimation: '1.5.0', sendHomeLayoutAnimationFrame: '1.5.0', stopHomeLayoutAnimation: '1.5.0',
};

// TLV の見出しの大きさ（Bluetooth コマンド仕様 0x1A / 0x1B）
const TLV = {
  layoutMode: 5,      // モード TLV（Type1 + Length2 + 値2）
  layoutRegion: 4,    // 領域 TLV（Type1 + Length2 + 領域番号1）+ 本文
  canvasClear: 5,     // 全消去 TLV
  canvasElement: 12,  // テキスト要素 TLV（Type1 + Length2 + id1 + x2 + y2 + 幅2 + 高さ2）+ 本文
  homeText: 13,       // ホームのテキスト。仕様非公開なのでキャンバス要素 + フォント1バイトと推測
};

// ホーム画面の要素。キー名・既定の位置・大きさは実物のグラスの requestHomeLayout の返事
const HOME_DEFAULT = [
  { key: 'BATTERY', x: 0, y: 0, visible: true, width: 132, height: 34 },
  { key: 'NOTIFICATION_BELL', x: 144, y: 0, visible: true, width: 40, height: 40 },
  { key: 'NOTIFICATION_COUNT', x: 192, y: 2, visible: true, width: 56, height: 34 },
  { key: 'BLE_ICON', x: 256, y: 0, visible: true, width: 40, height: 40 },
  { key: 'BLE_TEXT', x: 300, y: 0, visible: true, width: 160, height: 34 },
  { key: 'WEATHER_ICON', x: 0, y: 54, visible: true, width: 40, height: 40 },
  { key: 'TEMPERATURE', x: 44, y: 59, visible: true, width: 96, height: 34 },
  { key: 'DATE', x: 0, y: 96, visible: true, width: 146, height: 34 },
  { key: 'TIME', x: 0, y: 128, visible: true, width: 250, height: 120 },
];
// ホームの文字のフォント。グラスが受け付けるのは SMALL と LARGE（MEDIUM は sabase が断る）。
// SMALL は実物のグラスで確かめた値（大文字の高さ 18px → 25px、ベースラインは箱の上 + 25）。
// LARGE は大文字の幅・上端から 76px 相当（ホームの下端で切れて下側は測れていない。ベースラインは推測）。どちらも単語で折り返す
const HOME_FONT_SIZE = { SMALL: 25, LARGE: 76 };
const HOME_FONT_BASELINE = { SMALL: 25, LARGE: 75 };

const GREEN = [70, 255, 110];
const FONT_FAMILY = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", sans-serif';
const utf8 = new TextEncoder();
const byteLen = (s) => utf8.encode(s).length;

function cmpVersion(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function decodeB64(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

/** 0-255 のグレースケールを 3bit（8階調）に落とし、緑の画像にする */
function toGlassBitmap(width, height, gray) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const level = (gray[i] >> 5) / 7; // 仕様: 画素値 >> 5 で 0〜7
    img.data[i * 4] = GREEN[0] * level;
    img.data[i * 4 + 1] = GREEN[1] * level;
    img.data[i * 4 + 2] = GREEN[2] * level;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** UTF-8 のバイト数で切る（文字の途中では切らない） */
function cutBytes(text, max) {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = byteLen(ch);
    if (used + n > max) break;
    out += ch;
    used += n;
  }
  return out;
}

function wrapText(ctx, text, maxWidth) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const ch of para) {
      if (ctx.measureText(line + ch).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

export class Glass {
  constructor(canvas, { log, getImu, getStatus, emit }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.log = log;
    this.emit = emit || (() => {});
    // ホーム画面の配置はグラスに保存され、再起動・再接続後も残る
    this.homePlacements = HOME_DEFAULT.map((p) => Object.assign({}, p));
    this.homeContent = { texts: new Map(), images: new Map(), anim: null };
    this.getImu = getImu;
    this.getStatus = getStatus || (() => ({ connected: true, battery: null }));
    this.firmware = '1.5.0';
    // グラスの設定（表示の高さ・距離）。シミュレーターでは画面で変えられる（glassSettings でも変えられる）
    this.heightLevel = DEFAULT_HEIGHT_LEVEL;
    this.distanceLevel = DEFAULT_DISTANCE_LEVEL;
    this.reset();
    const loop = () => {
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  reset() {
    this.stopAnimationTimer();
    this.clearHomeContent();
    this.page = 'home';
    this.home = { notificationCount: 0, weather: null, timeSynced: false };
    this.empty = '';
    this.image = null;
    this.inscription = { text: '', lines: [], lastOp: 'content', percent: 0, scrollBack: 0 };
    this.tele = { status: 'READY', mode: 'TELEPROMPT', time: '00:00' };
    this.translate = { source: '', target: '' };
    this.aiChat = { pendingLanguage: null, language: null, bubbles: [], generating: null };
    this.navi = { language: null, status: 'READY', info: null, map: null, largeImage: null, course: null };
    this.layout = null;
    this.canvasState = null;
    this.adjust = null;
    this.toast = null;
    this.wakeupTilt = null;
  }

  // ---- 共通 ----
  warn(msg) { this.log('warn', msg); }

  leavePage() {
    if (this.page === 'home' && this.homeContent.anim) {
      this.warn('ホーム画面のアニメーションを止めずにホームを離れた（バッファを共有するので止めてから離れる）。再生を止めた');
      this.stopHomeAnim();
    }
    if (this.page === 'canvas') this.discardCanvas();
    if (this.page === 'layout') this.layout = null;
  }

  goTo(page) {
    if (this.page !== page) this.leavePage();
    this.page = page;
  }

  requirePage(page, method) {
    if (this.page === page) return true;
    this.warn(`${method}: 「${page}」ページが開いていないので表示されない（今は「${this.page}」）`);
    return false;
  }

  discardCanvas() {
    this.stopAnimationTimer();
    this.canvasState = null;
  }

  ensureCanvas() {
    if (!this.canvasState) this.canvasState = { elements: new Map(), images: new Map(), anim: null };
    this.goTo('canvas');
    return this.canvasState;
  }

  stopAnimationTimer() {
    if (this.canvasState && this.canvasState.anim) {
      clearInterval(this.canvasState.anim.timer);
      this.canvasState.anim = null;
    }
  }

  stopHomeAnim() {
    if (this.homeContent.anim) {
      clearInterval(this.homeContent.anim.timer);
      this.homeContent.anim = null;
    }
  }

  clearHomeContent() {
    this.stopHomeAnim();
    this.homeContent.texts.clear();
    this.homeContent.images.clear();
  }

  /** BLE が切れたとき。ホーム画面に足した画像・テキストは消える（配置は残る） */
  onDisconnected() {
    if (this.homeContent.texts.size || this.homeContent.images.size || this.homeContent.anim) {
      this.log('info', '切断したのでホーム画面に足した画像・テキスト・アニメーションは消えた（配置は残る）');
    }
    this.clearHomeContent();
  }

  /** アニメーションのリングバッファ（キャンバス・ホーム共通）。2枚たまってから再生し、遅れたら直前のコマを保つ */
  makeAnim({ x, y, width, height, intervalMs }) {
    const slots = Math.max(2, Math.floor(LIMITS.canvasImageBufferBytes / (width * height * 2)));
    const anim = { x, y, width, height, intervalMs, slots, queue: [], current: null, playing: false, overflowWarned: false };
    anim.timer = setInterval(() => {
      if (!anim.playing && anim.queue.length >= 2) anim.playing = true;
      if (anim.playing && anim.queue.length) anim.current = anim.queue.shift();
    }, Math.max(16, intervalMs | 0));
    return anim;
  }

  /** 2フレーム分（幅×高さ×2×2）がバッファに収まるか */
  animFits(method, width, height) {
    const need = width * height * 2 * 2;
    if (need > LIMITS.canvasImageBufferBytes) {
      this.warn(`${method}: 2フレーム分 ${need} バイトが画像バッファ ${LIMITS.canvasImageBufferBytes} を超えるので再生できない`);
      return false;
    }
    return true;
  }

  supports(method) {
    const need = FW_REQUIRED[method];
    return !need || cmpVersion(this.firmware, need) >= 0;
  }

  /** ユーザーがグラス側でホームに戻った場合 */
  userGoHome() {
    this.leavePage();
    this.page = 'home';
    this.log('info', 'グラス側の操作でホームに戻った（キャンバス・分割レイアウトは破棄）');
  }

  // ---- コマンド処理 ----
  /** 届いたコマンドを適用する。ファーム未対応なら黙って捨てる（ログには残す） */
  apply(method, args) {
    if (!this.supports(method)) {
      this.warn(`${method}: ファーム ${this.firmware} は未対応（${FW_REQUIRED[method]} 以上）。グラスは黙って読み捨てる`);
      return undefined;
    }
    const fn = this['cmd_' + method];
    if (!fn) {
      this.log('error', `未対応のメソッド: ${method}`);
      return undefined;
    }
    return fn.call(this, args || {});
  }

  // 画面遷移
  cmd_enterHomePage() { this.goTo('home'); }
  cmd_enterEmptyScreenPage() { this.goTo('empty'); this.empty = ''; }
  cmd_enterImageDisplayPage() { this.goTo('image'); this.image = null; }
  cmd_enterTeleprompterPage() { this.goTo('teleprompter'); }
  cmd_enterTranslatePage() { this.goTo('translate'); }
  cmd_enterAiChatPage() {
    if (!this.aiChat.pendingLanguage) {
      this.warn('enterAiChatPage: 先に sendAiChatLanguage を送らないとフォントが決まらない');
    }
    this.aiChat.language = this.aiChat.pendingLanguage;
    this.goTo('aichat');
  }
  cmd_enterNavigationPage() { this.goTo('navi'); }
  cmd_enterGlassAngleAdjustmentPage() { this.goTo('angle'); }
  cmd_enterImuDebugPage() { this.goTo('imudebug'); }

  // 汎用テキスト・画像
  cmd_sendEmptyScreenContent({ content }) {
    if (this.requirePage('empty', 'sendEmptyScreenContent')) this.empty = content;
  }
  cmd_sendImage({ width, height, grayscale }) {
    if (!this.requirePage('image', 'sendImage')) return;
    if (width > LIMITS.imageDisplaySize || height > LIMITS.imageDisplaySize) {
      this.warn(`sendImage: ${width}x${height} は ${LIMITS.imageDisplaySize}x${LIMITS.imageDisplaySize} を超えるので何も表示されない`);
      this.image = null;
      return;
    }
    this.image = { width, height, bitmap: toGlassBitmap(width, height, decodeB64(grayscale)) };
  }

  // 分割レイアウト
  /**
   * 1パケット（ペイロード190バイト）に収まる分だけ残す。
   * head: 先頭の TLV（モード・全消去）の大きさ、per: 1要素あたりの見出しの大きさ
   */
  limitTexts(method, entries, { head = 0, per = 0 } = {}) {
    let used = head;
    let cut = false;
    const out = [];
    for (const [key, raw] of entries) {
      const text = String(raw ?? '');
      const room = LIMITS.packetTextBytes - used - per;
      const n = byteLen(text);
      if (n > room) {
        cut = true;
        out.push([key, cutBytes(text, Math.max(0, room))]);
        used = LIMITS.packetTextBytes;
      } else {
        out.push([key, text]);
        used += per + n;
      }
    }
    if (cut) {
      this.warn(`${method}: ペイロードが${LIMITS.packetTextBytes}バイトを超えた（見出し込み。1要素なら本文 ${LIMITS.packetTextBytes - head - per} バイトまで）。超えた分は届かない`);
    }
    return out;
  }

  cmd_sendLayout({ mode, texts }) {
    const regions = { FULL: 1, TOP_BOTTOM: 2, LEFT_RIGHT: 2, QUAD: 4 }[mode];
    if (!regions) { this.log('error', `sendLayout: 不明な mode ${mode}`); return; }
    this.goTo('layout');
    this.layout = { mode, texts: {} };
    this.applyLayoutTexts('sendLayout', texts, regions);
  }
  cmd_sendLayoutTexts({ texts }) {
    if (this.page !== 'layout' || !this.layout) {
      this.goTo('layout');
      this.layout = { mode: 'FULL', texts: {} };
      this.log('info', 'sendLayoutTexts: レイアウトが閉じていたので全画面1領域で開いた');
    }
    const regions = { FULL: 1, TOP_BOTTOM: 2, LEFT_RIGHT: 2, QUAD: 4 }[this.layout.mode];
    this.applyLayoutTexts('sendLayoutTexts', texts, regions);
  }
  applyLayoutTexts(method, texts, regions) {
    const entries = Object.entries(texts || {}).map(([k, v]) => [Number(k), v]);
    const head = method === 'sendLayout' ? TLV.layoutMode : 0;
    for (const [k, text] of this.limitTexts(method, entries, { head, per: TLV.layoutRegion })) {
      if (!(k >= 0 && k < regions)) { this.warn(`${method}: 領域 ${k} はこの分割にない`); continue; }
      if (text === '') delete this.layout.texts[k];
      else this.layout.texts[k] = text;
    }
  }
  cmd_closeLayout() {
    if (this.page === 'layout') { this.layout = null; this.page = 'home'; }
  }

  // キャンバス
  checkElements(method, elements) {
    if (!Array.isArray(elements)) { this.log('error', `${method}: elements は配列`); return []; }
    const valid = elements.filter((e) => {
      if (!(Number.isInteger(e.id) && e.id >= 0 && e.id < LIMITS.canvasIds)) {
        this.warn(`${method}: id ${e.id} は 0..${LIMITS.canvasIds - 1} の範囲外`);
        return false;
      }
      return true;
    });
    // sendCanvas は全消去 TLV のあとに要素を並べる。sendCanvasElements は要素だけ
    const head = method === 'sendCanvas' ? TLV.canvasClear : 0;
    const limited = this.limitTexts(method, valid.map((e) => [e, e.text]), { head, per: TLV.canvasElement });
    return limited.map(([e, text]) => Object.assign({}, e, { text }));
  }
  cmd_sendCanvas({ elements }) {
    const list = this.checkElements('sendCanvas', elements);
    const cs = this.ensureCanvas();
    // sendCanvas の全消去でアニメーションも止まる（以降のコマはグラスが捨てる）
    if (cs.anim) {
      this.warn('sendCanvas: 全消去でアニメーションが止まった（再生中の文字の更新は sendCanvasElements を使う）');
      this.stopAnimationTimer();
    }
    cs.elements.clear();
    for (const e of list) if (e.text !== '') cs.elements.set(e.id, e);
  }
  cmd_sendCanvasElements({ elements }) {
    const list = this.checkElements('sendCanvasElements', elements);
    const cs = this.ensureCanvas();
    for (const e of list) {
      if (e.text === '') cs.elements.delete(e.id);
      else cs.elements.set(e.id, e);
    }
  }
  imageBufferUsed(exceptId) {
    let sum = 0;
    for (const [id, img] of this.canvasState?.images || []) {
      if (id !== exceptId) sum += img.width * img.height * 2;
    }
    return sum;
  }
  cmd_sendCanvasImage({ id, x, y, width, height, grayscale }) {
    if (this.page === 'navi') {
      this.warn('sendCanvasImage: ナビ表示中はキャンバス画像を使えない（画像バッファを共有）');
      return;
    }
    if (!(Number.isInteger(id) && id >= 0 && id < LIMITS.canvasIds)) {
      this.warn(`sendCanvasImage: id ${id} は 0..${LIMITS.canvasIds - 1} の範囲外`);
      return;
    }
    const cs = this.ensureCanvas();
    if (cs.anim) {
      this.warn('sendCanvasImage: アニメーション再生中だったので再生が止まった');
      this.stopAnimationTimer();
    }
    const total = this.imageBufferUsed(id) + width * height * 2;
    if (total > LIMITS.canvasImageBufferBytes) {
      this.warn(`sendCanvasImage: 画像バッファ超過（${total} / ${LIMITS.canvasImageBufferBytes} バイト）。表示されない`);
      return;
    }
    cs.images.set(id, { x, y, width, height, bitmap: toGlassBitmap(width, height, decodeB64(grayscale)) });
  }
  cmd_removeCanvasImage({ id }) {
    if (this.canvasState) this.canvasState.images.delete(id);
  }
  cmd_clearCanvas() {
    if (!this.canvasState) return;
    this.stopAnimationTimer();
    this.canvasState.elements.clear();
    this.canvasState.images.clear();
  }
  cmd_closeCanvas() {
    if (this.page === 'canvas') { this.discardCanvas(); this.page = 'home'; }
  }
  cmd_startCanvasAnimation({ x, y, width, height, intervalMs }) {
    if (!this.animFits('startCanvasAnimation', width, height)) return;
    const cs = this.ensureCanvas();
    this.stopAnimationTimer();
    if (cs.images.size) this.log('info', 'startCanvasAnimation: 置いてあった画像は消えた（バッファを共有）');
    cs.images.clear();
    cs.anim = this.makeAnim({ x, y, width, height, intervalMs });
  }
  cmd_sendCanvasAnimationFrame({ width, height, grayscale }) {
    const anim = this.canvasState?.anim;
    if (this.page !== 'canvas' || !anim) {
      this.warn('sendCanvasAnimationFrame: startCanvasAnimation が先に必要');
      return;
    }
    if (width !== anim.width || height !== anim.height) {
      this.warn(`sendCanvasAnimationFrame: 寸法 ${width}x${height} が宣言（${anim.width}x${anim.height}）と違う`);
      return;
    }
    if (anim.queue.length >= anim.slots) {
      anim.queue.shift();
      if (!anim.overflowWarned) {
        this.warn('sendCanvasAnimationFrame: 再生より送信が速く、バッファがあふれた（古いコマを捨てた）');
        anim.overflowWarned = true;
      }
    }
    anim.queue.push(toGlassBitmap(width, height, decodeB64(grayscale)));
  }
  cmd_stopCanvasAnimation() { this.stopAnimationTimer(); }

  // テレプロンプター・翻訳（文字バッファは共有）
  cmd_sendTeleprompterContent({ content, percent }) {
    if (!this.requirePage('teleprompter', 'sendTeleprompterContent')) return;
    Object.assign(this.inscription, { text: content, lines: [], lastOp: 'content', percent: percent ?? 0, scrollBack: 0 });
  }
  cmd_sendTeleprompterLine({ text, percent, scrollUp }) {
    if (!this.requirePage('teleprompter', 'sendTeleprompterLine')) return;
    const ins = this.inscription;
    if (ins.lastOp !== 'line') { ins.lines = ins.text ? [ins.text] : []; ins.lastOp = 'line'; }
    if (scrollUp) ins.scrollBack++;
    else { ins.lines.push(text); ins.scrollBack = 0; }
    ins.percent = percent ?? ins.percent;
  }
  cmd_sendTeleprompterStatus({ status, mode }) {
    if (!status || !mode) this.warn('sendTeleprompterStatus: status と mode は両方渡す');
    if (!this.requirePage('teleprompter', 'sendTeleprompterStatus')) return;
    this.tele.status = status;
    this.tele.mode = mode;
  }
  cmd_sendTeleprompterTime({ time }) {
    if (!this.requirePage('teleprompter', 'sendTeleprompterTime')) return;
    this.tele.time = String(time).padStart(5, '0').slice(0, 5);
  }
  cmd_clearInscriptionText() {
    Object.assign(this.inscription, { text: '', lines: [], lastOp: 'content', percent: 0, scrollBack: 0 });
  }
  cmd_sendTranslateLanguage({ source, target }) {
    // 実物のグラス: 翻訳のページに入る前に送っても、入ったあとに出た
    this.translate = { source, target };
  }
  cmd_sendTranslateContent({ content }) {
    if (!this.requirePage('translate', 'sendTranslateContent')) return;
    Object.assign(this.inscription, { text: content, lines: [], lastOp: 'content', percent: 0, scrollBack: 0 });
  }

  // AI チャット
  cmd_sendAiChatLanguage({ languageCode }) { this.aiChat.pendingLanguage = languageCode; }
  cmd_sendAiChatSenderText({ sender, text, model }) {
    if (!this.requirePage('aichat', 'sendAiChatSenderText')) return;
    this.aiChat.bubbles.push({ sender, text, model });
    if (this.aiChat.generating && this.aiChat.generating.sender !== sender) this.aiChat.generating = null;
  }
  cmd_sendAiChatSenderStatus({ sender, status, model }) {
    if (!this.requirePage('aichat', 'sendAiChatSenderStatus')) return;
    this.aiChat.generating = status === 'GENERATING' ? { sender, model } : null;
  }
  cmd_sendAiChatText({ text }) {
    if (!this.requirePage('aichat', 'sendAiChatText')) return;
    const last = this.aiChat.bubbles[this.aiChat.bubbles.length - 1];
    const g = this.aiChat.generating;
    // 実物のグラス: sendAiChatSenderStatus（AI が GENERATING）のあとの本文は、AI の新しい札（SABERA AI）の下に出る
    if (g && (!last || last.sender !== g.sender)) {
      this.aiChat.bubbles.push({ sender: g.sender, model: g.model, text });
      this.aiChat.generating = null;
      return;
    }
    if (!last) { this.warn('sendAiChatText: 先に sendAiChatSenderText で吹き出しを作る'); return; }
    last.text += text;
  }
  cmd_sendAiChatStatus({ status }) {
    if (!this.requirePage('aichat', 'sendAiChatStatus')) return;
    if (status === 'COMPLETE') this.aiChat.generating = null;
  }
  cmd_clearAiChat() { this.aiChat.bubbles = []; this.aiChat.generating = null; }

  // ナビ
  cmd_sendNaviLanguage({ languageCode }) {
    if (this.requirePage('navi', 'sendNaviLanguage')) this.navi.language = languageCode;
  }
  cmd_sendNaviStatus({ status }) {
    if (this.requirePage('navi', 'sendNaviStatus')) this.navi.status = status;
  }
  cmd_sendNavi(info) {
    if (!this.requirePage('navi', 'sendNavi')) return;
    if (this.navi.status !== 'START') this.warn('sendNavi: 状態が START でないので表示されない');
    let map = null;
    if (info.map) {
      const { width, height, grayscale } = info.map;
      if (width > LIMITS.naviMapSize || height > LIMITS.naviMapSize) {
        this.warn(`sendNavi: 地図 ${width}x${height} は ${LIMITS.naviMapSize} を超える`);
      } else {
        map = { width, height, bitmap: toGlassBitmap(width, height, decodeB64(grayscale)) };
      }
    }
    this.navi.info = Object.assign({}, info, { map: undefined });
    this.navi.map = map;
  }
  cmd_sendNaviLargeImage({ width, height, grayscale }) {
    if (!this.requirePage('navi', 'sendNaviLargeImage')) return;
    this.navi.largeImage = { width, height, bitmap: toGlassBitmap(width, height, decodeB64(grayscale)) };
  }
  cmd_sendNaviCourse({ courseDegrees }) {
    if (!(courseDegrees >= 0 && courseDegrees < 360)) this.warn('sendNaviCourse: 0以上360未満の度数で送る');
    this.navi.course = courseDegrees;
  }

  // 通知・ホーム
  cmd_sendMessage({ name, title, time, text }) {
    this.toast = { name, title, time, text, until: performance.now() + 4000 };
  }
  cmd_syncNotificationCount({ count }) { this.home.notificationCount = count; }
  cmd_syncTime() { this.home.timeSynced = true; }
  cmd_syncWeather({ type, value }) { this.home.weather = { type, value }; }

  // ホーム画面の配置・コンテンツ（FW 1.5.0+）
  homeLayoutResponse() {
    return { placements: this.homePlacements.map(({ key, x, y, visible }) => ({ key, x, y, visible })) };
  }
  cmd_requestHomeLayout() {
    this.emit('homeLayout', this.homeLayoutResponse());
  }
  cmd_sendHomeLayout({ placements }) {
    if (!Array.isArray(placements)) { this.log('error', 'sendHomeLayout: placements は配列'); return; }
    for (const pl of placements) {
      const cur = this.homePlacements.find((p) => p.key === pl.key);
      if (!cur) { this.warn(`sendHomeLayout: 要素 ${pl.key} はない（シミュレーターの要素名: ${HOME_DEFAULT.map((p) => p.key).join(', ')}）`); continue; }
      const x = pl.x ?? cur.x;
      const y = pl.y ?? cur.y;
      if (!(x >= 0 && x < CANVAS_W && y >= 0 && y < CANVAS_H)) {
        this.warn(`sendHomeLayout: ${pl.key} の座標 (${x}, ${y}) が ${CANVAS_W}x${CANVAS_H} の外`);
        continue;
      }
      Object.assign(cur, { x, y, visible: pl.visible ?? cur.visible });
    }
    this.emit('homeLayout', this.homeLayoutResponse());
  }
  cmd_resetHomeLayout() {
    this.homePlacements = HOME_DEFAULT.map((p) => Object.assign({}, p));
    this.clearHomeContent();
    this.emit('homeLayout', this.homeLayoutResponse());
  }
  cmd_clearHomeLayoutContent() { this.clearHomeContent(); }
  homeImageBufferUsed(exceptId) {
    let sum = 0;
    for (const [id, img] of this.homeContent.images) if (id !== exceptId) sum += img.width * img.height * 2;
    return sum;
  }
  cmd_sendHomeLayoutImage({ id, x, y, width, height, grayscale }, method = 'sendHomeLayoutImage') {
    if (!(Number.isInteger(id) && id >= 0 && id < LIMITS.canvasIds)) {
      this.warn(`${method}: id ${id} は 0..${LIMITS.canvasIds - 1} の範囲外`);
      return false;
    }
    if (!(x >= 0 && y >= 0 && x + width <= CANVAS_W && y + height <= CANVAS_H)) {
      this.warn(`${method}: 画像 (${x}, ${y}, ${width}x${height}) が ${CANVAS_W}x${CANVAS_H} からはみ出す`);
    }
    if (this.homeContent.anim) {
      this.warn(`${method}: ホーム画面のアニメーション再生中だったので再生が止まった（バッファを共有と推測）`);
      this.stopHomeAnim();
    }
    // 上限はキャンバスと同じ画像バッファと推測
    const total = this.homeImageBufferUsed(id) + width * height * 2;
    if (total > LIMITS.canvasImageBufferBytes) {
      this.warn(`${method}: 画像バッファ超過（${total} / ${LIMITS.canvasImageBufferBytes} バイト）。表示されない`);
      return false;
    }
    this.homeContent.images.set(id, { x, y, width, height, bitmap: toGlassBitmap(width, height, decodeB64(grayscale)) });
    return true;
  }
  cmd_transferHomeLayoutImage(args) { return this.cmd_sendHomeLayoutImage(args, 'transferHomeLayoutImage'); }
  cmd_removeHomeLayoutImage({ id }) { this.homeContent.images.delete(id); }
  cmd_sendHomeLayoutText({ id, font, x, y, width, height, text }) {
    if (!(Number.isInteger(id) && id >= 0 && id < LIMITS.canvasIds)) {
      this.warn(`sendHomeLayoutText: id ${id} は 0..${LIMITS.canvasIds - 1} の範囲外`);
      return;
    }
    if (!(font in HOME_FONT_SIZE)) {
      // sabase は SMALL / LARGE 以外を断る（unknown font）
      this.warn(`sendHomeLayoutText: フォント ${font} は使えない（${Object.keys(HOME_FONT_SIZE).join(', ')}）。実物のグラスでは失敗する`);
      return;
    }
    const [[, body]] = this.limitTexts('sendHomeLayoutText', [[id, text]], { per: TLV.homeText });
    if (body === '') { this.homeContent.texts.delete(id); return; }
    this.homeContent.texts.set(id, { font, x, y, width, height, text: body });
  }
  cmd_removeHomeLayoutText({ id }) { this.homeContent.texts.delete(id); }
  cmd_startHomeLayoutAnimation({ x, y, width, height, intervalMs }) {
    if (!this.animFits('startHomeLayoutAnimation', width, height)) return;
    if (this.page !== 'home') this.warn('startHomeLayoutAnimation: 今はホーム画面ではない。ホームに戻ると見える');
    this.stopHomeAnim();
    if (this.canvasState && this.canvasState.anim) {
      this.warn('startHomeLayoutAnimation: キャンバスのアニメーションを止めた（バッファを共有）');
      this.stopAnimationTimer();
    }
    this.homeContent.anim = this.makeAnim({ x, y, width, height, intervalMs });
  }
  /** バッファが埋まっていたら BUSY を返す。SDK は intervalMs 待って maxBusyRetries 回まで送り直す */
  async cmd_sendHomeLayoutAnimationFrame({ width, height, grayscale, intervalMs = 50, maxBusyRetries = 20 }) {
    const anim = this.homeContent.anim;
    if (!anim) {
      this.warn('sendHomeLayoutAnimationFrame: startHomeLayoutAnimation が先に必要');
      return 'BUSY';
    }
    if (width !== anim.width || height !== anim.height) {
      this.warn(`sendHomeLayoutAnimationFrame: 寸法 ${width}x${height} が宣言（${anim.width}x${anim.height}）と違う`);
      return 'BUSY';
    }
    for (let i = 0; anim.queue.length >= anim.slots; i++) {
      if (i >= maxBusyRetries) {
        this.warn('sendHomeLayoutAnimationFrame: BUSY が続いたので送るのをやめた');
        return 'BUSY';
      }
      await new Promise((r) => setTimeout(r, Math.max(1, intervalMs)));
      if (this.homeContent.anim !== anim) return 'BUSY';
    }
    anim.queue.push(toGlassBitmap(width, height, decodeB64(grayscale)));
    return 'SENT'; // 実物のグラス（SDK 1.3.1）は送れたとき SENT を返す
  }
  cmd_stopHomeLayoutAnimation() { this.stopHomeAnim(); }

  // 調整
  cmd_sendAdjust({ status, imageType }) {
    this.adjust = status === 'SHOW' ? imageType : null;
  }
  cmd_sendWakeupTiltThreshold({ degrees }) { this.wakeupTilt = degrees; }

  // 状態だけ変えるもの（入力系はシミュレーター側で扱う）
  cmd_startImuData() {}
  cmd_stopImuData() {}
  cmd_openGlassMic() {}
  cmd_closeGlassMic() {}
  cmd_startMicStreaming() {}
  cmd_stopMicStreaming() {}
  cmd_requestSystemStatus() {}

  // グラスの設定（読むだけ）と見える範囲。sabase の GlassSettings と同じ計算
  settingsValues() {
    return { DISPLAY_HEIGHT_LEVEL: this.heightLevel, DISPLAY_DISTANCE_LEVEL: this.distanceLevel, FONT_SIZE: 1 };
  }
  visibleCanvas() {
    const p = placement(this.heightLevel, this.distanceLevel);
    return Object.assign({}, p.visible, {
      source: 'settings', displayHeightLevel: this.heightLevel, displayDistanceLevel: this.distanceLevel, originX: p.originX, originY: p.originY,
    });
  }
  cmd_readSettings() { return this.settingsValues(); }
  cmd_getVisibleCanvas() { return this.visibleCanvas(); }
  /** アプリがグラスから読んだ設定（{ values }）を受け取る。表示の高さ・距離をそれに合わせる */
  cmd_glassSettings({ values }) {
    const h = Number(values?.DISPLAY_HEIGHT_LEVEL), d = Number(values?.DISPLAY_DISTANCE_LEVEL);
    if (Number.isFinite(h)) this.heightLevel = h;
    if (Number.isFinite(d)) this.distanceLevel = d;
  }
  /** キャンバスの左上（画面の座標） */
  origin() { const p = placement(this.heightLevel, this.distanceLevel); return { x: p.originX, y: p.originY }; }

  // ---- 描画 ----
  font(size, weight = 400) { return `${weight} ${size}px ${FONT_FAMILY}`; }
  color(level = 1) { return `rgb(${GREEN.map((c) => Math.round(c * level)).join(',')})`; }

  text(str, x, y, size = 24, opts = {}) {
    const ctx = this.ctx;
    ctx.font = this.font(size, opts.weight);
    ctx.fillStyle = this.color(opts.level ?? 1);
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(str, x, y);
  }

  /** 矩形に折り返して描く。あふれた分は切る */
  textBox(str, x, y, w, h, size = 24, opts = {}) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.font = this.font(size, opts.weight);
    const lh = Math.round(size * 1.35);
    let lines = wrapText(ctx, str, w);
    if (opts.tail) lines = lines.slice(Math.max(0, lines.length - Math.floor(h / lh) - (opts.scrollBack || 0)));
    else if (opts.startLine) lines = lines.slice(opts.startLine);
    lines.forEach((line, i) => this.text(line, x, y + i * lh, size, opts));
    ctx.restore();
    return lines.length;
  }

  /**
   * キャンバスの文字（実物のグラスと同じ）: 28px、1 行 38px、ベースラインは行の上端 + 30。日本語は字で、英数は単語で折り返す。
   * 箱は (x, y) から幅 w、高さ h + 8 まで描かれ、そこで切れる。opts.align = 'center' なら行ごとに中央
   */
  measuredText(str, x, y, w, h, opts = {}) {
    const ctx = this.ctx;
    const size = opts.size || TEXT_SIZE;
    const line = opts.line || TEXT_LINE;
    const base = opts.baseline ?? (TEXT_BASELINE * size) / TEXT_SIZE;
    const extra = opts.extra ?? 8;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h + extra);
    ctx.clip();
    ctx.font = this.font(size);
    ctx.fillStyle = this.color(opts.level ?? 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const lines = wrapMeasured(str, w, size);
    const max = opts.maxLines ?? Infinity;
    lines.slice(0, max).forEach((l, i) => {
      let cx = x;
      if (opts.align === 'center') cx = x + (w - [...l].reduce((a, ch) => a + advance(ch, size), 0)) / 2;
      for (const ch of l) {
        ctx.fillText(ch, cx, y + i * line + base);
        cx += advance(ch, size);
      }
    });
    ctx.restore();
    return lines.length;
  }

  drawBitmap(bmp, x, y) {
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(bmp, x, y);
  }

  render() {
    const ctx = this.ctx;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
    if (!this.getStatus().connected) {
      this.drawDisconnected();
      return;
    }
    const draw = {
      home: this.drawHome, empty: this.drawEmpty, image: this.drawImage, teleprompter: this.drawTeleprompter,
      translate: this.drawTranslate, aichat: this.drawAiChat, navi: this.drawNavi, layout: this.drawLayout,
      canvas: this.drawCanvas, angle: this.drawAngle, imudebug: this.drawImuDebug,
    }[this.page];
    if (draw) draw.call(this);
    if (this.adjust) this.drawAdjust();
    if (this.toast) {
      if (performance.now() > this.toast.until) this.toast = null;
      else this.drawToast();
    }
  }

  // ---- アイコン（グラスの写真に合わせた簡単な線画） ----
  stroke(level = 1, width = 2) {
    const ctx = this.ctx;
    ctx.strokeStyle = this.color(level);
    ctx.fillStyle = this.color(level);
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return ctx;
  }

  iconBattery(x, y, pct) {
    const ctx = this.stroke();
    ctx.strokeRect(x + 1, y + 3, 30, 15);
    ctx.fillRect(x + 31, y + 7, 3, 7);
    const w = Math.round(26 * Math.max(0, Math.min(100, pct ?? 0)) / 100);
    ctx.fillRect(x + 3, y + 5, w, 11);
  }

  iconBell(x, y) {
    const ctx = this.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 2, y + 17);
    ctx.lineTo(x + 20, y + 17);
    ctx.moveTo(x + 4, y + 17);
    ctx.quadraticCurveTo(x + 4, y + 2, x + 11, y + 2);
    ctx.quadraticCurveTo(x + 18, y + 2, x + 18, y + 17);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 11, y + 20, 2.5, 0, Math.PI);
    ctx.stroke();
  }

  iconWeather(x, y, type) {
    const ctx = this.stroke();
    if (type === 'SUNNY' || type === 'CLEAR') {
      ctx.beginPath(); ctx.arc(x + 12, y + 11, 5, 0, Math.PI * 2); ctx.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(x + 12 + Math.cos(a) * 8, y + 11 + Math.sin(a) * 8);
        ctx.lineTo(x + 12 + Math.cos(a) * 11, y + 11 + Math.sin(a) * 11);
        ctx.stroke();
      }
      return;
    }
    // 雲（グラスで表示されていた形）
    ctx.beginPath();
    ctx.moveTo(x + 6, y + 20);
    ctx.arc(x + 7, y + 15, 5, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.arc(x + 14, y + 10, 7, Math.PI, 0);
    ctx.arc(x + 22, y + 15, 5, (Math.PI * 3) / 2, Math.PI / 2);
    ctx.closePath();
    ctx.stroke();
  }

  iconChat(x, y) {
    const ctx = this.stroke();
    ctx.beginPath();
    ctx.roundRect(x, y, 26, 20, 3);
    ctx.moveTo(x + 6, y + 20);
    ctx.lineTo(x + 6, y + 26);
    ctx.lineTo(x + 12, y + 20);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 6, y + 8); ctx.lineTo(x + 20, y + 8);
    ctx.moveTo(x + 6, y + 13); ctx.lineTo(x + 16, y + 13);
    ctx.stroke();
  }

  iconPerson(x, y) {
    const ctx = this.stroke();
    ctx.beginPath(); ctx.arc(x + 10, y + 7, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + 2, y + 22); ctx.quadraticCurveTo(x + 10, y + 10, x + 18, y + 22); ctx.closePath(); ctx.stroke();
  }

  iconSpark(x, y) {
    const ctx = this.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 10, y + 1);
    ctx.quadraticCurveTo(x + 11, y + 10, x + 20, y + 11);
    ctx.quadraticCurveTo(x + 11, y + 12, x + 10, y + 21);
    ctx.quadraticCurveTo(x + 9, y + 12, x, y + 11);
    ctx.quadraticCurveTo(x + 9, y + 10, x + 10, y + 1);
    ctx.fill();
  }

  iconInfo(x, y) {
    const ctx = this.stroke();
    ctx.beginPath(); ctx.arc(x + 10, y + 11, 9, 0, Math.PI * 2); ctx.stroke();
    ctx.fillRect(x + 9, y + 9, 2.5, 8);
    ctx.fillRect(x + 9, y + 5, 2.5, 2.5);
  }

  // ---- ページ ----

  /** 未接続時。グラスは左上にこの文言を出す */
  drawDisconnected() {
    this.iconInfo(33, 60);
    this.text('スマートフォンとの接続に失敗しました', 60, 58, 22);
    this.text('アプリから接続をお試しください', 60, 88, 22);
  }

  /**
   * ホーム: グラスの写真（電池・通知 / 天気 / 日付 / 大きな時計）と公式映像に合わせる。
   * 各要素は配置（homePlacements）に従う。足した画像は要素の背面、テキストは前面に描く
   */
  drawHome(demo = null) {
    const ctx = this.ctx;
    const hc = demo ? { images: new Map(), texts: new Map(), anim: null } : this.homeContent;
    const home = demo ? demo.home : this.home;
    // ホームの配置座標の原点: 画面の (距離, 高さ)。キャンバスの左上より (-32, -60)
    const c = this.origin();
    const o = { x: c.x - 32, y: c.y - 60 };
    ctx.save();
    ctx.beginPath();
    ctx.rect(o.x, o.y, CANVAS_W, CANVAS_H);
    ctx.clip();
    for (const img of hc.images.values()) this.drawBitmap(img.bitmap, o.x + img.x, o.y + img.y);
    if (hc.anim && hc.anim.current) this.drawBitmap(hc.anim.current, o.x + hc.anim.x, o.y + hc.anim.y);
    ctx.restore();

    const st = demo ? demo.status : this.getStatus();
    const now = demo ? demo.now : new Date();
    // 位置・大きさは実物のグラスのホーム（既定の配置）の撮影から。各要素の左上からのずれと字の大きさ（ベースライン基準）
    const scaled = (x, y, k, fn) => { ctx.save(); ctx.translate(x, y); ctx.scale(k, k); fn(); ctx.restore(); };
    const draw = {
      BATTERY: (x, y) => {
        scaled(x + 4, y + 6, 1.2, () => this.iconBattery(0, 0, st.battery));
        this.baseText(st.battery == null ? '--%' : `${st.battery}%`, x + 61, y + 27, 24);
      },
      NOTIFICATION_BELL: (x, y) => scaled(x + 4, y + 4, 1.4, () => this.iconBell(0, 0)),
      NOTIFICATION_COUNT: (x, y) => this.baseText(home.notificationCount > 99 ? '99+' : String(home.notificationCount), x + 1, y + 24, 24),
      BLE_ICON: (x, y) => this.iconBluetooth(x + 9, y + 3, 20, 33),
      BLE_TEXT: () => {}, // 実物のグラスでは何も出ていなかった
      WEATHER_ICON: (x, y) => { if (home.weather) scaled(x - 4, y, 1.6, () => this.iconWeather(0, 0, home.weather.type)); },
      TEMPERATURE: (x, y) => { if (home.weather) this.baseText(`${home.weather.value}°C`, x + 1, y + 24, 24); },
      DATE: (x, y) => {
        const dow = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][now.getDay()];
        this.baseText(`${now.getMonth() + 1}/${now.getDate()} ${dow}`, x + 2, y + 25, 24);
      },
      TIME: (x, y) => {
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        this.baseText(`${hh}:${mm}`, x + 8, y + 93, 100, { weight: 300 });
      },
    };
    for (const p of demo ? HOME_DEFAULT : this.homePlacements) {
      if (p.visible && draw[p.key]) draw[p.key](o.x + p.x, o.y + p.y);
    }

    // ホームに足した文字（SMALL は確かめた値。LARGE は一部推測）。箱の幅で折り返し、ホームの範囲（576×360）で切る
    ctx.save();
    ctx.beginPath();
    ctx.rect(o.x, o.y, CANVAS_W, CANVAS_H);
    ctx.clip();
    for (const t of hc.texts.values()) {
      const size = HOME_FONT_SIZE[t.font];
      this.measuredText(t.text, o.x + t.x + 1, o.y + t.y, t.width, t.height, { size, baseline: HOME_FONT_BASELINE[t.font], line: Math.round(size * 1.36), extra: 200 });
    }
    ctx.restore();
  }

  /** ベースラインを指定して 1 行描く */
  baseText(str, x, baseline, size, opts = {}) {
    const ctx = this.ctx;
    ctx.font = this.font(size, opts.weight);
    ctx.fillStyle = this.color(opts.level ?? 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(str, x, baseline);
  }

  iconBluetooth(x, y, w, h) {
    const ctx = this.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 2, y + h * 0.27);
    ctx.lineTo(x + w - 3, y + h * 0.72);
    ctx.lineTo(x + w / 2, y + h - 1);
    ctx.lineTo(x + w / 2, y + 1);
    ctx.lineTo(x + w - 3, y + h * 0.28);
    ctx.lineTo(x + 2, y + h * 0.73);
    ctx.stroke();
  }

  /** 汎用テキスト: キャンバスの左上から (-17, -54) に幅約 540（「2 」と全角 18 字で 1 行。19 字は次の行）、1 行 39px で 9 行まで。字は 28px */
  drawEmpty() {
    const o = this.origin();
    this.measuredText(this.empty, o.x - 17, o.y - 54, 540, 9 * 39, { line: 39, extra: 0, maxLines: 9 });
  }

  /** 画像: キャンバスの真ん中に置く */
  drawImage() {
    if (!this.image) return;
    const o = this.origin();
    this.drawBitmap(this.image.bitmap, o.x + (CANVAS_W - this.image.width) / 2, o.y + (CANVAS_H - this.image.height) / 2);
  }

  /**
   * 文字起こし・原稿・翻訳の共通レイアウト（グラスの写真より）。
   * 右上に吹き出しアイコン、左上に状態と経過時間、その下に大きめの本文と右側のスクロールバー。
   */
  /** ホームの配置座標の原点: 画面の (距離, 高さ) = キャンバスの左上より (-32, -60)。ナビなどの画面もここから置かれる */
  homeOrigin() {
    const c = this.origin();
    return { x: c.x - 32, y: c.y - 60 };
  }

  /** ナビなどの画面の上の帯: 時刻・Bluetooth・（右）画面のアイコン。small はナビの小さい時刻 */
  statusBar(h, { small = false, rightIcon = null } = {}) {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    this.baseText(hhmm, h.x + 3, h.y + (small ? 24 : 25), small ? 22 : 26);
    this.iconBluetooth(h.x + 95, h.y + 3, 20, 33);
    if (rightIcon) rightIcon(h.x + 532, h.y + 4);
  }

  iconChatBox(x, y) {
    const ctx = this.stroke(1, 3);
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 2, 35, 27, 3);
    ctx.moveTo(x + 8, y + 29); ctx.lineTo(x + 8, y + 37); ctx.lineTo(x + 16, y + 29);
    ctx.stroke();
    ctx.beginPath();
    for (const dy of [10, 16, 22]) { ctx.moveTo(x + 9, y + dy); ctx.lineTo(x + 30, y + dy); }
    ctx.stroke();
  }

  iconPin(x, y) {
    const ctx = this.stroke(1, 3);
    ctx.beginPath();
    ctx.arc(x + 16, y + 15, 12, Math.PI * 0.8, Math.PI * 2.2);
    ctx.lineTo(x + 16, y + 38);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 16, y + 15, 4, 0, Math.PI * 2); ctx.stroke();
  }

  /** テレプロンプター: 上の帯、音声スクロールの札、状態と経過時間、本文は 1 行 39px で下にそろえて 4 行 */
  drawInscription(header, { teleprompter = false, rightIcon = null, bodyHidden = false } = {}) {
    const h = this.homeOrigin();
    const ctx = this.ctx;
    this.statusBar(h, { rightIcon });
    if (teleprompter) {
      // 「音声スクロール」の札（グラスでは TELEPROMPT 以外でも出ていた。モードとの関係は未確認）
      this.stroke(1, 2);
      ctx.beginPath(); ctx.roundRect(h.x + 166, h.y + 8, 231, 33, 3); ctx.stroke();
      this.baseText('🎙', h.x + 172, h.y + 34, 18);
      this.baseText('音声スクロール', h.x + 196, h.y + 35, 26);
    }
    // テレプロンプターの状態が READY（再生前）の間は、時間・本文・スクロールバーを出さない。
    // 本文は受け取っていて、STARTED / PAUSED にすると出る
    if (bodyHidden) return;
    const SIZE = 26, LH = 39, ROWS = 4, TOP = h.y + 144;
    if (header) this.baseText(header, h.x + 8, h.y + 100, 22);
    const ins = this.inscription;
    ctx.font = this.font(SIZE);
    const all = wrapText(ctx, ins.lastOp === 'line' ? ins.lines.join('\n') : ins.text, 540);
    let start;
    let lines;
    if (ins.lastOp === 'line') {
      // 行を足すときは新しい行が下（3 行のときは下の 3 行に出た）
      start = Math.max(0, all.length - ROWS - ins.scrollBack);
      lines = all.slice(start, start + ROWS);
      const pad = ROWS - lines.length;
      lines.forEach((l, i) => this.baseText(l, h.x + 1, TOP + (pad + i) * LH + 30, SIZE));
    } else {
      start = Math.round(Math.max(0, all.length - ROWS) * (ins.percent || 0) / 100);
      lines = all.slice(start, start + ROWS);
      lines.forEach((l, i) => this.baseText(l, h.x + 1, TOP + i * LH + 30, SIZE));
    }
    if (!teleprompter) return;
    // スクロールバー（枠とつまみ）
    const trackY = h.y + 138, trackH = 145;
    const ratio = all.length > ROWS ? ROWS / all.length : 1;
    const pos = all.length > ROWS ? start / (all.length - ROWS) : 1;
    const thumbH = Math.max(30, trackH * ratio * 0.4);
    this.stroke(1, 1);
    ctx.beginPath(); ctx.roundRect(h.x + 563.5, trackY + 0.5, 7, trackH, 3); ctx.stroke();
    ctx.fillRect(h.x + 564, trackY + (trackH - thumbH) * pos, 6, thumbH);
  }

  drawTeleprompter() {
    const mark = this.tele.status === 'STARTED' ? 'II' : '▶';
    this.drawInscription(`${mark}   ${this.tele.time}`, {
      teleprompter: true,
      rightIcon: (x, y) => this.iconChatBox(x, y),
      bodyHidden: this.tele.status === 'READY',
    });
  }

  /** 翻訳: 上の帯、言語（ENG » JPN）、本文は 1 行 38px */
  drawTranslate() {
    const h = this.homeOrigin();
    this.statusBar(h, { rightIcon: (x, y) => this.baseText('文A', x, y + 32, 26) });
    const { source, target } = this.translate;
    if (source || target) this.baseText(`II ${source || '---'} » ${target || '---'}`, h.x + 8, h.y + 99, 24);
    const ins = this.inscription;
    this.measuredText(ins.text || '', h.x + 1, h.y + 112, 560, 4 * 38, { size: 26, extra: 0 });
  }

  /** AI チャット: 右上にアイコン。枠付きの札（You / SABERA AI）と本文を上から順に積む */
  drawAiChat() {
    const ctx = this.ctx;
    const h = this.homeOrigin();
    this.iconSpark(h.x + 540, h.y + 12);
    this.stroke(1, 2);
    ctx.strokeRect(h.x + 534, h.y + 4, 35, 39);
    const X = h.x, W = 556, SIZE = 24, LH = 35, TOP = h.y + 48, BOTTOM = h.y + 360;
    const items = [];
    for (const b of this.aiChat.bubbles) items.push({ sender: b.sender, model: b.model, text: b.text });
    if (this.aiChat.generating) {
      const dots = '.'.repeat(1 + (Math.floor(performance.now() / 400) % 3));
      const g = this.aiChat.generating;
      items.push({ sender: g.sender, model: g.model, text: (g.sender === 'USER' ? '質問中' : '回答中') + dots, ghost: true });
    }
    ctx.font = this.font(SIZE);
    const blocks = items.map((it) => ({ it, lines: wrapText(ctx, it.text, W) }));
    // 上から積む。下からはみ出すなら古いものから捨てる
    const heightOf = (b) => 39 + b.lines.length * LH + 10;
    let total = blocks.reduce((a, b) => a + heightOf(b), 0);
    while (blocks.length > 1 && TOP + total > BOTTOM) total -= heightOf(blocks.shift());
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, TOP, DISPLAY_W, BOTTOM - TOP);
    ctx.clip();
    let y = TOP;
    for (const { it, lines } of blocks) {
      const label = it.sender === 'USER' ? 'You' : (it.model === 'SABERA_AI' || !it.model ? 'SABERA AI' : String(it.model));
      ctx.font = this.font(26);
      const lw = ctx.measureText(label).width + 44;
      this.stroke(1, 2);
      ctx.strokeRect(X + 1, y + 1, lw, 38);
      if (it.sender === 'USER') this.iconPerson(X + 8, y + 9);
      else this.iconSpark(X + 8, y + 9);
      this.baseText(label, X + 36, y + 30, 26);
      lines.forEach((l, j) => this.baseText(l, X + 1, y + 39 + 30 + j * LH - 1, SIZE, { level: it.ghost ? 0.7 : 1 }));
      y += heightOf({ lines });
    }
    ctx.restore();
  }

  drawManeuver(icon, x, y) {
    // 高さ約 36px の矢印（左折の矢印は 34×36）
    const ctx = this.stroke(1, 4);
    const cx = x + 12;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.75, 0.75);
    ctx.translate(-x, -y);
    ctx.beginPath();
    switch (icon) {
      case 'TURN_LEFT':
        ctx.moveTo(cx + 10, y + 48); ctx.lineTo(cx + 10, y + 14); ctx.lineTo(cx - 14, y + 14);
        ctx.moveTo(cx - 6, y + 5); ctx.lineTo(cx - 15, y + 14); ctx.lineTo(cx - 6, y + 23);
        break;
      case 'TURN_RIGHT':
        ctx.moveTo(cx - 10, y + 48); ctx.lineTo(cx - 10, y + 14); ctx.lineTo(cx + 14, y + 14);
        ctx.moveTo(cx + 6, y + 5); ctx.lineTo(cx + 15, y + 14); ctx.lineTo(cx + 6, y + 23);
        break;
      case 'U_TURN':
        ctx.moveTo(cx + 10, y + 48); ctx.lineTo(cx + 10, y + 14); ctx.arc(cx, y + 14, 10, 0, Math.PI, true); ctx.lineTo(cx - 10, y + 38);
        ctx.moveTo(cx - 18, y + 30); ctx.lineTo(cx - 10, y + 39); ctx.lineTo(cx - 2, y + 30);
        break;
      default: // STRAIGHT など
        ctx.moveTo(cx, y + 48); ctx.lineTo(cx, y + 3);
        ctx.moveTo(cx - 10, y + 13); ctx.lineTo(cx, y + 2); ctx.lineTo(cx + 10, y + 13);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** ナビ: 上の帯（小さい時刻・Bluetooth・ピン）、矢印・距離・案内、左下に到着の目安、右下に地図 */
  drawNavi() {
    const n = this.navi;
    const h = this.homeOrigin();
    this.statusBar(h, { small: true, rightIcon: n.status === 'ARRIVED' ? null : (x, y) => this.iconPin(x - 15, y) });
    if (n.status === 'ARRIVED') {
      // グラスの文言（ナビの言語が日本語のとき）
      this.baseText('目的地に到着', h.x + 208, h.y + 63, 27);
      scaledIcon(this, h.x + 43, h.y + 94, 1.15, () => this.iconInfo(0, 0));
      this.baseText('イヤーセンサーをダブルタップすると', h.x + 70, h.y + 117, 25);
      this.baseText('ナビゲートを終了します', h.x + 90, h.y + 143, 24);
      return;
    }
    if (n.status !== 'START' || !n.info) {
      // 実物のグラス: 状態 READY で sendNaviLargeImage を送っても、上の帯だけで画像は出なかった。ほかの状態は未確認
      if (n.largeImage && n.status !== 'READY') this.drawMapFrame(n.largeImage, (DISPLAY_W - n.largeImage.width) / 2, (DISPLAY_H - n.largeImage.height) / 2);
      return;
    }
    const i = n.info;
    this.drawManeuver(i.maneuverIcon, h.x + 26, h.y + 68);
    this.baseText(i.distanceText || '', h.x + 61, h.y + 74, 28);
    this.measuredText(i.instructionText || '', h.x + 61, h.y + 78, 360, 30, { size: 22, line: 28, baseline: 23, extra: 0 });
    // estimatedArrivalText は実物のグラスでは出ていなかった（出る場所は未確認）
    this.baseText(i.timeAndDistanceText || '', h.x + 2, h.y + 352, 22);
    if (n.map) this.drawMapFrame(n.map, h.x + 426, h.y + 210);
  }

  drawMapFrame(img, x, y) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, img.width, img.height, 14);
    ctx.clip();
    this.drawBitmap(img.bitmap, x, y);
    ctx.restore();
    this.stroke(1, 2);
    ctx.beginPath();
    ctx.roundRect(x, y, img.width, img.height, 14);
    ctx.stroke();
  }

  /** 分割レイアウトの領域: キャンバスの左上から (-8, -36) に 592×432。区切りの線はこの領域の真ん中 */
  layoutRects(mode) {
    const o = this.origin();
    const x = o.x - 8, y = o.y - 36, w = 592, h = 432;
    switch (mode) {
      case 'TOP_BOTTOM': return [[x, y, w, h / 2], [x, y + h / 2, w, h / 2]];
      case 'LEFT_RIGHT': return [[x, y, w / 2, h], [x + w / 2, y, w / 2, h]];
      case 'QUAD': return [[x, y, w / 2, h / 2], [x + w / 2, y, w / 2, h / 2], [x, y + h / 2, w / 2, h / 2], [x + w / 2, y + h / 2, w / 2, h / 2]];
      default: return [[x, y, w, h]];
    }
  }

  /** 分割レイアウト: 区切りは 2px の線。文字は 28px・1 行 40px、領域の上 + 10 から、行ごとに中央そろえ */
  drawLayout() {
    if (!this.layout) return;
    const ctx = this.ctx;
    const mode = this.layout.mode;
    const [x, y, w, h] = this.layoutRects('FULL')[0];
    ctx.fillStyle = this.color(1);
    if (mode === 'LEFT_RIGHT' || mode === 'QUAD') ctx.fillRect(x + w / 2 - 1, y, 2, h);
    if (mode === 'TOP_BOTTOM' || mode === 'QUAD') ctx.fillRect(x, y + h / 2 - 1, w, 2);
    this.layoutRects(mode).forEach(([rx, ry, rw, rh], i) => {
      const t = this.layout.texts[i];
      if (t) this.measuredText(t, rx + 10, ry + 10, rw - 20, rh - 20, { line: 40, align: 'center', extra: 0 });
    });
  }

  /** キャンバス: 左上は表示の高さ・距離で決まり、画面からはみ出した分は見えない。文字は measuredText */
  drawCanvas() {
    const cs = this.canvasState;
    if (!cs) return;
    const ctx = this.ctx;
    const o = this.origin();
    ctx.save();
    ctx.beginPath();
    ctx.rect(o.x, o.y, CANVAS_W, CANVAS_H);
    ctx.clip();
    for (const img of cs.images.values()) this.drawBitmap(img.bitmap, o.x + img.x, o.y + img.y);
    if (cs.anim && cs.anim.current) this.drawBitmap(cs.anim.current, o.x + cs.anim.x, o.y + cs.anim.y);
    for (const e of cs.elements.values()) this.measuredText(e.text, o.x + e.x, o.y + e.y, e.width, e.height);
    ctx.restore();
  }

  /** 角度調整のページ: 「現在の角度」と今の角度を真ん中に大きく */
  drawAngle() {
    const imu = this.getImu();
    const h = this.homeOrigin();
    const ctx = this.ctx;
    ctx.font = this.font(30);
    ctx.fillStyle = this.color(1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('現在の角度', h.x + 291, h.y + 106);
    ctx.font = this.font(92);
    ctx.fillText(`${Math.round(imu.pitch)}°`, h.x + 291, h.y + 218);
    ctx.textAlign = 'left';
  }

  /** IMU デバッグのページ: 上下左右の丸（傾けた向きが塗られると推測）と真ん中に P: / Y: */
  drawImuDebug() {
    const imu = this.getImu();
    const h = this.homeOrigin();
    const ctx = this.stroke(1, 2);
    const p = Math.round(imu.pitch), yw = Math.round(imu.yaw);
    const dots = [[303, 123, p > 10], [143, 223, yw < -10], [463, 223, yw > 10], [303, 323, p < -10]];
    for (const [x, y, on] of dots) {
      ctx.beginPath();
      ctx.arc(h.x + x + 16.5, h.y + y + 16.5, 15.5, 0, Math.PI * 2);
      if (on) ctx.fill();
      else ctx.stroke();
    }
    const fmt = (v) => (v >= 0 ? `+${v}` : `${v}`);
    ctx.font = this.font(22);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`P: ${p}  Y: ${fmt(yw)}`, h.x + 320, h.y + 247);
    ctx.textAlign = 'left';
  }

  /** 調整の絵（HOME のとき）: ホームの配置の枠（576×360）と、決まった値の見本のホーム。ほかの絵は未確認 */
  drawAdjust() {
    const ctx = this.ctx;
    const h = this.homeOrigin();
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
    this.stroke(1, 2);
    ctx.strokeRect(h.x + 1, h.y + 1, CANVAS_W - 1, CANVAS_H - 1);
    // 中身は既定の配置のホームに、決まった値（電池 80%・通知 99+・晴れ 3°C・12/30 MON 23:59）
    this.drawHome({ status: { battery: 80 }, home: { notificationCount: 100, weather: { type: 'SUNNY', value: 3 } }, now: new Date(2025, 11, 30, 23, 59) });
    this.text(`(${this.adjust})`, h.x + 6, h.y + CANVAS_H - 22, 14, { level: 0.5 });
  }

  /** 通知: ホームの原点から 568×178 の枠（線 4px）。ベルと 3 行（名前・題・本文）。1 行 45px */
  drawToast() {
    const ctx = this.ctx;
    const h = this.homeOrigin();
    const x = h.x, y = h.y, w = 568, hh = 178;
    ctx.fillStyle = '#000';
    ctx.fillRect(x, y, w, hh);
    this.stroke(1, 4);
    ctx.beginPath(); ctx.roundRect(x + 2, y + 2, w - 4, hh - 4, 8); ctx.stroke();
    scaledIcon(this, x + 18, y + 26, 1.5, () => this.iconBell(0, 0));
    const clip = (str, size) => { ctx.font = this.font(size); let t = String(str || ''); while (t && ctx.measureText(t).width > w - 110) t = t.slice(0, -1); return t; };
    this.baseText(clip(this.toast.name, 26), x + 97, y + 54, 26);
    this.baseText(clip(this.toast.title, 26), x + 97, y + 99, 26);
    this.baseText(clip(this.toast.text, 26), x + 97, y + 145, 26);
  }
}
