import * as THREE from 'three';
import * as CANNON from 'cannon-es';

// Collision groups.
export const G_STATIC = 1;
export const G_CAT = 2;
export const G_PROP = 4;
export const G_SHARD = 8;

export const ROOM = { minX: -6, maxX: 6, minZ: -5, maxZ: 5, height: 3 };

type V3 = [number, number, number];
type Look = number | THREE.Material;

export type Part =
  | { kind: 'box'; size: V3; pos: V3; look: Look; rot?: V3; noPhys?: boolean }
  | { kind: 'cyl'; rt: number; rb: number; h: number; pos: V3; look: Look; rot?: V3; noPhys?: boolean }
  | { kind: 'sphere'; r: number; pos: V3; look: Look; noPhys?: boolean; scale?: V3 };

export interface Prop {
  name: string;
  body: CANNON.Body;
  obj: THREE.Group;
  value: number;
  /** Impact speed that breaks it; 0 means it never breaks. */
  fragile: number;
  material: THREE.Material;
  home: CANNON.Vec3;
  disturbed: boolean;
  broken: boolean;
  ornaments?: THREE.Mesh[];
}

const matCache = new Map<number, THREE.MeshStandardMaterial>();
export function mat(color: number, rough = 0.75, metal = 0): THREE.MeshStandardMaterial {
  const key = color * 1000 + Math.round(rough * 100) + metal * 7;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
    matCache.set(key, m);
  }
  return m;
}

const glassMat = new THREE.MeshStandardMaterial({
  color: 0xcfe8f0,
  roughness: 0.05,
  metalness: 0.1,
  transparent: true,
  opacity: 0.45,
});
const glow = (color: number, intensity = 2) =>
  new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity });

