import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildUnitGeometry, PRIMITIVES, type Primitive } from '../src/kidcad/geometry';

/** Welds vertices on a grid and counts how often each undirected edge is used. Closed meshes use every edge exactly twice. */
function openEdgeCount(geo: THREE.BufferGeometry): number {
  const flat = geo.toNonIndexed().attributes.position!.array as Float32Array;
  const key = (i: number) => [flat[i], flat[i + 1], flat[i + 2]].map((v) => Math.round(v! * 1e4)).join(',');
  const edges = new Map<string, number>();
  for (let t = 0; t < flat.length; t += 9) {
    const a = new THREE.Vector3(flat[t]!, flat[t + 1]!, flat[t + 2]!);
    const b = new THREE.Vector3(flat[t + 3]!, flat[t + 4]!, flat[t + 5]!);
    const c = new THREE.Vector3(flat[t + 6]!, flat[t + 7]!, flat[t + 8]!);
    if (new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() < 1e-9) continue; // degenerate (sphere poles)
    const k = [key(t), key(t + 3), key(t + 6)];
    for (let i = 0; i < 3; i++) {
      const e = [k[i], k[(i + 1) % 3]].sort().join('|');
      edges.set(e, (edges.get(e) ?? 0) + 1);
    }
  }
  return [...edges.values()].filter((n) => n !== 2).length;
}

describe('KidCAD primitives', () => {
  it.each(PRIMITIVES)('%s is a closed, watertight mesh', (shape: Primitive) => {
    expect(openEdgeCount(buildUnitGeometry(shape))).toBe(0);
  });

  it.each(PRIMITIVES)('%s fills a 1×1×1 unit box', (shape: Primitive) => {
    const geo = buildUnitGeometry(shape);
    geo.computeBoundingBox();
    const size = geo.boundingBox!.getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(1, 1);
    expect(size.y).toBeCloseTo(1, 1);
    expect(size.z).toBeCloseTo(1, 1);
    const c = geo.boundingBox!.getCenter(new THREE.Vector3());
    expect(Math.abs(c.y)).toBeLessThan(0.01);
  });

  it('dome has its flat base closed (the prototype left it open)', () => {
    const geo = buildUnitGeometry('dome');
    const pos = geo.attributes.position!;
    let atBase = 0;
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getY(i) + 0.5) < 1e-5) atBase++;
    expect(atBase).toBeGreaterThan(32);
    expect(openEdgeCount(geo)).toBe(0);
  });
});
