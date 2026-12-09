import './style.css';
import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { Cat, type CatEvent } from './cat';
import { Builder, buildProps, buildRoom, detachOrnaments, G_CAT, G_PROP, G_SHARD, G_STATIC, ROOM, type Prop } from './world';
import * as sfx from './audio';

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing ${sel}`);
  return el;
};

// ---------------------------------------------------------------- renderer and scene

const app = $<HTMLElement>('#app');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1410);
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.03, 60);

scene.add(new THREE.HemisphereLight(0xfff1e0, 0x4a3020, 1.1));
const sun = new THREE.DirectionalLight(0xffe2b8, 1.6);
sun.position.set(1.5, 6, 1);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -7;
sun.shadow.camera.right = 7;
sun.shadow.camera.top = 6;
sun.shadow.camera.bottom = -6;
sun.shadow.camera.far = 12;
sun.shadow.bias = -0.0004;
scene.add(sun);
const treeGlow = new THREE.PointLight(0xffb050, 2.5, 4, 1.5);
treeGlow.position.set(-4.6, 1.2, 3.4);
scene.add(treeGlow);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------- physics

const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -14, 0), allowSleep: true });
world.broadphase = new CANNON.SAPBroadphase(world);
(world.solver as CANNON.GSSolver).iterations = 10;
const propMat = new CANNON.Material('prop');
const catMat = new CANNON.Material('cat');
world.addContactMaterial(new CANNON.ContactMaterial(propMat, propMat, { friction: 0.45, restitution: 0.12 }));
world.addContactMaterial(new CANNON.ContactMaterial(catMat, propMat, { friction: 0, restitution: 0 }));

const builder = new Builder(scene, world, propMat);
buildRoom(builder);

const cat = new Cat(world, catMat, new THREE.Vector3(0, 0.3, 1.5), Math.PI);
scene.add(cat.root);

// ---------------------------------------------------------------- props, score, shards

interface Shard {
  body: CANNON.Body;
  mesh: THREE.Mesh;
}
const shards: Shard[] = [];
const shardGeo = new THREE.BoxGeometry(1, 1, 1);
const breakQueue = new Set<Prop>();
let totalProps = 0;
let clockTime = 0;
let score = 0;
let broken = 0;
let combo = 0;
let lastScoreAt = -10;
let shake = 0;

function nearCat(p: CANNON.Vec3): number {
  const d = p.distanceTo(cat.body.position);
  return Math.max(0.05, 1 - d / 9);
}

function watch(prop: Prop): void {
  prop.body.addEventListener('collide', (e: { body: CANNON.Body; contact: CANNON.ContactEquation }) => {
    const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
    if (v > 1.2 && e.body !== cat.body) sfx.thud(v * Math.min(2, prop.body.mass + 0.3), nearCat(prop.body.position), prop.body.mass > 1 ? 0.7 : 1.3);
    if (prop.fragile > 0 && !prop.broken && v > prop.fragile && e.body !== cat.body && clockTime > 1.5) breakQueue.add(prop);
  });
}

function buildAll(): void {
  buildProps(builder);
  for (const p of builder.props) watch(p);
  totalProps = builder.props.length;
}

function clearAll(): void {
  for (const p of builder.props) {
    world.removeBody(p.body);
    builder.propRoot.remove(p.obj);
  }
  builder.props = [];
  for (const s of shards) {
    world.removeBody(s.body);
    scene.remove(s.mesh);
  }
  shards.length = 0;
  breakQueue.clear();
}

function award(points: number, label: string, big = false): void {
  combo = clockTime - lastScoreAt < 2 ? combo + 1 : 1;
  lastScoreAt = clockTime;
  const mult = Math.min(5, 1 + Math.floor((combo - 1) / 3));
  const total = points * mult;
  score += total;
  popup(`${label} +${total}${mult > 1 ? ` ×${mult}` : ''}`, big ? 'big' : '');
}

function shatter(prop: Prop): void {
  prop.broken = true;
  const pos = prop.body.position;
  const vel = prop.body.velocity;
  world.removeBody(prop.body);
  builder.propRoot.remove(prop.obj);
  const glassy = prop.material.transparent || prop.name === 'glass' || prop.name === 'ornament' || prop.name === 'TV';
  sfx.crash(nearCat(pos), glassy);
  shake = Math.max(shake, 0.25 * nearCat(pos));
  const n = prop.name === 'TV' ? 18 : prop.name === 'ornament' ? 5 : 9;
  for (let i = 0; i < n; i++) {
    const sx = 0.015 + Math.random() * 0.04;
    const sy = 0.008 + Math.random() * 0.02;
    const sz = 0.015 + Math.random() * 0.04;
    const body = new CANNON.Body({
      mass: 0.02,
      material: propMat,
      collisionFilterGroup: G_SHARD,
      collisionFilterMask: G_STATIC | G_PROP | G_CAT,
      allowSleep: true,
      sleepSpeedLimit: 0.2,
      linearDamping: 0.1,
      angularDamping: 0.2,
    });
    body.addShape(new CANNON.Box(new CANNON.Vec3(sx / 2, sy / 2, sz / 2)));
    body.position.set(pos.x + (Math.random() - 0.5) * 0.08, pos.y + Math.random() * 0.06, pos.z + (Math.random() - 0.5) * 0.08);
    body.velocity.set(vel.x * 0.3 + (Math.random() - 0.5) * 3, 1 + Math.random() * 2.5, vel.z * 0.3 + (Math.random() - 0.5) * 3);
    body.angularVelocity.set(Math.random() * 20 - 10, Math.random() * 20 - 10, Math.random() * 20 - 10);
    world.addBody(body);
    const mesh = new THREE.Mesh(shardGeo, prop.material);
    mesh.scale.set(sx, sy, sz);
    mesh.castShadow = true;
    scene.add(mesh);
    shards.push({ body, mesh });
  }
  while (shards.length > 300) {
    const s = shards.shift();
    if (!s) break;
    world.removeBody(s.body);
    scene.remove(s.mesh);
  }
  broken++;
  if (!prop.disturbed) prop.disturbed = true;
  award(prop.value * 2, prop.name === 'TV' ? 'TV DESTROYED' : `Smashed ${prop.name}`, prop.value >= 80);
}

const upLocal = new CANNON.Vec3(0, 1, 0);
const upTmp = new CANNON.Vec3();
let checkTimer = 0;
function checkDisturbed(dt: number): void {
  checkTimer -= dt;
  if (checkTimer > 0) return;
  checkTimer = 0.2;
  for (const p of builder.props) {
    if (p.broken) continue;
    if (p.ornaments && p.ornaments.length > 0) {
      p.body.quaternion.vmult(upLocal, upTmp);
      if (upTmp.y < 0.93 || p.body.velocity.length() > 1.5) {
        for (const o of detachOrnaments(builder, p)) watch(o);
        award(50, 'Ornament rain', true);
      }
    }
    if (p.disturbed) continue;
    p.body.quaternion.vmult(upLocal, upTmp);
    if (p.body.position.distanceTo(p.home) > 0.3 || upTmp.y < 0.7) {
      p.disturbed = true;
      award(p.value, p.name === 'Christmas tree' ? 'TIMBER!' : `Knocked ${p.name}`, p.value >= 80);
    }
  }
}

function handleSwat(point: THREE.Vector3, dir: THREE.Vector3): void {
  sfx.swish();
  for (const p of builder.props) {
    if (p.broken) continue;
    const bp = p.body.position;
    const d = Math.hypot(bp.x - point.x, (bp.y - point.y) * 0.7, bp.z - point.z);
    if (d > 0.45) continue;
    const strength = Math.min(p.body.mass * 3.2, 3.5) * (1 - d / 0.6);
    p.body.wakeUp();
    p.body.applyImpulse(new CANNON.Vec3(dir.x * strength, strength * 0.35, dir.z * strength));
  }
}

function handleCatEvent(e: CatEvent): void {
  switch (e.type) {
    case 'jump':
      sfx.boing();
      break;
    case 'land':
      if (e.fall > 1) shake = Math.max(shake, 0.12);
      sfx.thud(4, 1, 1.4);
      break;
    case 'feet':
      shake = Math.max(shake, 0.15);
      sfx.chime();
      score += 25;
      popup('Landed on its feet +25', 'good');
      break;
    case 'flop':
      shake = Math.max(shake, 0.3);
      sfx.thud(6, 1, 0.8);
      popup('Oof!', 'bad');
      break;
    case 'getup':
      popup('…walks it off', 'good');
      break;
    case 'knock':
      sfx.meow(true);
      shake = Math.max(shake, 0.3);
      break;
    case 'swat':
      handleSwat(e.point, e.dir);
      break;
  }
}

// ---------------------------------------------------------------- HUD

const scoreEl = $('#score');
const statsEl = $('#stats');
const rankEl = $('#rank');
const popupsEl = $('#popups');

function popup(text: string, cls = ''): void {
  const el = document.createElement('div');
  el.className = `popup ${cls}`;
  el.textContent = text;
  popupsEl.prepend(el);
  while (popupsEl.children.length > 5) popupsEl.lastElementChild?.remove();
  setTimeout(() => el.remove(), 1800);
}

const ranks: [number, string][] = [
  [25000, 'FELINE HAVOC'],
  [10000, 'Destroyer of homes'],
  [4000, 'Agent of chaos'],
  [1500, 'Menace'],
  [300, 'Mild nuisance'],
  [0, 'Curious kitten'],
];
function updateHud(): void {
  let knocked = 0;
  for (const p of builder.props) if (p.disturbed && p.name !== 'ornament') knocked++;
  scoreEl.textContent = score.toLocaleString('en-US');
  statsEl.textContent = `${knocked}/${totalProps} knocked · ${broken} broken`;
  rankEl.textContent = ranks.find(([min]) => score >= min)?.[1] ?? '';
}

// ---------------------------------------------------------------- input

const keys = new Set<string>();
let jumpPressed = false;
let swatPressed = false;
let camYaw = Math.PI;
/** Where the cat faces. A/D, the mouse and the joystick turn it; the camera follows it from behind. */
let heading = Math.PI;
let camPitch = 0.32;
let camDist = 1.7;
let playing = false;
const touch = matchMedia('(pointer: coarse)').matches;
const joy = { id: -1, x0: 0, y0: 0, x: 0, y: 0 };
const look = { id: -1, x: 0, y: 0 };

addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys.add(e.code);
  if (e.code === 'Space') jumpPressed = true;
  if (e.code === 'KeyF') swatPressed = true;
  if (e.code === 'KeyM') sfx.meow();
  if (e.code === 'KeyR') reset();
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

const canvas = renderer.domElement;
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  heading -= e.movementX * 0.0026;
  camPitch = Math.min(1.25, Math.max(-0.25, camPitch + e.movementY * 0.0022));
});
canvas.addEventListener('mousedown', () => {
  if (document.pointerLockElement === canvas) swatPressed = true;
});
canvas.addEventListener('wheel', (e) => {
  camDist = Math.min(3.5, Math.max(0.9, camDist + e.deltaY * 0.002));
});

const overlay = $('#overlay');
const playBtn = $<HTMLButtonElement>('#play');
function lockPointer(): void {
  // Rejected when the page is not focused; the next click on the canvas tries again.
  Promise.resolve(canvas.requestPointerLock()).catch(() => undefined);
}
function start(): void {
  sfx.initAudio();
  playing = true;
  overlay.hidden = true;
  if (!touch) lockPointer();
}
playBtn.addEventListener('click', start);
canvas.addEventListener('click', () => {
  if (!touch && playing && document.pointerLockElement !== canvas) lockPointer();
});
document.addEventListener('pointerlockchange', () => {
  if (touch) return;
  if (document.pointerLockElement !== canvas && playing) {
    playing = false;
    playBtn.textContent = 'Continue';
    overlay.hidden = false;
  }
});

// Touch: left half is a joystick, right half turns the camera, buttons for jump and swat.
const stick = $('#stick');
const knob = $('#knob');
if (touch) document.body.classList.add('touch');
canvas.addEventListener('touchstart', (e) => {
  for (const t of Array.from(e.changedTouches)) {
    if (t.clientX < innerWidth * 0.45 && joy.id < 0) {
      Object.assign(joy, { id: t.identifier, x0: t.clientX, y0: t.clientY, x: 0, y: 0 });
      stick.style.left = `${t.clientX}px`;
      stick.style.top = `${t.clientY}px`;
      stick.hidden = false;
    } else if (look.id < 0) {
      Object.assign(look, { id: t.identifier, x: t.clientX, y: t.clientY });
    }
  }
  e.preventDefault();
}, { passive: false });
canvas.addEventListener('touchmove', (e) => {
  for (const t of Array.from(e.changedTouches)) {
    if (t.identifier === joy.id) {
      const dx = t.clientX - joy.x0;
      const dy = t.clientY - joy.y0;
      const len = Math.hypot(dx, dy);
      const k = len > 60 ? 60 / len : 1;
      joy.x = (dx * k) / 60;
      joy.y = (dy * k) / 60;
      knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    } else if (t.identifier === look.id) {
      heading -= (t.clientX - look.x) * 0.006;
      camPitch = Math.min(1.25, Math.max(-0.25, camPitch + (t.clientY - look.y) * 0.005));
      look.x = t.clientX;
      look.y = t.clientY;
    }
  }
  e.preventDefault();
}, { passive: false });
const endTouch = (e: TouchEvent) => {
  for (const t of Array.from(e.changedTouches)) {
    if (t.identifier === joy.id) {
      joy.id = -1;
      joy.x = joy.y = 0;
      stick.hidden = true;
      knob.style.transform = '';
    }
    if (t.identifier === look.id) look.id = -1;
  }
};
canvas.addEventListener('touchend', endTouch);
canvas.addEventListener('touchcancel', endTouch);
const tap = (sel: string, fn: () => void) =>
  $(sel).addEventListener('touchstart', (e) => {
    e.preventDefault();
    fn();
  }, { passive: false });
tap('#btn-jump', () => (jumpPressed = true));
tap('#btn-swat', () => (swatPressed = true));
tap('#btn-meow', () => sfx.meow());

function readInput(dt: number): { x: number; z: number; sprint: boolean; face: number } {
  let f = 0;
  let turn = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 0.5; // backs up slowly, still facing forward
  if (keys.has('KeyD') || keys.has('ArrowRight') || keys.has('KeyE')) turn += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft') || keys.has('KeyQ')) turn -= 1;
  let sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
  if (joy.id >= 0) {
    f = joy.y < 0 ? -joy.y : -joy.y * 0.5;
    turn = Math.abs(joy.x) > 0.2 ? joy.x : 0;
    sprint = -joy.y > 0.9;
  }
  heading -= turn * 2.8 * dt;
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  return { x: fx * f, z: fz * f, sprint, face: heading };
}

// ---------------------------------------------------------------- camera

const camTarget = new THREE.Vector3().copy(cat.root.position);
let camDistNow = camDist;
function updateCamera(dt: number): void {
  const p = cat.body.interpolatedPosition;
  const want = new THREE.Vector3(p.x, p.y + 0.3, p.z);
  camTarget.lerp(want, 1 - Math.exp(-14 * dt));
  // Always behind the cat.
  let dy = cat.yaw - camYaw;
  dy = Math.atan2(Math.sin(dy), Math.cos(dy));
  camYaw += dy * (1 - Math.exp(-10 * dt));
  const cp = Math.cos(camPitch);
  const dir = new THREE.Vector3(-Math.sin(camYaw) * cp, Math.sin(camPitch), -Math.cos(camYaw) * cp);
  // Pull the camera in front of walls, furniture and big props between it and the cat.
  let dist = camDist;
  const from = new CANNON.Vec3(camTarget.x, camTarget.y, camTarget.z);
  const to = new CANNON.Vec3(camTarget.x + dir.x * camDist, camTarget.y + dir.y * camDist, camTarget.z + dir.z * camDist);
  world.raycastAll(from, to, { collisionFilterMask: G_STATIC | G_PROP, skipBackfaces: true }, (r) => {
    if (r.body && (r.body.mass === 0 || r.body.mass >= 2)) dist = Math.min(dist, r.distance - 0.12);
  });
  dist = Math.max(0.35, dist);
  camDistNow += (dist - camDistNow) * (dist < camDistNow ? 1 : 1 - Math.exp(-4 * dt));
  const pos = camTarget.clone().addScaledVector(dir, camDistNow);
  pos.y += 0.15;
  const m = 0.15;
  pos.x = Math.min(ROOM.maxX - m, Math.max(ROOM.minX + m, pos.x));
  pos.z = Math.min(ROOM.maxZ - m, Math.max(ROOM.minZ + m, pos.z));
  pos.y = Math.min(ROOM.height - m, Math.max(0.08, pos.y));
  if (shake > 0.001) {
    pos.x += (Math.random() - 0.5) * shake * 0.2;
    pos.y += (Math.random() - 0.5) * shake * 0.2;
    shake *= Math.exp(-6 * dt);
  }
  camera.position.copy(pos);
  camera.lookAt(camTarget);
}

// ---------------------------------------------------------------- loop

function reset(): void {
  clearAll();
  buildAll();
  cat.respawn();
  camYaw = Math.PI;
  heading = Math.PI;
  score = 0;
  broken = 0;
  combo = 0;
  clockTime = 0;
  popup('Fresh living room. Go.', 'good');
}

buildAll();
const clock = new THREE.Clock();
function frame(): void {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  if (playing || clockTime < 0.5) {
    clockTime += dt;
    const move = readInput(dt);
    cat.update(dt, { ...move, jump: jumpPressed, swat: swatPressed });
    jumpPressed = false;
    swatPressed = false;
    world.step(1 / 120, dt, 8);
    for (const e of cat.events) handleCatEvent(e);
    cat.events.length = 0;
    for (const p of breakQueue) if (!p.broken) shatter(p);
    breakQueue.clear();
    checkDisturbed(dt);
  }
  cat.animate(playing ? dt : 0);
  for (const p of builder.props) {
    if (p.broken) continue;
    const ip = p.body.interpolatedPosition;
    const iq = p.body.interpolatedQuaternion;
    p.obj.position.set(ip.x, ip.y, ip.z);
    p.obj.quaternion.set(iq.x, iq.y, iq.z, iq.w);
  }
  for (const s of shards) {
    const ip = s.body.interpolatedPosition;
    const iq = s.body.interpolatedQuaternion;
    s.mesh.position.set(ip.x, ip.y, ip.z);
    s.mesh.quaternion.set(iq.x, iq.y, iq.z, iq.w);
  }
  updateCamera(dt);
  updateHud();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Exposed for automated checks.
Object.assign(window, {
  __game: {
    cat,
    builder,
    world,
    start,
    get score() {
      return score;
    },
    view(yaw: number, pitch: number, dist: number) {
      camYaw = yaw;
      heading = yaw;
      camPitch = pitch;
      camDist = dist;
    },
    /** Renders one 1200 by 630 frame and saves it as preview.png, for the link preview. */
    snapshot() {
      renderer.setSize(1200, 630);
      camera.aspect = 1200 / 630;
      camera.updateProjectionMatrix();
      updateCamera(0);
      renderer.render(scene, camera);
      const a = document.createElement('a');
      a.href = renderer.domElement.toDataURL('image/png');
      a.download = 'preview.png';
      a.click();
      dispatchEvent(new Event('resize'));
    },
  },
});
