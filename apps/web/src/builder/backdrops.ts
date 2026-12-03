import * as THREE from 'three';

/**
 * Scenery behind the figure. Lives in the viewer only: it is never part of the
 * `character` group, so the exported STL and the teacher thumbnails never include it.
 */
export const BACKDROPS = ['plain', 'snowy', 'christmas', 'night', 'lights'] as const;
export type BackdropId = (typeof BACKDROPS)[number];

export const DEFAULT_FOG = 0xe0f2fe;

export interface Backdrop {
  group: THREE.Group;
  background: THREE.Color | THREE.Texture | null;
  fog: number;
  update?: (seconds: number) => void;
  textures: THREE.Texture[];
}

function gradient(top: string, bottom: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const basic = (color: number) => new THREE.MeshBasicMaterial({ color });
const lit = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.6 });

function scatter(count: number, seed: number, spread: (i: number, rnd: () => number) => [number, number, number]): Float32Array {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) out.set(spread(i, rnd), i * 3);
  return out;
}

function points(positions: Float32Array, size: number, color: number, opacity = 1): THREE.Points {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({ color, size, sizeAttenuation: true, transparent: opacity < 1, opacity, depthWrite: false });
  return new THREE.Points(geo, mat);
}

function pine(group: THREE.Group, x: number, z: number, scale: number, leaf: number): void {
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 0.8, 10), lit(0x78350f));
  trunk.position.set(x, 0.4 * scale, z);
  group.add(trunk);
  for (const [r, h, y] of [[1.3, 1.6, 1.3], [1.0, 1.4, 2.2], [0.7, 1.2, 3.0]] as const) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r * scale, h * scale, 14), lit(leaf));
    cone.position.set(x, y * scale, z);
    group.add(cone);
  }
}

function snowy(): Backdrop {
  const group = new THREE.Group();
  const textures = [gradient('#bfdbfe', '#f0f9ff')];
  // Snowdrifts behind the stage
  for (const [x, y, z, r] of [[-7, -0.6, -6, 3.2], [6.5, -0.7, -5, 3.6], [0, -0.9, -9, 4.5], [-2.5, -0.9, -7.5, 2.4]] as const) {
    const drift = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 12), lit(0xffffff));
    drift.position.set(x, y, z);
    drift.scale.set(1, 0.45, 1);
    drift.receiveShadow = true;
    group.add(drift);
  }
  pine(group, -5.4, -3.5, 1.1, 0x166534);
  pine(group, 5.6, -2.5, 1.0, 0x15803d);
  // Falling snow, animated in update()
  const count = 260;
  const start = scatter(count, 7, (_i, rnd) => [(rnd() - 0.5) * 22, rnd() * 14, (rnd() - 0.5) * 12 - 1]);
  const flakes = points(start, 0.16, 0xffffff, 0.9);
  group.add(flakes);
  const speeds = scatter(count, 11, (_i, rnd) => [0, 0.6 + rnd() * 0.7, 0]);
  const pos = (flakes.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
  return {
    group,
    background: textures[0]!,
    fog: 0xdbeafe,
    textures,
    update(seconds) {
      // Deterministic per-frame drift; `seconds` is the frame delta
      for (let i = 0; i < count; i++) {
        pos[i * 3 + 1]! -= speeds[i * 3 + 1]! * seconds;
        pos[i * 3]! += Math.sin(i + pos[i * 3 + 1]!) * 0.2 * seconds;
        if (pos[i * 3 + 1]! < 0) pos[i * 3 + 1] = 14;
      }
      (flakes.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}

function christmas(): Backdrop {
  const group = new THREE.Group();
  const textures = [gradient('#0f3d2e', '#4a1d1d')];

  // Fireplace with a glowing fire
  const fp = new THREE.Mesh(box(3.2, 2.6, 1.2), lit(0x78350f));
  fp.position.set(-4.4, 1.3, -5);
  group.add(fp);
  const fire = new THREE.Mesh(box(1.9, 1.2, 0.1), basic(0xfb923c));
  fire.position.set(-4.4, 0.9, -4.36);
  group.add(fire);
  const mantle = new THREE.Mesh(box(3.7, 0.25, 1.5), lit(0x451a03));
  mantle.position.set(-4.4, 2.75, -5);
  group.add(mantle);
  const stocking = new THREE.Mesh(box(0.5, 0.9, 0.18), lit(0xdc2626));
  stocking.position.set(-5.2, 2.2, -4.4);
  group.add(stocking);

  // Christmas tree with ornaments and a star
  const tx = 4.6;
  const tz = -5;
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 0.8, 10), lit(0x78350f));
  trunk.position.set(tx, 0.4, tz);
  group.add(trunk);
  for (const [r, h, y] of [[2.1, 2.2, 1.8], [1.7, 2.1, 3.1], [1.2, 2.0, 4.3]] as const) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 16), lit(0x15803d));
    cone.position.set(tx, y, tz);
    group.add(cone);
  }
  const ornamentColors = [0xef4444, 0xfacc15, 0x38bdf8, 0xf472b6];
  [[-0.9, 1.5], [0.8, 1.7], [0, 2.7], [-0.6, 3.6], [0.6, 3.9], [0.1, 4.8]].forEach(([ox, oy], i) => {
    const o = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), basic(ornamentColors[i % ornamentColors.length]!));
    o.position.set(tx + ox, oy, tz + 1.1);
    group.add(o);
  });
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.4, 0), basic(0xfde047));
  star.position.set(tx, 5.5, tz);
  group.add(star);

  // Presents
  const presents: [number, number, number, number, number][] = [
    [3.2, 0.5, -3.2, 1.1, 0xdc2626],
    [2.4, 0.35, -3.4, 0.7, 0xfacc15],
    [-2.9, 0.4, -2.8, 0.8, 0x0ea5e9],
  ];
  for (const [x, y, z, s, color] of presents) {
    const p = new THREE.Mesh(box(s, s * 0.9, s), lit(color));
    p.position.set(x, y, z);
    group.add(p);
    const ribbon = new THREE.Mesh(box(s * 1.04, s * 0.92, s * 0.18), basic(0xfef3c7));
    ribbon.position.set(x, y, z);
    group.add(ribbon);
    const ribbon2 = new THREE.Mesh(box(s * 0.18, s * 0.92, s * 1.04), basic(0xfef3c7));
    ribbon2.position.set(x, y, z);
    group.add(ribbon2);
  }
  return { group, background: textures[0]!, fog: 0x3b1d1d, textures };
}

