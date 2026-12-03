import * as THREE from 'three';
import type { Editor } from './editor';
import { wrapAngle } from './editor';
import { DEFAULT_SCALE, type Primitive } from './geometry';
import { boundsOfNodes, nodeFrame, type NodeFrame } from './model';
import { resizeAlongAxis, resizeUniform, type ResizeStart } from './resize';
import type { GizmoHit, KidCadView, Mode } from './view';

const PLATE_HALF = 11.5;
const MAX_HEIGHT = 20;
/** Pointer x beyond this (px) counts as "out of the library" and shows the drop preview. */
const LIBRARY_EDGE_PX = 130;
/** Movement under this (px) on release counts as a tap. */
const TAP_PX = 18;

export interface InteractionDeps {
  view: KidCadView;
  editor: Editor;
  /** The floating pill that follows a finger dragged out of the shape library. */
  pill: HTMLElement;
  getMode(): Mode;
  getFine(): boolean;
  getMultiSelect(): boolean;
  /** Called after a shape is added to the board. */
  onShapeAdded(): void;
}

type Initial = { position: [number, number, number]; scale: [number, number, number]; rotation: [number, number, number]; box: THREE.Box3 };

interface GizmoDrag {
  hit: GizmoHit;
  start: THREE.Vector3;
  startAngle: number;
  pointerId: number;
  initial: Map<string, Initial>;
  primaryId: string;
  /** The primary shape's own axes when the drag started (resize handles live on these). */
  frame: NodeFrame;
  bottom: number;
}

/** Pointer handling for the board: picking, gizmo drags, and dragging shapes out of the library. */
export class Interaction {
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private gizmo: GizmoDrag | null = null;
  private libraryActive = false;
  private ghost: THREE.Object3D | null = null;
  private readonly canvas: HTMLElement;

