// ============================================================
// script_p5.js — p5 覆盖层（与 three.js 画布同尺寸）
// 左上角：MediaPipe 21 关键点标准人手手形
// 坐标为从示意图逐点检测出的真实像素位置（严格参照原图）
// 白色连线 / 无文字 / 指尖红色圆 / 其余白色圆
// ============================================================

function setup() {
  let canvas = createCanvas(windowWidth, windowHeight);
  canvas.parent("container-p5");
  // canvas.hide();

  initThree(); // ***
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  redraw();
}

// 21 点坐标 — 逐点检测自示意图（原图 1080x313 中的像素位置）
const HAND_REF_POINTS = [
  [296.9, 306.0], // 0  WRIST
  [239.0, 270.5], // 1  THUMB_CMC
  [208.9, 222.4], // 2  THUMB_MCP
  [182.1, 183.8], // 3  THUMB_IP
  [146.0, 148.5], // 4  THUMB_TIP
  [249.7, 146.2], // 5  INDEX_FINGER_MCP
  [237.5, 104.3], // 6  INDEX_FINGER_PIP
  [225.1, 67.6],  // 7  INDEX_FINGER_DIP
  [214.5, 32.4],  // 8  INDEX_FINGER_TIP
  [291.4, 141.6], // 9  MIDDLE_FINGER_MCP
  [291.4, 94.6],  // 10 MIDDLE_FINGER_PIP
  [291.4, 49.6],  // 11 MIDDLE_FINGER_DIP
  [293.6, 10.3],  // 12 MIDDLE_FINGER_TIP
  [324.6, 152.1], // 13 RING_FINGER_MCP
  [334.8, 109.7], // 14 RING_FINGER_PIP
  [339.3, 70.3],  // 15 RING_FINGER_DIP
  [342.4, 30.8],  // 16 RING_FINGER_TIP
  [362.9, 177.6], // 17 PINKY_MCP
  [387.4, 152.1], // 18 PINKY_PIP
  [403.8, 132.7], // 19 PINKY_DIP
  [424.1, 102.2], // 20 PINKY_TIP
];

// 连线拓扑 — 与示意图中绿线逐一验证一致
const HAND_LINKS = [
  [0, 1], [1, 2], [2, 3], [3, 4],        // 拇指链
  [0, 5], [5, 6], [6, 7], [7, 8],        // 食指链
  [5, 9], [9, 10], [10, 11], [11, 12],   // 中指链（5-9 掌横弓）
  [9, 13], [13, 14], [14, 15], [15, 16], // 无名指链（9-13 掌横弓）
  [0, 17], [13, 17],                     // 手腕直连小指根（原图两条都画了）
  [17, 18], [18, 19], [19, 20],          // 小指链
];

const FINGERTIPS = [4, 8, 12, 16, 20];

function draw() {
  // 每帧清屏为全透明：既保持叠加在 three.js 上的透明背景，
  // 又防止连续帧（key 模式 loop）时半透明方块等元素反复叠画、透明度累加。
  // （不能用 background()——那会变成不透明底，挡住 three.js 画面）
  clear();
  drawHandReference();
  noLoop();
}

// 手形贴在画布左上角（按高度自适应缩放）
function drawHandReference() {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  HAND_REF_POINTS.forEach(function (p) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  });
  const s = Math.min((height * 0.45) / (maxY - minY), (width * 0.22) / (maxX - minX)) * 0.5;
  const ox = 24 - minX * s + 50;   // 左上角锚点，边距 24px（手形缩小后仍从同一点对齐）
  const oy = 24 - minY * s + 20;

  push();

  // 指尖方块：与圆心中心对齐、无边角，垫在圆点/连线之下。
  // key 模式反馈（用 keyPressState 而非 keyHeldDuration——快速点按
  // (<1帧) 时 keyup 会先于下一次绘制清掉按住状态，必须靠按压时间戳
  // 补画：ease-in 补完（至少 100ms）再 150ms 淡出，保证每次点按都可见）
  const DOT_D = 9;
  const SQ = DOT_D * 2;
  noStroke();
  FINGERTIPS.forEach(function (i, fi) {
    const finger = KEY_FINGER_ORDER[fi];
    const p = HAND_REF_POINTS[i];
    const x = ox + p[0] * s;
    const y = oy + p[1] * s;
    let a = 80;
    const st = isFingerDriven(finger) ? keyPressState(finger) : null;
    if (st) {
      // 释放过的短按：按压时长不足 100ms 时视为完整一次点按（补满 ease-in）
      const age = st.held ? st.pressAge : Math.max(st.pressAge, 0.1);
      const eased = 80 + (255 - 80) * Math.pow(Math.min(1, age / 0.1), 2);
      a = st.held ? eased : 80 + (eased - 80) * Math.max(0, 1 - st.releaseAge / 0.15);
    }
    fill(255, 255, 255, a);
    rect(x - SQ / 2, y - SQ / 2, SQ, SQ);
  });

  // 连线：白色
  stroke(255);
  strokeWeight(1.5);
  HAND_LINKS.forEach(function (link) {
    const a = HAND_REF_POINTS[link[0]];
    const b = HAND_REF_POINTS[link[1]];
    line(ox + a[0] * s, oy + a[1] * s, ox + b[0] * s, oy + b[1] * s);
  });

  // 圆点：范围内指尖红（按住变绿，即时）、范围外灰显，其余白
  noStroke();
  HAND_REF_POINTS.forEach(function (p, i) {
    const x = ox + p[0] * s;
    const y = oy + p[1] * s;
    const fi = FINGERTIPS.indexOf(i);
    if (fi >= 0) {
      const finger = KEY_FINGER_ORDER[fi];
      const driven = isFingerDriven(finger);
      const pressed = driven && keyState[finger];
      if (pressed) {
        fill(0, 255, 136); // 绿：按键按住中
      } else if (driven) {
        fill(224, 75, 74); // 红：可驱动
      } else {
        fill(140, 140, 145); // 灰：不在当前 key 范围
      }
      circle(x, y, 9);
    } else {
      fill(255);         // 白
      circle(x, y, 7);
    }
  });

  pop();

  // 有可见活动（按住中，或释放后补画/淡出窗口内）时保持连续帧，否则静止
  const anyVisible = KEY_FINGER_ORDER.some(function (f) {
    const st = keyPressState(f);
    return !!st && (st.held || st.releaseAge === null || st.releaseAge < 0.25);
  });
  if (anyVisible) {
    loop();
  } else {
    noLoop();
  }
}