function night(): Backdrop {
  const group = new THREE.Group();
  const stars = points(scatter(420, 3, (_i, rnd) => {
    const a = rnd() * Math.PI * 2;
    const y = rnd() * 0.9 + 0.1;
    const r = 45 + rnd() * 20;
    return [Math.cos(a) * r * Math.sqrt(1 - y * y), y * r, -Math.sin(a) * r * Math.sqrt(1 - y * y) - 10];
  }), 0.35, 0xffffff, 0.9);
  group.add(stars);
  const moon = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 18), basic(0xfef9c3));
  moon.position.set(-6.5, 9, -12);
  group.add(moon);
  pine(group, -4.8, -4, 1.2, 0x14532d);
  pine(group, 5.2, -3.5, 1.35, 0x166534);
  pine(group, 7.8, -6, 1.6, 0x14532d);
  return { group, background: new THREE.Color(0x0b1026), fog: 0x0b1026, textures: [] };
}

function lights(): Backdrop {
  const group = new THREE.Group();
  const textures = [gradient('#1e1b4b', '#312e81')];
  // Two poles and a sagging string of fairy lights behind the figure
  for (const x of [-7.5, 7.5]) {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 9, 8), lit(0x64748b));
    pole.position.set(x, 4.5, -6.5);
    group.add(pole);
  }
  const colors = [0xef4444, 0xfacc15, 0x4ade80, 0x38bdf8, 0xf472b6];
  const bulbs = 26;
  for (let i = 0; i < bulbs; i++) {
    const t = i / (bulbs - 1);
    const x = -7.5 + t * 15;
    const y = 8.6 - Math.sin(t * Math.PI) * 2.2;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), basic(colors[i % colors.length]!));
    bulb.position.set(x, y, -6.5);
    group.add(bulb);
  }
  // Warm ring of lights around the stage edge
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), basic(colors[i % colors.length]!));
    bulb.position.set(Math.cos(a) * 6.1, 0.2, Math.sin(a) * 6.1);
    group.add(bulb);
  }
  return { group, background: textures[0]!, fog: 0x2e2a6b, textures };
}

export function buildBackdrop(id: BackdropId): Backdrop {
  switch (id) {
    case 'snowy': return snowy();
    case 'christmas': return christmas();
    case 'night': return night();
    case 'lights': return lights();
    default: return { group: new THREE.Group(), background: null, fog: DEFAULT_FOG, textures: [] };
  }
}
