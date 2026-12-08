// gltf test
// https://gltf-viewer.donmccurdy.com/

let params = {
  fps: 0,
  useZCamera: true,
  playAnimation: true,
  gltfLightBoost: 1,
  currentAction: "—",
  displayMode: "mesh", // "mesh" 网格 | "bone" 骨骼(stick) | "both" 网格+骨骼叠加
  keyMode: false,      // key 模式：勾选=冻结到 Rest + 键盘驱动手指，见 key.js
  keyScope: "single_noindex", // key 范围（见 key.js KEY_SCOPES）
  invertCurl: true,    // 手指弯曲方向：实测正向=向桌面卷曲，默认取反=抬起
  thumbStabilize: true, // 拇指稳定补偿：食指抬起时反向抵消 Bone.001 的旋转，拇指不跟动
  maxHeightRatio: 0.30, // 最高高度：上限 = 手指链长 × 此值（0.10–0.50）
  keySpeed: 1.0,       // 抬起速度：1 = 1 秒升到最高高度（1–20，如 2 = 0.5 秒）
  accel: true,         // 加速度：勾选=二次缓动（升减速/落加速）；不选=匀速 linear
  fallRatio: 5.0,      // 下落/升起速度比：下落速率 = 升起速率 × 此值（1–5）
  indexAccel: 1.5,     // 食指加速度系数：下落加速度 = 峰值角速度 × 此值（1.0–2.0）
  boneGain: 0.5,       // Bone 联动增益：手指 curl 聚合 → 掌骨加性旋转的缩放（0–1）
  pressMaxDeg: 13.5,   // 折角最大角度：下压时 Bone 与指链根折角的最大值（0–13.5°）
  pressMaxSinkY: 8.0,  // 最大压量y：Bone position y 下压满幅（世界 mm，主通道）
  pressMaxSinkZ: 4.0,  // 辅助压量z：Bone position z 下压满幅（世界 mm，辅助）
  pressRatio: 9.0,     // 下压/恢复速度比：恢复速率 = 压入速率 × 此值（1.0–15.0）
  dropThreshold: 4.0,  // 陡降判定阈值（次/0.5s）：频率降到此值以下触发回升脉冲
  freqGain: 0.5,       // 频率耦合增益：敲得越密手指→Bone 聚合耦合越强（0–1，0=无调制）
  breathGain: 0.5,     // 呼吸幅度：没人敲时呼吸全幅（基准±3°=Idle0 实测），敲得越密越屏息（0–1）
  reboundDecay: 0.3,   // 回升回落时长：回升脉冲从峰值落回基准的秒数（0.15–0.5）
  tapFreq: 0,          // 敲击频率（只读）：0.5s 窗口内的 key 敲击次数，key 模式关闭时恒为 0
  uiLang: "EN",        // TweakPane 界面语言（EN/CH，默认 EN；切换会重建面板）
  soundOn: true,       // 声音开关（sound.js）：勾选=敲击层音频启用
  soundVolume: 0.9,    // 总音量（0–1）：落地重声满幅基准
  soundLightVol: 0.35, // 轻声音量（0–1）：keyup 下落开始的敲击轻声
  soundTapARef: 3.0,   // 哒哒/哒切换参考（次/0.5s）：频率低于此值偏 tapA，达到则全 tapB
  handCount: 1,        // 手数（模拟合唱）：1–10，>1 时每次发声追加延迟副本
  phaseOffsetMs: 40,   // 相位差/手（ms，0–120）：第 i 只手延迟 i×此值（带随机抖动）
  pitchSpread: 1.5,    // 音高差极值（%，0–5）：每只手固定的微弱 playbackRate 偏移上限
  wetDry: 0.25,        // Wet/Dry（0–1）：房间混响湿信号占比（0=干声，1=全湿）
  roomSize: 0.5,       // Room size（0–1）：房间大小，改变时重建卷积混响 IR
};

let model;
let gltfCamera = null; // camera embedded in the glTF file (e.g. "ZCamera")
let mixer = null;      // AnimationMixer for the glTF animation clips
let gltfLights = [];   // lights imported from the glTF (KHR_lights_punctual)
let skeletonHelper = null; // stick 风格骨骼可视化 (THREE.SkeletonHelper)
let restPose = null;   // 00_Rest 基础姿势（从 00_Rest clip 关键帧解析，见 captureRestPoseFromClip）
function setupThree() {
  // 1 unit = 1 m (matches glTF & Blender). Model is ~0.18 m, so keep the
  // camera close and the clip planes tight for depth/shadow precision.
  camera.position.set(0.3, 0.2, 0.5);
  controls.target.set(0, 0.05, 0);
  controls.update();

  // Lighting comes exclusively from the glTF file (KHR_lights_punctual:
  // "Light" point light + "Area" spot light). No extra scene lights.

  loadGLTF("assets/spider_hand.glb");

  buildPane(); // TweakPane 全部面板 UI 在 js/pane.js（双语：切换 Language 会重建）
}

