// ============================================================
// pane.js — TweakPane 全部面板 UI（update / setup 双 Tab）
// initPane() 由 main.js 的 setupThree() 调用。
//   update 页：Language / FPS / 敲击频率 / 相机 / 动画 / 显示模式 / key 模式 / sound
//   setup 页：GLTF 灯光 / key 模式微调（方向、高度、速度、Bone 各通道）
// 全局 `pane` 供 script_three.js 的 animate()（pane.refresh）等使用。
//
// 双语（12/8）：update 页 FPS Graph 下方有 Language 下拉（EN/CH，默认 EN）。
// 实现 = t() 查 EN 译表 + 切换时 dispose 重建整个 pane（TweakPane 不支持
// 运行时改 label）。重建用 setTimeout 延迟——避免在自身 change 处理器里
// dispose 自己。`pane` 用 let（script_three 的 pane.refresh 引用同一全局绑定）。
// ============================================================

let pane = null;
let uiLang = "EN";

// EN 译表：key = 中文原文（CH 直接显示原文，EN 查表，缺省回退原文）
const EN_LABELS = {
  "Us": "Us",
  "update": "update",
  "setup": "setup",
  "Language": "Language",
  "FPS": "FPS",
  "FPS Graph": "FPS Graph",
  "敲击频率": "Tap Freq",
  "敲击频率图": "Tap Freq Graph",
  " 次/0.5s": " /0.5s",
  "当前动作": "Current Action",
  "使用 ZCamera": "Use ZCamera",
  "播放动画": "Play Animation",
  "显示模式 (stick)": "Display (stick)",
  "模式": "Mode",
  "mesh（网格）": "mesh",
  "bone（骨骼 stick）": "bone",
  "both（网格+骨骼）": "both",
  "key 模式": "Key Mode",
  "启用": "Enable",
  "key 范围": "Key Scope",
  "单根手指（除食指）": "Single (no index)",
  "单根手指（食指）": "Single (index)",
  "全手（不含Bone）": "All (no Bone)",
  "全手（Bone）": "All (Bone)",
  "全手（下压）": "All (Press)",
  "全手（下压+陡降回升）": "All (Press+Rebound)",
  "全手（下压+陡降回升+Bone频率影响）": "All (Press+Rebound+Freq)",
  "全手（下压+陡降回升+Bone频率影响+呼吸）": "All (Press+Rebound+Freq+Breath)",
  "开启加速度": "Acceleration",
  "下落/升起速度比": "Fall/Rise Ratio",
  "下压/恢复速度比": "Press/Release Ratio",
  "测试敲击（中指，绕过键盘）": "Test Tap (middle, bypass keys)",
  "sound 声音": "Sound",
  "声音开关": "Sound On",
  "总音量": "Master Volume",
  "轻声音量": "Light Volume",
  "哒哒/哒切换参考": "Tap-Tap/Tap Cutoff",
  "手数（合唱模拟）": "Hands (Choir Sim)",
  "相位差/手 (ms)": "Phase Offset/Hand (ms)",
  "音高差极值 (%)": "Pitch Spread (%)",
  "GLTF 灯光 (Light / Area)": "GLTF Lights (Light / Area)",
  "强度倍率": "Intensity",
  "曝光 (ACES)": "Exposure (ACES)",
  "key 模式微调": "Key Mode Tuning",
  "弯曲方向翻转": "Invert Curl",
  "拇指稳定补偿": "Thumb Stabilize",
  "食指加速度系数": "Index Accel",
  "最高高度": "Max Height",
  "速度": "Speed",
  "Bone 联动增益": "Bone Coupling",
  "频率耦合增益": "Freq Coupling Gain",
  "呼吸幅度": "Breath Amount",
  "折角最大角度": "Max Bend Angle",
  "最大压量y": "Max Press Y",
  "辅助压量z": "Aux Press Z",
  "陡降判定阈值": "Drop Threshold",
  "回升回落时长": "Rebound Decay",
};

