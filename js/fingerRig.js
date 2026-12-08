// ============================================================
// fingerRig.js — 手指 FK 驱动器（key 模式 → 骨骼）
//
// 原理：key 模式下 mixer 已停（模型冻结在 00_Rest 姿势），
// 每帧给指骨叠加"绕弯曲轴的增量旋转"：
//   bone.quaternion = restQuat × axisRotation(angle)
// restQuat 取自 00_Rest clip 的关键帧数据（restPose 传入），
// 弯曲轴/最大角度来自对烘焙 Idle 动画的反推（见复盘日志）。
//
// 每指语义（12/8 定稿）：00_Rest 姿势 = 手指在桌上。
//   curl 0 = 在桌上（不加旋转）；curl 1 = 抬起。
//
// 抬起机制（12/8 定稿）：**hold-to-charge，高度/时间/速度的关系**——
//   按住期间手指以固定角速度持续上升，松开以固定角速度落回桌面。
//   「最高高度」滑杆 = 上限（各指链长 × 比例，按手指比例计算）
//   「速度」滑杆   = speed 1 表示 1 秒升到最高高度（rate = 最高卷曲 × speed）
//   实际高度 = 速度 × 按住时长（封顶在最高高度）——轻重由停留时长表达。
//   落桌触底触发敲击声；将来音量 ∝ 下落起始高度。
// ============================================================

const FINGER_CHAINS = {
  "A_拇指": [
    { name: "Bone.006", axis: "z", maxDeg: 13 },
    { name: "Bone.011", axis: "x", maxDeg: 70 },
    { name: "Bone.016", axis: "x", maxDeg: 45 },
  ],
  "B_食指": [
    { name: "Bone.001", axis: "x", maxDeg: 46 },
    { name: "Bone.002", axis: "x", maxDeg: 78 },
    { name: "Bone.003", axis: "x", maxDeg: 86 },
    { name: "Bone.005", axis: "x", maxDeg: 39 },
  ],
  "C_中指": [
    { name: "Bone.007", axis: "x", maxDeg: 56 },
    { name: "Bone.008", axis: "x", maxDeg: 70 },
    { name: "Bone.009", axis: "x", maxDeg: 67 },
    { name: "Bone.010", axis: "x", maxDeg: 31 },
  ],
  "D_无名指": [
    { name: "Bone.012", axis: "x", maxDeg: 58 },
    { name: "Bone.013", axis: "x", maxDeg: 82 },
    { name: "Bone.014", axis: "x", maxDeg: 84 },
    { name: "Bone.015", axis: "x", maxDeg: 38 },
  ],
  "E_小指": [
    { name: "Bone.017", axis: "x", maxDeg: 61 },
    { name: "Bone.018", axis: "x", maxDeg: 84 },
    { name: "Bone.019", axis: "x", maxDeg: 71 },
    { name: "Bone.020", axis: "x", maxDeg: 38 },
  ],
};

// 每指姿态语义（12/8 定稿）：五指统一——
//   rest 0 = 00_Rest 姿势（在桌上），press 1 = 抬起
const FINGER_PROFILES = {
  "A_拇指":   { rest: 0.0, press: 1.0, knock: true },
  "B_食指":   { rest: 0.0, press: 1.0, knock: true },
  "C_中指":   { rest: 0.0, press: 1.0, knock: true },
  "D_无名指": { rest: 0.0, press: 1.0, knock: true },
  "E_小指":   { rest: 0.0, press: 1.0, knock: true },
};

// 运动曲线（12/8）：
//   linear（默认）：匀速——上升速率 = 最高卷曲 × 速度滑杆；
//                   下落速率 = 上升速率 × 「下落/升起速度比」滑杆
//   accel（勾选「开启加速度」）：二次缓动——
//                   上升 = 减速度 ease-out，下落 = 加速度 ease-in（镜像），
//                   τ 推进速率同上（下落也乘比例）
// 两种模式随时切换，curl 连续（rate 法天然连续；缓动法按当前高度重推导 τ）。
const HEIGHT_SAMPLES = 20; // 卷曲值→高度曲线的采样数

// —— Bone 掌骨耦合常量（角度范围来自 4 个 Idle 的实测，勿超）——
const BONE_X_MAX = 13.5; // 俯仰：Idle3 挠痒痒的最大抬升量（度）
const BONE_Y_MAX = 2.0;  // 偏转：Idle1/3 观测到的微调幅度（度）
const BONE_Z_MAX = 8.5;  // 侧摆：Idle3 观测到的最大侧摆（度）
const BONE_SMOOTH_TAU = 0.15; // 低通时间常数（秒）——防离散敲击抖动

// —— Bone 下压通道常量（全手（下压）及以上档）——
// 效果定义（12/8 用户定稿 v5）：**Bone 绕指根端（枢轴=四指链根 rest 平均）
// 下压、远端上提**，指尖钉死（刚性根锚定，见 apply()）；
//   position = 极轻微的 Bone 自身下降（mm 级），分 y（主）/z（辅）两轴，
//   由「最大压量y」「辅助压量z」滑杆控制；model 根永远不动。
const PRESS_FREQ_REF = 3;   // tapFreq 达到此值（次/0.5s）= 满幅下压
const PRESS_TAU = 0.4;      // 下压/回弹的低通时间常数（秒）——渐入渐出
const ARMATURE_SCALE = 12;  // Armature 节点缩放：世界 = 局部 × 12

// —— 陡降回升常量（全手（下压+陡降回升）及以上档）——
// 触发=猛敲后骤停；包络=极快抬升（attack）+ 慢落回基准（decay）；
// 峰值 = 回弹比例 × 触发时刻的下沉量（下得多弹得高）。
const REBOUND_HIGH_FREQ = 3;    // 敲击频率 ≥ 此值（次/0.5s）计入"高位"
const REBOUND_HIGH_STREAK = 1.0;// 高位需持续秒数（防节奏停顿误触发）
const REBOUND_COOLDOWN = 2.5;   // 触发冷却（秒）
const REBOUND_ATTACK = 0.12;    // 极快抬升时长（秒）
const REBOUND_RATIO = 0.35;     // 回弹比例：峰值 = 0.35 × 触发时下沉量
const REBOUND_MIN_SINK = (0.2 / 1000) / ARMATURE_SCALE; // 下沉太浅不触发（0.2mm）

