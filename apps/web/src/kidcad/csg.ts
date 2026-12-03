import * as THREE from 'three';

/**
 * Boolean solids on triangle soups, using the BSP-tree method (as in csg.js).
 * Used to subtract holes from solids and to join or cut merged shapes.
 * Works in world space; polygons are convex, planar and carry no normals beyond their plane.
 */

const EPS = 1e-4;
const COPLANAR = 0;
const FRONT = 1;
const BACK = 2;
const SPANNING = 3;

class Plane {
  constructor(public normal: THREE.Vector3, public w: number) {}
  clone(): Plane {
    return new Plane(this.normal.clone(), this.w);
  }
  flip(): void {
    this.normal.negate();
    this.w = -this.w;
  }
  splitPolygon(poly: Polygon, coplanarFront: Polygon[], coplanarBack: Polygon[], front: Polygon[], back: Polygon[]): void {
    let polygonType = 0;
    const types: number[] = [];
    for (const v of poly.vertices) {
      const t = this.normal.dot(v) - this.w;
      const type = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
      polygonType |= type;
      types.push(type);
    }
    if (polygonType === COPLANAR) {
      (this.normal.dot(poly.plane.normal) > 0 ? coplanarFront : coplanarBack).push(poly);
    } else if (polygonType === FRONT) {
      front.push(poly);
    } else if (polygonType === BACK) {
      back.push(poly);
    } else {
      const f: THREE.Vector3[] = [];
      const b: THREE.Vector3[] = [];
      const n = poly.vertices.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ti = types[i]!;
        const tj = types[j]!;
        const vi = poly.vertices[i]!;
        const vj = poly.vertices[j]!;
        if (ti !== BACK) f.push(vi);
        if (ti !== FRONT) b.push(ti !== BACK ? vi.clone() : vi);
        if ((ti | tj) === SPANNING) {
          const t = (this.w - this.normal.dot(vi)) / this.normal.dot(new THREE.Vector3().subVectors(vj, vi));
          const v = vi.clone().lerp(vj, t);
          f.push(v);
          b.push(v.clone());
        }
      }
      const pf = makePolygon(f);
      const pb = makePolygon(b);
      if (pf) front.push(pf);
      if (pb) back.push(pb);
    }
  }
}

/** A convex planar polygon. Sliver or degenerate polygons are never constructed (see makePolygon). */
export class Polygon {
  constructor(public vertices: THREE.Vector3[], public plane: Plane) {}
  clone(): Polygon {
    return new Polygon(this.vertices.map((v) => v.clone()), this.plane.clone());
  }
  flip(): void {
    this.vertices.reverse();
    this.plane.flip();
  }
}

function makePolygon(vertices: THREE.Vector3[]): Polygon | null {
  const a = vertices[0];
  const b = vertices[1];
  const c = vertices[2];
  if (!a || !b || !c) return null;
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();
  return new Polygon(vertices, new Plane(n, n.dot(a)));
}

class Node {
  plane: Plane | null = null;
  front: Node | null = null;
  back: Node | null = null;
  polygons: Polygon[] = [];

  constructor(polygons?: Polygon[]) {
    if (polygons && polygons.length) this.build(polygons);
  }

  invert(): void {
    for (const p of this.polygons) p.flip();
    this.plane?.flip();
    this.front?.invert();
    this.back?.invert();
    const temp = this.front;
    this.front = this.back;
    this.back = temp;
  }

  clipPolygons(polygons: Polygon[]): Polygon[] {
    if (!this.plane) return polygons.slice();
    let front: Polygon[] = [];
    let back: Polygon[] = [];
    for (const p of polygons) this.plane.splitPolygon(p, front, back, front, back);
    if (this.front) front = this.front.clipPolygons(front);
    back = this.back ? this.back.clipPolygons(back) : [];
    return front.concat(back);
  }

  clipTo(bsp: Node): void {
    this.polygons = bsp.clipPolygons(this.polygons);
    this.front?.clipTo(bsp);
    this.back?.clipTo(bsp);
  }

  allPolygons(): Polygon[] {
    let out = this.polygons.slice();
    if (this.front) out = out.concat(this.front.allPolygons());
    if (this.back) out = out.concat(this.back.allPolygons());
    return out;
  }

  build(polygons: Polygon[]): void {
    if (!polygons.length) return;
    if (!this.plane) this.plane = polygons[0]!.plane.clone();
    const front: Polygon[] = [];
    const back: Polygon[] = [];
    for (const p of polygons) this.plane.splitPolygon(p, this.polygons, this.polygons, front, back);
    if (front.length) {
      this.front ??= new Node();
      this.front.build(front);
    }
    if (back.length) {
      this.back ??= new Node();
      this.back.build(back);
    }
  }
}

/** Polygons from a flat list of triangle positions (9 floats per triangle). Degenerate triangles are dropped. */
export function polygonsFromTriangles(tris: ArrayLike<number>): Polygon[] {
  const out: Polygon[] = [];
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const p = makePolygon([
      new THREE.Vector3(tris[i]!, tris[i + 1]!, tris[i + 2]!),
      new THREE.Vector3(tris[i + 3]!, tris[i + 4]!, tris[i + 5]!),
      new THREE.Vector3(tris[i + 6]!, tris[i + 7]!, tris[i + 8]!),
    ]);
    if (p) out.push(p);
  }
  return out;
}

/** Flat triangle positions (9 floats per triangle) from polygons, fan-triangulated. */
export function trianglesFromPolygons(polys: Polygon[]): number[] {
  const out: number[] = [];
  for (const poly of polys) {
    for (let i = 2; i < poly.vertices.length; i++) {
      for (const v of [poly.vertices[0]!, poly.vertices[i - 1]!, poly.vertices[i]!]) out.push(v.x, v.y, v.z);
    }
  }
  return out;
}

/** a ∪ b. Inputs are not modified. */
export function union(a: Polygon[], b: Polygon[]): Polygon[] {
  const A = new Node(clonePolygons(a));
  const B = new Node(clonePolygons(b));
  A.clipTo(B);
  B.clipTo(A);
  B.invert();
  B.clipTo(A);
  B.invert();
  A.build(B.allPolygons());
  return A.allPolygons();
}

/** a − b. Inputs are not modified. */
export function subtract(a: Polygon[], b: Polygon[]): Polygon[] {
  const A = new Node(clonePolygons(a));
  const B = new Node(clonePolygons(b));
  A.invert();
  A.clipTo(B);
  B.clipTo(A);
  B.invert();
  B.clipTo(A);
  B.invert();
  A.build(B.allPolygons());
  A.invert();
  return A.allPolygons();
}

function clonePolygons(polys: Polygon[]): Polygon[] {
  return polys.map((p) => p.clone());
}

