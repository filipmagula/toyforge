import { KIDCAD_MM_PER_UNIT, type KidCadNode, type KidCadRecipe } from '@toyforge/shared';
import { bakeSolid, pieces, type SceneNode } from './model';
import { trianglesFromPolygons } from './csg';
import { wrapAngle } from './editor';

/**
 * Binary STL of the finished model, in millimetres, Z up, centred on the bed and resting on z = 0.
 * Scene units are Y up; the rotation below maps (x, y, z) → (x, −z, y) in the same way the builder does.
 */
export function exportKidCadStl(items: SceneNode[]): ArrayBuffer {
  const k = KIDCAD_MM_PER_UNIT;
  const src = trianglesFromPolygons(bakeSolid(pieces(items)));
  const count = src.length / 9;

  // Convert to STL space and find the bounds so the model can be centred and lifted onto the bed.
  const out = new Float32Array(src.length);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]! * k;
    const y = -src[i + 2]! * k;
    const z = src[i + 1]! * k;
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
  }
  const dx = count ? (minX + maxX) / 2 : 0;
  const dy = count ? (minY + maxY) / 2 : 0;
  const dz = count ? minZ : 0;

  const buf = new ArrayBuffer(84 + 50 * count);
  const view = new DataView(buf);
  const header = 'KidCAD 3D export';
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i));
  view.setUint32(80, count, true);

  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const ax = out[o]! - dx, ay = out[o + 1]! - dy, az = out[o + 2]! - dz;
    const bx = out[o + 3]! - dx, by = out[o + 4]! - dy, bz = out[o + 5]! - dz;
    const cx = out[o + 6]! - dx, cy = out[o + 7]! - dy, cz = out[o + 8]! - dz;
    // Facet normal from the winding; a degenerate facet gets a zero normal, which slicers accept.
    let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const len = Math.hypot(nx, ny, nz);
    if (len > 0) {
      nx /= len;
      ny /= len;
      nz /= len;
    }
    const base = 84 + t * 50;
    const floats = [nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz];
    floats.forEach((f, i) => view.setFloat32(base + i * 4, f, true));
    view.setUint16(base + 48, 0, true);
  }
  return buf;
}

function toRecipeNode(n: SceneNode): KidCadNode {
  const node: KidCadNode = {
    shape: n.shape,
    position: [...n.position],
    scale: [...n.scale],
    rotation: n.rotation.map(wrapAngle) as KidCadNode['rotation'],
    color: n.color,
    hole: n.hole,
  };
  if (n.shape === 'group') node.children = (n.children ?? []).map(toRecipeNode);
  // Rounded to 4 decimals (a micron at print scale) to keep the recipe small.
  if (n.shape === 'custom') node.triangles = Array.from(n.triangles ?? [], (v) => Math.round(v * 1e4) / 1e4);
  return node;
}

/** The descriptive record stored next to the STL (no geometry; the STL is the printable file). */
export function kidcadRecipe(items: SceneNode[]): KidCadRecipe {
  return { version: 2, kind: 'kidcad', nodes: items.map(toRecipeNode) };
}