// —— 呼吸常量（仅全手（下压+陡降回升+Bone频率影响+呼吸）档）——
// 语义（12/8 定稿）：没人敲时呼吸幅度大（待机生命感），敲得越密呼吸
// 越小（用力屏息）。正弦叠加在 Bone 旋转通道（X 轴），频率固定
// 0.25Hz（= Idle0 呼吸的 4s 周期），幅度基准取 Idle0 实测 ±3°。
// 呼吸**不进 boneIncQ**——指尖跟随呼吸（整手生命感），不参与指尖锚定。
const BONE_BREATH_DEG = 3.0; // 呼吸幅度基准（度，Idle0 实测 ±3°）
const BREATH_HZ = 0.25;      // 呼吸频率（Hz，Idle0 周期 4s）
const PRESS_DIR_SIGN = 1;   // 下压方向（12/8 定稿：绕指根端下压、远端上提——
                            // 无头实测 +1 时远端上抬 3.5mm/5° ✓；目视再不对翻 −1）
const BONE_SINK_SIGN_Y = -1; // position y 下压方向（Idle1 实测 y 减小=下坠）
const BONE_SINK_SIGN_Z = -1; // position z 下压方向（Idle1 实测 z 减小=下坠）

class FingerRig {
  constructor(model, restPoseMap) {
    this.model = model;
    this.joints = [];   // 所有受控关节
    this.curls = {};    // finger -> 当前弯曲值 0(在桌上/00_Rest) .. 1(最大抬起)
    this.invert = true; // 实测：maxDeg 正向绕轴 = 向桌面卷曲；默认取反 = 抬起
                        // （TweakPane「弯曲方向翻转」可在目视后改回 false）
    this.trans = {};    // finger -> 相位状态 {mode: rise/fall, tau, c0}
    this.curves = {};   // finger -> {samples:[{t,rise}], chainLen, maxRise}
    this.prepared = false;

    KEY_FINGER_ORDER.forEach(function (finger) {
      this.curls[finger] = FINGER_PROFILES[finger].rest;
      const chain = FINGER_CHAINS[finger];
      if (!chain) return;
      chain.forEach(function (cfg) {
        // ⚠️ GLTFLoader 会用 PropertyBinding.sanitizeNodeName 清洗节点名
        // （去掉 "." 等保留字符）：场景里实际叫 "Bone006" 而非 "Bone.006"。
        // restPose 的键来自动画 track 名（同样是清洗后的名字），
        // 所以这里必须用同一套清洗后的名字去查，否则关节全找不到。
        const nodeName = THREE.PropertyBinding.sanitizeNodeName(cfg.name);
        const bone = model.getObjectByName(nodeName);
        if (!bone) {
          console.warn("FingerRig: 找不到骨骼", cfg.name, "（清洗后:", nodeName + "）");
          return;
        }
        // rest 四元数取 00_Rest clip 数据（与冻结姿势一致）
        const rp = restPoseMap && restPoseMap[nodeName];
        const restQuat = (rp && rp.quat)
          ? new THREE.Quaternion().fromArray(rp.quat)
          : bone.quaternion.clone();
        this.joints.push({
          bone: bone,
          axis: cfg.axis,
          maxDeg: cfg.maxDeg,
          rest: restQuat,
          finger: finger,
        });
      }, this);
    }, this);

    console.log("FingerRig: 绑定 " + this.joints.length + " 个指关节");

    // —— 食指-拇指联动补偿的引用 ——
    // 骨架特例：拇指链（Bone.006→011→016）挂在食指链根 Bone.001 下面，
    // 食指 MCP 转动会把拇指整个拖走。开启补偿时，apply() 末尾会给
    // Bone.006 施加 Bone.001 增量旋转的逆，让拇指的世界姿态保持 00_Rest。
    // （骨名是 sanitize 后的无点版本，如 Bone001 / Bone006）
    this.compensateThumb = false;
    this.indexBaseJoint = this.findJointByBoneName("Bone001");
    this.thumbRootJoint = this.findJointByBoneName("Bone006");
    if (!this.indexBaseJoint || !this.thumbRootJoint) {
      console.warn("FingerRig: 未找到食指根/拇指根关节，拇指补偿不可用");
    }

    // —— Bone 掌骨耦合（全手（Bone）/ 全手（复杂）档）——
    // 骨骼本身动作对 Bone 的影响：五指 curl 聚合 → Bone 的加性旋转增量。
    // 角度范围取自 4 个 Idle 动画中 Bone 的实测运动（见 12/8 数据勘察）：
    //   X（俯仰）max 13.5°（Idle3 挠痒痒的最大抬升）、Z（侧摆）max 8.5°、
    //   Y（偏转）max 2°。方向随 invertCurl 与手指一致（拧「弯曲方向翻转」
    //   时 Bone 跟着翻，不需要单独的方向开关）。
    // 平滑：低通（时间常数 BONE_SMOOTH_TAU）——手指是离散敲击，
    // 直接映射会让 Bone 抖成帕金森。
    // ⚠️ 幅度上限刻意压在 Idle 观测区间内：指尖位置暂不移动，Bone 转
    // 太多会让最靠近它的那排骨骼（各指链根 Bone.001/007/012/017）
    // 相对过度弯折、链条方向失控——所以增益和范围都不给超过 Idle。
    this.boneNode = model.getObjectByName(
      THREE.PropertyBinding.sanitizeNodeName("Bone"));
    const rpBone = restPoseMap && restPoseMap[
      THREE.PropertyBinding.sanitizeNodeName("Bone")];
    this.boneRestQuat = (rpBone && rpBone.quat)
      ? new THREE.Quaternion().fromArray(rpBone.quat)
      : (this.boneNode ? this.boneNode.quaternion.clone() : null);
    this.boneRestPos = (rpBone && rpBone.pos)
      ? rpBone.pos.slice() // [x,y,z] —— 下压通道的基准位置（B0 的静态版）
      : null;
    this.boneSm = { x: 0, y: 0, z: 0 }; // 低通后的聚合量
    this.pressA = 0;  // 下压通道：当前折角（度，0..折角最大角度滑杆）
    this.pressSy = 0; // 下压通道：当前 position y 下压量（局部单位，极轻微）
    this.pressSz = 0; // 下压通道：当前 position z 下压量（局部单位，辅助）
    // 陡降回升状态：highTime=高位持续时长；phase=idle/attack/decay；
    // magY/Z=触发时刻锁定的下沉量；env=包络值（apply 用）
    this.reb = { highTime: 0, lastTrig: -1e9, phase: "idle", tau: 0, magY: 0, magZ: 0 };
    this.rebEnv = 0;
    // 呼吸状态：相位（0.25Hz 连续推进）+ 抑制系数（1=全幅 → 0=屏息）
    this.breathPhase = 0;
    this.breathInh = 1;
    this.restPoseMap = restPoseMap || null; // 指尖锚定需要各根关节的 rest pos
    this.boneRestQuatInv = this.boneRestQuat
      ? this.boneRestQuat.clone().invert() : null;

    // —— 下压枢轴（12/8 定稿：绕 Bone 靠近手的一端旋转）——
    // 用户实测：quaternion 旋转绕 Bone 节点原点 = "离手远的端点"不动、
    // 靠近手的一端 + 指尖全动（枢轴错了）。枢轴取四条指链根 rest 位置
    // 的平均（= 指根/掌骨头一端，Bone 局部系），旋转的 position 用
    // T(P)·Q·T(−P) 等价式改写，四元数不变（转向与枢轴无关）。
    this.bonePivotLocal = null;
    if (restPoseMap) {
      let px = 0, py = 0, pz = 0, cnt = 0;
      ["Bone.001", "Bone.007", "Bone.012", "Bone.017"].forEach(function (n) {
        const rp = restPoseMap[THREE.PropertyBinding.sanitizeNodeName(n)];
        if (rp && rp.pos) { px += rp.pos[0]; py += rp.pos[1]; pz += rp.pos[2]; cnt++; }
      });
      if (cnt) this.bonePivotLocal = new THREE.Vector3(px / cnt, py / cnt, pz / cnt);
    }
    this._anchorLogged = false; // 锚定诊断只打一次

    // 直子指链根 → 所属手指（下压位移分摊用；拇指链挂 Bone.001 下随动）
    this.chainRootFinger = {
      "Bone.001": "B_食指",
      "Bone.007": "C_中指",
      "Bone.012": "D_无名指",
      "Bone.017": "E_小指",
    };

    if (!this.boneNode || !this.boneRestQuat) {
      console.warn("FingerRig: 未找到 Bone 掌骨节点，Bone 耦合不可用");
    }
  }

