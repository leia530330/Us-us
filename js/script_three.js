console.log("three.js Version: " + THREE.REVISION);

let container;
let scene, camera, renderer;
let controls;
let timer, time = 0, delta = 0, frame = 0;

function initThree() {
  scene = new THREE.Scene();

  const fov = 75;
  const aspectRatio = window.innerWidth / window.innerHeight;
  const near = 0.01; // 1 unit = 1 m — tight clip planes for a ~0.18 m model
  const far = 100;
  camera = new THREE.PerspectiveCamera(fov, aspectRatio, near, far);
  camera.position.z = 0.6;

  renderer = new THREE.WebGLRenderer();
  renderer.setSize(window.innerWidth, window.innerHeight);
  // Blender uses a Filmic/AgX view transform that compresses huge brightness
  // ranges; three.js defaults to no tone mapping, which hard-clips to white.
  // ACES gives the same highlight rolloff. Exposure is tunable in the pane.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.001;

  container = document.getElementById("container-three");
  container.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);

  // TweakPane 实例与全部面板 UI 拆到 js/pane.js；
  // main.js 的 setupThree() 会调用 initPane()。全局 `pane` 在此可直接使用。

  timer = new THREE.Timer();
  timer.connect(document);
  timer.reset();

  setupThree(); // ***

  renderer.setAnimationLoop(animate);
}

function animate() {
  frame++;
  timer.update();
  time = timer.getElapsed() * 1000; // milliseconds
  delta = timer.getDelta();
  if (delta > 0) {
    params.fps = 1 / delta;
  } else {
    params.fps = 0;
  }

  updateThree(); // ***

  pane.refresh();
  renderer.render(scene, camera);
}

window.addEventListener("resize", function () {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});