  constructor(private readonly d: InteractionDeps) {
    this.canvas = d.view.renderer.domElement;
    this.canvas.addEventListener('pointerdown', this.onCanvasDown);
    window.addEventListener('pointermove', this.onWindowMove);
    window.addEventListener('pointerup', this.onWindowUp);
    window.addEventListener('pointercancel', this.onWindowUp);
    window.addEventListener('blur', this.onBlur);
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onCanvasDown);
    window.removeEventListener('pointermove', this.onWindowMove);
    window.removeEventListener('pointerup', this.onWindowUp);
    window.removeEventListener('pointercancel', this.onWindowUp);
    window.removeEventListener('blur', this.onBlur);
  }

  private onBlur = (): void => {
    this.gizmo = null;
    this.d.view.controls.enabled = true;
  };

  private setRay(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.d.view.camera);
  }

  private pickRoot(): string | null {
    const hit = this.raycaster.intersectObjects(this.d.view.pickableMeshes(), false)[0];
    return hit ? this.d.view.rootIdOf(hit.object) : null;
  }

  // --- canvas: select, or start a gizmo drag ---------------------------------

  private onCanvasDown = (e: PointerEvent): void => {
    if (this.libraryActive) return;
    const { editor, view } = this.d;
    this.setRay(e.clientX, e.clientY);
    const hitRoot = this.pickRoot();
    const multi = e.shiftKey || this.d.getMultiSelect();

    if (multi && hitRoot && !editor.selection.includes(hitRoot)) {
      editor.toggleSelect(hitRoot);
      return;
    }

    if (editor.primary) {
      const gizmoHit = this.raycaster.intersectObjects(view.gizmoTargets(this.d.getMode()), false)[0];
      if (gizmoHit) {
        this.startGizmo(gizmoHit, e);
        return;
      }
    }

    if (hitRoot) {
      if (multi) editor.toggleSelect(hitRoot);
      else editor.select([hitRoot]);
      return;
    }
    if (editor.selection.length) editor.select([]);
  };

  private startGizmo(hit: THREE.Intersection, e: PointerEvent): void {
    const { editor, view } = this.d;
    const data = hit.object.userData as GizmoHit;
    const sel = editor.selectedNodes();
    const primary = editor.primary;
    if (!primary) return;
    const centre = boundsOfNodes(sel).getCenter(new THREE.Vector3());
    const rel = hit.point.clone().sub(centre);
    let startAngle = 0;
    if (data.gizmoType === 'rotate') {
      if (data.axis === 'y') startAngle = Math.atan2(rel.z, rel.x);
      else if (data.axis === 'x') startAngle = Math.atan2(rel.z, rel.y);
      else startAngle = Math.atan2(rel.y, rel.x);
    }
    const initial = new Map<string, Initial>();
    for (const n of sel) {
      initial.set(n.id, { position: [...n.position], scale: [...n.scale], rotation: [...n.rotation], box: boundsOfNodes([n]) });
    }
    this.gizmo = {
      hit: data, start: hit.point.clone(), startAngle, pointerId: e.pointerId, initial, primaryId: primary.id,
      frame: nodeFrame(primary), bottom: boundsOfNodes([primary]).min.y,
    };
    view.controls.enabled = false;
    this.canvas.setPointerCapture?.(e.pointerId);
  }

  private onWindowMove = (e: PointerEvent): void => {
    const g = this.gizmo;
    if (!g || e.pointerId !== g.pointerId) return;
    this.setRay(e.clientX, e.clientY);
    if (g.hit.gizmoType === 'move') this.dragMove(g, g.hit);
    else if (g.hit.gizmoType === 'resize') this.dragResize(g, g.hit);
    else this.dragRotate(g, g.hit);
    this.d.editor.touch();
  };

  private onWindowUp = (e: PointerEvent): void => {
    const g = this.gizmo;
    if (!g || e.pointerId !== g.pointerId) return;
    this.gizmo = null;
    this.d.view.controls.enabled = true;
    this.d.editor.commit();
  };

  private cameraDirection(): THREE.Vector3 {
    return this.d.view.camera.getWorldDirection(new THREE.Vector3());
  }

  private dragMove(g: GizmoDrag, hit: Extract<GizmoHit, { gizmoType: 'move' }>): void {
    const { editor } = this.d;
    const axis = hit.axis;
    const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    const axisVec = new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    const camDir = this.cameraDirection();
    const normal = new THREE.Vector3().crossVectors(axisVec, camDir).cross(axisVec).normalize();
    if (normal.lengthSq() < 0.001) normal.copy(camDir).negate();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, g.start);
    const pt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, pt)) return;

    const step = this.d.getFine() ? 0.1 : 0.5;
    const raw = Math.round((pt.getComponent(idx) - g.start.getComponent(idx)) / step) * step;

    // Every selected shape must stay on the plate and above the floor, so the delta is limited by all of them.
    let lo = -Infinity;
    let hi = Infinity;
    for (const init of g.initial.values()) {
      const { min, max } = init.box;
      if (idx === 1) {
        lo = Math.max(lo, -min.y);
        hi = Math.min(hi, MAX_HEIGHT - max.y);
      } else {
        const a = idx === 0 ? min.x : min.z;
        const b = idx === 0 ? max.x : max.z;
        lo = Math.max(lo, -PLATE_HALF - a);
        hi = Math.min(hi, PLATE_HALF - b);
      }
    }
    const delta = THREE.MathUtils.clamp(raw, lo, hi);
    for (const n of editor.selectedNodes()) {
      const init = g.initial.get(n.id);
      if (init) n.position[idx] = Number((init.position[idx] + delta).toFixed(2));
    }
  }

  private dragResize(g: GizmoDrag, hit: Extract<GizmoHit, { gizmoType: 'resize' }>): void {
    const normal = this.cameraDirection().negate();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, g.start);
    const pt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, pt)) return;
    const delta = pt.sub(g.start);
    const step = this.d.getFine() ? 0.1 : 0.5;
    const node = this.d.editor.items.find((n) => n.id === g.primaryId);
    const init = g.initial.get(g.primaryId);
    if (!node || !init) return;
    const start: ResizeStart = { position: init.position, scale: init.scale, frame: g.frame, bottom: g.bottom };

    if (hit.axis === 'all') {
      const avg = (delta.x + delta.y + delta.z) * 0.65;
      resizeUniform(node, start, Math.max(0.2, 1 + avg / 2.5), step);
    } else {
      resizeAlongAxis(node, start, hit.dir, delta, step);
    }
  }

  private dragRotate(g: GizmoDrag, hit: Extract<GizmoHit, { gizmoType: 'rotate' }>): void {
    const { editor } = this.d;
    const node = editor.items.find((n) => n.id === g.primaryId);
    const init = g.initial.get(g.primaryId);
    if (!node || !init) return;
    const centre = boundsOfNodes(editor.selectedNodes()).getCenter(new THREE.Vector3());
    const planeNormal = new THREE.Vector3(hit.axis === 'x' ? 1 : 0, hit.axis === 'y' ? 1 : 0, hit.axis === 'z' ? 1 : 0);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, centre);
    const pt = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, pt)) return;
    const rel = pt.sub(centre);

    let deltaAngle: number;
    if (hit.axis === 'y') deltaAngle = -(Math.atan2(rel.z, rel.x) - g.startAngle);
    else if (hit.axis === 'x') deltaAngle = -(Math.atan2(rel.z, rel.y) - g.startAngle);
    else deltaAngle = Math.atan2(rel.y, rel.x) - g.startAngle;

    const snap = THREE.MathUtils.degToRad(this.d.getFine() ? 1 : 15);
    const snapped = Math.round(deltaAngle / snap) * snap;
    const idx = hit.axis === 'x' ? 0 : hit.axis === 'y' ? 1 : 2;
    node.rotation[idx] = wrapAngle(init.rotation[idx] + snapped);

    // Keep the bottom of the shape on the floor.
    const lowest = boundsOfNodes([node]).min.y;
    if (lowest < 0) node.position[1] += -lowest;
  }

  // --- dragging a new shape out of the library -------------------------------

  /**
   * Starts a library drag from a pointerdown on a shape tile. The caller fills the pill's content first.
   * A short tap places the shape in a free spot; a longer drag places it where the finger lifts.
   */
  beginLibraryDrag(e: PointerEvent, shape: Primitive, color: string): void {
    const { view, pill } = this.d;
    this.libraryActive = true;
    view.controls.enabled = false;
    const startX = e.clientX;
    const startY = e.clientY;
    let movedOut = false;

    this.ghost = view.makeGhost(shape, color, DEFAULT_SCALE[shape]);
    this.ghost.visible = false;
    view.addTemporary(this.ghost);
    this.placePill(startX, startY);
    pill.classList.remove('hidden');

    // upEvent is null when the browser cancels the gesture (for example, it became a scroll): nothing is added.
    const end = (upEvent: PointerEvent | null) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      pill.classList.add('hidden');
      pill.classList.remove('opacity-40');
      view.snapRing.visible = false;
      if (upEvent) {
        const dist = Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY);
        if (!movedOut && dist < TAP_PX) {
          this.placeAutomatically(shape, color);
        } else if (this.ghost?.visible) {
          const p = this.ghost.position;
          if (this.d.editor.addShape(shape, [p.x, p.y, p.z], color)) this.d.onShapeAdded();
        }
      }
      if (this.ghost) view.removeTemporary(this.ghost);
      this.ghost = null;
      this.libraryActive = false;
      view.controls.enabled = true;
    };
    const onMove = (moveEvent: PointerEvent) => {
      this.placePill(moveEvent.clientX, moveEvent.clientY);
      if (moveEvent.clientX > LIBRARY_EDGE_PX) {
        movedOut = true;
        pill.classList.add('opacity-40');
        this.updateGhost(moveEvent.clientX, moveEvent.clientY, shape);
      } else {
        pill.classList.remove('opacity-40');
        if (this.ghost) this.ghost.visible = false;
        view.snapRing.visible = false;
      }
    };
    const onUp = (e: PointerEvent) => end(e);
    const onCancel = () => end(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }

  private placePill(x: number, y: number): void {
    this.d.pill.style.left = `${x}px`;
    this.d.pill.style.top = `${y}px`;
  }

  /** Moves the translucent preview to whatever surface is under the finger. */
  private updateGhost(clientX: number, clientY: number, shape: Primitive): void {
    const { view } = this.d;
    if (!this.ghost) return;
    this.setRay(clientX, clientY);
    const targets: THREE.Object3D[] = [...view.pickableMeshes(), view.plate];
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (!hit) {
      this.ghost.visible = false;
      view.snapRing.visible = false;
      return;
    }
    const scale = new THREE.Vector3(...DEFAULT_SCALE[shape]);
    this.ghost.position.copy(snapPosition(hit, scale, view.plate));
    this.ghost.visible = true;
    if (hit.face) {
      const worldNormal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      view.snapRing.position.copy(hit.point).addScaledVector(worldNormal, 0.02);
      view.snapRing.lookAt(view.snapRing.position.clone().add(worldNormal));
      view.snapRing.visible = true;
    }
  }

  /** Tap-to-add: the first free spot near the middle of the board. */
  placeAutomatically(shape: Primitive, color: string): void {
    const scale = DEFAULT_SCALE[shape];
    const offsets: [number, number][] = [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [3, 3], [-3, 3], [3, -3], [-3, -3], [6, 0], [-6, 0]];
    const roots = this.d.editor.items;
    const [x, z] = offsets.find(([ox, oz]) => !roots.some((n) => Math.abs(n.position[0] - ox) < 2.2 && Math.abs(n.position[2] - oz) < 2.2 && n.position[1] < 3)) ?? [0, 0];
    if (this.d.editor.addShape(shape, [x, scale[1] / 2, z], color)) this.d.onShapeAdded();
  }
}

