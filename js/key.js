// ============================================================
// key.js — 键盘 → 手指 的调试输入层（key 模式）
// main.js（three.js 手指动作）与 script_p5.js（指尖面板）共用。
//
// 状态：p5 显示侧已接入（方块全实 / 圆点变绿）。
//       three.js 手指抬起/落下（rest profile）尚未实现。
// 仅在 params.keyMode（TweakPane「key 模式」开关）开启时生效。
// ============================================================

// 手指固定顺序（与 FINGERTIPS [4,8,12,16,20] 一一对应）
const KEY_FINGER_ORDER = ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"];

// 键位 → 手指 映射（df/jkl：键位从左到右对应手指从拇指到小指）
// D=拇 F=食（左手）｜ J=中 K=无 L=小（右手）
// ⚠️ 数字键 1/2 已改为 UI 快捷键（1=隐藏/显示 TweakPane，2=隐藏/显示
// p5 canvas，见下方 UI_TOGGLES）——原"备用 1-5 映射"已移除。
const KEY_FINGER_MAP = {
  "d": "A_拇指",
  "f": "B_食指",
  "j": "C_中指",
  "k": "D_无名指",
  "l": "E_小指",
};

// 实时键位状态：finger -> true(按下) / false(松开)
// p5 侧读它画方块全实/半透明；three.js 侧后续读它做抬起/落下
// （event.key 受 CapsLock/Shift 影响，统一 toLowerCase 归一）
const keyState = {};
const keyDownAt = {}; // finger -> 本次按下的时刻（秒）
const keyUpAt = {};   // finger -> 释放时刻（秒）——保留时间戳让 p5 能补画快速点按
Object.keys(KEY_FINGER_MAP).forEach(function (k) {
  keyState[KEY_FINGER_MAP[k]] = false;
});

function isKeyDown(finger) {
  return !!keyState[finger];
}

// 该手指的键已被按住的时长（秒）；未按下返回 -1
// p5 用它做方块 100ms ease-in 全实填充
function keyHeldDuration(finger) {
  if (!keyState[finger]) return -1;
  const t = keyDownAt[finger];
  return t === undefined ? -1 : performance.now() / 1000 - t;
}

// 显示层专用：完整按压信息（含释放后的补画窗口）。
// 之前 keyup 直接删掉 keyDownAt，快速点按（<1 帧）在下一次绘制前
// 就被清成"无事发生"——画布上看不到变化。现在释放只记时刻，
// p5 据此把 ease-in 动画补完再淡出。
// 返回 null（无按压记录）或 { held, pressAge, releaseAge|null }（秒）
function keyPressState(finger) {
  const down = keyDownAt[finger];
  if (down === undefined) return null;
  const now = performance.now() / 1000;
  if (keyState[finger]) {
    return { held: true, pressAge: now - down, releaseAge: null };
  }
  const up = keyUpAt[finger];
  if (up === undefined) return null;
  return { held: false, pressAge: up - down, releaseAge: now - up };
}

function resetKeyStates() {
  Object.keys(keyState).forEach(function (f) {
    keyState[f] = false;
  });
  Object.keys(keyDownAt).forEach(function (f) {
    delete keyDownAt[f];
  });
  Object.keys(keyUpAt).forEach(function (f) {
    delete keyUpAt[f];
  });
  tapTimes.length = 0; // 敲击频率统计同步清零
}

// ------------------------------------------------------------
// 敲击频率统计（驱动音频节奏 / Bone 下压 / 频率耦合 / 回升判定）
// 12/8 定稿：每次 keyup（完成的一次敲击）记一个时间戳——与音频的
// "落地=重声" 事件对齐；keydown 只算抬起，不算敲击完成。
// tapFrequency() 返回 TAP_WINDOW 秒窗口内的次数；key 模式关闭恒为 0。
// ------------------------------------------------------------
const TAP_WINDOW = 0.5; // 统计窗口（秒）——初始按半秒
const tapTimes = [];    // keyup 时刻戳数组

function recordTap() {
  const now = performance.now() / 1000;
  tapTimes.push(now);
  while (tapTimes.length && now - tapTimes[0] > TAP_WINDOW) {
    tapTimes.shift();
  }
}