// ============================================================
// 显示模式：mesh / bone / both
// bone 用 three.js 内置 SkeletonHelper（stick 风格线条，
// 材质 depthTest=false，天然渲染在网格上层，≈ Blender 的 stick）
// （面板 UI 在 pane.js，这里只保留行为）
// ============================================================
function applyDisplayMode(mode) {
  if (!skeletonHelper) return;
  skeletonHelper.visible = mode !== "mesh"; // bone / both 时显示 stick 骨骼
  model.visible = mode !== "bone";          // bone 时隐藏网格与灯光
  // 颜色按模式切换：both = 黑（叠在网格上的剪影线）；bone = 绿（黑底上可见）
  skeletonHelper.material.color.set(mode === "both" ? 0x000000 : 0x00ff88);
}

function applyGltfLightBoost(boost) {
  gltfLights.forEach(function (l) {
    l.intensity = l.userData.baseIntensity * boost;
  });
}

// 从 00_Rest 动画 clip 的关键帧数据里解析基础姿势。
// 返回 { 关节名: { pos?, quat?, scl? } }，值取每条 track 的第一个关键帧
// （00_Rest 是 0 秒静态 clip，只有 t=0 一帧）。
// track.name 形如 "Bone.001.quaternion"——关节名本身含点，
// 所以必须用 lastIndexOf(".") 分割，不能用 split。
function captureRestPoseFromClip(gltfData) {
  if (!gltfData.animations) return null;
  const restClip = gltfData.animations.find(function (c) { return c.name === "00_Rest"; });
  if (!restClip) return null;
  const map = {};
  restClip.tracks.forEach(function (track) {
    const dot = track.name.lastIndexOf(".");
    if (dot < 0) return;
    const nodeName = track.name.slice(0, dot);
    const prop = track.name.slice(dot + 1);
    if (!map[nodeName]) map[nodeName] = {};
    // 键名统一为 pos/quat/scl，与 applyRestMode 的读取一致
    // （此前存 position/scale 却读 pos/scl，位置从未被应用——手会整体下坠 53mm）
    if (prop === "position") {
      map[nodeName].pos = [track.values[0], track.values[1], track.values[2]];
    } else if (prop === "scale") {
      map[nodeName].scl = [track.values[0], track.values[1], track.values[2]];
    } else if (prop === "quaternion") {
      map[nodeName].quat = [track.values[0], track.values[1], track.values[2], track.values[3]];
    }
  });
  return map;
}

// ============================================================
// 冻结到 Rest（状态机雏形，过渡期简化——见 Plan.md「状态机批次」）
// TweakPane「key 模式」开关驱动：开 = 停掉全部动画并把模型
// 写回 00_Rest clip 的骨骼数据；关 = 恢复 Idle 序列。
// 关掉动画影响的方式是 mixer.stopAllAction()——之后没有任何
// action 在写骨骼，一次写回 Rest 即可稳定保持，无需每帧覆盖。
// 之后动画 ↔ ml5 计算衔接的相关更新也都在这里扩展。
// ============================================================
function applyRestMode(on) {
  if (!restPose || !mixer) return;
  if (on) {
    mixer.stopAllAction();
    Object.keys(restPose).forEach(function (name) {
      const node = model.getObjectByName(name);
      const t = restPose[name];
      if (!node) return;
      if (t.pos) node.position.fromArray(t.pos);
      if (t.quat) node.quaternion.fromArray(t.quat);
      if (t.scl) node.scale.fromArray(t.scl);
    });
    console.log(
      "Rest mode ON — 模型冻结在 00_Rest clip 的基础姿势，动画影响已关闭 |",
      fingerRig ? "手指驱动器就绪" : "!! FingerRig 未创建（单指驱动不可用）"
    );
    if (fingerRig) {
      // 冻结姿势写回后采样"卷曲值→高度"曲线（采样要求骨骼处于纯 Rest）
      model.updateMatrixWorld(true);
      fingerRig.prepareHeightCurves();
    }
  } else {
    if (fingerRig) {
      fingerRig.resetPress(); // 清零下压通道——避免重开 key 模式时残留下沉跳变
    }
    if (typeof restartIdleSequence === "function") {
      restartIdleSequence(); // playAction 内部带交叉淡化，从 Rest 平滑回 Idle
    }
    console.log("Rest mode OFF — 恢复 Idle 序列");
  }
}

