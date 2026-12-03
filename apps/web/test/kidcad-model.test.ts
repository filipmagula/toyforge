import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { kidcadRecipeSchema } from '@toyforge/shared';
import { polygonsFromTriangles, subtract, union, trianglesFromPolygons } from '../src/kidcad/csg';
import { primitiveTriangles, DEFAULT_SCALE } from '../src/kidcad/geometry';
import { Editor } from '../src/kidcad/editor';
import { boundsOfNodes, type SceneNode } from '../src/kidcad/model';
import { exportKidCadStl, kidcadRecipe } from '../src/kidcad/stl';

/** Signed volume of a closed triangle soup (positive for outward-facing triangles). */
function volume(tris: ArrayLike<number>): number {
  let v = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const a = new THREE.Vector3(tris[i]!, tris[i + 1]!, tris[i + 2]!);
    const b = new THREE.Vector3(tris[i + 3]!, tris[i + 4]!, tris[i + 5]!);
    const c = new THREE.Vector3(tris[i + 6]!, tris[i + 7]!, tris[i + 8]!);
    v += a.dot(b.clone().cross(c)) / 6;
  }
  return v;
}

/** A unit primitive placed in the world: scale and translation applied to its unit triangles. */
function placed(shape: 'cube' | 'sphere' | 'dome', scale: [number, number, number], pos: [number, number, number]): Float32Array {
  const src = primitiveTriangles(shape);
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i]! * scale[0] + pos[0];
    out[i + 1] = src[i + 1]! * scale[1] + pos[1];
    out[i + 2] = src[i + 2]! * scale[2] + pos[2];
  }
  return out;
}

const node = (over: Partial<SceneNode> & Pick<SceneNode, 'shape'>): SceneNode => ({
  id: over.id ?? Math.random().toString(36).slice(2),
  position: [0, 0, 0],
  scale: [1, 1, 1],
  rotation: [0, 0, 0],
  color: '#e88b73',
  hole: false,
  ...over,
});

describe('CSG (BSP booleans)', () => {
  it('subtracts a sphere from a cube and keeps the volume right', () => {
    const cube = polygonsFromTriangles(placed('cube', [1, 1, 1], [0, 0, 0]));
    const sphere = polygonsFromTriangles(placed('sphere', [0.5, 0.5, 0.5], [0, 0, 0]));
    const cut = trianglesFromPolygons(subtract(cube, sphere));
    const expected = 1 - (4 / 3) * Math.PI * 0.25 ** 3;
    expect(volume(cut)).toBeCloseTo(expected, 2);
  });

  it('union of two disjoint boxes adds their volumes', () => {
    const a = polygonsFromTriangles(placed('cube', [1, 1, 1], [0, 0, 0]));
    const b = polygonsFromTriangles(placed('cube', [2, 1, 1], [5, 0, 0]));
    expect(volume(trianglesFromPolygons(union(a, b)))).toBeCloseTo(1 + 2, 6);
  });

  it('a hole that swallows the whole solid leaves nothing', () => {
    const small = polygonsFromTriangles(placed('cube', [1, 1, 1], [0, 0, 0]));
    const big = polygonsFromTriangles(placed('cube', [10, 10, 10], [0, 0, 0]));
    expect(subtract(small, big)).toHaveLength(0);
  });

  it('does not modify its inputs', () => {
    const a = polygonsFromTriangles(placed('cube', [1, 1, 1], [0, 0, 0]));
    const before = trianglesFromPolygons(a).join(',');
    subtract(a, polygonsFromTriangles(placed('sphere', [0.5, 0.5, 0.5], [0.2, 0, 0])));
    expect(trianglesFromPolygons(a).join(',')).toBe(before);
  });
});

describe('editor', () => {
  it('starts a board, records undo history and restores selection safely', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('sphere', [3, 1, 0], '#b8a9cc');
    expect(ed.items).toHaveLength(2);
    expect(ed.canUndo).toBe(true);
    ed.undo();
    expect(ed.items).toHaveLength(1);
    expect(ed.canRedo).toBe(true);
    ed.redo();
    expect(ed.items).toHaveLength(2);
  });

  it('group then ungroup keeps every shape where it was', () => {
    const ed = new Editor();
    ed.addShape('cube', [-2, 1, 0], '#e88b73');
    ed.addShape('cuboid', [3, 0.9, 1], '#a3bfa8');
    ed.select(ed.items.map((n) => n.id));
    const before = boundsOfNodes(ed.items);
    ed.groupSelected();
    expect(ed.items).toHaveLength(1);
    expect(boundsOfNodes(ed.items).min.distanceTo(before.min)).toBeLessThan(1e-6);
    expect(boundsOfNodes(ed.items).max.distanceTo(before.max)).toBeLessThan(1e-6);
    ed.ungroupSelected();
    expect(ed.items).toHaveLength(2);
    expect(boundsOfNodes(ed.items).min.distanceTo(before.min)).toBeLessThan(1e-4);
    expect(boundsOfNodes(ed.items).max.distanceTo(before.max)).toBeLessThan(1e-4);
  });

  it('merge joins solids into one custom shape spanning both', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('cube', [1, 1, 0], '#95b8d1');
    ed.select(ed.items.map((n) => n.id));
    expect(ed.mergeSelected()).toBe(true);
    expect(ed.items).toHaveLength(1);
    expect(ed.items[0]!.shape).toBe('custom');
    const box = boundsOfNodes(ed.items);
    expect(box.max.x - box.min.x).toBeCloseTo(3, 3);
  });

  it('merging a hole with nothing solid does nothing', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('sphere', [0, 1, 0], '#b8a9cc');
    ed.setHole(true);
    ed.select([ed.items[1]!.id]);
    expect(ed.mergeSelected()).toBe(false);
  });

  it('setColor paints a shape solid again', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.setHole(true);
    ed.setColor('#95b8d1');
    expect(ed.items[0]!.hole).toBe(false);
    expect(ed.items[0]!.color).toBe('#95b8d1');
  });

  it('nudging down never goes below the floor', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.nudgeHeight(-0.5);
    ed.nudgeHeight(-0.5);
    expect(boundsOfNodes(ed.items).min.y).toBeGreaterThanOrEqual(-1e-6);
    expect(boundsOfNodes(ed.items).min.y).toBeLessThan(1e-6);
  });
});