  findJointByBoneName(boneName) {
    for (let i = 0; i < this.joints.length; i++) {
      if (this.joints[i].bone.name === boneName) return this.joints[i];
    }
    return null;
  }

  // 采样每根手指"卷曲值 → 指尖升高量"曲线 + 计算链长。
  // 必须在模型已冻结到 00_Rest（applyRestMode(true) 写回之后）时调用一次；
  // invertCurl 切换后需重新调用（曲线随方向变化）。
  prepareHeightCurves() {
    if (this.prepared) return;
    const self = this;
    const saved = {};
    KEY_FINGER_ORDER.forEach(function (f) {
      saved[f] = self.curls[f];
      self.curls[f] = 0; // 采样前全部归零（= 纯 00_Rest 姿势）
    });
    // 下压通道同样归零——采样曲线必须是纯 curl 驱动（pressA/pressSy/pressSz
    // 会通过 apply() 污染指尖升高量的测量），采样完恢复
    const savedPressA = self.pressA;
    const savedPressSy = self.pressSy;
    const savedPressSz = self.pressSz;
    self.pressA = 0; self.pressSy = 0; self.pressSz = 0;
    self.apply();

    // 缓存各链关节的 rest 世界四元数——下压位移分摊到下游关节时，
    // 父系（Armature）位移向量转入各关节局部系要用它（此刻 = 纯 Rest）
    self.restWorldQuat = {};
    Object.keys(FINGER_CHAINS).forEach(function (f) {
      FINGER_CHAINS[f].forEach(function (cfg) {
        const nm = THREE.PropertyBinding.sanitizeNodeName(cfg.name);
        const node = self.model.getObjectByName(nm);
        if (node) {
          self.restWorldQuat[nm] = node.getWorldQuaternion(new THREE.Quaternion());
        }
      });
    });
    // Bone 父节点（Armature）的世界四元数——下压位移定义在 Armature
    // 局部系，分摊补偿需要先把它转到世界系（v6 修复：此前直接把
    // Armature 系向量当世界系用，逐项世界效果差一个 R_arm 映射）
    if (self.boneNode && self.boneNode.parent) {
      self.boneParentWorldQuat =
        self.boneNode.parent.getWorldQuaternion(new THREE.Quaternion());
    }
    self.model.updateMatrixWorld(true);

    KEY_FINGER_ORDER.forEach(function (finger) {
      const chain = FINGER_CHAINS[finger];
      const objs = chain.map(function (cfg) {
        return self.model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(cfg.name));
      }).filter(Boolean);
      if (objs.length < 2) return;
      const tip = objs[objs.length - 1];

      // 链长 = 相邻关节世界距离之和（手指比例的基准）
      let chainLen = 0;
      for (let i = 0; i < objs.length - 1; i++) {
        chainLen += objs[i].getWorldPosition(new THREE.Vector3())
          .distanceTo(objs[i + 1].getWorldPosition(new THREE.Vector3()));
      }
      const baseY = tip.getWorldPosition(new THREE.Vector3()).y;

      const samples = [];
      for (let s = 0; s <= HEIGHT_SAMPLES; s++) {
        const t = s / HEIGHT_SAMPLES;
        self.curls[finger] = t;
        self.apply();
        self.model.updateMatrixWorld(true);
        const rise = tip.getWorldPosition(new THREE.Vector3()).y - baseY;
        samples.push({ t: t, rise: rise });
      }
      self.curves[finger] = {
        samples: samples,
        chainLen: chainLen,
        maxRise: samples[samples.length - 1].rise,
      };
      self.curls[finger] = 0;
      console.log("FingerRig:", finger, "链长", (chainLen * 1000).toFixed(1) + "mm",
        "最大升高", (self.curves[finger].maxRise * 1000).toFixed(1) + "mm");
    });