function updateThree() {
  if (params.useZCamera && gltfCamera) {
    // Use the glTF camera: copy its world transform + projection params.
    controls.enabled = false;

    // position & rotation — glTF cameras look down their local -Z axis,
    // same convention as three.js, so the world transform can be copied 1:1
    gltfCamera.getWorldPosition(camera.position);
    gltfCamera.getWorldQuaternion(camera.quaternion);

    // fov / near / far ("depth of field" clipping).
    // Scene is in real meters now (no model scaling), so the glTF clip
    // distances can be used as-is.
    camera.fov = gltfCamera.fov;
    camera.near = Math.max(gltfCamera.near, 0.001);
    camera.far = gltfCamera.far;
    camera.updateProjectionMatrix();
  } else {
    controls.enabled = true;
  }

  if (model) {
    // model.rotation.y += 0.01;
  }

  // drive the animation: delta (seconds) comes from THREE.Timer in script_three.js
  if (params.playAnimation && mixer) {
    mixer.update(delta);
  }

  // --- key 模式：手指 FK 驱动 ---
  // mixer 已停（模型冻结在 00_Rest），每帧叠加手指旋转。
  // 按键状态 → 弯曲值 → 骨骼，语义见 fingerRig.js / key.js 绑定表。
  if (fingerRig && params.keyMode) {
    fingerRig.update(delta);
    fingerRig.apply();
  }

  // --- 敲击频率（0.5s 窗口，key 模式关闭恒为 0；后续影响音频节奏）---
  if (typeof tapFrequency === "function") {
    params.tapFreq = tapFrequency();
  }
}