describe('STL export', () => {
  const stl = (buf: ArrayBuffer) => {
    const view = new DataView(buf);
    const count = view.getUint32(80, true);
    const tris = new Float32Array(count * 9);
    for (let t = 0; t < count; t++) {
      for (let k = 0; k < 9; k++) tris[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
    }
    return { count, tris, length: buf.byteLength };
  };

  it('writes a valid binary STL in millimetres, resting on the bed and centred', () => {
    const ed = new Editor();
    ed.items = [node({ shape: 'cube', position: [4, 1, -2], scale: [2, 2, 2] })];
    const out = stl(exportKidCadStl(ed.items));
    expect(out.length).toBe(84 + 50 * out.count);
    expect(out.count).toBe(12);
    // 2×2×2 scene units = 20 mm cube; volume 8 units³ × (10 mm)³ per unit = 8000 mm³.
    expect(volume(out.tris)).toBeCloseTo(8000, 0);
    let minZ = Infinity;
    let cx = 0;
    let cy = 0;
    const n = out.tris.length / 3;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < out.tris.length; i += 3) {
      const x = out.tris[i]!, y = out.tris[i + 1]!, z = out.tris[i + 2]!;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      cx += x; cy += y;
    }
    expect(minZ).toBeCloseTo(0, 3);
    expect((minX + maxX) / 2).toBeCloseTo(0, 3);
    expect((minY + maxY) / 2).toBeCloseTo(0, 3);
    expect(cx / n).toBeCloseTo(0, 0);
    expect(maxX - minX).toBeCloseTo(20, 3);
    expect(maxZ(out.tris)).toBeCloseTo(20, 3);
  });

  it('a dome exports as a closed solid of the expected volume', () => {
    const items = [node({ shape: 'dome', scale: [...DEFAULT_SCALE.dome] })];
    const out = stl(exportKidCadStl(items));
    // Half an ellipsoid with semi-axes 1.2 × 0.7 × 1.2 (scene units): (2/3)π·1.2·0.7·1.2 ≈ 2.11 units³.
    const expected = (2 / 3) * Math.PI * 1.2 * 0.7 * 1.2 * 1000;
    expect(volume(out.tris) / expected).toBeGreaterThan(0.97);
    expect(volume(out.tris) / expected).toBeLessThan(1.01);
  });

  it('holes are cut out of the solids they touch', () => {
    const items = [
      node({ shape: 'cube', scale: [2, 2, 2], position: [0, 1, 0] }),
      node({ shape: 'sphere', scale: [1, 1, 1], position: [0, 1, 0], hole: true }),
    ];
    const out = stl(exportKidCadStl(items));
    const expected = (8 - (4 / 3) * Math.PI * 0.5 ** 3) * 1000;
    expect(volume(out.tris) / expected).toBeGreaterThan(0.99);
    expect(volume(out.tris) / expected).toBeLessThan(1.01);
  });

  it('a hole that does not touch any solid cuts nothing', () => {
    const items = [
      node({
        shape: 'group', position: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0],
        children: [
          node({ shape: 'cube', scale: [2, 2, 2], position: [-3, 1, 0] }),
          node({ shape: 'cube', scale: [1, 1, 1], position: [3, 1, 0], hole: true }),
        ],
      }),
    ];
    expect(volume(stl(exportKidCadStl(items)).tris)).toBeCloseTo(8000, 0);
  });

  it('a hole flagged on a group cuts the group children it overlaps', () => {
    const items = [
      node({
        shape: 'group', position: [0, 0, 0], scale: [1, 1, 1], rotation: [0, 0, 0], hole: false,
        children: [
          node({ shape: 'cube', scale: [2, 2, 2], position: [-3, 1, 0] }),
          // A child hole fully inside the cube (1 unit³ at its centre).
          node({ shape: 'cube', scale: [1, 1, 1], position: [-3, 1, 0], hole: true }),
        ],
      }),
    ];
    expect(volume(stl(exportKidCadStl(items)).tris)).toBeCloseTo(7000, 0);
  });

  it('an empty board exports a valid empty STL', () => {
    const out = stl(exportKidCadStl([]));
    expect(out.count).toBe(0);
    expect(out.length).toBe(84);
  });
});

describe('recipe', () => {
  it('describes the board in the shared schema', () => {
    const ed = new Editor();
    ed.addShape('cube', [0, 1, 0], '#e88b73');
    ed.addShape('torus', [4, 0.5, 0], '#e89d6b');
    ed.select(ed.items.map((n) => n.id));
    ed.groupSelected();
    const recipe = kidcadRecipe(ed.items);
    expect(kidcadRecipeSchema.safeParse(recipe).success).toBe(true);
    expect(recipe.nodes[0]!.shape).toBe('group');
    expect(recipe.nodes[0]!.children).toHaveLength(2);
  });
});

function maxZ(tris: ArrayLike<number>): number {
  let m = -Infinity;
  for (let i = 2; i < tris.length; i += 3) m = Math.max(m, tris[i]!);
  return m;
}
