// ============================================================
// sound.js — 敲击层音频（v1：尘鼓采样，事件驱动，无节拍表）
//
// 素材（assets/）：
//   tapA_1..6.wav  哒哒（双击，内含两击）
//   tapB_1..2.wav  哒（干净单击）
//   chengu_full.mp3（完整曲，仅存档，播放不用）
//
// 事件结构（与 fingerRig.js 的两个挂点对接）：
//   keydown（抬起）        → 无声
//   keyup（下落开始）      → 轻声  window.onFingerFallStart(finger, h)
//   触底瞬间（落地）       → 重声  window.onFingerContact(finger, h)
//
// 规则（Plan.md ① 敲击层 12/8 定稿）：
//   - 事件驱动：声音跟敲击走，不用原曲节拍做时钟
//   - tapA/tapB 配比由实时敲击频率控制：慢敲偏 tapA、猛敲偏 tapB
//     （落地重声参与配比；轻声恒用 tapB）
//   - 播放抖动：round-robin 轮换 + playbackRate ±8% + gain 0.85–1.0
//   - 轻声同一指链 100ms 内只发一次（防下落途中狂按重触发）
//   - 音量随下落起始高度轻微缩放（将来 ml5 接入后换敲击速度）
//
// 多手模拟（模仿合唱）：
//   「手数」>1 时每次发声追加 N-1 个延迟副本——第 i 只手延迟
//   i×相位差（带随机抖动）、音高带每只手固定的微弱偏移（极值
//   由「音高差极值」控制）、幅度 ×0.88^i 轻微衰减（合唱纵深）。
//
// 房间混响：
//   master → dry/wet 两路；wet 走 ConvolverNode（程序生成脉冲
//   响应，噪声×指数衰减），Room size 改变时重建 IR。
// ============================================================

