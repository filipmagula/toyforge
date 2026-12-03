import * as THREE from 'three';
import { primitiveTriangles, type Primitive } from './geometry';
import { polygonsFromTriangles, subtract, union, type Polygon } from './csg';

export type Vec3 = [number, number, number];

/** One node of the scene tree. Groups hold children whose transforms are relative to the group. */
export interface SceneNode {
  id: string;
  shape: Primitive | 'custom' | 'group';
  position: Vec3;
  scale: Vec3;
  rotation: Vec3;
  color: string;
  hole: boolean;
  children?: SceneNode[];
  /** Only for `custom` (merged or cut) shapes: triangles in unit-box space, 9 numbers each. */
  triangles?: number[];
}

/** A leaf shape placed in world space. */
export interface Piece {
  /** World-space triangle positions, 9 numbers per triangle. */
  tris: Float32Array;
  /** True when the piece is a hole (its own flag or an ancestor group's). */
  hole: boolean;
  color: string;
  /** Top-level node the piece belongs to. */
  rootId: string;
}

/** The orientation used for a node's rotation (XYZ Euler, as stored in the recipe). */
export function quatOf(rotation: Vec3): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rotation[0], rotation[1], rotation[2], 'XYZ'));
}

export function localMatrix(n: Pick<SceneNode, 'position' | 'scale' | 'rotation'>): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(...n.position),
    quatOf(n.rotation),
    new THREE.Vector3(...n.scale),
  );
}

/**
 * A node's own axes: where its centre is in the world, which way its local X/Y/Z point,
 * and how big it is along those axes. Handles and resizing work in this frame, so a
 * rotated shape is stretched along its own faces rather than the world's.
 */
export interface NodeFrame {
  center: THREE.Vector3;
  quat: THREE.Quaternion;
  size: THREE.Vector3;
}

export function nodeFrame(n: SceneNode): NodeFrame {
  const quat = quatOf(n.rotation);
  const inv = quat.clone().invert();
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const p of pieces([n])) {
    for (let i = 0; i < p.tris.length; i += 3) box.expandByPoint(v.set(p.tris[i]!, p.tris[i + 1]!, p.tris[i + 2]!).applyQuaternion(inv));
  }
  if (box.isEmpty()) return { center: new THREE.Vector3(...n.position), quat, size: new THREE.Vector3(...n.scale) };
  const centre = box.getCenter(new THREE.Vector3()).applyQuaternion(quat);
  return { center: centre, quat, size: box.getSize(new THREE.Vector3()) };
}

function transformTriangles(src: ArrayLike<number>, m: THREE.Matrix4): Float32Array {
  const out = new Float32Array(src.length);
  const v = new THREE.Vector3();
  for (let i = 0; i < src.length; i += 3) {
    v.set(src[i]!, src[i + 1]!, src[i + 2]!).applyMatrix4(m);
    out[i] = v.x;
    out[i + 1] = v.y;
    out[i + 2] = v.z;
  }
  return out;
}

/** Every leaf shape of `nodes` in world space. Group transforms and hole flags are inherited. */
export function pieces(nodes: SceneNode[], parent = new THREE.Matrix4(), inheritedHole = false, rootId?: string, out: Piece[] = []): Piece[] {
  for (const n of nodes) {
    const m = parent.clone().multiply(localMatrix(n));
    const hole = inheritedHole || n.hole;
    const root = rootId ?? n.id;
    if (n.shape === 'group') {
      pieces(n.children ?? [], m, hole, root, out);
      continue;
    }
    const local = n.shape === 'custom' ? new Float32Array(n.triangles ?? []) : primitiveTriangles(n.shape);
    out.push({ tris: transformTriangles(local, m), hole, color: n.color, rootId: root });
  }
  return out;
}

export function boundsOf(tris: ArrayLike<number>, box = new THREE.Box3()): THREE.Box3 {
  const v = new THREE.Vector3();
  for (let i = 0; i < tris.length; i += 3) box.expandByPoint(v.set(tris[i]!, tris[i + 1]!, tris[i + 2]!));
  return box;
}

/** Tight world-space box around a set of top-level nodes (empty box if there are none). */
export function boundsOfNodes(nodes: SceneNode[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const p of pieces(nodes)) boundsOf(p.tris, box);
  return box;
}

/**
 * The printable solid for a set of pieces: every solid piece with every hole cut out of it.
 * Solids may overlap each other (slicers print multi-body STLs), so they are not unioned.
 */
export function bakeSolid(all: Piece[]): Polygon[] {
  const holes = all.filter((p) => p.hole).map((p) => ({ box: boundsOf(p.tris), polys: polygonsFromTriangles(p.tris) }));
  const out: Polygon[] = [];
  for (const solid of all.filter((p) => !p.hole)) {
    const box = boundsOf(solid.tris);
    let polys = polygonsFromTriangles(solid.tris);
    for (const hole of holes) {
      if (!polys.length) break;
      if (!hole.box.intersectsBox(box)) continue;
      polys = subtract(polys, hole.polys);
    }
    out.push(...polys);
  }
  return out;
}

/** Joins the solids among `all` and cuts their holes: the result of the Merge / Cut button. */
export function mergePieces(all: Piece[]): Polygon[] {
  const solids = all.filter((p) => !p.hole);
  if (!solids.length) return [];
  let joined = polygonsFromTriangles(solids[0]!.tris);
  for (const s of solids.slice(1)) joined = union(joined, polygonsFromTriangles(s.tris));
  const holes = all.filter((p) => p.hole);
  for (const h of holes) {
    if (!joined.length) break;
    joined = subtract(joined, polygonsFromTriangles(h.tris));
  }
  return joined;
}