function resolve(look: Look): THREE.Material {
  return typeof look === 'number' ? mat(look) : look;
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('No 2D canvas');
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

export function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function partMesh(p: Part): THREE.Mesh {
  let geo: THREE.BufferGeometry;
  if (p.kind === 'box') geo = new THREE.BoxGeometry(...p.size);
  else if (p.kind === 'cyl') geo = new THREE.CylinderGeometry(p.rt, p.rb, p.h, 18);
  else geo = new THREE.SphereGeometry(p.r, 18, 12);
  const m = new THREE.Mesh(geo, resolve(p.look));
  m.position.set(...p.pos);
  if (p.kind !== 'sphere' && p.rot) m.rotation.set(...p.rot);
  if (p.kind === 'sphere' && p.scale) m.scale.set(...p.scale);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function partShape(p: Part): CANNON.Shape {
  if (p.kind === 'box') return new CANNON.Box(new CANNON.Vec3(p.size[0] / 2, p.size[1] / 2, p.size[2] / 2));
  if (p.kind === 'cyl') return new CANNON.Cylinder(Math.max(p.rt, 0.01), Math.max(p.rb, 0.01), p.h, 8);
  return new CANNON.Sphere(p.r);
}

function partQuat(p: Part): CANNON.Quaternion | undefined {
  if (p.kind === 'sphere' || !p.rot) return undefined;
  const q = new CANNON.Quaternion();
  q.setFromEuler(...p.rot);
  return q;
}

export class Builder {
  props: Prop[] = [];
  readonly propRoot = new THREE.Group();
  constructor(
    readonly scene: THREE.Scene,
    readonly world: CANNON.World,
    readonly material: CANNON.Material,
  ) {
    scene.add(this.propRoot);
  }

  addStatic(parts: Part[]): void {
    for (const p of parts) {
      this.scene.add(partMesh(p));
      if (p.noPhys) continue;
      // One body per shape, centred on it: the SAP broadphase misses pairs when a body's shapes sit far from its origin.
      const body = new CANNON.Body({ mass: 0, material: this.material, collisionFilterGroup: G_STATIC });
      body.addShape(partShape(p));
      body.position.set(...p.pos);
      const q = partQuat(p);
      if (q) body.quaternion.copy(q);
      this.world.addBody(body);
    }
  }

  addDynamic(
    name: string,
    parts: Part[],
    origin: V3,
    comY: number,
    mass: number,
    o: { value?: number; fragile?: number; rotY?: number; damping?: number } = {},
  ): Prop {
    const body = new CANNON.Body({
      mass,
      material: this.material,
      collisionFilterGroup: G_PROP,
      collisionFilterMask: G_STATIC | G_PROP | G_CAT | G_SHARD,
      linearDamping: o.damping ?? 0.05,
      angularDamping: o.damping ?? 0.1,
      allowSleep: true,
      sleepSpeedLimit: 0.15,
      sleepTimeLimit: 0.6,
    });
    const group = new THREE.Group();
    for (const p of parts) {
      const local: V3 = [p.pos[0], p.pos[1] - comY, p.pos[2]];
      const mesh = partMesh({ ...p, pos: local } as Part);
      group.add(mesh);
      if (!p.noPhys) body.addShape(partShape(p), new CANNON.Vec3(...local), partQuat(p));
    }
    body.position.set(origin[0], origin[1] + comY, origin[2]);
    if (o.rotY) body.quaternion.setFromEuler(0, o.rotY, 0);
    this.world.addBody(body);
    group.position.set(body.position.x, body.position.y, body.position.z);
    group.quaternion.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
    this.propRoot.add(group);
    const first = parts[0];
    const prop: Prop = {
      name,
      body,
      obj: group,
      value: o.value ?? 10,
      fragile: o.fragile ?? 0,
      material: first ? resolve(first.look) : mat(0xffffff),
      home: body.position.clone(),
      disturbed: false,
      broken: false,
    };
    this.props.push(prop);
    return prop;
  }
}

// ---------------------------------------------------------------- static room

export function buildRoom(b: Builder): void {
  const floorTex = canvasTexture(512, 512, (g) => {
    const r = rng(7);
    const rows = 8;
    for (let i = 0; i < rows; i++) {
      let x = -r() * 200;
      while (x < 512) {
        const len = 140 + r() * 160;
        const s = 0.85 + r() * 0.25;
        g.fillStyle = `rgb(${Math.round(150 * s)},${Math.round(98 * s)},${Math.round(58 * s)})`;
        g.fillRect(x, i * 64, len, 64);
        g.fillStyle = 'rgba(40,20,5,0.55)';
        g.fillRect(x, i * 64, 2, 64);
        for (let k = 0; k < 6; k++) {
          g.fillStyle = `rgba(60,30,10,${0.06 + r() * 0.08})`;
          g.fillRect(x, i * 64 + 6 + r() * 52, len, 1 + r() * 2);
        }
        x += len;
      }
      g.fillStyle = 'rgba(40,20,5,0.6)';
      g.fillRect(0, i * 64, 512, 2);
    }
  });
  floorTex.repeat.set(9, 7.5);
  const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.55 });

  const wallTex = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#244d3f';
    g.fillRect(0, 0, 256, 256);
    for (let x = 0; x < 256; x += 32) {
      g.fillStyle = 'rgba(232,214,170,0.10)';
      g.fillRect(x, 0, 10, 256);
      g.fillStyle = 'rgba(232,214,170,0.05)';
      g.fillRect(x + 14, 0, 3, 256);
    }
  });
  wallTex.repeat.set(8, 2);
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTex, roughness: 0.9 });

  const { minX, maxX, minZ, maxZ, height } = ROOM;
  const w = maxX - minX;
  const d = maxZ - minZ;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  b.scene.add(floor);
  const ground = new CANNON.Body({ mass: 0, material: b.material, collisionFilterGroup: G_STATIC });
  ground.addShape(new CANNON.Plane());
  ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  b.world.addBody(ground);

  const T = 0.4;
  b.addStatic([
    { kind: 'box', size: [w + 2 * T, height + 0.4, T], pos: [0, height / 2, minZ - T / 2], look: wallMat },
    { kind: 'box', size: [w + 2 * T, height + 0.4, T], pos: [0, height / 2, maxZ + T / 2], look: wallMat },
    { kind: 'box', size: [T, height + 0.4, d], pos: [minX - T / 2, height / 2, 0], look: wallMat },
    { kind: 'box', size: [T, height + 0.4, d], pos: [maxX + T / 2, height / 2, 0], look: wallMat },
    { kind: 'box', size: [w, 0.2, d], pos: [0, height + 0.1, 0], look: 0xf3ead8 },
    // baseboards
    { kind: 'box', size: [w, 0.12, 0.03], pos: [0, 0.06, minZ + 0.015], look: 0xf3ead8, noPhys: true },
    { kind: 'box', size: [w, 0.12, 0.03], pos: [0, 0.06, maxZ - 0.015], look: 0xf3ead8, noPhys: true },
    { kind: 'box', size: [0.03, 0.12, d], pos: [minX + 0.015, 0.06, 0], look: 0xf3ead8, noPhys: true },
    { kind: 'box', size: [0.03, 0.12, d], pos: [maxX - 0.015, 0.06, 0], look: 0xf3ead8, noPhys: true },
  ]);

  // Ceiling lamp.
  b.addStatic([
    { kind: 'cyl', rt: 0.35, rb: 0.25, h: 0.12, pos: [0, height - 0.06, 0], look: glow(0xfff0d0, 1.5), noPhys: true },
  ]);

  // Window with a snowy night.
  const winTex = canvasTexture(256, 192, (g) => {
    const grad = g.createLinearGradient(0, 0, 0, 192);
    grad.addColorStop(0, '#0b1430');
    grad.addColorStop(1, '#2a3f70');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 192);
    g.fillStyle = '#f5f1d0';
    g.beginPath();
    g.arc(200, 40, 16, 0, Math.PI * 2);
    g.fill();
    const r = rng(3);
    g.fillStyle = '#ffffff';
    for (let i = 0; i < 120; i++) {
      g.globalAlpha = 0.4 + r() * 0.6;
      g.beginPath();
      g.arc(r() * 256, r() * 192, 0.6 + r() * 1.6, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
    g.fillStyle = '#e9eef7';
    g.fillRect(0, 168, 256, 24);
  });
  const winMat = new THREE.MeshBasicMaterial({ map: winTex });
  const frame = 0xf3ead8;
  b.addStatic([
    { kind: 'box', size: [1.6, 1.1, 0.01], pos: [-2, 1.75, minZ + 0.006], look: winMat, noPhys: true },
    { kind: 'box', size: [1.7, 0.06, 0.06], pos: [-2, 2.3, minZ + 0.03], look: frame, noPhys: true },
    { kind: 'box', size: [1.7, 0.06, 0.06], pos: [-2, 1.2, minZ + 0.03], look: frame, noPhys: true },
    { kind: 'box', size: [0.06, 1.1, 0.06], pos: [-2.82, 1.75, minZ + 0.03], look: frame, noPhys: true },
    { kind: 'box', size: [0.06, 1.1, 0.06], pos: [-1.18, 1.75, minZ + 0.03], look: frame, noPhys: true },
    { kind: 'box', size: [0.04, 1.1, 0.04], pos: [-2, 1.75, minZ + 0.03], look: frame, noPhys: true },
  ]);

  // Wreath above the TV.
  const wreath = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.08, 10, 24), mat(0x1f5a2e));
  wreath.position.set(minX + 0.06, 1.9, -1);
  wreath.rotation.y = Math.PI / 2;
  b.scene.add(wreath);
  const bow = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.1, 0.18), mat(0xb8232f));
  bow.position.set(minX + 0.12, 1.65, -1);
  b.scene.add(bow);

  // Paintings.
  const art = (seed: number) =>
    canvasTexture(128, 96, (g) => {
      const r = rng(seed);
      g.fillStyle = '#e9dcc0';
      g.fillRect(0, 0, 128, 96);
      for (let i = 0; i < 7; i++) {
        g.fillStyle = `hsl(${Math.round(r() * 360)},50%,${40 + Math.round(r() * 30)}%)`;
        g.beginPath();
        g.arc(r() * 128, r() * 96, 10 + r() * 30, 0, Math.PI * 2);
        g.fill();
      }
    });
  b.addStatic([
    { kind: 'box', size: [0.9, 0.7, 0.04], pos: [2.2, 1.7, minZ + 0.02], look: 0x3b2a1e, noPhys: true },
    { kind: 'box', size: [0.8, 0.6, 0.01], pos: [2.2, 1.7, minZ + 0.045], look: new THREE.MeshStandardMaterial({ map: art(11) }), noPhys: true },
    { kind: 'box', size: [0.04, 0.6, 0.8], pos: [maxX - 0.02, 1.6, -2.5], look: 0x3b2a1e, noPhys: true },
    { kind: 'box', size: [0.01, 0.5, 0.7], pos: [maxX - 0.045, 1.6, -2.5], look: new THREE.MeshStandardMaterial({ map: art(5) }), noPhys: true },
  ]);

  // Rug.
  const rugTex = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#8e1f2a';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#e2ab2f';
    g.lineWidth = 8;
    g.strokeRect(16, 16, 224, 224);
    g.strokeStyle = '#0f3b2d';
    g.lineWidth = 6;
    g.strokeRect(36, 36, 184, 184);
    g.fillStyle = '#e2ab2f';
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        g.beginPath();
        g.arc(70 + i * 39, 70 + j * 39, 6, 0, Math.PI * 2);
        g.fill();
      }
    }
  });
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.4), new THREE.MeshStandardMaterial({ map: rugTex, roughness: 1 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(-2, 0.003, -2.6);
  rug.receiveShadow = true;
  b.scene.add(rug);

  const wood = 0x5b3a22;
  const darkWood = 0x3b2a1e;

  // Sofa.
  const sofa = 0x7a2e2e;
  b.addStatic([
    { kind: 'box', size: [2.2, 0.42, 0.9], pos: [-2, 0.21, -4.5], look: sofa },
    { kind: 'box', size: [2.2, 0.95, 0.22], pos: [-2, 0.475, -4.84], look: sofa },
    { kind: 'box', size: [0.2, 0.62, 0.9], pos: [-3.0, 0.31, -4.5], look: sofa },
    { kind: 'box', size: [0.2, 0.62, 0.9], pos: [-1.0, 0.31, -4.5], look: sofa },
  ]);

  // Side table by the sofa.
  b.addStatic([
    { kind: 'box', size: [0.5, 0.04, 0.5], pos: [-3.55, 0.58, -4.55], look: wood },
    ...legs(-3.55, -4.55, 0.21, 0.21, 0.56, wood),
  ]);

  // Coffee table: top surface at 0.45.
  b.addStatic([
    { kind: 'box', size: [1.2, 0.05, 0.6], pos: [-2, 0.425, -3.0], look: wood },
    ...legs(-2, -3.0, 0.55, 0.25, 0.4, wood),
  ]);

  // TV cabinet: top at 0.5.
  b.addStatic([{ kind: 'box', size: [0.5, 0.5, 1.8], pos: [-5.75, 0.25, -1.0], look: darkWood }]);

  // Dining table: top surface at 0.775.
  b.addStatic([
    { kind: 'box', size: [1.6, 0.05, 0.9], pos: [2.2, 0.75, -2.5], look: 0x6b4423 },
    ...legs(2.2, -2.5, 0.72, 0.37, 0.725, 0x6b4423),
  ]);

  // Bookshelf: x 5.6..6.0, z 0.5..2.1, boards with tops at 0.03, 0.515, 1.015, 1.515, 2.03.
  b.addStatic([
    { kind: 'box', size: [0.4, 2.03, 0.03], pos: [5.8, 1.015, 0.515], look: darkWood },
    { kind: 'box', size: [0.4, 2.03, 0.03], pos: [5.8, 1.015, 2.085], look: darkWood },
    { kind: 'box', size: [0.02, 2.03, 1.6], pos: [5.99, 1.015, 1.3], look: darkWood },
    ...[0.015, 0.5, 1.0, 1.5, 2.015].map(
      (y): Part => ({ kind: 'box', size: [0.4, 0.03, 1.6], pos: [5.8, y, 1.3], look: darkWood }),
    ),
  ]);

  // Kitchen counter (top at 0.94) and fridge (top at 1.9).
  b.addStatic([
    { kind: 'box', size: [4.7, 0.9, 0.62], pos: [2.85, 0.45, 4.69], look: 0xe8e2d4 },
    { kind: 'box', size: [4.74, 0.04, 0.66], pos: [2.85, 0.92, 4.67], look: 0x34363a },
    { kind: 'box', size: [0.78, 1.9, 0.7], pos: [5.6, 0.95, 4.65], look: mat(0xdfe3e6, 0.3, 0.2) },
    { kind: 'box', size: [0.03, 0.5, 0.03], pos: [5.3, 1.3, 4.29], look: 0x999999, noPhys: true },
  ]);
}

function legs(cx: number, cz: number, dx: number, dz: number, h: number, look: number): Part[] {
  const out: Part[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      out.push({ kind: 'box', size: [0.05, h, 0.05], pos: [cx + sx * dx, h / 2, cz + sz * dz], look });
    }
  }
  return out;
}