const SoundEngine = (function () {
  const TAP_A = ["tapA_1", "tapA_2", "tapA_3", "tapA_4", "tapA_5", "tapA_6"];
  const TAP_B = ["tapB_1", "tapB_2"];

  const JITTER_RATE = 0.08;  // playbackRate 抖动幅度（±）
  const GAIN_MIN = 0.85;     // gain 微抖下限（上限 1.0）
  const LIGHT_RATE = 1.15;   // 轻声播放率稍抬
  const LIGHT_GATE = 100;    // 轻声同指链闸门（ms）
  const HEIGHT_NORM = 0.30;  // 下落高度归一参考（curl 满幅约 0.3）
  const HAND_FALLOFF = 0.88; // 第 i 只模拟手的幅度衰减系数
  const IR_MIN = 0.15, IR_SPAN = 2.35; // IR 时长 = MIN + roomSize × SPAN（秒）

  let ctx = null;
  let master = null;
  let dryGain = null, wetGain = null, convolver = null;
  const buffers = {};       // name -> AudioBuffer
  let loadStarted = false;
  const rr = { A: 0, B: 0 };        // round-robin 游标
  const lastLightAt = {};           // finger -> 上次轻声时刻（ms）
  const handOff = {};               // 模拟手 i -> 固定音高偏移 rand ∈ [-1,1]
  let builtRoomSize = null;         // 当前 IR 对应的 roomSize（变更时重建）

  function _p(name, dflt) {
    return (typeof params !== "undefined" && params[name] !== undefined) ? params[name] : dflt;
  }

  function _volume() { return _p("soundVolume", 0.9); }
  function _on() { return typeof params !== "undefined" && params.soundOn === true; }

  function ensureCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = _volume();
      // dry / wet 双路（Wet-Dry 交叉淡化，Room size 重建 IR）
      dryGain = ctx.createGain();
      wetGain = ctx.createGain();
      convolver = ctx.createConvolver();
      master.connect(dryGain);
      dryGain.connect(ctx.destination);
      master.connect(convolver);
      convolver.connect(wetGain);
      wetGain.connect(ctx.destination);
      rebuildIR(_p("roomSize", 0.5));
      loadSamples();
    }
    if (ctx.state === "suspended") ctx.resume();
    return ctx;
  }

  // 程序生成脉冲响应：立体声噪声 × (1-t)^2.8 指数型衰减，
  // 时长随 Room size 增长（0.15s 干房间 → 2.5s 大房间）
  function rebuildIR(roomSize) {
    if (!ctx) return;
    builtRoomSize = roomSize;
    const sr = ctx.sampleRate;
    const len = Math.max(Math.floor(sr * 0.05), Math.floor(sr * (IR_MIN + roomSize * IR_SPAN)));
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.8);
      }
    }
    convolver.buffer = buf;
  }

  function loadSamples() {
    if (loadStarted) return;
    loadStarted = true;
    const names = TAP_A.concat(TAP_B);
    names.forEach(function (name) {
      fetch("assets/" + name + ".wav")
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.arrayBuffer();
        })
        .then(function (ab) { return ctx.decodeAudioData(ab); })
        .then(function (buf) { buffers[name] = buf; })
        .catch(function (err) {
          console.warn("!! sound.js 采样加载失败: " + name + ".wav —", err.message,
            "（file:// 直接打开会因 CORS 拒绝 fetch，请用本地服务器访问，如 python -m http.server）");
        });
    });
    console.log("sound.js: 开始加载 " + names.length + " 个采样 (tapA×6 / tapB×2)");
  }

  // 音频上下文必须在用户手势里创建/恢复——keydown / 点击都算手势
  // （覆盖 pane 的「测试敲击」按钮：纯鼠标操作也能解锁声音）
  window.addEventListener("keydown", function () {
    if (_on()) ensureCtx();
  });
  window.addEventListener("pointerdown", function () {
    if (_on()) ensureCtx();
  });

  function jitterGain() {
    return GAIN_MIN + Math.random() * (1 - GAIN_MIN);
  }

  function jitterRate() {
    return 1 + (Math.random() * 2 - 1) * JITTER_RATE;
  }

  // tapA 概率：慢敲 → 1（全 tapA），猛敲（≥ 参考频率）→ 0（全 tapB）
  function tapAProb() {
    const ref = _p("soundTapARef", 3);
    const f = (typeof tapFrequency === "function") ? tapFrequency() : 0;
    return Math.max(0, Math.min(1, 1 - f / ref));
  }

  function pickBuffer(group) {
    const pool = group === "A" ? TAP_A : TAP_B;
    const idx = rr[group] % pool.length;
    rr[group] = (rr[group] + 1) % pool.length;
    return pool[idx];
  }

  // 高度因子：下落起始高度越高略响（0.7–1.0）
  function heightGain(h) {
    const n = Math.max(0, Math.min(1, (h || 0) / HEIGHT_NORM));
    return 0.7 + 0.3 * n;
  }

  // 模拟手 i 的固定音高偏移（每只手一个"声纹"，音高差极值变更时重新抽签）
  function handRateOffset(i) {
    if (handOff[i] === undefined) {
      handOff[i] = Math.random() * 2 - 1;
    }
    return handOff[i] * (_p("pitchSpread", 1.5) / 100);
  }

  function clearHandCache() {
    Object.keys(handOff).forEach(function (k) { delete handOff[k]; });
  }

  // Wet/Dry 交叉淡化 + Room size 变更检测（IR 重建）——每次发声时同步
  function syncBus() {
    const wd = Math.max(0, Math.min(1, _p("wetDry", 0.25)));
    dryGain.gain.value = 1 - wd;
    wetGain.gain.value = wd;
    const rs = _p("roomSize", 0.5);
    if (builtRoomSize === null || Math.abs(rs - builtRoomSize) > 0.01) {
      rebuildIR(rs);
    }
  }

  // 单个 buffer 播放（gain/rate 已含全部抖动）
  function playOne(name, gain, rate, when) {
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(master);
    src.start(when || 0);
  }

  // —— 多手模拟：本体 + N-1 个延迟副本（相位差抖动 × 每手固定音高偏移）——
  function playEvent(name, gain, rate) {
    if (!_on()) return;
    const c = ensureCtx();
    if (!c || !buffers[name]) return; // 未加载完成时跳过（加载很快）
    master.gain.value = _volume(); // 总音量实时跟随滑杆
    syncBus();
    const t0 = c.currentTime;
    playOne(name, gain, rate, t0);
    const hands = Math.max(1, Math.min(10, Math.round(_p("handCount", 1))));
    const phase = _p("phaseOffsetMs", 40) / 1000;
    for (let i = 1; i < hands; i++) {
      const delay = i * phase * (0.75 + Math.random() * 0.5); // 相位差带 ±25% 抖动
      const rateI = rate * (1 + handRateOffset(i));
      playOne(name, gain * Math.pow(HAND_FALLOFF, i), rateI, t0 + delay);
    }
  }

  // —— 落地重声（主采样全量，参与 tapA/tapB 配比）——
  function onContact(finger, height) {
    const useA = Math.random() < tapAProb();
    const g = _volume() * jitterGain() * heightGain(height);
    playEvent(pickBuffer(useA ? "A" : "B"), g, jitterRate());
  }

  // —— 敲击轻声（恒 tapB，低 gain + 播放率稍抬；同指链 100ms 闸门）——
  function onFallStart(finger, height) {
    const now = performance.now();
    if (lastLightAt[finger] !== undefined && now - lastLightAt[finger] < LIGHT_GATE) return;
    lastLightAt[finger] = now;
    const lv = _p("soundLightVol", 0.35);
    const g = _volume() * lv * jitterGain() * heightGain(height);
    playEvent(pickBuffer("B"), g, jitterRate() * LIGHT_RATE);
  }

  window.onFingerContact = onContact;
  window.onFingerFallStart = onFallStart;

  return {
    ensureCtx: ensureCtx,
    // 音高差极值滑杆变更后清掉每手声纹缓存，下次发声重新抽签
    clearHandCache: clearHandCache,
  };
})();