function tapFrequency() {
  if (typeof params === "undefined" || !params.keyMode) return 0;
  const now = performance.now() / 1000;
  while (tapTimes.length && now - tapTimes[0] > TAP_WINDOW) {
    tapTimes.shift();
  }
  return tapTimes.length;
}

// ------------------------------------------------------------
// key 范围：当前键盘驱动哪些手指（TweakPane 下拉切换）
// - single_noindex 单根手指（除食指）：食指不响应，其余各自独立驱动
//   （首个实现档位——拇指链挂在食指根下，食指的驱动留到之后单独做）
// - single_index   单根手指（食指）：只驱动食指
// - all_nobone     全手（不含Bone）：五指全部响应
// - all_bone       全手（含Bone）：五指 + Bone 掌骨耦合（耦合尚未实现，
//                  当前行为同 all_nobone）
// ------------------------------------------------------------
const KEY_SCOPES = {
  single_noindex: { label: "单根手指（除食指）", fingers: ["A_拇指", "C_中指", "D_无名指", "E_小指"] },
  single_index:   { label: "单根手指（食指）",   fingers: ["B_食指"] },
  all_nobone:     { label: "全手（不含Bone）",   fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
  all_bone:       { label: "全手（Bone）",       fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
  all_press:      { label: "全手（下压）",       fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
  all_press_rebound: { label: "全手（下压+陡降回升）", fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
  all_press_freq: { label: "全手（下压+陡降回升+Bone频率影响）", fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
  all_bone_complex: { label: "全手（下压+陡降回升+Bone频率影响+呼吸）", fingers: ["A_拇指", "B_食指", "C_中指", "D_无名指", "E_小指"] },
};

let keyScope = "single_noindex"; // 当前范围（TweakPane 设置）

function setKeyScope(scope) {
  if (!KEY_SCOPES[scope]) return;
  keyScope = scope;
  resetKeyStates(); // 切换范围时清空按键状态，避免残留
}

// 当前范围是否启用 Bone 下压通道（全手（下压）及以上全部档位）
// （陡降回升/Bone频率影响/呼吸属于更高档，后续实现时各自加判定）
function scopeHasPress() {
  return typeof params !== "undefined" &&
    (params.keyScope === "all_press" ||
     params.keyScope === "all_press_rebound" ||
     params.keyScope === "all_press_freq" ||
     params.keyScope === "all_bone_complex");
}

// 当前范围是否启用陡降回升（全手（下压+陡降回升）及以上档）
function scopeHasRebound() {
  return typeof params !== "undefined" &&
    (params.keyScope === "all_press_rebound" ||
     params.keyScope === "all_press_freq" ||
     params.keyScope === "all_bone_complex");
}

// 当前范围是否启用 Bone 频率耦合调制（全手（下压+陡降回升+Bone频率影响）及以上档）
function scopeHasFreqMod() {
  return typeof params !== "undefined" &&
    (params.keyScope === "all_press_freq" ||
     params.keyScope === "all_bone_complex");
}

// 当前范围是否启用呼吸（仅全手（下压+陡降回升+Bone频率影响+呼吸）档）
function scopeHasBreath() {
  return typeof params !== "undefined" && params.keyScope === "all_bone_complex";
}

// 该手指是否在当前 key 范围内（keydown 过滤 + p5 显示灰显）
function isFingerDriven(finger) {
  const sc = KEY_SCOPES[keyScope];
  return !!sc && sc.fingers.indexOf(finger) >= 0;
}

// 按键 → 手指
function _fingerForKey(key) {
  return KEY_FINGER_MAP[String(key).toLowerCase()] || null;
}

// 唤醒 p5 重绘：
// p5 的 draw() 平时处于 noLoop（静止省帧），loop/noLoop 的切换逻辑
// 写在 draw() 内部——但 noLoop 时 draw 不执行，切不回去（鸡蛋问题）。
// 所以按键事件必须在这里主动 loop()（按下：方块 ease-in 需要连续帧）
// 或 redraw()（松开：刷最后一帧后 draw 内部会自动 noLoop）。
function _p5Wake(continuous) {
  try {
    if (continuous && typeof window.loop === "function") {
      window.loop();
    } else if (typeof window.redraw === "function") {
      window.redraw();
    }
  } catch (err) {
    // p5 尚未初始化时忽略
  }
}

window.addEventListener("keydown", function (e) {
  if (typeof params === "undefined" || !params.keyMode) return;
  if (e.repeat) return;
  const finger = _fingerForKey(e.key);
  if (!finger) return;
  if (!isFingerDriven(finger)) return; // key 范围过滤
  if (!keyState[finger]) {
    keyState[finger] = true;
    keyDownAt[finger] = performance.now() / 1000;
    _p5Wake(true); // 连续帧：方块 100ms ease-in 动画
  }
});

window.addEventListener("keyup", function (e) {
  if (typeof params === "undefined" || !params.keyMode) return;
  const finger = _fingerForKey(e.key);
  if (!finger) return;
  // 敲击频率统计改在 keyup 记（12/8 定稿：数"完成的一次敲击"）——
  // 只有真实按住的键被松开才算；范围切换清过的残留 keyup 不计
  if (keyState[finger]) recordTap();
  keyState[finger] = false; // 无条件清除：范围切换后也能松干净
  // 保留 keyDownAt 并记录释放时刻——p5 依据它们把 ease-in 补画完再淡出
  // （快速点按 <1 帧时，若直接删时间戳，下一次绘制前就"无事发生"了）
  keyUpAt[finger] = performance.now() / 1000;
  _p5Wake(false); // 刷最后一帧；draw 内部根据补画窗口决定是否保持连续帧
});

// 窗口失焦（alt-tab 等）时清空，避免按键状态卡死
window.addEventListener("blur", function () {
  const had = Object.keys(keyState).some(function (f) { return keyState[f]; });
  resetKeyStates();
  if (had) _p5Wake(false);
});

// ------------------------------------------------------------
// 【按键绑定定义（12/8 定稿：五指统一，方向=抬起）】
// 核心规则：没按键 = 00_Rest 姿势（手指在桌上）；按下 = 手指抬起；
// 松开 = 落回桌面——落到底的瞬间触发敲击声。
//
// | 键 | 手指   | 没按键     | 按下   | 松开               |
// | D  | A 拇指 | 在桌上     | 抬起   | 落回桌面(+敲击声)   |
// | F  | B 食指 | 在桌上     | 抬起   | 落回桌面(+敲击声)   |
// | J  | C 中指 | 在桌上     | 抬起   | 落回桌面(+敲击声)   |
// | K  | D 无名 | 在桌上     | 抬起   | 落回桌面(+敲击声)   |
// | L  | E 小指 | 在桌上     | 抬起   | 落回桌面(+敲击声)   |
//
// p5 反馈（已实现）：
//   圆点变绿  即时（按键按住中 = 手指抬起中）
//   方块全实  100ms ease-in + 释放后补画/淡出
// three.js（已实现）：FK 驱动（fingerRig.js）；声音（已实现，sound.js）：
// keyup 下落开始 = 轻声（window.onFingerFallStart），触底 = 重声
// （window.onFingerContact）；tapFreq 统计已改在 keyup 记。
// ------------------------------------------------------------

// ============================================================
// UI 快捷键（任何模式下都生效，与 keyMode 无关——演示时随时可藏界面）
//   1 = 隐藏/显示 TweakPane     2 = 隐藏/显示 p5 canvas
// （数字键原"备用 1-5 手指映射"已移除，避免与快捷键冲突）
// ============================================================
function togglePaneVisible() {
  if (typeof pane === "undefined" || !pane) return;
  pane.hidden = !pane.hidden; // TweakPane 4 自带 hidden 属性
}

function toggleP5CanvasVisible() {
  const el = document.getElementById("container-p5");
  if (!el) return;
  el.style.display = (el.style.display === "none") ? "block" : "none";
}

window.addEventListener("keydown", function (e) {
  if (e.repeat) return;
  const k = String(e.key).toLowerCase();
  if (k === "1") togglePaneVisible();
  else if (k === "2") toggleP5CanvasVisible();
});
