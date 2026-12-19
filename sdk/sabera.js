/*
 * sabera.js — SABERA 向けプラグインが読み込む JS API。
 *
 * アプリ（Android / iOS の WebView。sabase がつなぐ）でも、ブラウザのシミュレーターでも同じコードで動く。
 * 通信相手は自動で選ぶ:
 *   - Android アプリ: window.SaberaNative.postMessage(json)
 *   - iOS アプリ:     window.webkit.messageHandlers.sabera.postMessage(json)
 *   - シミュレーター: iframe の親へ window.postMessage
 * アプリからの返事とイベントは SaberaNative の message（Android）、window.__saberaReceive(json)（iOS）、
 * postMessage（シミュレーター）で届く。
 *
 * メッセージ形式（JSON）
 *   プラグイン→アプリ: { sabera: 1, kind: "call", id, method, args }
 *                      { sabera: 1, kind: "hello" }
 *   アプリ→プラグイン: { sabera: 1, kind: "result", id, ok, value?, error? }
 *                      { sabera: 1, kind: "event", event, data }
 * 命令の返事が 30 秒来なければ、その命令は Error('timeout: <命令の名前>') で失敗する。
 * 画像（グレースケール）は { width, height, grayscale: base64 } で渡す。
 * グラスの画面の取得（captureScreenshot）の返事は { width, height, format: "green8", pixels: base64, tookMs }。
 */
