import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { G_CAT, G_PROP, G_SHARD, G_STATIC } from './world';

export type CatEvent =
  | { type: 'jump' }
  | { type: 'land'; fall: number }
  | { type: 'feet'; fall: number }
  | { type: 'flop' }
  | { type: 'getup' }
  | { type: 'knock'; speed: number }
  | { type: 'swat'; point: THREE.Vector3; dir: THREE.Vector3 };

export interface CatInput {
  /** Wanted direction of travel in world x and z, length 0 to 1. */
  x: number;
  z: number;
  sprint: boolean;
  jump: boolean;
  swat: boolean;
  /** Facing to turn to. Without it the cat turns towards where it moves. */
  face?: number;
}

type State = 'normal' | 'tumble' | 'flop' | 'getup';

const R = 0.17; // radius of the two collision spheres; the body centre is R above the floor
const OFF = 0.16; // spheres sit this far ahead of and behind the centre
const GRAVITY = 14;
const JUMP = 6.2;
const WALK = 3.4;
const RUN = 6.2;
const IDENTITY = new THREE.Quaternion();

function quatAngle(q: THREE.Quaternion): number {
  return 2 * Math.acos(Math.min(1, Math.abs(q.w)));
}

function wrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function tabbyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 256;
  const g = c.getContext('2d');
  if (!g) throw new Error('No 2D canvas');
  g.fillStyle = '#e38b3f';
  g.fillRect(0, 0, 128, 256);
  g.strokeStyle = '#a4561c';
  g.lineCap = 'round';
  for (let y = 10; y < 256; y += 18 + Math.random() * 8) {
    g.lineWidth = 4 + Math.random() * 4;
    g.beginPath();
    for (let x = 0; x <= 128; x += 8) {
      const yy = y + Math.sin(x * 0.12 + y) * 3;
      if (x === 0) g.moveTo(x, yy);
      else g.lineTo(x, yy);
    }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Cat {
  readonly body: CANNON.Body;
  readonly root = new THREE.Group();
  private readonly tilt = new THREE.Group();
  private readonly model = new THREE.Group();
  private readonly legs: { pivot: THREE.Group; front: boolean; side: number }[] = [];
  private readonly tail: THREE.Group[] = [];
  private readonly head = new THREE.Group();
  private readonly eyes = new THREE.Group();
  private readonly ears: THREE.Mesh[] = [];

  yaw: number;
  state: State = 'normal';
  grounded = false;
  events: CatEvent[] = [];

  private wasGrounded = false;
  private coyote = 0;
  private jumpBuffer = 0;
  private stateTime = 0;
  private spinFor = 0;
  private readonly spin = new THREE.Vector3();
  private readonly tumbleQ = new THREE.Quaternion();
  private readonly flopQ = new THREE.Quaternion();
  private peakY = 0;
  private reflexDone = false;
  private phase = 0;
  private squash = 0;
  private swatTime = 0;
  private swatCool = 0;
  private time = 0;
  private blinkAt = 2;
  private knockCool = 0;
  private pendingKnock: CANNON.Vec3 | null = null;
  private readonly ray = new CANNON.RaycastResult();

  constructor(
    private readonly world: CANNON.World,
    material: CANNON.Material,
    private readonly spawn: THREE.Vector3,
    private readonly spawnYaw: number,
  ) {
    this.yaw = spawnYaw;
    this.body = new CANNON.Body({
      mass: 4,
      material,
      fixedRotation: true,
      allowSleep: false,
      collisionFilterGroup: G_CAT,
      collisionFilterMask: G_STATIC | G_PROP | G_SHARD,
    });
    this.body.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, 0, OFF));
    this.body.addShape(new CANNON.Sphere(R), new CANNON.Vec3(0, 0, -OFF));
    this.body.updateMassProperties();
    world.addBody(this.body);
    this.body.addEventListener('collide', (e: { body: CANNON.Body; contact: CANNON.ContactEquation }) => this.onCollide(e));
    this.respawn();
    this.buildModel();
  }

  respawn(): void {
    this.body.position.set(this.spawn.x, this.spawn.y, this.spawn.z);
    this.body.velocity.setZero();
    this.yaw = this.spawnYaw;
    this.state = 'normal';
    this.tumbleQ.identity();
  }

  private onCollide(e: { body: CANNON.Body; contact: CANNON.ContactEquation }): void {
    const other = e.body;
    if (other.mass < 1.2 || this.knockCool > 0) return;
    const speed = other.velocity.length();
    if (speed < 2.2) return;
    const impact = Math.abs(e.contact.getImpactVelocityAlongNormal());
    if (impact < 2.5) return;
    const dir = new CANNON.Vec3(other.velocity.x, 0, other.velocity.z);
    if (dir.length() < 0.1) dir.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    dir.normalize();
    dir.scale(Math.min(6, impact * 0.9), dir);
    this.pendingKnock = dir;
  }

  private startTumble(spinFor: number, strength: number): void {
    this.state = 'tumble';
    this.stateTime = 0;
    this.spinFor = spinFor;
    this.spin.set(Math.random() - 0.5, (Math.random() - 0.5) * 0.4, Math.random() - 0.5).normalize().multiplyScalar(strength);
  }

  private checkGround(): void {
    const p = this.body.position;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.grounded = false;
    if (this.body.velocity.y > 1.5) return;
    for (const off of [0, OFF, -OFF]) {
      const from = new CANNON.Vec3(p.x + fx * off, p.y, p.z + fz * off);
      const to = new CANNON.Vec3(from.x, p.y - R - 0.08, from.z);
      this.ray.reset();
      this.world.raycastClosest(from, to, { collisionFilterMask: G_STATIC | G_PROP, skipBackfaces: true }, this.ray);
      if (this.ray.hasHit) {
        this.grounded = true;
        return;
      }
    }
  }

  /** Height of the drop below the cat, up to 4 m. */
  private dropBelow(): number {
    const p = this.body.position;
    this.ray.reset();
    this.world.raycastClosest(
      new CANNON.Vec3(p.x, p.y, p.z),
      new CANNON.Vec3(p.x, p.y - 4, p.z),
      { collisionFilterMask: G_STATIC | G_PROP, skipBackfaces: true },
      this.ray,
    );
    return this.ray.hasHit ? this.ray.distance - R : 4;
  }

  /** Before the physics step: read input, set velocity. */
  update(dt: number, input: CatInput): void {
    this.time += dt;
    this.stateTime += dt;
    this.knockCool -= dt;
    this.swatCool -= dt;
    this.jumpBuffer -= dt;
    if (input.jump) this.jumpBuffer = 0.14;

    const v = this.body.velocity;
    const p = this.body.position;
    this.checkGround();

    if (this.pendingKnock) {
      v.set(this.pendingKnock.x, 3.8, this.pendingKnock.z);
      this.pendingKnock = null;
      this.knockCool = 1.2;
      this.grounded = false;
      this.startTumble(0.3 + Math.random() * 0.5, 8 + Math.random() * 7);
      this.events.push({ type: 'knock', speed: v.length() });
    }

    if (this.grounded) {
      this.coyote = 0.12;
      if (!this.wasGrounded) this.onLand(this.peakY - p.y);
      this.peakY = p.y;
      this.reflexDone = false;
    } else {
      this.coyote -= dt;
      this.peakY = Math.max(this.peakY, p.y);
      // Righting reflex: a long drop ahead makes the cat flip and twist back onto its feet.
      if (this.state === 'normal' && !this.reflexDone && v.y < -0.5) {
        this.reflexDone = true;
        const drop = this.dropBelow();
        if (drop > 1.15) {
          const t = (-v.y + Math.sqrt(v.y * v.y + 2 * GRAVITY * drop)) / GRAVITY;
          this.startTumble(t * 0.4, 14);
        }
      }
    }
    this.wasGrounded = this.grounded;

    const canMove = this.state === 'normal' || (this.state === 'tumble' && this.stateTime > this.spinFor);
    const len = Math.hypot(input.x, input.z);
    if (canMove) {
      const speed = input.sprint ? RUN : WALK;
      const k = 1 - Math.exp(-(this.grounded ? 14 : 3) * dt);
      v.x += (input.x * speed - v.x) * k;
      v.z += (input.z * speed - v.z) * k;
      if (input.face === undefined && len > 0.1) {
        const target = Math.atan2(input.x, input.z);
        this.yaw = wrap(this.yaw + wrap(target - this.yaw) * (1 - Math.exp(-12 * dt)));
      }
      if (this.state === 'normal' && this.jumpBuffer > 0 && (this.grounded || this.coyote > 0)) {
        v.y = JUMP;
        this.jumpBuffer = 0;
        this.coyote = 0;
        this.grounded = false;
        this.wasGrounded = false;
        this.squash = -0.6;
        this.events.push({ type: 'jump' });
      }
      if (this.state === 'normal' && input.swat && this.swatCool <= 0) {
        this.swatCool = 0.32;
        this.swatTime = 0.28;
        const fwd = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
        const point = new THREE.Vector3(p.x, p.y + 0.18, p.z).addScaledVector(fwd, 0.42);
        this.events.push({ type: 'swat', point, dir: fwd });
      }
    } else if (this.grounded) {
      const k = 1 - Math.exp(-6 * dt);
      v.x -= v.x * k;
      v.z -= v.z * k;
    }

    if (input.face !== undefined) this.yaw = wrap(input.face);
    this.body.quaternion.setFromAxisAngle(new CANNON.Vec3(0, 1, 0), this.yaw);
    this.updateTumble(dt);

    if (p.y < -2 || Math.abs(p.x) > 7 || Math.abs(p.z) > 6 || p.y > 4) this.respawn();
  }

  private onLand(fall: number): void {
    if (this.state === 'tumble') {
      if (this.stateTime < this.spinFor || quatAngle(this.tumbleQ) > 0.9) {
        this.state = 'flop';
        this.stateTime = 0;
        const side = Math.random() < 0.5 ? -1 : 1;
        this.flopQ.setFromAxisAngle(new THREE.Vector3(0, 0, 1), side * Math.PI * 0.5);
        this.events.push({ type: 'flop' });
      } else {
        this.state = 'normal';
        this.squash = Math.min(1, fall / 1.5);
        this.events.push({ type: 'feet', fall });
      }
    } else if (fall > 0.5) {
      this.squash = Math.min(1, fall / 1.8);
      this.events.push({ type: 'land', fall });
    }
  }

  private updateTumble(dt: number): void {
    if (this.state === 'tumble') {
      if (this.stateTime < this.spinFor) {
        const a = this.spin.length() * dt;
        const dq = new THREE.Quaternion().setFromAxisAngle(this.spin.clone().normalize(), a);
        this.tumbleQ.multiply(dq);
      } else {
        this.tumbleQ.slerp(IDENTITY, 1 - Math.exp(-14 * dt));
        if (quatAngle(this.tumbleQ) < 0.04) {
          this.tumbleQ.identity();
          // Stay in 'tumble' while airborne so the landing counts as a recovery.
          if (this.grounded) this.state = 'normal';
        }
      }
    } else if (this.state === 'flop') {
      this.tumbleQ.slerp(this.flopQ, 1 - Math.exp(-16 * dt));
      if (this.stateTime > 0.8) {
        this.state = 'getup';
        this.stateTime = 0;
      }
    } else if (this.state === 'getup') {
      this.tumbleQ.slerp(IDENTITY, 1 - Math.exp(-9 * dt));
      if (this.stateTime > 0.45) {
        this.tumbleQ.identity();
        this.state = 'normal';
        this.events.push({ type: 'getup' });
      }
    } else {
      this.tumbleQ.slerp(IDENTITY, 1 - Math.exp(-14 * dt));
    }
  }

  /** After the physics step: move and animate the model. */
  animate(dt: number): void {
    const ip = this.body.interpolatedPosition;
    this.root.position.set(ip.x, ip.y, ip.z);
    this.root.rotation.y = this.yaw;
    this.tilt.quaternion.copy(this.tumbleQ);

    const v = this.body.velocity;
    const speed = Math.hypot(v.x, v.z);
    this.squash += (0 - this.squash) * (1 - Math.exp(-10 * dt));
    this.model.scale.set(1 + this.squash * 0.12, 1 - this.squash * 0.25, 1 + this.squash * 0.08);
    this.model.position.y = -this.squash * 0.04;

    const t = this.time;
    const air = !this.grounded && this.state !== 'flop' && this.state !== 'getup';
    this.phase += dt * (4 + speed * 3.2);
    const amp = Math.min(1, speed / 3) * 0.75;
    const gallop = speed > 4.5;
    this.swatTime = Math.max(0, this.swatTime - dt);

    for (const leg of this.legs) {
      let rx: number;
      let rz = 0;
      if (this.state === 'flop' || this.state === 'tumble') {
        rx = Math.sin(t * 22 + leg.side * 2 + (leg.front ? 0 : 1.5)) * 0.8;
        rz = leg.side * 0.4;
      } else if (air) {
        rx = leg.front ? -0.9 : 0.8;
        if (v.y < 0) rx *= 0.4;
      } else {
        const off = gallop ? (leg.front ? 0 : Math.PI) + (leg.side > 0 ? 0.4 : 0) : (leg.front === leg.side > 0 ? 0 : Math.PI);
        rx = Math.sin(this.phase + off) * amp;
      }
      if (leg.front && leg.side > 0 && this.swatTime > 0) {
        const s = Math.sin((1 - this.swatTime / 0.28) * Math.PI);
        rx = -1.9 * s;
        rz = -0.3 * s;
      }
      leg.pivot.rotation.x += (rx - leg.pivot.rotation.x) * (1 - Math.exp(-25 * dt));
      leg.pivot.rotation.z = rz;
    }

    const bob = this.grounded && this.state === 'normal' ? Math.abs(Math.sin(this.phase)) * 0.015 * Math.min(1, speed / 2) : 0;
    this.model.position.y += bob;

    // Tail sways; straighter when running.
    const run = Math.min(1, speed / RUN);
    this.tail.forEach((seg, i) => {
      if (i === 0) {
        seg.rotation.x = -0.9 - run * 0.5 + (air ? -0.3 : 0);
      } else {
        seg.rotation.x = 0.16 * (1 - run) + Math.sin(t * 2.5 - i * 0.5) * 0.06;
      }
      seg.rotation.z = Math.sin(t * 1.8 - i * 0.45) * (0.18 + run * 0.1);
    });

    // Head follows motion a little; ears twitch; eyes blink.
    this.head.rotation.x = air ? -0.2 : Math.sin(this.phase * 2) * 0.03 * run;
    const twitch = Math.sin(t * 0.7) > 0.97 ? Math.sin(t * 40) * 0.25 : 0;
    this.ears.forEach((e, i) => (e.rotation.x = i === 0 ? twitch : 0));
    if (t > this.blinkAt) {
      const b = t - this.blinkAt;
      this.eyes.scale.y = b < 0.12 ? 0.1 : 1;
      if (b > 0.12) this.blinkAt = t + 2 + Math.random() * 3;
    }
  }

  private buildModel(): void {
    const tabby = new THREE.MeshStandardMaterial({ map: tabbyTexture(), roughness: 0.9 });
    const orange = new THREE.MeshStandardMaterial({ color: 0xe38b3f, roughness: 0.9 });
    const white = new THREE.MeshStandardMaterial({ color: 0xf6f0e6, roughness: 0.9 });
    const pink = new THREE.MeshStandardMaterial({ color: 0xf0a0a8, roughness: 0.6 });
    const eye = new THREE.MeshStandardMaterial({ color: 0x9acd32, emissive: 0x4a7a10, emissiveIntensity: 0.6, roughness: 0.2 });
    const black = new THREE.MeshBasicMaterial({ color: 0x050505 });
    const shadow = (m: THREE.Mesh) => {
      m.castShadow = true;
      return m;
    };

    this.root.add(this.tilt);
    this.tilt.add(this.model);

    const torso = shadow(new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.3, 6, 14), tabby));
    torso.rotation.x = Math.PI / 2;
    torso.position.set(0, 0.07, -0.01);
    this.model.add(torso);
    const chest = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 10), white));
    chest.position.set(0, 0.03, 0.15);
    chest.scale.set(1, 1.1, 0.8);
    this.model.add(chest);

    this.head.position.set(0, 0.17, 0.24);
    this.model.add(this.head);
    const skull = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.1, 18, 14), tabby));
    skull.scale.set(1.05, 0.9, 0.95);
    this.head.add(skull);
    const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), white);
    muzzle.position.set(0, -0.035, 0.07);
    muzzle.scale.set(1.2, 0.75, 0.9);
    this.head.add(muzzle);
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 6), pink);
    nose.position.set(0, -0.012, 0.112);
    this.head.add(nose);
    this.head.add(this.eyes);
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), eye);
      e.position.set(s * 0.043, 0.018, 0.078);
      this.eyes.add(e);
      const pupil = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.032, 0.006), black);
      pupil.position.set(s * 0.045, 0.018, 0.099);
      this.eyes.add(pupil);
      const ear = shadow(new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.09, 4), orange));
      ear.position.set(s * 0.055, 0.085, -0.005);
      ear.rotation.set(0, Math.PI / 4, -s * 0.35);
      this.head.add(ear);
      this.ears.push(ear);
      const inner = new THREE.Mesh(new THREE.ConeGeometry(0.028, 0.06, 4), pink);
      inner.position.set(s * 0.054, 0.08, 0.008);
      inner.rotation.set(0, Math.PI / 4, -s * 0.35);
      this.head.add(inner);
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k < 3; k++) {
        pts.push(new THREE.Vector3(s * 0.04, -0.03, 0.1), new THREE.Vector3(s * 0.15, -0.01 - k * 0.025, 0.09 + k * 0.005));
      }
      const wh = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff }));
      this.head.add(wh);
    }

    for (const front of [true, false]) {
      for (const side of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(side * (front ? 0.06 : 0.065), 0.01, front ? 0.14 : -0.15);
        const leg = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.026, 0.17, 8), front ? orange : tabby));
        leg.position.y = -0.085;
        pivot.add(leg);
        const paw = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.034, 10, 8), white));
        paw.position.set(0, -0.17, 0.012);
        paw.scale.set(1, 0.6, 1.3);
        pivot.add(paw);
        this.model.add(pivot);
        this.legs.push({ pivot, front, side });
      }
    }

    let parent: THREE.Object3D = this.model;
    const segs = 9;
    for (let i = 0; i < segs; i++) {
      const seg = new THREE.Group();
      if (i === 0) seg.position.set(0, 0.1, -0.2);
      else seg.position.y = 0.045;
      const rTop = 0.026 - (i + 1) * 0.0016;
      const rBot = 0.026 - i * 0.0016;
      const m = shadow(new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, 0.05, 7), i % 2 ? orange : tabby));
      m.position.y = 0.0225;
      seg.add(m);
      parent.add(seg);
      this.tail.push(seg);
      parent = seg;
    }
  }
}
