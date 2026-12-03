import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { KidCadPrimitive } from '@toyforge/shared';

export type Primitive = Exclude<KidCadPrimitive, 'custom'>;
export const PRIMITIVES: readonly Primitive[] = ['cube', 'cuboid', 'sphere', 'cylinder', 'cone', 'pyramid', 'prism', 'dome', 'torus'];

/** Size of a freshly added shape. Each shape's own geometry fills a 1×1×1 box, so these are its true proportions. */
export const DEFAULT_SCALE: Record<Primitive, [number, number, number]> = {
  cube: [2, 2, 2],
  cuboid: [3.5, 1.8, 2],
  sphere: [2.2, 2.2, 2.2],
  cylinder: [2, 2.6, 2],
  cone: [2.2, 2.8, 2.2],
  pyramid: [2.4, 2.6, 2.4],
  prism: [2.2, 1.8, 3.2],
  dome: [2.4, 0.7, 2.4],
  torus: [2.4, 1, 2.4],
};

/**
 * Unit geometry for each primitive, centred on the origin and filling [-0.5, 0.5]³.
 * Every mesh is closed (watertight), which slicers need for a clean print.
 */
export function buildUnitGeometry(shape: Primitive): THREE.BufferGeometry {
  switch (shape) {
    case 'cube':
    case 'cuboid':
      return new THREE.BoxGeometry(1, 1, 1);
    case 'sphere':
      return new THREE.SphereGeometry(0.5, 32, 24);
    case 'cylinder':
      return new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
    case 'cone':
      return new THREE.ConeGeometry(0.5, 1, 32);
    case 'pyramid': {
      // Square base with side 1 (corner radius √½), aligned to the X and Z axes.
      const geo = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4);
      geo.rotateY(Math.PI / 4);
      return geo;
    }
    case 'prism': {
      // Roof-shaped prism: triangle in the XY plane, extruded along Z.
      const shape2d = new THREE.Shape();
      shape2d.moveTo(-0.5, -0.5);
      shape2d.lineTo(0.5, -0.5);
      shape2d.lineTo(0, 0.5);
      shape2d.closePath();
      const geo = new THREE.ExtrudeGeometry(shape2d, { depth: 1, bevelEnabled: false });
      geo.translate(0, 0, -0.5);
      return geo;
    }
    case 'dome': {
      // Upper half-sphere stretched to the full unit height, plus a flat disc closing its base.
      // (The prototype left the base open and only filled half the unit box.)
      const top = new THREE.SphereGeometry(0.5, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2);
      top.scale(1, 2, 1);
      const base = new THREE.CircleGeometry(0.5, 32);
      base.rotateX(Math.PI / 2);
      const merged = mergeGeometries([top, base]);
      if (!merged) throw new Error('dome geometry could not be merged');
      merged.translate(0, -0.5, 0);
      return merged;
    }
    case 'torus': {
      // Ring lying flat, outer diameter 1, height 1.
      const geo = new THREE.TorusGeometry(0.34, 0.16, 20, 36);
      geo.rotateX(Math.PI / 2);
      geo.scale(1, 1 / 0.32, 1);
      return geo;
    }
  }
}

const geometryCache = new Map<Primitive, THREE.BufferGeometry>();
const triangleCache = new Map<Primitive, Float32Array>();

/** Shared, indexed geometry for a primitive. Do not mutate. */
export function primitiveGeometry(shape: Primitive): THREE.BufferGeometry {
  let geo = geometryCache.get(shape);
  if (!geo) {
    geo = buildUnitGeometry(shape);
    geometryCache.set(shape, geo);
  }
  return geo;
}

/** Unit-space triangle positions (9 floats per triangle) for a primitive. Do not mutate. */
export function primitiveTriangles(shape: Primitive): Float32Array {
  let tris = triangleCache.get(shape);
  if (!tris) {
    const flat = primitiveGeometry(shape).toNonIndexed();
    tris = new Float32Array(flat.attributes.position!.array);
    triangleCache.set(shape, tris);
  }
  return tris;
}

/** Geometry for a merged/cut shape whose triangles are stored in unit-box space. */
export function triangleGeometry(triangles: ArrayLike<number>): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(Array.from(triangles), 3));
  geo.computeVertexNormals();
  return geo;
}
