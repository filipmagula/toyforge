import * as THREE from 'three';
import { KIDCAD_MAX_CHILDREN, KIDCAD_MAX_TOP_LEVEL, type KidCadNode } from '@toyforge/shared';
import { DEFAULT_SCALE, type Primitive } from './geometry';
import { trianglesFromPolygons } from './csg';
import { boundsOfNodes, localMatrix, mergePieces, pieces, boundsOf, type SceneNode, type Vec3 } from './model';

const HISTORY_LIMIT = 30;
const PLATE_HALF = 11.5;
const MIN_SIZE = 0.2;

let idCounter = 0;
export function newId(): string {
  idCounter += 1;
  return `n${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function cloneWithNewIds(node: SceneNode): SceneNode {
  return { ...node, id: newId(), children: node.children?.map(cloneWithNewIds) };
}

function setDeep(node: SceneNode, patch: (n: SceneNode) => void): void {
  patch(node);
  node.children?.forEach((c) => setDeep(c, patch));
}

/** Turns a saved recipe back into editable shapes, with fresh ids. */
export function itemsFromRecipe(nodes: KidCadNode[]): SceneNode[] {
  const convert = (n: KidCadNode): SceneNode => ({
    id: newId(),
    shape: n.shape as Primitive | 'group',
    position: [...n.position],
    scale: [...n.scale],
    rotation: [...n.rotation],
    color: n.color,
    hole: n.hole,
    ...(n.children ? { children: n.children.map(convert) } : {}),
    ...(n.triangles ? { triangles: [...n.triangles] } : {}),
  });
  return nodes.map(convert);
}

/** Angle in (-π, π] so rotations never grow without bound. */
export function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * The KidCAD scene: a tree of shapes plus selection and undo history.
 * Mutate `items` in place during a drag and call `touch()`; call `commit()` once the edit is final.
 */
export class Editor {
  items: SceneNode[] = [];
  selection: string[] = [];
  private history: string[] = [];
  private index = -1;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Notifies listeners without recording history (live drag feedback). */
  touch(): void {
    this.listeners.forEach((fn) => fn());
  }

  /** Records the current state for undo. No-op when nothing changed. */
  commit(): void {
    const snap = JSON.stringify(this.items);
    if (this.index >= 0 && this.history[this.index] === snap) {
      this.touch();
      return;
    }
    this.history = this.history.slice(0, this.index + 1);
    this.history.push(snap);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.index = this.history.length - 1;
    this.touch();
  }

  get canUndo(): boolean { return this.index > 0; }
  get canRedo(): boolean { return this.index < this.history.length - 1; }

  undo(): void {
    if (!this.canUndo) return;
    this.index -= 1;
    this.restore();
  }

  redo(): void {
    if (!this.canRedo) return;
    this.index += 1;
    this.restore();
  }

  private restore(): void {
    this.items = JSON.parse(this.history[this.index]!) as SceneNode[];
    const ids = new Set(this.items.map((n) => n.id));
    this.selection = this.selection.filter((id) => ids.has(id));
    this.touch();
  }

  // --- selection -------------------------------------------------------------

  get primary(): SceneNode | null {
    const id = this.selection[this.selection.length - 1];
    return this.items.find((n) => n.id === id) ?? null;
  }

  selectedNodes(): SceneNode[] {
    return this.selection.map((id) => this.items.find((n) => n.id === id)).filter((n): n is SceneNode => !!n);
  }

  select(ids: string[]): void {
    this.selection = ids.slice();
    this.touch();
  }

  toggleSelect(id: string): void {
    this.select(this.selection.includes(id) ? this.selection.filter((x) => x !== id) : [...this.selection, id]);
  }

  // --- adding and removing ---------------------------------------------------

  /** Adds a primitive. Returns false when the board is full. */
  addShape(shape: Primitive, position: Vec3, color: string): boolean {
    if (this.items.length >= KIDCAD_MAX_TOP_LEVEL) return false;
    const node: SceneNode = { id: newId(), shape, position, scale: [...DEFAULT_SCALE[shape]], rotation: [0, 0, 0], color, hole: false };
    this.items.push(node);
    this.select([node.id]);
    this.commit();
    return true;
  }

  deleteSelected(): void {
    if (!this.selection.length) return;
    const gone = new Set(this.selection);
    this.items = this.items.filter((n) => !gone.has(n.id));
    this.select([]);
    this.commit();
  }

  clearAll(): void {
    this.items = [];
    this.select([]);
    this.commit();
  }

  duplicateSelected(): void {
    const sel = this.selectedNodes();
    if (!sel.length || this.items.length + sel.length > KIDCAD_MAX_TOP_LEVEL) return;
    const copies = sel.map((n) => {
      const copy = cloneWithNewIds(n);
      copy.position = [Math.min(PLATE_HALF - 1, n.position[0] + 1.5), n.position[1], Math.min(PLATE_HALF - 1, n.position[2] + 1.5)];
      return copy;
    });
    this.items.push(...copies);
    this.select(copies.map((c) => c.id));
    this.commit();
  }

  // --- appearance ------------------------------------------------------------

  /** Solid/hole toggle. Holes cut every solid they touch when the model is finished. */
  setHole(hole: boolean): void {
    for (const n of this.selectedNodes()) n.hole = hole;
    this.commit();
  }

  /** Painting a shape makes it solid again, as in the prototype. */
  setColor(color: string): void {
    for (const n of this.selectedNodes()) setDeep(n, (x) => { x.color = color; x.hole = false; });
    this.commit();
  }

  // --- groups and merges -----------------------------------------------------

  groupSelected(): boolean {
    const sel = this.selectedNodes();
    if (sel.length < 2 || sel.length > KIDCAD_MAX_CHILDREN) return false;
    const c = boundsOfNodes(sel).getCenter(new THREE.Vector3());
    const children = sel.map((n) => ({ ...n, position: [n.position[0] - c.x, n.position[1] - c.y, n.position[2] - c.z] as Vec3 }));
    const group: SceneNode = { id: newId(), shape: 'group', position: [c.x, c.y, c.z], scale: [1, 1, 1], rotation: [0, 0, 0], color: sel[0]!.color, hole: false, children };
    const gone = new Set(this.selection);
    this.items = this.items.filter((n) => !gone.has(n.id));
    this.items.push(group);
    this.select([group.id]);
    this.commit();
    return true;
  }

  ungroupSelected(): void {
    const groups = this.selectedNodes().filter((n) => n.shape === 'group');
    if (!groups.length) return;
    const restored: SceneNode[] = [];
    const gone = new Set(groups.map((g) => g.id));
    for (const g of groups) {
      const gm = localMatrix(g);
      for (const ch of g.children ?? []) {
        const m = gm.clone().multiply(localMatrix(ch));
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const scale = new THREE.Vector3();
        m.decompose(pos, quat, scale);
        const rot = new THREE.Euler().setFromQuaternion(quat, 'XYZ');
        restored.push({
          ...ch,
          position: [pos.x, pos.y, pos.z],
          scale: [scale.x, scale.y, scale.z],
          rotation: [rot.x, rot.y, rot.z],
          hole: ch.hole || g.hole,
        });
      }
    }
    this.items = this.items.filter((n) => !gone.has(n.id)).concat(restored);
    this.select(restored.map((n) => n.id));
    this.commit();
  }

  /** Merge / Cut: joins the selected solids, cuts the selected holes, and replaces them with one shape. */
  mergeSelected(): boolean {
    const sel = this.selectedNodes();
    if (sel.length < 2) return false;
    const ps = pieces(sel);
    const solids = ps.filter((p) => !p.hole);
    if (!solids.length) return false;
    const gone = new Set(this.selection);
    const polys = mergePieces(ps);
    if (polys.length) {
      const tris = trianglesFromPolygons(polys);
      const box = boundsOf(tris);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const sx = Math.max(size.x, MIN_SIZE);
      const sy = Math.max(size.y, MIN_SIZE);
      const sz = Math.max(size.z, MIN_SIZE);
      const unit: number[] = [];
      for (let i = 0; i < tris.length; i += 3) {
        unit.push((tris[i]! - center.x) / sx, (tris[i + 1]! - center.y) / sy, (tris[i + 2]! - center.z) / sz);
      }
      const merged: SceneNode = {
        id: newId(),
        shape: 'custom',
        position: [center.x, center.y, center.z],
        scale: [sx, sy, sz],
        rotation: [0, 0, 0],
        color: solids[0]!.color,
        hole: false,
        triangles: unit,
      };
      this.items = this.items.filter((n) => !gone.has(n.id)).concat(merged);
      this.select([merged.id]);
    } else {
      // Everything was cut away: the selection disappears.
      this.items = this.items.filter((n) => !gone.has(n.id));
      this.select([]);
    }
    this.commit();
    return true;
  }

  // --- moving (bulk helpers used by the toolbar) -----------------------------

  /** Lifts or drops the selection so its lowest point sits on the floor. */
  dropToFloor(): void {
    const sel = this.selectedNodes();
    if (!sel.length) return;
    const shift = boundsOfNodes(sel).min.y;
    for (const n of sel) n.position[1] -= shift;
    this.commit();
  }

  /** Nudges the selection up or down. Going down stops when the lowest shape reaches the floor. */
  nudgeHeight(delta: number): void {
    const sel = this.selectedNodes();
    if (!sel.length) return;
    const lowest = Math.min(...sel.map((n) => boundsOfNodes([n]).min.y));
    const d = delta < 0 ? Math.max(delta, Math.min(0, -lowest)) : delta;
    if (d === 0) return;
    for (const n of sel) n.position[1] += d;
    this.commit();
  }
}