(function (global) {
  'use strict';

  const PROTOCOL = 1;
  const listeners = Object.create(null);
  const pending = new Map();
  let seq = 0;
  let state = { connected: false, paused: false, batteryLevel: null, charging: null, firmware: null, host: null };
  let readyResolve;
  const readyPromise = new Promise((r) => (readyResolve = r));

  // ---- 通信相手 ----
  function detectTransport() {
    if (global.SaberaNative && typeof global.SaberaNative.postMessage === 'function') {
      // アプリからの返事とイベントは SaberaNative の message で届く
      if (typeof global.SaberaNative.addEventListener === 'function') {
        global.SaberaNative.addEventListener('message', (e) => receive(e.data));
      }
      return { name: 'android', send: (m) => global.SaberaNative.postMessage(JSON.stringify(m)) };
    }
    const wk = global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.sabera;
    if (wk) return { name: 'ios', send: (m) => wk.postMessage(JSON.stringify(m)) };
    if (global.parent && global.parent !== global) {
      return { name: 'simulator', send: (m) => global.parent.postMessage(m, '*') };
    }
    return { name: 'none', send: () => {} };
  }
  const transport = detectTransport();

  function receive(msg) {
    if (typeof msg === 'string') {
      try { msg = JSON.parse(msg); } catch (_) { return; }
    }
    if (!msg || msg.sabera !== PROTOCOL) return;
    if (msg.kind === 'result') {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      msg.ok ? p.resolve(msg.value) : p.reject(new Error(msg.error || 'sabera call failed'));
    } else if (msg.kind === 'event') {
      handleEvent(msg.event, msg.data);
    }
  }
  global.__saberaReceive = receive;
  global.addEventListener('message', (e) => {
    if (transport.name === 'simulator' && e.source !== global.parent) return;
    receive(e.data);
  });

  function handleEvent(name, data) {
    switch (name) {
      case 'state':
        state = Object.assign({}, state, data);
        readyResolve(state);
        break;
      case 'connection':
        // connected は state と同じ意味（命令が届くか）。一時停止中は connected: false, paused: true
        state.connected = !!data.connected;
        if ('paused' in data) state.paused = !!data.paused;
        break;
      case 'battery': state.batteryLevel = data.level; break;
      case 'charging': state.charging = data.charging; break;
      case 'mic': {
        // PCM16 LE / 16kHz / モノラル
        const bytes = fromBase64(data.pcm);
        data = { bytes, samples: new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1) };
        break;
      }
    }
    emit(name, data);
  }

  function emit(name, data) {
    (listeners[name] || []).slice().forEach((fn) => {
      try { fn(data); } catch (err) { console.error('[sabera] listener error', err); }
    });
  }

  /** 命令の返事を待つ上限（ミリ秒）。過ぎたら Error('timeout: <method>') で失敗にする */
  const CALL_TIMEOUT_MS = 30000;

  function call(method, args) {
    if (transport.name === 'none') {
      console.warn('[sabera] アプリもシミュレーターも見つからない:', method, args);
      return Promise.resolve();
    }
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error('timeout: ' + method));
      }, CALL_TIMEOUT_MS);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      transport.send({ sabera: PROTOCOL, kind: 'call', id, method, args: args || {} });
    });
  }

  // ---- バイナリ ----
  function toBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function fromBase64(b64) {
    const s = atob(b64);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  function wireImage(img, label) {
    if (!img || !img.width || !img.height || !img.grayscale) {
      throw new TypeError(`${label}: { width, height, grayscale } が必要`);
    }
    const g = img.grayscale instanceof Uint8Array ? img.grayscale : new Uint8Array(img.grayscale);
    if (g.length < img.width * img.height) {
      throw new RangeError(`${label}: grayscale の長さが width*height に足りない`);
    }
    return { width: img.width | 0, height: img.height | 0, grayscale: toBase64(g) };
  }

  // ---- 画像ヘルパー ----
  const image = {
    /** ImageData（RGBA）を 1画素1バイトのグレースケールにする */
    fromImageData(imageData) {
      const { width, height, data } = imageData;
      const g = new Uint8Array(width * height);
      for (let i = 0, p = 0; i < g.length; i++, p += 4) {
        // 透明部分は黒（グラスでは光らない）
        const a = data[p + 3] / 255;
        g[i] = Math.round((0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) * a);
      }
      return { width, height, grayscale: g };
    },
    /** canvas / img / video を指定サイズに縮めてグレースケールにする */
    fromSource(source, width, height) {
      const w = width || source.width || source.videoWidth;
      const h = height || source.height || source.videoHeight;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
      return image.fromImageData(ctx.getImageData(0, 0, w, h));
    },
  };

  const utf8 = new TextEncoder();

  /** 取ったグラスの画面（1 画素 1 バイトの緑の明るさ）を PNG の data URL にする（グラスと同じ緑で描く） */
  function screenshotToPng(width, height, pixels) {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(width, height);
    for (let i = 0, p = 0; i < width * height; i++, p += 4) {
      img.data[p] = 0;
      img.data[p + 1] = pixels[i];
      img.data[p + 2] = 0;
      img.data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL('image/png');
  }

  const sabera = {
    version: '0.3.0', // SDK 1.3.1 相当
    /** 'android' | 'ios' | 'simulator' | 'none' */
    host: transport.name,

    // 仕様上の定数
    DISPLAY_WIDTH: 640,
    DISPLAY_HEIGHT: 480,
    CANVAS_WIDTH: 576,
    CANVAS_HEIGHT: 360,
    LIMITS: {
      packetTextBytes: 190, // 分割レイアウト・キャンバスの1パケットのペイロード（見出し込み）
      canvasSingleTextBytes: 178, // キャンバスの要素1つだけなら本文はここまで
      canvasSingleTextBytesWithClear: 173, // sendCanvas（全消去つき）で要素1つ
      layoutSingleTextBytes: 181, // sendLayout で領域1つ
      canvasElements: 8,
      canvasImages: 8,
      canvasImageBufferBytes: 380000,
      imageDisplaySize: 196,
      naviMapSize: 255,
    },

    /** アプリと挨拶して状態を受け取る。アプリがない環境では即座に返す */
    ready() {
      if (transport.name === 'none') return Promise.resolve(state);
      return readyPromise;
    },
    get state() { return Object.assign({}, state); },

    on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return () => sabera.off(event, fn); },
    off(event, fn) { listeners[event] = (listeners[event] || []).filter((f) => f !== fn); },

    image,
    byteLength: (s) => utf8.encode(s).length,

    // ---- 画面遷移 ----
    enterHomePage: () => call('enterHomePage'),
    enterEmptyScreenPage: () => call('enterEmptyScreenPage'),
    enterImageDisplayPage: () => call('enterImageDisplayPage'),
    enterTeleprompterPage: () => call('enterTeleprompterPage'),
    enterTranslatePage: () => call('enterTranslatePage'),
    enterAiChatPage: () => call('enterAiChatPage'),
    enterNavigationPage: () => call('enterNavigationPage'),
    enterGlassAngleAdjustmentPage: () => call('enterGlassAngleAdjustmentPage'),
    enterImuDebugPage: () => call('enterImuDebugPage'),

    // ---- 汎用テキスト・画像 ----
    sendEmptyScreenContent: (content) => call('sendEmptyScreenContent', { content: String(content) }),
    sendImage: (img) => call('sendImage', wireImage(img, 'sendImage')),

    // ---- 分割レイアウト（FW 1.2.0+）mode: FULL | TOP_BOTTOM | LEFT_RIGHT | QUAD ----
    sendLayout: (mode, texts) => call('sendLayout', { mode, texts: texts || {} }),
    sendLayoutTexts: (texts) => call('sendLayoutTexts', { texts: texts || {} }),
    closeLayout: () => call('closeLayout'),

    // ---- 自由配置キャンバス（FW 1.2.0+）element: { id, x, y, width, height, text } ----
    // キャンバスは 576×360 だが、グラスで見えるのはその一部のことがある（グラスの設定「表示の高さ・表示の距離」で、
    // キャンバスが画面 640×480 のどこに置かれるかが変わり、はみ出した分は見えない）。
    // 起動時に getVisibleCanvas() で見える範囲を取り、文字・画像はその中に置く（下の getVisibleCanvas の説明）。
    // 文字の描かれ方: 1 行の高さ 38px、字の上端は箱の y+7〜9・下端 y+31（g などは y+36）。
    // 全角 1 字 28px（幅 576 に 20 字）、英数は字ごとに違う（数字 15px、H 20px、i 7px など）。日本語は字の途中で、
    // 英語は単語ごとに折り返す。箱は y + 高さ + 8 まで描かれる（高さ 30 の箱なら 1 行だけ。高さ 44 だと折り返した
    // 2 行目の上の方がはみ出して見える）
    sendCanvas: (elements) => call('sendCanvas', { elements }),
    sendCanvasElements: (elements) => call('sendCanvasElements', { elements }),
    sendCanvasImage: (id, x, y, img) => call('sendCanvasImage', Object.assign({ id, x, y }, wireImage(img, 'sendCanvasImage'))),
    removeCanvasImage: (id) => call('removeCanvasImage', { id }),
    clearCanvas: () => call('clearCanvas'),
    closeCanvas: () => call('closeCanvas'),
    // 動画: sendCanvas でキャンバスを開いてから startCanvasAnimation → sendCanvasAnimationFrame。
    // 再生中に sendCanvas・clearCanvas（全消去）を送ると動画が止まり、以降のコマは捨てられる。
    // 再生中の文字の更新は sendCanvasElements を使う。コマが 2 枚たまると再生が始まる
    startCanvasAnimation: ({ x, y, width, height, intervalMs }) =>
      call('startCanvasAnimation', { x, y, width, height, intervalMs }),
    sendCanvasAnimationFrame: (img) => call('sendCanvasAnimationFrame', wireImage(img, 'sendCanvasAnimationFrame')),
    stopCanvasAnimation: () => call('stopCanvasAnimation'),

    // ---- テレプロンプター status: READY|STARTED|PAUSED mode: TELEPROMPT|TRANSCRIPT|TRANSLATION ----
    // status が READY（再生前）の間、グラスは本文・時間・スクロールバーを出さない
    // （本文は受け取って覚えている）。本文を見せるには sendTeleprompterStatus('STARTED' か 'PAUSED', mode) を送る。
    // percent はスクロールバーの位置（0〜100）
    sendTeleprompterContent: (content, percent) => call('sendTeleprompterContent', { content: String(content), percent }),
    sendTeleprompterLine: (text, percent, scrollUp) =>
      call('sendTeleprompterLine', { text: String(text), percent, scrollUp: !!scrollUp }),
    sendTeleprompterStatus: (status, mode) => call('sendTeleprompterStatus', { status, mode }),
    sendTeleprompterTime: (time) => call('sendTeleprompterTime', { time: String(time) }),
    clearInscriptionText: () => call('clearInscriptionText'),

    // ---- 翻訳 ----
    sendTranslateLanguage: (source, target) => call('sendTranslateLanguage', { source, target }),
    sendTranslateContent: (content) => call('sendTranslateContent', { content: String(content) }),

    // ---- AI チャット sender: USER|AI status: GENERATING|COMPLETE ----
    sendAiChatLanguage: (languageCode) => call('sendAiChatLanguage', { languageCode }),
    sendAiChatSenderText: (sender, text, model) => call('sendAiChatSenderText', { sender, text: String(text), model }),
    sendAiChatSenderStatus: (sender, status, model) => call('sendAiChatSenderStatus', { sender, status, model }),
    sendAiChatText: (text) => call('sendAiChatText', { text: String(text) }),
    sendAiChatStatus: (status) => call('sendAiChatStatus', { status }),
    clearAiChat: () => call('clearAiChat'),

    // ---- ナビ status: READY|START|ARRIVED ----
    sendNaviLanguage: (languageCode) => call('sendNaviLanguage', { languageCode }),
    sendNaviStatus: (status) => call('sendNaviStatus', { status }),
    /** info: { maneuverIcon, instructionText, distanceText, estimatedArrivalText, timeAndDistanceText, map? } */
    sendNavi: (info) => {
      const args = Object.assign({}, info);
      delete args.map;
      if (info.map) args.map = wireImage(info.map, 'sendNavi.map');
      return call('sendNavi', args);
    },
    sendNaviLargeImage: (img) => call('sendNaviLargeImage', wireImage(img, 'sendNaviLargeImage')),
    sendNaviCourse: (courseDegrees) => call('sendNaviCourse', { courseDegrees }),

    // ---- 通知・ホーム ----
    /**
     * time は通知が届いた Unix 時刻の「秒」。省略すると今。Date.now() はミリ秒なので 1000 で割る（ミリ秒は失敗にする）。
     * 通知の枠に出るのは name・title・text で、time は出ない。name は先頭 10 バイトまで（"Bridge Test" → "Bridge Tes"）
     */
    sendMessage: ({ name, title, time, text }) =>
      call('sendMessage', { name, title, time: time == null ? Math.floor(Date.now() / 1000) : time, text }),
    syncNotificationCount: (count) => call('syncNotificationCount', { count }),
    syncTime: () => call('syncTime'),
    /**
     * type: 'TEMPERATURE' | 'ICON'。気温は摂氏の整数（例 syncWeather('TEMPERATURE', 24) → ホームに「24°C」）。
     * sabase がグラスの決まり（摂氏 + 273）に直して送る。ICON の値は 0 快晴・1 少ない雲・2 まばらな雲・3 曇り・4 にわか雨・
     * 5 雨・6 雷雨・7 雪・8 霧（Bluetooth コマンド仕様 0x0B）
     */
    syncWeather: (type, value) => call('syncWeather', { type, value }),

    // ---- ホーム画面の配置・コンテンツ（FW 1.5.0+）座標は 576x360 ----
    // 要素の key（SDK 1.3.1）: DATE, TIME, TEMPERATURE, NOTIFICATION_COUNT, NOTIFICATION_BELL, BATTERY, WEATHER_ICON,
    // BLE_ICON, BLE_TEXT。sendHomeLayout の配置はグラスに残る（再接続後も）。
    // sendHomeLayoutText の font は 'SMALL' か 'LARGE' だけ（ほかは失敗）
    // 配置の応答は 'homeLayout' イベント { placements: [{ key, x, y, visible }], elements, texts, images, animation } で届く
    requestHomeLayout: () => call('requestHomeLayout'),
    sendHomeLayout: (placements) => call('sendHomeLayout', { placements }),
    resetHomeLayout: () => call('resetHomeLayout'),
    clearHomeLayoutContent: () => call('clearHomeLayoutContent'),
    sendHomeLayoutImage: (id, x, y, img) => call('sendHomeLayoutImage', Object.assign({ id, x, y }, wireImage(img, 'sendHomeLayoutImage'))),
    /** 全部書き込めたら true */
    transferHomeLayoutImage: (id, x, y, img) =>
      call('transferHomeLayoutImage', Object.assign({ id, x, y }, wireImage(img, 'transferHomeLayoutImage'))),
    removeHomeLayoutImage: (id) => call('removeHomeLayoutImage', { id }),
    /** text: { id, font, x, y, width, height, text } */
    sendHomeLayoutText: ({ id, font, x, y, width, height, text }) =>
      call('sendHomeLayoutText', { id, font, x, y, width, height, text: String(text) }),
    removeHomeLayoutText: (id) => call('removeHomeLayoutText', { id }),
    startHomeLayoutAnimation: ({ x, y, width, height, intervalMs }) =>
      call('startHomeLayoutAnimation', { x, y, width, height, intervalMs }),
    /**
     * SDK の結果の名前を返す。送れたら 'SENT'、BUSY が続いて上限まで送り直しても
     * だめなら 'BUSY'。BUSY の間は opts.intervalMs 待って opts.maxBusyRetries 回まで送り直す
     */
    sendHomeLayoutAnimationFrame: (img, opts) =>
      call('sendHomeLayoutAnimationFrame', Object.assign({}, opts || {}, wireImage(img, 'sendHomeLayoutAnimationFrame'))),
    stopHomeLayoutAnimation: () => call('stopHomeLayoutAnimation'),

    // ---- 調整 ----
    sendAdjust: (status, imageType) => call('sendAdjust', { status, imageType }),
    sendWakeupTiltThreshold: (degrees) => call('sendWakeupTiltThreshold', { degrees }),

    // ---- センサー・マイク・状態 ----
    startImuData: () => call('startImuData'),
    stopImuData: () => call('stopImuData'),
    openGlassMic: () => call('openGlassMic'),
    closeGlassMic: () => call('closeGlassMic'),
    startMicStreaming: () => call('startMicStreaming'),
    stopMicStreaming: () => call('stopMicStreaming'),
    requestSystemStatus: () => call('requestSystemStatus'),

    // ---- グラスの設定・見える範囲 ----
    /**
     * グラスの設定の今の値を読む（読むだけ。書き換えはしない）。返すのは { キー: 値 }（例 DISPLAY_HEIGHT_LEVEL: 90,
     * DISPLAY_DISTANCE_LEVEL: 27, FONT_SIZE: 1, BRIGHTNESS_LEVEL: 3 …。バイト列の値は 16 進の文字列）。
     * 未接続・一時停止中・読めなかったときは理由つきの Error
     */
    readSettings: () => call('readSettings'),
    /**
     * キャンバス（576×360）のうちグラスで見える範囲を、キャンバスの座標で返す:
     * { x, y, width, height, source, displayHeightLevel, displayDistanceLevel, originX, originY }。
     * source は 'settings'（グラスの設定から計算した）か 'default'（未接続・読めなかったので 576×360 全体を返した。
     * グラスでは一部が見えないことがある）。文字・画像は x〜x+width-1、y〜y+height-1 に収める。
     * 計算（公式ドキュメントには無い。グラスの個体や設定で変わることがある）:
     *   キャンバスの左上は画面 640×480 の (32 + DISPLAY_DISTANCE_LEVEL, 60 + DISPLAY_HEIGHT_LEVEL) に置かれ、
     *   画面からはみ出した分は見えない。例: 表示の高さ 90・距離 27 → 左上 (59, 150)、見えるのは y 0〜329（576×330）。
     *   表示の高さ 60 → 左上 (59, 120)、576×360 全部見える。
     * つないだとき（と、つなぎ直したとき）にアプリが読み、'visibleCanvas' イベント（同じ形）でも届く
     */
    getVisibleCanvas: () => call('getVisibleCanvas'),

    // ---- グラスの画面の取得（SDK 1.3.1。開発ファームウェアのグラスだけ） ----
    /**
     * グラスの表示を 1 枚取る。返すのは { width: 640, height: 480, format: 'green8', pixels: Uint8Array（左上から行の順、
     * 1 画素 1 バイト 0〜255 の緑の明るさ）, png: PNG の data URL（緑で描いたもの）, tookMs: グラスから取るのにかかったミリ秒 }。
     * 失敗は理由つきの Error: 未接続・一時停止中、8 秒以内に届かない（出荷ファームウェアは画面の取得が無効でこれになる）、
     * 表示が安定しない、アプリが画面の取得を有効にしていない（ログの購読なし）、取得中にもう一度呼んだ、など。
     * 消灯中は直前の表示が残るので、点灯中の止まった画面で取る
     */
    captureScreenshot: () => call('captureScreenshot').then((v) => {
      const pixels = fromBase64(v.pixels);
      return { width: v.width, height: v.height, format: v.format, pixels, png: screenshotToPng(v.width, v.height, pixels), tookMs: v.tookMs };
    }),
  };

  global.sabera = sabera;
  if (transport.name !== 'none') transport.send({ sabera: PROTOCOL, kind: 'hello' });
})(window);