// ---------------------------------------------------------------- props

export function buildProps(b: Builder): void {
  const r = rng(42);
  const mugs = [0xc0392b, 0xf2efe6, 0x2e6da4, 0xe2ab2f];
  const book = () => {
    const hue = Math.round(r() * 360);
    return new THREE.Color().setHSL(hue / 360, 0.45, 0.3 + r() * 0.2).getHex();
  };

  const mug = (x: number, y: number, z: number, color: number, rotY = 0) =>
    b.addDynamic(
      'mug',
      [
        { kind: 'cyl', rt: 0.045, rb: 0.04, h: 0.1, pos: [0, 0.05, 0], look: color },
        { kind: 'box', size: [0.015, 0.06, 0.04], pos: [0.05, 0.05, 0], look: color, noPhys: true },
      ],
      [x, y, z],
      0.05,
      0.3,
      { value: 30, fragile: 3.3, rotY },
    );
  const glass = (x: number, y: number, z: number) =>
    b.addDynamic('glass', [{ kind: 'cyl', rt: 0.032, rb: 0.026, h: 0.13, pos: [0, 0.065, 0], look: glassMat }], [x, y, z], 0.06, 0.2, {
      value: 30,
      fragile: 3.0,
    });
  const plate = (x: number, y: number, z: number, look: Look = 0xf4f1ea) =>
    b.addDynamic('plate', [{ kind: 'cyl', rt: 0.11, rb: 0.08, h: 0.018, pos: [0, 0.009, 0], look }], [x, y, z], 0.009, 0.4, {
      value: 25,
      fragile: 3.3,
    });
  const ball = (name: string, x: number, y: number, z: number, rad: number, look: Look, value: number, fragile = 0, mass = 0.15) =>
    b.addDynamic(name, [{ kind: 'sphere', r: rad, pos: [0, rad, 0], look }], [x, y, z], rad, mass, {
      value,
      fragile,
      damping: 0.25,
    });
  const box = (name: string, size: V3, x: number, y: number, z: number, look: Look, mass: number, value: number, rotY = 0, fragile = 0) =>
    b.addDynamic(name, [{ kind: 'box', size, pos: [0, size[1] / 2, 0], look }], [x, y, z], size[1] / 2, mass, { value, rotY, fragile });

  // Sofa pillows.
  box('pillow', [0.42, 0.4, 0.14], -2.55, 0.42, -4.62, 0xd9b44a, 0.4, 10, 0.1);
  box('pillow', [0.42, 0.4, 0.14], -1.45, 0.42, -4.62, 0x2f6b4f, 0.4, 10, -0.1);

  // Lamp on the side table, with a real light in it.
  const lamp = b.addDynamic(
    'lamp',
    [
      { kind: 'cyl', rt: 0.1, rb: 0.11, h: 0.04, pos: [0, 0.02, 0], look: 0x2b2b2b },
      { kind: 'cyl', rt: 0.012, rb: 0.012, h: 0.5, pos: [0, 0.29, 0], look: mat(0xb08d57, 0.3, 0.8) },
      { kind: 'cyl', rt: 0.1, rb: 0.17, h: 0.2, pos: [0, 0.6, 0], look: glow(0xf5dfb0, 0.8) },
    ],
    [-3.55, 0.6, -4.55],
    0.18,
    1.5,
    { value: 80, fragile: 5 },
  );
  const bulb = new THREE.PointLight(0xffc27a, 2.2, 5, 1.6);
  bulb.position.set(0, 0.42, 0);
  lamp.obj.add(bulb);

  // Coffee table, surface 0.45.
  const ct = 0.451;
  mug(-2.35, ct, -3.1, 0xc0392b, 0.6);
  mug(-1.72, ct, -2.85, 0xf2efe6, 2.1);
  b.addDynamic(
    'vase',
    [
      { kind: 'cyl', rt: 0.05, rb: 0.07, h: 0.25, pos: [0, 0.125, 0], look: mat(0x2e6da4, 0.2) },
      { kind: 'cyl', rt: 0.006, rb: 0.006, h: 0.12, pos: [0, 0.3, 0], look: 0x2f6b2f, noPhys: true },
      { kind: 'sphere', r: 0.065, pos: [0, 0.36, 0], look: 0xd62839, noPhys: true, scale: [1, 0.55, 1] },
    ],
    [-2.0, ct, -3.12],
    0.1,
    0.6,
    { value: 60, fragile: 3.0 },
  );
  for (let i = 0; i < 3; i++) box('book', [0.22, 0.04, 0.16], -1.6, ct + i * 0.041, -3.15, book(), 0.4, 8, i * 0.2);
  plate(-2.3, ct, -2.83);
  for (let i = 0; i < 3; i++) {
    b.addDynamic('cookie', [{ kind: 'cyl', rt: 0.03, rb: 0.03, h: 0.012, pos: [0, 0.006, 0], look: 0xa86b32 }], [-2.33 + i * 0.035, ct + 0.019, -2.83 + (i % 2) * 0.03], 0.006, 0.03, {
      value: 5,
    });
  }
  glass(-2.08, ct, -2.8);
  box('remote', [0.05, 0.02, 0.16], -1.78, ct, -3.05, 0x1b1b1b, 0.15, 10, 0.4);

  // TV on the cabinet, with a snow globe and a speaker.
  const tvTop = 0.501;
  b.addDynamic(
    'TV',
    [
      { kind: 'box', size: [0.25, 0.03, 0.3], pos: [0, 0.015, 0], look: 0x1b1b1b },
      { kind: 'box', size: [0.04, 0.08, 0.06], pos: [0, 0.07, 0], look: 0x1b1b1b },
      { kind: 'box', size: [0.07, 0.62, 1.05], pos: [0, 0.42, 0], look: 0x121418 },
      { kind: 'box', size: [0.004, 0.56, 0.98], pos: [0.036, 0.42, 0], look: glow(0x3a6fb0, 0.7), noPhys: true },
    ],
    [-5.8, tvTop, -1.0],
    0.3,
    4,
    { value: 400, fragile: 3.8 },
  );
  b.addDynamic(
    'snow globe',
    [
      { kind: 'cyl', rt: 0.05, rb: 0.06, h: 0.03, pos: [0, 0.015, 0], look: 0x6b4423 },
      { kind: 'sphere', r: 0.055, pos: [0, 0.085, 0], look: glassMat },
      { kind: 'sphere', r: 0.025, pos: [0, 0.06, 0], look: 0xffffff, noPhys: true },
    ],
    [-5.75, tvTop, -0.25],
    0.05,
    0.4,
    { value: 90, fragile: 3.0 },
  );
  box('speaker', [0.16, 0.28, 0.16], -5.75, tvTop, -1.75, 0x222222, 1.2, 30);

  // Dining table, surface 0.775.
  const dt = 0.776;
  for (const x of [1.8, 2.6]) {
    for (const s of [-1, 1]) {
      plate(x, dt, -2.5 + s * 0.27);
      glass(x + 0.16, dt, -2.5 + s * 0.18);
    }
  }
  for (const x of [1.95, 2.45]) {
    b.addDynamic(
      'candle',
      [
        { kind: 'cyl', rt: 0.04, rb: 0.045, h: 0.02, pos: [0, 0.01, 0], look: mat(0xc9a227, 0.3, 0.9) },
        { kind: 'cyl', rt: 0.018, rb: 0.018, h: 0.18, pos: [0, 0.11, 0], look: 0xf3ead8 },
        { kind: 'sphere', r: 0.012, pos: [0, 0.215, 0], look: glow(0xffb347, 4), noPhys: true, scale: [1, 1.6, 1] },
      ],
      [x, dt, -2.5],
      0.06,
      0.2,
      { value: 20 },
    );
  }
  b.addDynamic('bowl', [{ kind: 'cyl', rt: 0.12, rb: 0.07, h: 0.07, pos: [0, 0.035, 0], look: mat(0xe9dcc0, 0.3) }], [2.2, dt, -2.5], 0.035, 0.5, {
    value: 40,
    fragile: 3.3,
  });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    ball('orange', 2.2 + Math.cos(a) * 0.05, dt + 0.071, -2.5 + Math.sin(a) * 0.05, 0.035, 0xf08a24, 5, 0, 0.12);
  }
  b.addDynamic(
    'teapot',
    [
      { kind: 'sphere', r: 0.08, pos: [0, 0.08, 0], look: mat(0xf4f1ea, 0.25), scale: [1, 0.85, 1] },
      { kind: 'cyl', rt: 0.012, rb: 0.022, h: 0.1, pos: [0.1, 0.1, 0], rot: [0, 0, -0.8], look: mat(0xf4f1ea, 0.25), noPhys: true },
      { kind: 'sphere', r: 0.02, pos: [0, 0.16, 0], look: 0xb8232f, noPhys: true },
    ],
    [2.7, dt, -2.4],
    0.07,
    0.6,
    { value: 70, fragile: 3.2 },
  );

  // Chairs around the dining table.
  for (const [x, z, rot] of [
    [1.8, -3.2, 0],
    [2.6, -3.2, 0],
    [1.8, -1.8, Math.PI],
    [2.6, -1.8, Math.PI],
  ] as const) {
    const c = 0x8b5a2b;
    b.addDynamic(
      'chair',
      [
        { kind: 'box', size: [0.44, 0.04, 0.44], pos: [0, 0.45, 0], look: c },
        { kind: 'box', size: [0.04, 0.43, 0.04], pos: [-0.19, 0.215, -0.19], look: c },
        { kind: 'box', size: [0.04, 0.43, 0.04], pos: [0.19, 0.215, -0.19], look: c },
        { kind: 'box', size: [0.04, 0.43, 0.04], pos: [-0.19, 0.215, 0.19], look: c },
        { kind: 'box', size: [0.04, 0.43, 0.04], pos: [0.19, 0.215, 0.19], look: c },
        { kind: 'box', size: [0.44, 0.5, 0.04], pos: [0, 0.72, -0.2], look: c },
      ],
      [x, 0, z],
      0.4,
      3,
      { value: 40, rotY: rot },
    );
  }

  // Bookshelf.
  const shelfTops = [0.03, 0.515, 1.015, 1.515];
  shelfTops.forEach((y, level) => {
    let z = 0.55;
    const end = level === 0 ? 2.05 : 1.7;
    while (z < end) {
      const t = 0.035 + r() * 0.035;
      const h = 0.2 + r() * 0.13;
      const dep = 0.18 + r() * 0.08;
      if (z + t > end) break;
      box('book', [dep, h, t], 5.97 - dep / 2, y + 0.002, z + t / 2, book(), 0.35, 6);
      z += t + 0.004;
    }
  });
  b.addDynamic(
    'plant',
    [
      { kind: 'cyl', rt: 0.07, rb: 0.05, h: 0.12, pos: [0, 0.06, 0], look: 0xb5552b },
      { kind: 'sphere', r: 0.09, pos: [0, 0.17, 0], look: 0x2f7a3a, noPhys: true },
    ],
    [5.8, 0.516, 1.88],
    0.06,
    0.5,
    { value: 40, fragile: 3.0 },
  );
  ball('crystal ball', 5.8, 1.016, 1.88, 0.06, glassMat, 70, 3.0, 0.3);
  mug(5.8, 1.516, 1.88, 0x2e6da4);
  box('photo', [0.03, 0.22, 0.17], 5.85, 2.031, 0.85, 0xc9a227, 0.2, 25, 0, 3.4);
  b.addDynamic(
    'trophy',
    [
      { kind: 'box', size: [0.08, 0.04, 0.08], pos: [0, 0.02, 0], look: 0x2b2b2b },
      { kind: 'cyl', rt: 0.06, rb: 0.02, h: 0.12, pos: [0, 0.1, 0], look: mat(0xd4af37, 0.25, 1) },
    ],
    [5.8, 2.031, 1.35],
    0.06,
    0.4,
    { value: 80, fragile: 3.4 },
  );
  b.addDynamic('vase', [{ kind: 'cyl', rt: 0.04, rb: 0.06, h: 0.22, pos: [0, 0.11, 0], look: mat(0x7a3f8f, 0.2) }], [5.8, 2.031, 1.8], 0.09, 0.4, {
    value: 60,
    fragile: 3.0,
  });

  // Kitchen counter, surface 0.94.
  const kt = 0.941;
  for (let i = 0; i < 6; i++) plate(0.95, kt + i * 0.0185, 4.62, 0xf4f1ea);
  [0xc9e2d0, 0xf0d9b5, 0xd7c2e8].forEach((tint, i) => {
    b.addDynamic(
      'jar',
      [
        { kind: 'cyl', rt: 0.05, rb: 0.05, h: 0.14, pos: [0, 0.07, 0], look: new THREE.MeshStandardMaterial({ color: tint, roughness: 0.1, transparent: true, opacity: 0.7 }) },
        { kind: 'cyl', rt: 0.052, rb: 0.052, h: 0.025, pos: [0, 0.152, 0], look: 0x6b4423, noPhys: true },
      ],
      [1.5 + i * 0.13, kt, 4.75],
      0.07,
      0.4,
      { value: 30, fragile: 3.0 },
    );
  });
  b.addDynamic('fruit bowl', [{ kind: 'cyl', rt: 0.14, rb: 0.08, h: 0.08, pos: [0, 0.04, 0], look: 0x8b5a2b }], [2.4, kt, 4.62], 0.04, 0.6, {
    value: 20,
  });
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    ball(i % 2 ? 'apple' : 'orange', 2.4 + Math.cos(a) * 0.07, kt + 0.081, 4.62 + Math.sin(a) * 0.07, 0.038, i % 2 ? 0xb8232f : 0xf08a24, 5, 0, 0.15);
  }
  b.addDynamic(
    'pot',
    [
      { kind: 'cyl', rt: 0.12, rb: 0.12, h: 0.14, pos: [0, 0.07, 0], look: mat(0x9aa0a6, 0.3, 0.9) },
      { kind: 'cyl', rt: 0.125, rb: 0.125, h: 0.015, pos: [0, 0.147, 0], look: mat(0x9aa0a6, 0.3, 0.9) },
    ],
    [3.0, kt, 4.65],
    0.07,
    1,
    { value: 20 },
  );
  b.addDynamic(
    'gingerbread house',
    [
      { kind: 'box', size: [0.2, 0.14, 0.16], pos: [0, 0.07, 0], look: 0xa0622d },
      { kind: 'box', size: [0.22, 0.015, 0.12], pos: [0, 0.18, -0.04], rot: [0.75, 0, 0], look: 0xfaf6ef, noPhys: true },
      { kind: 'box', size: [0.22, 0.015, 0.12], pos: [0, 0.18, 0.04], rot: [-0.75, 0, 0], look: 0xfaf6ef, noPhys: true },
      { kind: 'box', size: [0.05, 0.07, 0.005], pos: [0, 0.035, 0.081], look: 0xb8232f, noPhys: true },
    ],
    [3.6, kt, 4.62],
    0.07,
    0.5,
    { value: 120, fragile: 2.8 },
  );
  for (const x of [4.05, 4.18]) {
    b.addDynamic(
      'bottle',
      [
        { kind: 'cyl', rt: 0.035, rb: 0.035, h: 0.22, pos: [0, 0.11, 0], look: mat(0x1d4d2b, 0.15) },
        { kind: 'cyl', rt: 0.014, rb: 0.03, h: 0.09, pos: [0, 0.265, 0], look: mat(0x1d4d2b, 0.15) },
      ],
      [x, kt, 4.75],
      0.1,
      0.6,
      { value: 50, fragile: 3.0 },
    );
  }
  box('coffee maker', [0.22, 0.32, 0.22], 4.65, kt, 4.75, 0x2b2b2b, 2, 40);
  box('cereal', [0.2, 0.28, 0.07], 5.5, 1.901, 4.7, 0xe2ab2f, 0.3, 20, 0.2);
  box('cereal', [0.18, 0.25, 0.07], 5.75, 1.901, 4.55, 0x2e6da4, 0.3, 20, -0.3);

  // Christmas tree, with ornaments that fly off when it tips.
  const needles = mat(0x1e5a32, 0.9);
  const tree = b.addDynamic(
    'Christmas tree',
    [
      { kind: 'box', size: [0.4, 0.1, 0.4], pos: [0, 0.05, 0], look: 0xb8232f },
      { kind: 'cyl', rt: 0.06, rb: 0.06, h: 0.2, pos: [0, 0.15, 0], look: 0x5b3a22 },
      { kind: 'cyl', rt: 0.02, rb: 0.65, h: 0.7, pos: [0, 0.55, 0], look: needles },
      { kind: 'cyl', rt: 0.02, rb: 0.5, h: 0.6, pos: [0, 1.0, 0], look: needles },
      { kind: 'cyl', rt: 0.02, rb: 0.33, h: 0.5, pos: [0, 1.4, 0], look: needles },
    ],
    [-4.8, 0, 3.8],
    0.55,
    4,
    { value: 300 },
  );
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.08), glow(0xffd84a, 3));
  star.position.set(0, 1.7 - 0.55, 0);
  tree.obj.add(star);
  const tiers: [number, number, number][] = [
    [0.2, 0.7, 0.65],
    [0.7, 0.6, 0.5],
    [1.15, 0.5, 0.33],
  ];
  const ornamentColors = [0xb8232f, 0xe2ab2f, 0x2e6da4, 0xd8d8d8, 0x8e44ad];
  tree.ornaments = [];
  for (const [y0, h, rb] of tiers) {
    for (let i = 0; i < 9; i++) {
      const f = 0.1 + r() * 0.55;
      const a = r() * Math.PI * 2;
      const rad = rb * (1 - f) + 0.02;
      const color = ornamentColors[Math.floor(r() * ornamentColors.length)] ?? 0xb8232f;
      const o = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 8), mat(color, 0.15, 0.6));
      o.position.set(Math.cos(a) * rad, y0 + f * h - 0.55, Math.sin(a) * rad);
      o.castShadow = true;
      tree.obj.add(o);
      tree.ornaments.push(o);
    }
    for (let i = 0; i < 14; i++) {
      const f = r() * 0.85;
      const a = r() * Math.PI * 2;
      const rad = rb * (1 - f) + 0.01;
      const colors = [0xffd84a, 0xff5a4a, 0x7ad7ff, 0x9cff7a];
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.015, 6, 4), glow(colors[i % 4] ?? 0xffd84a, 4));
      l.position.set(Math.cos(a) * rad, y0 + f * h - 0.55, Math.sin(a) * rad);
      tree.obj.add(l);
    }
  }
  // Presents.
  const presents: [V3, number, number, number, number][] = [
    [[0.32, 0.2, 0.26], -4.2, 3.3, 0x2e6da4, 0.3],
    [[0.24, 0.24, 0.24], -4.55, 3.05, 0xb8232f, -0.2],
    [[0.36, 0.14, 0.3], -5.3, 3.2, 0x2f7a3a, 0.5],
    [[0.2, 0.3, 0.2], -4.15, 3.95, 0xe2ab2f, 0.1],
  ];
  for (const [size, x, z, c, rot] of presents) {
    b.addDynamic(
      'present',
      [
        { kind: 'box', size, pos: [0, size[1] / 2, 0], look: c },
        { kind: 'box', size: [size[0] + 0.004, size[1] + 0.004, 0.04], pos: [0, size[1] / 2, 0], look: 0xf3ead8, noPhys: true },
        { kind: 'box', size: [0.04, size[1] + 0.004, size[2] + 0.004], pos: [0, size[1] / 2, 0], look: 0xf3ead8, noPhys: true },
      ],
      [x, 0, z],
      size[1] / 2,
      0.5,
      { value: 25, rotY: rot },
    );
  }

  // Cardboard box pyramid.
  const cb = 0.38;
  const cardboard = 0xc49a6c;
  for (let row = 0; row < 4; row++) {
    const n = 4 - row;
    for (let i = 0; i < n; i++) {
      const z = 1.0 + (i - (n - 1) / 2) * (cb + 0.01);
      box('box', [cb, cb, cb], 3.4, row * (cb + 0.002), z, cardboard, 0.6, 15);
    }
  }

  // Toilet paper pyramid.
  for (let row = 0; row < 4; row++) {
    const n = 4 - row;
    for (let i = 0; i < n; i++) {
      const x = -0.8 + (i - (n - 1) / 2) * 0.112;
      const roll = b.addDynamic('toilet roll', [{ kind: 'cyl', rt: 0.055, rb: 0.055, h: 0.1, pos: [0, 0.05, 0], look: 0xfbfbf6 }], [x, row * 0.1005, 3.6], 0.05, 0.1, {
        value: 8,
      });
      // A pyramid of cylinders is not stable on its own: it waits, asleep, for the cat.
      roll.body.sleep();
    }
  }

  // Yarn balls.
  ball('yarn ball', 0.7, 0, 1.2, 0.07, 0xb8232f, 5);
  ball('yarn ball', -0.6, 0, 1.6, 0.07, 0x2e6da4, 5);
  ball('yarn ball', 1.4, 0, -0.6, 0.07, 0xe2ab2f, 5);

  // Floor plant.
  b.addDynamic(
    'big plant',
    [
      { kind: 'cyl', rt: 0.2, rb: 0.15, h: 0.35, pos: [0, 0.175, 0], look: 0xb5552b },
      { kind: 'sphere', r: 0.3, pos: [0, 0.6, 0], look: 0x2f7a3a, noPhys: true, scale: [1, 1.3, 1] },
      { kind: 'sphere', r: 0.2, pos: [0.15, 0.85, 0.05], look: 0x3d8f45, noPhys: true },
    ],
    [5.3, 0, -4.4],
    0.3,
    3,
    { value: 40 },
  );
}

export function detachOrnaments(b: Builder, tree: Prop): Prop[] {
  const out: Prop[] = [];
  const v = tree.body.velocity;
  for (const o of tree.ornaments ?? []) {
    const p = new THREE.Vector3();
    o.getWorldPosition(p);
    tree.obj.remove(o);
    const m = o.material as THREE.Material;
    const prop = b.addDynamic('ornament', [{ kind: 'sphere', r: 0.04, pos: [0, 0.04, 0], look: m }], [p.x, p.y - 0.04, p.z], 0.04, 0.05, {
      value: 15,
      fragile: 2.6,
      damping: 0.1,
    });
    prop.body.velocity.set(v.x + (Math.random() - 0.5) * 2, v.y + Math.random() * 1.5, v.z + (Math.random() - 0.5) * 2);
    out.push(prop);
  }
  tree.ornaments = [];
  return out;
}