    // 还原采样前的弯曲状态与下压状态
    KEY_FINGER_ORDER.forEach(function (f) { self.curls[f] = saved[f]; });
    self.pressA = savedPressA;
    self.pressSy = savedPressSy;
    self.pressSz = savedPressSz;
    self.apply();
    self.model.updateMatrixWorld(true);
    self.prepared = true;
  }

  // 由目标升高量反解卷曲值（在预采样曲线上线性插值）
  curlForHeight(finger, targetRise) {
    const cv = this.curves[finger];
    if (!cv || cv.maxRise <= 0.0001) return 1; // 无曲线时回退：满卷曲
    const h = Math.max(0, Math.min(targetRise, cv.maxRise));
    const S = cv.samples;
    for (let i = 1; i < S.length; i++) {
      if (S[i].rise >= h) {
        const a = S[i - 1], b = S[i];
        const span = Math.max(1e-6, b.rise - a.rise);
        return a.t + (b.t - a.t) * ((h - a.rise) / span);
      }
    }
    return 1;
  }

  // 推进每指弯曲值（每帧，key 模式时）
  // 两种运动曲线（params.accel 切换）：
  //   linear（默认）：匀速。上升速率 = 最高卷曲 × 速度滑杆；
  //                   下落速率 = 上升速率 × 「下落/升起速度比」滑杆（1–5）
  //   accel：二次缓动。上升 curl = maxCurl × (1-(1-τ)²)（减速度，低处快）；
  //          下落 curl = c0 × (1-τ²)（加速度，触底最快，镜像同一条曲线）；
  //          τ 推进速率：速度滑杆（下落再乘比例）。
  // 两模式随时切换，curl 连续（缓动切入时 τ 由当前 curl 反解）。
  update(delta) {
    const self = this;
    const speed = (typeof params !== "undefined" && params.keySpeed) || 1;
    const fallRatio = (typeof params !== "undefined" && params.fallRatio) || 1;
    const eased = !!(typeof params !== "undefined" && params.accel);
    const maxRatio = (typeof params !== "undefined" && params.maxHeightRatio) || 0.3;
    KEY_FINGER_ORDER.forEach(function (finger) {
      const profile = FINGER_PROFILES[finger];
      const pressed = keyState[finger] === true; // keyState 已按范围过滤
      const maxCurl = self.maxCurlFor(finger, maxRatio);
      const st = self.trans[finger] = self.trans[finger] || { mode: "none", tau: 0, c0: 0, vel: 0 };
      const prev = self.curls[finger];

      if (pressed) {
        st.wasFall = false; // 抬起中，下落状态清除
        if (eased) {
          // 二次缓动上升（减速度）：τ 由当前高度反解，位置连续。
          // （食指系数只作用于下落的加速度；上升的减速度由
          //   「高度 + 峰值速度」物理锁定，改了会破坏最高高度。）
          if (st.mode !== "rise") {
            const r = maxCurl > 0 ? Math.min(1, prev / maxCurl) : 0;
            st.mode = "rise";
            st.tau = 1 - Math.sqrt(1 - r);
            st.vel = 0;
          }
          st.tau = Math.min(1, st.tau + delta * speed);
          self.curls[finger] = maxCurl * (1 - (1 - st.tau) * (1 - st.tau));
        } else {
          // 匀速上升
          st.mode = "linear";
          const rate = maxCurl * speed; // 速度 1 = 1s 到最高
          self.curls[finger] = Math.min(maxCurl, prev + rate * delta);
        }
      } else {
        // 下落开始 → 敲击轻声挂点（sound.js 订阅 window.onFingerFallStart）。
        // 只有从真实抬起高度（>0.02）落下才触发；残值微落不算。
        if (!st.wasFall && prev > 0.02) {
          st.wasFall = true;
          if (typeof window.onFingerFallStart === "function") {
            window.onFingerFallStart(finger, prev);
          }
        }
        if (eased) {
          // 二次缓动下落（加速度）：从当前高度 c0 起落
          if (st.mode !== "fall") {
            st.mode = "fall";
            st.c0 = prev;
            st.tau = 0;
            st.vel = 0;
          }
          if (finger === "B_食指") {
            // —— 食指专用：加速度饱和模型 ——
            // 加速度 = 峰值角速度 × indexAccel 系数（更快达到峰值速度），
            // 峰值速度 vCap 与其他手指完全一致（速度 × 下落比）。
            // v: 0 → vCap 饱和后匀速，落回桌面（curl 0）触底。
            const vCap = 2 * st.c0 * speed * fallRatio;
            const accel = vCap * (typeof params !== "undefined" && params.indexAccel || 1);
            st.vel = Math.min(vCap, st.vel + accel * delta);
            self.curls[finger] = Math.max(0, self.curls[finger] - st.vel * delta);
          } else {
            st.tau = Math.min(1, st.tau + delta * speed * fallRatio);
            self.curls[finger] = st.c0 * (1 - st.tau * st.tau);
          }
        } else {
          // 匀速下落：速率 = 升起速率 × 比例（linear 无加速度概念，系数不生效）
          st.mode = "linear";
          const rate = maxCurl * speed * fallRatio;
          self.curls[finger] = Math.max(0, prev - rate * delta);
        }
        // 触底 → 敲击重声挂点（sound.js 订阅 window.onFingerContact；高度将来 ∝ 音量）
        if (profile.knock && prev > 0.02 && self.curls[finger] <= 0.02) {
          st.wasFall = false; // 落地后下落状态结束
          if (typeof window.onFingerContact === "function") {
            window.onFingerContact(finger, prev);
          }
        }
      }
    });

    // —— Bone 聚合量（每帧低通，apply() 只负责写回）——
    // 全手（Bone）/ 全手（复杂）档启用（boneGain > 0）。
    // 输入 = 五指 curl 的三种聚合；输出 = 低通后的目标增量（-1..1 归一）。
    const boneGain = (typeof params !== "undefined" && params.boneGain) || 0;
    if (this.boneNode && boneGain > 0) {
      const c = this.curls;
      // agg：五指均值 → Bone 俯仰（手指抬 → 掌骨抬，Idle0/3 方向）
      const agg = (c["A_拇指"] + c["B_食指"] + c["C_中指"] + c["D_无名指"] + c["E_小指"]) / 5;
      // diff：左（拇/食）与右（无/小）的差 → 侧摆（Idle3 挠痒痒的方向）
      const diff = ((c["A_拇指"] + c["B_食指"]) - (c["D_无名指"] + c["E_小指"])) / 2;
      // thumbBias：拇指+食指 vs 其余三指 → 微调（观测幅度最小，配角）
      const thumbBias = (c["A_拇指"] + c["B_食指"]) / 2 -
        (c["C_中指"] + c["D_无名指"] + c["E_小指"]) / 3;
      // 一阶低通（时间常数 BONE_SMOOTH_TAU）——平滑离散敲击
      const k = Math.min(1, delta / BONE_SMOOTH_TAU);
      this.boneSm.x += (agg - this.boneSm.x) * k;
      this.boneSm.y += (thumbBias - this.boneSm.y) * k;
      this.boneSm.z += (diff - this.boneSm.z) * k;
    }

    // —— Bone 下压通道（全手（下压）及以上档）——
    // 效果（12/8 定稿 v5）：Bone 绕指根端下压、远端上提，指尖钉死；
    // position 分 y（主）/z（辅）两轴，model 根永远不碰。
    // tapFreq 归一（PRESS_FREQ_REF 满幅）→ 三个目标量。
    // 过渡速率不对称（12/8 定稿）：压下去用 PRESS_TAU，恢复原状用
    // PRESS_TAU / fallRatio（复用「下落/升起速度比」滑杆）——恢复更快。
    const hasPress = (typeof scopeHasPress === "function") && scopeHasPress();
    const maxDeg = (typeof params !== "undefined" && params.pressMaxDeg) || 0;
    const maxSinkY_MM = (typeof params !== "undefined" && params.pressMaxSinkY) || 0;
    const maxSinkZ_MM = (typeof params !== "undefined" && params.pressMaxSinkZ) || 0;
    // 下压/恢复速度比（12/8 改为独立滑杆，不再复用手指的 fallRatio）：
    // 恢复速率 = 压入速率 × pressRatio → 恢复低通时间常数 = PRESS_TAU / pressRatio
    const pressRatio = (typeof params !== "undefined" && params.pressRatio) || 1;
    let targetA = 0;
    let targetSy = 0;
    let targetSz = 0;
    if (hasPress && typeof tapFrequency === "function") {
      const fn = Math.min(1, tapFrequency() / PRESS_FREQ_REF); // 0..1
      targetA = maxDeg * fn;                                      // 折角（度）
      targetSy = (maxSinkY_MM / 1000) / ARMATURE_SCALE * fn;      // y 下压（局部）
      targetSz = (maxSinkZ_MM / 1000) / ARMATURE_SCALE * fn;      // z 下压（局部）
    }
    // 逐通道不对称低通：目标比当前大 = 压入（慢）；目标更小 = 恢复（快）
    const kpIn = Math.min(1, delta / PRESS_TAU);
    const kpOut = Math.min(1, delta / (PRESS_TAU / Math.max(1, pressRatio)));
    this.pressA += (targetA - this.pressA) * (targetA > this.pressA ? kpIn : kpOut);
    this.pressSy += (targetSy - this.pressSy) * (targetSy > this.pressSy ? kpIn : kpOut);
    this.pressSz += (targetSz - this.pressSz) * (targetSz > this.pressSz ? kpIn : kpOut);

    // —— 陡降回升（全手（下压+陡降回升）及以上档）——
    // 触发条件（三者同时满足）：①敲击频率 ≥ REBOUND_HIGH_FREQ 持续
    // ≥ REBOUND_HIGH_STREAK 秒（前置=真的在猛敲）；②频率降到
    // dropThreshold 滑杆以下（陡降）；③距上次触发 > REBOUND_COOLDOWN
    // （防连抖）。触发时锁定当前下沉量 S=(pressSy,pressSz)，包络：
    // attack 0.12s 极快抬到 k×S（高于 00_Rest 基准）→ decay
    // 「回升回落时长」滑杆慢落回基准。叙事 = 松一口气。
    // （REBOUND_* 常量在模块顶部；包络值 this.rebEnv 供 apply 使用）
    const now = performance.now() / 1000;
    const freqNow = (typeof params !== "undefined" && params.keyMode &&
      typeof tapFrequency === "function") ? tapFrequency() : 0;
    const dropTh = (typeof params !== "undefined" && params.dropThreshold) || 2;
    if (typeof scopeHasRebound !== "function" || !scopeHasRebound()) {
      this.reb.highTime = 0;
    } else {
      if (freqNow >= REBOUND_HIGH_FREQ) this.reb.highTime += delta;
      else this.reb.highTime = 0;
      const sMag = Math.abs(this.pressSy) + Math.abs(this.pressSz);
      if (this.reb.phase === "idle" &&
          this.reb.highTime >= REBOUND_HIGH_STREAK &&
          freqNow <= dropTh &&
          sMag > REBOUND_MIN_SINK &&
          now - this.reb.lastTrig > REBOUND_COOLDOWN) {
        this.reb.magY = this.pressSy;
        this.reb.magZ = this.pressSz;
        this.reb.phase = "attack";
        this.reb.tau = 0;
        this.reb.lastTrig = now;
        this.reb.highTime = 0;
        console.log("陡降回升触发: S=(" +
          (this.reb.magY * ARMATURE_SCALE * 1000).toFixed(1) + "," +
          (this.reb.magZ * ARMATURE_SCALE * 1000).toFixed(1) + ")mm");
      }
    }
    // 推进包络：attack → decay → idle
    const decayT = (typeof params !== "undefined" && params.reboundDecay) || 0.3;
    if (this.reb.phase === "attack") {
      this.reb.tau += delta / REBOUND_ATTACK;
      if (this.reb.tau >= 1) { this.reb.tau = 0; this.reb.phase = "decay"; }
    } else if (this.reb.phase === "decay") {
      this.reb.tau += delta / Math.max(0.05, decayT);
      if (this.reb.tau >= 1) { this.reb.tau = 0; this.reb.phase = "idle"; }
    }
    this.rebEnv = this.reb.phase === "attack" ? this.reb.tau
      : (this.reb.phase === "decay" ? 1 - this.reb.tau : 0);

    // —— 呼吸（仅全手（下压+陡降回升+Bone频率影响+呼吸）档）——
    // 相位恒定推进（0.25Hz）；抑制系数低通跟随敲击频率：
    // 没人敲 fn=0 → 抑制=1（呼吸全幅）；猛敲 fn=1 → 抑制=0（屏息）。
    // 幅度 = 「呼吸幅度」滑杆 × 抑制系数，正弦作用于 Bone 旋转（X 轴）。
    // 呼吸**不进 boneIncQ**——指尖跟随呼吸（整手生命感），
    // 且它只在没人敲时明显，与下压/回升同时可见性冲突极小。
    if (typeof scopeHasBreath === "function" && scopeHasBreath()) {
      this.breathPhase += delta * Math.PI * 2 * BREATH_HZ;
      const fnB = Math.min(1,
        (typeof tapFrequency === "function" ? tapFrequency() : 0) / PRESS_FREQ_REF);
      const kB = Math.min(1, delta / 0.3); // 抑制系数低通（防突变）
      this.breathInh += ((1 - fnB) - this.breathInh) * kB;
    } else {
      this.breathInh += (0 - this.breathInh) * Math.min(1, delta / 0.3); // 平滑退出
    }
  }

  // 由「最高高度」（链长 × 最高高度比例）反解封顶卷曲值
  maxCurlFor(finger, maxRatio) {
    const cv = this.curves[finger];
    if (!cv) return 1;
    return this.curlForHeight(finger, cv.chainLen * maxRatio);
  }

  // 在 mixer.update() 之后调用：把 rest 姿势 + 手指旋转写回骨骼
  apply() {
    const sign = this.invert ? -1 : 1;
    const q = FingerRig._tmpQ;
    const self = this;
    // 下压折角（方向由 PRESS_DIR_SIGN 定——上一版目视"往上漂浮"已翻转）
    const pressRad = THREE.MathUtils.degToRad(this.pressA) *
      PRESS_DIR_SIGN * sign;

    // 主循环：各指链关节 = rest × curl 旋转（指尖锚定见 Bone 写回之后）
    this.joints.forEach(function (j) {
      // 拇指根（Bone.006）走下面的特殊写回：要兼容食指联动（见后）
      if (self.thumbRootJoint && j === self.thumbRootJoint) return;
      const rad = THREE.MathUtils.degToRad(j.maxDeg) * self.curls[j.finger] * sign;
      q.setFromAxisAngle(FingerRig._axes[j.axis], rad);
      j.bone.quaternion.copy(j.rest).multiply(q);
    });

    // —— 拇指根特殊写回（兼容食指-拇指联动）——
    // 骨架特例：拇指链（Bone.006→011→016）挂在食指链根 Bone.001 下，
    // 食指 MCP 卷曲会把拇指整体拖走。两种处理（thumbStabilize 切换）：
    //   开（补偿）：q006 = R_index⁻¹ × rest006 × 拇指自身旋转
    //     → 拇指的弯曲始终以 00_Rest 世界姿态为参照，与食指是否运动无关
    //   关（机械联动）：q006 = rest006 × 拇指自身旋转
    //     → 拇指被食指拖动 + 自身弯曲（旧观感）
    // 拇指自己的弯曲量 curls["A_拇指"] 两种处理下都生效。
    if (this.thumbRootJoint) {
      const th = this.thumbRootJoint;
      const thumbRad = THREE.MathUtils.degToRad(th.maxDeg) *
        self.curls["A_拇指"] * sign;
      const qThumb = FingerRig._tmpQ2.setFromAxisAngle(
        FingerRig._axes[th.axis], thumbRad);

      if (this.compensateThumb && this.indexBaseJoint) {
        // 食指根增量旋转的逆，抵消食指 MCP 卷曲对拇指链的拖动
        const idxRad = THREE.MathUtils.degToRad(this.indexBaseJoint.maxDeg) *
          self.curls["B_食指"] * sign;
        q.setFromAxisAngle(FingerRig._axes[this.indexBaseJoint.axis], -idxRad);
        q.multiply(th.rest).multiply(qThumb);
        th.bone.quaternion.copy(q);
      } else {
        th.bone.quaternion.copy(th.rest).multiply(qThumb);
      }
    }

    // —— Bone 写回（聚合耦合 + 下压折角；v5 改为绕枢轴旋转）——
    // 四元数 = restBone × Q（转向与枢轴无关）；position 用枢轴等价式：
    //   pos' = P + Qp×(restPos − P) + sink
    // 其中 P = 枢轴（父系，四指链根 rest 平均 = 靠近手的一端）、
    // Qp = R_restBone × Q × R_restBone⁻¹（增量转父系）。
    // 直接改 position 而不动四元数——"围绕哪一端转"完全由 position 决定。
    let boneIncQ = null;
    // 枢轴旋转带来的原点位移（不含下压）——指尖锚定要用，声明在块外
    // （v6 修复：曾声明在下面的 if 块内，锚定处读不到 → 报 ReferenceError）
    let pivotDX = 0, pivotDY = 0, pivotDZ = 0;
    if (this.boneNode && this.boneRestQuat) {
      const boneGain = (typeof params !== "undefined" && params.boneGain) || 0;
      // —— 频率耦合调制（全手（下压+陡降回升+Bone频率影响）及以上档）——
      // 敲得越密，手指→Bone 的聚合耦合越强：有效增益 = boneGain ×
      // (1 − freqGain×(1−fn))，fn = tapFreq/PRESS_FREQ_REF 归一。
      //   fn=1（猛敲）→ 增益全量；fn=0（慢敲）→ 增益 ×(1−freqGain)；
      //   freqGain=0 → 无调制（退回 all_bone 行为）。
      // 角度上限仍封死在 Idle 观测区间（boneGain ≤ 1，调制只在其内缩放）。
      let freqMod = 1;
      if (typeof scopeHasFreqMod === "function" && scopeHasFreqMod() &&
          typeof params !== "undefined" && params.keyMode &&
          typeof tapFrequency === "function") {
        const freqGain = (typeof params !== "undefined" && params.freqGain) || 0;
        const fn = Math.min(1, tapFrequency() / PRESS_FREQ_REF);
        freqMod = 1 - freqGain * (1 - fn);
      }
      const gainEff = boneGain * freqMod;
      // —— 呼吸（仅 all_bone_complex 档）——正弦叠加在 Bone 旋转 X 轴上。
      // 12/8 定稿：呼吸**进 boneIncQ**——指尖钉死，呼吸只在掌骨上可见
      //（用户拍板改回锚定语义：Bone 任何 move 都不带跑指尖）。
      // 幅度 = 「呼吸幅度」滑杆 × 抑制系数（敲得越密越小，屏息）。
      const breathAmp = (typeof params !== "undefined" && params.breathGain || 0) *
        this.breathInh;
      const breathRad = THREE.MathUtils.degToRad(BONE_BREATH_DEG * breathAmp) *
        Math.sin(this.breathPhase);
      const radX = THREE.MathUtils.degToRad(BONE_X_MAX) * this.boneSm.x * gainEff * sign +
        pressRad;
      const radY = THREE.MathUtils.degToRad(BONE_Y_MAX) * this.boneSm.y * gainEff * sign;
      const radZ = THREE.MathUtils.degToRad(BONE_Z_MAX) * this.boneSm.z * gainEff * sign;
      q.setFromAxisAngle(FingerRig._axes.x, radX + breathRad);
      this.boneNode.quaternion.copy(this.boneRestQuat).multiply(q);
      boneIncQ = FingerRig._tmpQ4.setFromAxisAngle(FingerRig._axes.x, radX + breathRad); // 含呼吸
      q.setFromAxisAngle(FingerRig._axes.y, radY);
      this.boneNode.quaternion.multiply(q);
      boneIncQ.multiply(q);
      q.setFromAxisAngle(FingerRig._axes.z, radZ);
      this.boneNode.quaternion.multiply(q);
      boneIncQ.multiply(q);

      // position：枢轴旋转等价式；无枢轴数据时退回 rest 原位
      if (this.boneRestPos && this.bonePivotLocal) {
        // P = restBonePos + R_restBone × pivotLocal（枢轴转入父系）
        const P = FingerRig._v3.copy(this.bonePivotLocal)
          .applyQuaternion(this.boneRestQuat);
        P.x += this.boneRestPos[0];
        P.y += this.boneRestPos[1];
        P.z += this.boneRestPos[2];
        // Qp = R_restBone × Q × R_restBone⁻¹
        const qP = FingerRig._tmpQ6.copy(this.boneRestQuat)
          .multiply(boneIncQ).multiply(this.boneRestQuatInv);
        // pos' = P + Qp × (restPos − P)
        this.boneNode.position.copy(P)
          .add(FingerRig._v4.set(
            this.boneRestPos[0], this.boneRestPos[1], this.boneRestPos[2])
            .sub(P).applyQuaternion(qP));
        pivotDX = this.boneNode.position.x - this.boneRestPos[0];
        pivotDY = this.boneNode.position.y - this.boneRestPos[1];
        pivotDZ = this.boneNode.position.z - this.boneRestPos[2];
      } else if (this.boneRestPos) {
        this.boneNode.position.set(
          this.boneRestPos[0], this.boneRestPos[1], this.boneRestPos[2]);
      }
      // 下压位移 + 陡降回升（父系 y/z 轴；model 根永不触碰）
      // 回升方向与下沉相反（-BONE_SINK_SIGN）：高于 00_Rest 基准再落回。
      // 指尖锚定用的是总位移向量（下沉 + 回升），指根跟随、指尖钉死。
      const rebY = REBOUND_RATIO * this.reb.magY * this.rebEnv;
      const rebZ = REBOUND_RATIO * this.reb.magZ * this.rebEnv;
      this.boneNode.position.y += BONE_SINK_SIGN_Y * (this.pressSy - rebY);
      this.boneNode.position.z += BONE_SINK_SIGN_Z * (this.pressSz - rebZ);
    }

    // —— 指尖锚定 v6（12/8 定稿）：旋转不带上、位移只带指根、指尖钉死 ——
    // ① 根关节（Bone.001/007/012/017）：抵消 Bone 旋转带来的摆动
    //    （含枢轴位移），但**保留下压位移**——指根刚性连在掌上，
    //    Bone 的 position 变化要带着指根一起动（keep transform）。
    // ② 下游关节：把 −下压位移 均摊到各链的下游关节局部位置上
    //    （每关节 −sink/(链长−1)），链末端世界位置精确不动 → 指尖钉死，
    //    中段关节随指根平移渐次回移——链条"自然接起"。
    // 旋转补偿用 Q⁻¹ premultiply（v4 结论：各关节局部轴不平行，
    // 分摊旋转补偿会残差 8–13mm，必须刚性 premultiply）。
    // ⚠️ restPoseMap 的键是 track 名（GLTFLoader 清洗后无点，如 Bone001），
    // 查表必须过 sanitizeNodeName——v4 曾用带点名查表全部落空、
    // 锚定整段静默失效（无头测试用原始名两侧一致所以测不出来）。
    if (this.boneNode && this.boneRestQuat && this.boneRestPos && boneIncQ) {
      // 旋转补偿：根关节局部四元数左乘 Q⁻¹（Q 在 Bone 局部系）
      const qIncInv = FingerRig._tmpQ5.copy(boneIncQ).invert();
      // 枢轴位移（父系）→ Bone 局部系：根要抵掉的就是这部分
      const pivotDeltaLocal = FingerRig._v1.set(pivotDX, pivotDY, pivotDZ)
        .applyQuaternion(this.boneRestQuatInv);
      // 总位移（父系）= 下沉 + 陡降回升（回升方向与下沉相反）——
      // 指根跟随总位移、下游关节均摊抵消总位移 → 指尖在整个
      // 下压-回升过程中都钉死
      const rebY = REBOUND_RATIO * this.reb.magY * this.rebEnv;
      const rebZ = REBOUND_RATIO * this.reb.magZ * this.rebEnv;
      const sinkArm = FingerRig._v2.set(
        0,
        BONE_SINK_SIGN_Y * (this.pressSy - rebY),
        BONE_SINK_SIGN_Z * (this.pressSz - rebZ));
      const sinkWorld = this.boneParentWorldQuat
        ? FingerRig._v3b.copy(sinkArm).applyQuaternion(this.boneParentWorldQuat)
        : FingerRig._v3b.copy(sinkArm);
      let anchored = 0;
      // 下游关节均摊 −下压位移（世界向量 → 各关节局部系）的辅助函数
      function distributeDownstream(finger) {
        const chain = FINGER_CHAINS[finger];
        const m = chain.length; // 含根；下游关节数 = m − 1
        for (let i = 1; i < m; i++) {
          const nm = THREE.PropertyBinding.sanitizeNodeName(chain[i].name);
          const dn = self.model.getObjectByName(nm);
          const rp = self.restPoseMap && self.restPoseMap[nm];
          // 该关节的局部位置在父关节（链上第 i−1 个）局部系里，
          // 世界位移转入该系需乘父关节的 rest 世界四元数之逆
          const pqName = THREE.PropertyBinding.sanitizeNodeName(chain[i - 1].name);
          const pq = self.restWorldQuat && self.restWorldQuat[pqName];
          if (!dn || !rp || !rp.pos || !pq) continue;
          const sl = FingerRig._v4.copy(sinkWorld)
            .applyQuaternion(FingerRig._tmpQ7.copy(pq).invert());
          dn.position.set(
            rp.pos[0] - sl.x / (m - 1),
            rp.pos[1] - sl.y / (m - 1),
            rp.pos[2] - sl.z / (m - 1));
        }
      }
      ["Bone.001", "Bone.007", "Bone.012", "Bone.017"].forEach(function (name) {
        const node = self.model.getObjectByName(
          THREE.PropertyBinding.sanitizeNodeName(name));
        const p0 = self.restPoseMap &&
          self.restPoseMap[THREE.PropertyBinding.sanitizeNodeName(name)];
        if (!node || !p0 || !p0.pos) return;
        // 根：只抵枢轴旋转摆动，不抵下压位移 → 根跟随 Bone 平移
        node.position.set(
          p0.pos[0] - pivotDeltaLocal.x,
          p0.pos[1] - pivotDeltaLocal.y,
          p0.pos[2] - pivotDeltaLocal.z);
        node.position.applyQuaternion(qIncInv);
        node.quaternion.premultiply(qIncInv);
        anchored++;
        // 该链下游关节均摊 −下压位移（指尖钉死）
        const finger = self.chainRootFinger[name];
        if (!finger) return;
        distributeDownstream(finger);
        // ⚠️ 拇指链（A_拇指：Bone.006→011→016）挂在 Bone.001 下——
        // 001 被下压位移带着走，拇指链也随之整体平移；其下游关节
        // （011/016）同样需要均摊抵偿，否则拇指指尖会跟sink漂移
        if (name === "Bone.001") {
          distributeDownstream("A_拇指");
        }
      });
      if (!this._anchorLogged) {
        this._anchorLogged = true;
        console.log("指尖锚定: " + anchored + "/4 根关节已补偿",
          this.bonePivotLocal
            ? "| 枢轴(Bone局部)=(" + this.bonePivotLocal.x.toFixed(4) + "," +
              this.bonePivotLocal.y.toFixed(4) + "," +
              this.bonePivotLocal.z.toFixed(4) + ")"
            : "| !! 枢轴未建立（restPoseMap 缺指链根数据）");
        if (anchored < 4) {
          console.warn("!! 指尖锚定不完整——检查 restPoseMap 键名（应为清洗后无点名）");
        }
      }
    }
  }

  // 清零下压通道（key 模式关闭时调用——避免重开时残留下压导致跳变）
  resetPress() {
    this.pressA = 0;
    this.pressSy = 0;
    this.pressSz = 0;
    // 陡降回升状态一并清零
    this.reb.highTime = 0;
    this.reb.phase = "idle";
    this.reb.tau = 0;
    this.reb.magY = 0;
    this.reb.magZ = 0;
    this.rebEnv = 0;
    if (this.boneNode && this.boneRestPos) {
      this.boneNode.position.set(
        this.boneRestPos[0], this.boneRestPos[1], this.boneRestPos[2]);
    }
  }
}

FingerRig._tmpQ = new THREE.Quaternion();
FingerRig._tmpQ2 = new THREE.Quaternion(); // 拇指补偿用（与主循环 tmpQ 分开，避免互相覆盖）
FingerRig._tmpQ3 = new THREE.Quaternion(); // 保留
FingerRig._tmpQ4 = new THREE.Quaternion(); // Bone 本帧增量 Q
FingerRig._tmpQ5 = new THREE.Quaternion(); // Q⁻¹（指尖锚定用）
FingerRig._tmpQ6 = new THREE.Quaternion(); // Qp（增量转父系，枢轴旋转用）
FingerRig._tmpQ7 = new THREE.Quaternion(); // rest 世界四元数之逆（位移分摊坐标转换用）
FingerRig._v3b = new THREE.Vector3(); // 下压位移（世界系）
FingerRig._v1 = new THREE.Vector3();
FingerRig._v2 = new THREE.Vector3();
FingerRig._v3 = new THREE.Vector3(); // 枢轴 P（父系）
FingerRig._v4 = new THREE.Vector3();
FingerRig._axes = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};

let fingerRig = null; // GLTF 加载后在 main.js 中创建