/** Where a dragged shape lands on the surface it touches: flush against it, snapped to quarter units. */
export function snapPosition(hit: THREE.Intersection, scale: THREE.Vector3, plate: THREE.Object3D): THREE.Vector3 {
  const point = hit.point.clone();
  if (!hit.face || hit.object === plate) {
    return new THREE.Vector3(Math.round(point.x * 2) / 2, scale.y / 2, Math.round(point.z * 2) / 2);
  }

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
  const worldNormal = hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
  const ax = Math.abs(worldNormal.x);
  const ay = Math.abs(worldNormal.y);
  const az = Math.abs(worldNormal.z);
  const offset = (scale.x / 2) * ax + (scale.y / 2) * ay + (scale.z / 2) * az;
  const target = point.clone().addScaledVector(worldNormal, offset);

  // Keep the bottom on the floor if the drop is close to it; otherwise snap the height.
  const snapY = () => (Math.abs(target.y - scale.y / 2) < 0.35 ? scale.y / 2 : Math.round(target.y * 4) / 4);
  if (ay > 0.7) {
    target.x = Math.round(target.x * 4) / 4;
    target.z = Math.round(target.z * 4) / 4;
  } else if (ax > 0.7) {
    target.z = Math.round(target.z * 4) / 4;
    target.y = snapY();
  } else if (az > 0.7) {
    target.x = Math.round(target.x * 4) / 4;
    target.y = snapY();
  }
  if (target.y < scale.y / 2) target.y = scale.y / 2;
  return target;
}