function loadGLTF(filepath) {
  // Import GLTFLoader from the Three.js addons before using it.
  // See index.html for the import setup!
  const loader = new GLTFLoader();

  loader.load(
    filepath,
    function (gltfData) {
      // add the whole scene — 1 unit = 1 m, keep glTF scale untouched
      model = gltfData.scene;

      // Keep the original materials and textures!
      scene.add(model);

      // Force double-sided rendering: the glTF is rigged/animated (keyframed),
      // so flipping normals in the source file is not practical — instead let
      // three.js render both faces of every triangle to hide back-face culling.
      model.traverse(function (obj) {
        if (obj.isMesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach(function (m) {
            if (m && m.side !== THREE.DoubleSide) {
              m.side = THREE.DoubleSide;
              m.needsUpdate = true;
            }
          });
        }
      });

      // --- 捕获 00_Rest 基础姿势 ---
      // 注意：不能拿节点初始 transform 当 Rest——那是 Blender 导出时的
      // 绑定姿态（手是平铺的，见截图复盘）。真正的 Rest 姿势在
      // 00_Rest 动画 clip 的关键帧数据里，从 clip 解析捕获。
      // 「key 模式」打开时用它冻结模型（关掉动画影响），见 applyRestMode()。
      restPose = captureRestPoseFromClip(gltfData);
      if (restPose) {
        console.log("Rest pose: 从 00_Rest clip 捕获了", Object.keys(restPose).length, "个关节的基础数据");
      } else {
        console.warn("Rest pose: 找不到 00_Rest clip，冻结到 Rest 功能不可用");
      }

      // --- 手指 FK 驱动器（key 模式的骨骼控制，rest 四元数取自 00_Rest 数据）---
      if (restPose && typeof FingerRig === "function") {
        fingerRig = new FingerRig(model, restPose);
        window.fingerRig = fingerRig;
        fingerRig.invert = params.invertCurl;
        fingerRig.compensateThumb = params.thumbStabilize;
      } else if (typeof FingerRig !== "function") {
        console.warn("!! FingerRig 类未加载（检查 index.html 是否引入 js/fingerRig.js / 强刷缓存）");
      }

      // Find the camera embedded in the glTF (e.g. "ZCamera").
      // GLTFLoader turns glTF cameras into THREE.PerspectiveCamera nodes,
      // so their transform (position/rotation) + fov/near/far are all here.
      model.traverse(function (obj) {
        if (obj.isCamera) {
          if (!gltfCamera || obj.name.toLowerCase() === "zcamera") {
            gltfCamera = obj;
          }
        }
      });
      if (gltfCamera) {
        console.log(
          "Found glTF camera:", gltfCamera.name,
          "| fov:", gltfCamera.fov.toFixed(2) + "°",
          "| near:", gltfCamera.near,
          "| far:", gltfCamera.far
        );
      } else {
        console.warn("No camera node found inside the glTF file.");
      }

      // --- Lights imported from the glTF (KHR_lights_punctual) ---
      // GLTFLoader already created real THREE.PointLight / THREE.SpotLight
      // and (as nodes of gltfData.scene) placed them inside the model graph,
      // so they are already lighting the scene. Collect them and remember
      // their authored intensity so the boost slider can scale from it.
      gltfLights.length = 0;
      model.traverse(function (obj) {
        if (obj.isLight) {
          obj.userData.baseIntensity = obj.intensity;
          gltfLights.push(obj);
          console.log(
            "Found light in glTF:", obj.name,
            "| type:", obj.type,
            "| color:", "#" + obj.color.getHexString(),
            "| intensity:", obj.intensity.toPrecision(6)
          );
          if (obj.isSpotLight) {
            console.log(
              "   spot:", obj.name,
              "| cone angle:", THREE.MathUtils.radToDeg(obj.angle).toFixed(1) + "°",
              "| penumbra:", obj.penumbra.toFixed(2)
            );
          }
        }
      });
      applyGltfLightBoost(params.gltfLightBoost);

      // --- Stick 骨骼可视化 (Blender stick 风格) ---
      // SkeletonHelper 遍历层级里所有 Bone 节点，关节间画彩色线段；
      // 材质 depthTest=false，始终渲染在网格上层。
      // 注意：bone 模式下 model.visible=false 会连 glTF 灯光一起关掉，
      // 场景只剩骨骼线条（黑色背景 + 彩色 stick），符合 Blender 观感。
      skeletonHelper = new THREE.SkeletonHelper(model);
      scene.add(skeletonHelper);
      // 修复：全局 ACES + 曝光 0.001 会把 helper 的未受光纯色线压成黑。
      // 关掉 tone mapping 与默认蓝绿渐变，用固定亮色。
      skeletonHelper.material.toneMapped = false;
      skeletonHelper.material.vertexColors = false;
      skeletonHelper.material.color.set(0x00ff88);
      skeletonHelper.material.needsUpdate = true;
      applyDisplayMode(params.displayMode);
      console.log("SkeletonHelper: stick 骨骼可视化就绪 (显示模式:", params.displayMode + ")");

      // --- Animation clips ---
      // glTFLoader puts every animation into gltfData.animations (array of
      // THREE.AnimationClip). Create a mixer bound to the model, then
      // play a clip by name via mixer.clipAction(clip).play().
      if (gltfData.animations && gltfData.animations.length > 0) {
        mixer = new THREE.AnimationMixer(model);

        // list all clip names so they can be called from the console
        gltfData.animations.forEach(function (clip) {
          console.log("Animation clip:", clip.name, "| duration:", clip.duration.toFixed(2) + "s");
        });

        // --- Idle sequence loop (no-user-interaction mode) ---
        // Plays the 4 Idle clips in a fixed order and repeats forever:
        // 2×呼吸 + 1×挠痒痒 + 2×呼吸 + 1×睡觉 + 3×呼吸 + 1×翻盖
        const idleSequence = [
          "01_Idle0_呼吸", "01_Idle0_呼吸",
          "01_Idle3_挠痒痒",
          "01_Idle0_呼吸", "01_Idle0_呼吸",
          "01_Idle1_睡觉",
          "01_Idle0_呼吸", "01_Idle0_呼吸", "01_Idle0_呼吸",
          "01_Idle2_翻盖",
        ];
        let seqIndex = 0;
        let currentAction = null;

        // play one full cycle of a clip (once), then let the mixer's
        // "finished" event advance the sequence
        function playNextInSequence() {
          const name = idleSequence[seqIndex % idleSequence.length];
          seqIndex++;
          const action = playAction(name, 0.5);
          if (action) {
            action.setLoop(THREE.LoopOnce);
            action.clampWhenFinished = true; // hold last frame while crossfading
          }
        }
        mixer.addEventListener("finished", playNextInSequence);

        // console helper: playAction("clip name") to switch animations
        window.playAction = function (name, fade = 0.3) {
          const clip = gltfData.animations.find(function (c) { return c.name.includes(name); });
          if (!clip) {
            console.warn("No clip matching", name, "— available:", gltfData.animations.map(function (c) { return c.name; }));
            return null;
          }
          const action = mixer.clipAction(clip);
          if (fade > 0 && currentAction && currentAction !== action) {
            // crossfade smoothly instead of hard-cutting
            action.reset().fadeIn(fade).play();
            currentAction.fadeOut(fade);
          } else {
            action.reset().play();
          }
          currentAction = action;
          params.currentAction = clip.name;
          return action;
        };
        window.stopAction = function () {
          mixer.stopAllAction();
        };
        window.restartIdleSequence = function () {
          seqIndex = 0;
          playNextInSequence();
        };

        console.log("Idle sequence running. Console: playAction('name'), restartIdleSequence()");
        playNextInSequence(); // start the loop
      }
    },
    function (xhr) {
      // show loading progress
      if (xhr.total > 0) {
        console.log(`${(xhr.loaded / xhr.total * 100).toFixed(0)}% loaded`);
      } else {
        console.log(`${(xhr.loaded / 1024).toFixed(0)} KB downloaded (total unknown)`);
      }
    },
    function (err) {
      // report loading errors
      console.error("couldn't load the model file", err);
    }
  );
}