function t(zh) {
  return uiLang === "EN" ? (EN_LABELS[zh] || zh) : zh;
}

function buildPane() {
  if (pane) pane.dispose(); // 释放旧面板（含 DOM）
  pane = new Pane({ title: t("Us") });
  initPane();
}

function initPane() {
  const tab = pane.addTab({
    pages: [{ title: t("update") }, { title: t("setup") }],
  });
  const up = tab.pages[0];
  const su = tab.pages[1];

  // ================= update 页 =================

  // —— FPS ——
  up.addBinding(params, "fps", {
    label: t("FPS"),
    readonly: true,
    format: function (v) { return v.toFixed(2); },
  });
  up.addBinding(params, "fps", {
    label: t("FPS Graph"),
    readonly: true,
    view: "graph",
    min: 0,
    max: 120,
  });

  // —— Language：FPS graph 下方；切换时重建整个面板（换全部标签）——
  up.addBinding(params, "uiLang", {
    label: t("Language"),
    view: "list",
    options: [
      { text: "EN", value: "EN" },
      { text: "CH", value: "CH" },
    ],
  }).on("change", function (e) {
    uiLang = e.value;
    setTimeout(buildPane, 0); // 延迟重建：避免在自身 change 处理器里 dispose
  });

  // —— 敲击频率：仅 key 模式开启时显示 ——
  const tapNum = up.addBinding(params, "tapFreq", {
    label: t("敲击频率"),
    readonly: true,
    format: function (v) { return v.toFixed(0) + t(" 次/0.5s"); },
  });
  const tapGraph = up.addBinding(params, "tapFreq", {
    label: t("敲击频率图"),
    readonly: true,
    view: "graph",
    min: 0,
    max: 10, // 纵轴上限：5 指极快连点约 5 次/0.5s，10 留足余量
  });
  function updateTapVisibility() {
    tapNum.hidden = !params.keyMode;
    tapGraph.hidden = !params.keyMode;
  }
  updateTapVisibility();

  up.addBlade({ view: "separator" });
  up.addBinding(params, "currentAction", { label: t("当前动作"), readonly: true });

  // 使用 ZCamera / 播放动画 → setup 页
  su.addBinding(params, "useZCamera", { label: t("使用 ZCamera") });
  su.addBinding(params, "playAnimation", { label: t("播放动画") });

  // —— 显示模式 ——
  const displayFolder = up.addFolder({ title: t("显示模式 (stick)") });
  displayFolder.addBinding(params, "displayMode", {
    label: t("模式"),
    view: "list",
    options: [
      { text: t("mesh（网格）"), value: "mesh" },
      { text: t("bone（骨骼 stick）"), value: "bone" },
      { text: t("both（网格+骨骼）"), value: "both" },
    ],
  }).on("change", function (e) { applyDisplayMode(e.value); });

  // —— key 模式 ——
  const keyFolder = up.addFolder({ title: t("key 模式") });
  keyFolder.addBinding(params, "keyMode", { label: t("启用") }).on("change", function (e) {
    applyRestMode(e.value);
    updateTapVisibility(); // 敲击频率的显隐跟随 key 模式
  });
  keyFolder.addBinding(params, "keyScope", {
    label: t("key 范围"),
    view: "list",
    options: [
      { text: t("单根手指（除食指）"), value: "single_noindex" },
      { text: t("单根手指（食指）"), value: "single_index" },
      { text: t("全手（不含Bone）"), value: "all_nobone" },
      { text: t("全手（Bone）"), value: "all_bone" },
      { text: t("全手（下压）"), value: "all_press" },
      { text: t("全手（下压+陡降回升）"), value: "all_press_rebound" },
      { text: t("全手（下压+陡降回升+Bone频率影响）"), value: "all_press_freq" },
      { text: t("全手（下压+陡降回升+Bone频率影响+呼吸）"), value: "all_bone_complex" },
    ],
  }).on("change", function (e) { setKeyScope(e.value); });
  keyFolder.addBinding(params, "accel", { label: t("开启加速度") });
  keyFolder.addBinding(params, "fallRatio", {
    label: t("下落/升起速度比"),
    min: 1,
    max: 5,
    step: 0.1,
  });
  // 下压/恢复速度比（独立于手指的「下落/升起速度比」）：
  // 恢复速率 = 压入速率 × 此值——1 = 原速恢复，15 = 极快弹回
  keyFolder.addBinding(params, "pressRatio", {
    label: t("下压/恢复速度比"),
    min: 1.0,
    max: 15.0,
    step: 0.5,
  });
  // 诊断按钮：绕过键盘事件，直接置 keyState——区分"键盘事件层"与
  // "three.js 驱动层"的问题（按钮能动 = 键盘事件层的问题；不动 = 驱动层）
  keyFolder.addButton({ title: t("测试敲击（中指，绕过键盘）") }).on("click", function () {
    if (!fingerRig) {
      console.warn("!! fingerRig 未创建——先查 fingerRig.js 是否加载");
      return;
    }
    keyState["C_中指"] = true;
    keyDownAt["C_中指"] = performance.now() / 1000;
    delete keyUpAt["C_中指"];
    if (typeof window.loop === "function") window.loop();
    setTimeout(function () {
      keyState["C_中指"] = false;
      keyUpAt["C_中指"] = performance.now() / 1000;
      if (typeof window.redraw === "function") window.redraw();
    }, 250);
  });

  // —— sound 声音（敲击层，sound.js）——
  // 开关 + 三个手感参数；事件结构见 sound.js 头注释
  const soundFolder = up.addFolder({ title: t("sound 声音") });
  soundFolder.addBinding(params, "soundOn", { label: t("声音开关") });
  soundFolder.addBinding(params, "soundVolume", {
    label: t("总音量"),
    min: 0,
    max: 1,
    step: 0.05,
  });
  soundFolder.addBinding(params, "soundLightVol", {
    label: t("轻声音量"),
    min: 0,
    max: 1,
    step: 0.05,
  });
  soundFolder.addBinding(params, "soundTapARef", {
    label: t("哒哒/哒切换参考"),
    min: 1,
    max: 6,
    step: 0.5,
  });
  // 多手模拟（模仿合唱）：>1 手时每次发声追加 N-1 个延迟副本——
  // 第 i 只手延迟 i×相位差（随机抖动）、音高带每手固定微弱偏移
  soundFolder.addBinding(params, "handCount", {
    label: t("手数（合唱模拟）"),
    min: 1,
    max: 10,
    step: 1,
  });
  soundFolder.addBinding(params, "phaseOffsetMs", {
    label: t("相位差/手 (ms)"),
    min: 0,
    max: 120,
    step: 5,
  });
  soundFolder.addBinding(params, "pitchSpread", {
    label: t("音高差极值 (%)"),
    min: 0,
    max: 5,
    step: 0.1,
  }).on("change", function () {
    if (typeof SoundEngine !== "undefined") SoundEngine.clearHandCache();
  });
  // 房间混响：Wet/Dry 交叉淡化；Room size 改变时程序重建卷积 IR
  soundFolder.addBinding(params, "wetDry", {
    label: "Wet/Dry",
    min: 0,
    max: 1,
    step: 0.05,
  });
  soundFolder.addBinding(params, "roomSize", {
    label: "Room size",
    min: 0,
    max: 1,
    step: 0.05,
  });

  // ================= setup 页 =================

  // —— GLTF 灯光 ——
  const lightFolder = su.addFolder({ title: t("GLTF 灯光 (Light / Area)") });
  lightFolder.addBinding(params, "gltfLightBoost", {
    label: t("强度倍率"),
    min: 0,
    max: 1000000,
    step: 1,
    format: function (v) { return "×" + v.toLocaleString(); },
  }).on("change", function (e) { applyGltfLightBoost(e.value); });
  lightFolder.addBinding(renderer, "toneMappingExposure", {
    label: t("曝光 (ACES)"),
    min: 0.0001,
    max: 0.02,
    step: 0.0001,
    format: function (v) { return v.toExponential(1); },
  });

  // —— key 模式微调 ——
  const tuneFolder = su.addFolder({ title: t("key 模式微调") });
  tuneFolder.addBinding(params, "invertCurl", { label: t("弯曲方向翻转") }).on("change", function (e) {
    if (fingerRig) {
      fingerRig.invert = e.value;
      fingerRig.prepared = false; // 方向变了，高度曲线需要重新采样
      if (params.keyMode) fingerRig.prepareHeightCurves();
    }
  });
  tuneFolder.addBinding(params, "thumbStabilize", { label: t("拇指稳定补偿") }).on("change", function (e) {
    if (fingerRig) fingerRig.compensateThumb = e.value;
  });
  tuneFolder.addBinding(params, "indexAccel", {
    label: t("食指加速度系数"),
    min: 1.0,
    max: 2.0,
    step: 0.1,
  });
  tuneFolder.addBinding(params, "maxHeightRatio", {
    label: t("最高高度"),
    min: 0.10,
    max: 0.50,
    step: 0.01,
  });
  tuneFolder.addBinding(params, "keySpeed", {
    label: t("速度"),
    min: 1,
    max: 20,
    step: 0.1,
  });
  tuneFolder.addBinding(params, "boneGain", {
    label: t("Bone 联动增益"),
    min: 0,
    max: 1,
    step: 0.01,
  });
  // 频率耦合增益（全手（下压+陡降回升+Bone频率影响）及以上档）：
  // 敲得越密手指→Bone 聚合耦合越强。有效增益 = Bone 联动增益 ×
  // (1 − freqGain×(1−fn))——0 = 无调制；1 = 慢敲时耦合减半、猛敲全量
  tuneFolder.addBinding(params, "freqGain", {
    label: t("频率耦合增益"),
    min: 0,
    max: 1,
    step: 0.01,
  });
  // 呼吸幅度（仅全手（…+呼吸）档）：没人敲时呼吸全幅（基准 ±3°=Idle0 实测），
  // 敲得越密越屏息（抑制系数低通跟随敲击频率）；频率固定 0.25Hz（Idle0 周期）
  tuneFolder.addBinding(params, "breathGain", {
    label: t("呼吸幅度"),
    min: 0,
    max: 1,
    step: 0.01,
  });
  tuneFolder.addBinding(params, "pressMaxDeg", {
    label: t("折角最大角度"),
    min: 0,
    max: 13.5,
    step: 0.1,
  });
  tuneFolder.addBinding(params, "pressMaxSinkY", {
    label: t("最大压量y"),
    min: 0,
    max: 10,
    step: 0.5,
  });
  tuneFolder.addBinding(params, "pressMaxSinkZ", {
    label: t("辅助压量z"),
    min: 0,
    max: 10,
    step: 0.5,
  });
  // 陡降回升的"陡降"幅度判定阈值（次/0.5s）——
  // 猛敲（频率持续高位）后骤降到此值以下 → 触发回升脉冲
  tuneFolder.addBinding(params, "dropThreshold", {
    label: t("陡降判定阈值"),
    min: 1,
    max: 5,
    step: 0.5,
  });
  // 回升脉冲从峰值落回基准的时长（attack 固定 0.12s 不可调）
  tuneFolder.addBinding(params, "reboundDecay", {
    label: t("回升回落时长"),
    min: 0.15,
    max: 0.5,
    step: 0.05,
  });
}

// 首次构建由 main.js 的 setupThree() 调 buildPane()——
// 不能在脚本加载时构建：initPane 绑定 renderer（toneMappingExposure），
// 而 renderer 要到 script_three.js 的 setupThree 才存在（defer 顺序 pane 在前）
