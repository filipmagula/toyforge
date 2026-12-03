import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { primitiveGeometry, triangleGeometry, type Primitive } from './geometry';
import type { NodeFrame, SceneNode } from './model';

export type Mode = 'move' | 'resize' | 'rotate';
export type CameraView = 'home' | 'top' | 'front' | 'side';

/** Handle data stored on invisible hit targets so the pointer code knows what was grabbed. */
export type GizmoHit =
  | { gizmoType: 'move'; axis: 'x' | 'y' | 'z'; dirSign: number }
  | { gizmoType: 'resize'; handleName: string; axis: 'x' | 'y' | 'z' | 'all'; dir: THREE.Vector3 }
  | { gizmoType: 'rotate'; axis: 'x' | 'y' | 'z' };

/** Edge-crease angle (degrees) for the dark outline. Round or stepped shapes need a wider threshold. */
const OUTLINE_THRESHOLD: Partial<Record<string, number>> = { cylinder: 35, cone: 35, dome: 35, custom: 35 };

export interface GizmoLabels { spin: string; tilt: string; roll: string }
type DepthFunc = THREE.MeshBasicMaterial['depthFunc'];
const NO_OUTLINE = new Set<string>(['sphere', 'torus']);
const SELECT_COLOR = 0x2563eb;

/** Shared arrow / handle colours, matching the on-screen mode buttons. */
const AXIS_COLOR = { x: 0xef4444, y: 0x10b981, z: 0x3b82f6 } as const;

/**
 * The 3D board: lights, plate, the shapes themselves, selection outlines, and the three gizmos.
 * Shapes are rebuilt from the editor state on every `sync()`; geometry and materials are cached.
 */
export class KidCadView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly plate: THREE.Mesh;
  readonly snapRing: THREE.Mesh;

  private readonly nodeRoot = new THREE.Group();
  private readonly selectionRoot = new THREE.Group();
  readonly moveGroup = new THREE.Group();
  readonly resizeGroup = new THREE.Group();
  readonly rotateGroup = new THREE.Group();
  private readonly holeTexture: THREE.CanvasTexture;
  private readonly materials = new Map<string, THREE.MeshStandardMaterial>();
  private readonly edgeMaterials = new Map<string, THREE.LineBasicMaterial>();
  private readonly edgeCache = new WeakMap<THREE.BufferGeometry, THREE.EdgesGeometry>();
  private readonly customGeometry = new WeakMap<number[], THREE.BufferGeometry>();
  private readonly resizeHandles: THREE.Mesh[] = [];
  private readonly resizeHandleDirs = new Map<THREE.Mesh, THREE.Vector3>();
  private readonly moveArrows = new Map<string, THREE.Object3D>();
  private readonly rotateRings = new Map<string, THREE.Object3D>();
  private rafId = 0;
  private disposed = false;
  private readonly onResize = () => this.resize();
  private readonly ro: ResizeObserver;

  constructor(private readonly container: HTMLElement, labels: GizmoLabels) {
    this.scene.background = new THREE.Color('#eef4fa');

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
    this.camera.position.set(13, 12, 15);
    this.camera.lookAt(0, 1, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.display = 'block';
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.03;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 45;
    this.controls.target.set(0, 1, 0);

    // Lights tuned for physically based intensities (matches the character builder).
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xdbeafe, 1.4));
    const key = new THREE.DirectionalLight(0xfffaf0, 2.0);
    key.position.set(14, 24, 16);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    const d = 16;
    Object.assign(key.shadow.camera, { left: -d, right: d, top: d, bottom: -d, near: 2, far: 60 });
    key.shadow.bias = -0.0005;
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xe0f2fe, 0.9);
    fill.position.set(-14, 10, -12);
    this.scene.add(fill);

    const plateGeo = new THREE.BoxGeometry(24, 0.4, 24);
    this.plate = new THREE.Mesh(plateGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.02 }));
    this.plate.position.y = -0.2;
    this.plate.receiveShadow = true;
    this.plate.name = 'BuildPlate';
    this.plate.add(new THREE.LineSegments(new THREE.EdgesGeometry(plateGeo), new THREE.LineBasicMaterial({ color: 0x93c5fd })));
    this.scene.add(this.plate);

    const grid = new THREE.GridHelper(24, 24, 0x93c5fd, 0xe2e8f0);
    grid.position.y = 0.005;
    this.scene.add(grid);

    this.snapRing = new THREE.Mesh(
      new THREE.RingGeometry(0.28, 0.44, 32),
      new THREE.MeshBasicMaterial({ color: SELECT_COLOR, side: THREE.DoubleSide, depthTest: false }),
    );
    this.snapRing.visible = false;
    this.snapRing.renderOrder = 999;
    this.scene.add(this.snapRing);

    this.holeTexture = makeHoleTexture();
    this.scene.add(this.nodeRoot, this.selectionRoot, this.moveGroup, this.resizeGroup, this.rotateGroup);

    this.buildMoveGizmo();
    this.buildResizeGizmo();
    this.buildRotateGizmo(labels);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    window.addEventListener('resize', this.onResize);
    this.resize();
    this.loop();
  }

  // --- frame loop and sizing -------------------------------------------------

  private loop(): void {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this.loop());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  resize(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, true);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.ro.disconnect();
    window.removeEventListener('resize', this.onResize);
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  setCameraView(view: CameraView): void {
    const target = new THREE.Vector3(0, 1.5, 0);
    this.controls.target.copy(target);
    const positions: Record<CameraView, [number, number, number]> = {
      home: [13, 12, 15],
      top: [0, 24, 0.01],
      front: [0, 4, 22],
      side: [22, 4, 0],
    };
    this.camera.position.set(...positions[view]);
    this.camera.lookAt(target);
    this.controls.update();
  }

  zoom(factor: number): void {
    const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    const len = THREE.MathUtils.clamp(offset.length(), 5, 45);
    offset.setLength(len);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  // --- snapshots -------------------------------------------------------------

  /** Renders the board without gizmos or selection outlines. Used for thumbnails. */
  renderPlain(): void {
    const hidden = [this.moveGroup, this.resizeGroup, this.rotateGroup, this.selectionRoot, this.snapRing];
    const before = hidden.map((o) => o.visible);
    hidden.forEach((o) => { o.visible = false; });
    this.renderer.render(this.scene, this.camera);
    hidden.forEach((o, i) => { o.visible = before[i]!; });
  }

  // --- scene objects ---------------------------------------------------------

  /** Rebuilds the visible shapes and selection outlines from the editor state. */
  sync(items: SceneNode[], selection: string[]): void {
    this.nodeRoot.clear();
    for (const n of items) this.nodeRoot.add(this.buildNode(n, n.id, false));
    this.nodeRoot.updateMatrixWorld(true);

    this.selectionRoot.clear();
    const selected = new Set(selection);
    for (const root of this.nodeRoot.children) {
      const id = root.userData.nodeId as string;
      if (!selected.has(id)) continue;
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) continue;
      const size = box.getSize(new THREE.Vector3());
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x + 0.04, size.y + 0.04, size.z + 0.04)),
        new THREE.LineBasicMaterial({ color: SELECT_COLOR }),
      );
      outline.position.copy(box.getCenter(new THREE.Vector3()));
      this.selectionRoot.add(outline);
    }
  }

  /** Visible shape meshes, for picking. */
  pickableMeshes(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.nodeRoot.traverse((o) => { if (o.name === 'ShapeMesh') out.push(o); });
    return out;
  }

  /** Top-level node id for a picked mesh. */
  rootIdOf(obj: THREE.Object3D): string | null {
    return (obj.userData.rootId as string | undefined) ?? null;
  }

  /** Invisible grab targets of the gizmo for the current mode. */
  gizmoTargets(mode: Mode): THREE.Object3D[] {
    const group = mode === 'move' ? this.moveGroup : mode === 'resize' ? this.resizeGroup : this.rotateGroup;
    const out: THREE.Object3D[] = [];
    group.traverse((o) => { if (o.userData.gizmoType) out.push(o); });
    return out;
  }

  /** Positions and shows the gizmo for `mode` around the selection box (or hides it). */
  /**
   * Places the gizmo for the current mode. Resize handles sit on the primary shape's own faces,
   * so pass its frame; without one they fall back to the world-aligned box.
   */
  updateGizmos(mode: Mode, box: THREE.Box3 | null, resizeFrame: NodeFrame | null = null): void {
    const show = !!box && !box.isEmpty();
    this.moveGroup.visible = show && mode === 'move';
    this.resizeGroup.visible = show && mode === 'resize';
    this.rotateGroup.visible = show && mode === 'rotate';
    if (!show || !box) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    if (mode === 'move') {
      this.moveGroup.position.copy(center);
      const pad = 0.2;
      const at: Record<string, [number, number, number]> = {
        move_x_pos: [size.x / 2 + pad, 0, 0],
        move_x_neg: [-size.x / 2 - pad, 0, 0],
        move_y_pos: [0, size.y / 2 + pad, 0],
        move_y_neg: [0, -size.y / 2 - pad, 0],
        move_z_pos: [0, 0, size.z / 2 + pad],
        move_z_neg: [0, 0, -size.z / 2 - pad],
      };
      for (const [name, p] of Object.entries(at)) this.moveArrows.get(name)?.position.set(...p);
    } else if (mode === 'resize') {
      const frame = resizeFrame ?? { center, quat: new THREE.Quaternion(), size };
      this.resizeGroup.position.copy(frame.center);
      this.resizeGroup.quaternion.copy(frame.quat);
      const pad = 0.35;
      const s = frame.size;
      for (const handle of this.resizeHandles) {
        const d = this.resizeHandleDirs.get(handle)!;
        handle.position.set(d.x * (s.x / 2 + pad), d.y * (s.y / 2 + pad), d.z * (s.z / 2 + pad));
        handle.children[0]?.lookAt(this.camera.position);
      }
    } else {
      this.rotateGroup.position.copy(center);
      const r = Math.max(0.95, Math.max(size.x, size.y, size.z) * 0.45);
      this.rotateGroup.scale.set(r, r, r);
    }
  }

  /** Rebuilds the rotate rings with translated labels (used when the language changes). */
  setGizmoLabels(labels: GizmoLabels): void {
    this.rotateGroup.clear();
    this.buildRotateGizmo(labels);
  }

  /** A translucent copy of a new shape, shown while it is dragged from the library. */
  makeGhost(shape: Primitive, color: string, scale: [number, number, number]): THREE.Object3D {
    const ghost = this.buildNode({ id: 'ghost', shape, position: [0, 0, 0], scale, rotation: [0, 0, 0], color, hole: false }, 'ghost', false);
    ghost.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.material = (o.material as THREE.Material).clone();
        (o.material as THREE.Material).transparent = true;
        (o.material as THREE.Material).opacity = 0.65;
        o.castShadow = false;
      }
    });
    return ghost;
  }

  addTemporary(obj: THREE.Object3D): void { this.scene.add(obj); }
  removeTemporary(obj: THREE.Object3D): void { this.scene.remove(obj); }

  // --- building objects ------------------------------------------------------

  private buildNode(n: SceneNode, rootId: string, inheritedHole: boolean): THREE.Object3D {
    const hole = inheritedHole || n.hole;
    const g = new THREE.Group();
    g.userData.nodeId = n.id;
    g.position.set(...n.position);
    g.rotation.set(n.rotation[0], n.rotation[1], n.rotation[2], 'XYZ');
    g.scale.set(...n.scale);
    if (n.shape === 'group') {
      for (const child of n.children ?? []) g.add(this.buildNode(child, rootId, hole));
      return g;
    }

    const geo = n.shape === 'custom' ? this.customGeo(n.triangles ?? []) : primitiveGeometry(n.shape);
    const mesh = new THREE.Mesh(geo, this.material(n.color, hole));
    mesh.name = 'ShapeMesh';
    mesh.userData.rootId = rootId;
    mesh.castShadow = !hole;
    mesh.receiveShadow = !hole;
    g.add(mesh);

    if (!NO_OUTLINE.has(n.shape)) {
      const edges = new THREE.LineSegments(this.edges(geo, n.shape), this.edgeMaterial(hole));
      edges.name = 'Outline';
      g.add(edges);
    }
    return g;
  }

  private customGeo(tris: number[]): THREE.BufferGeometry {
    let geo = this.customGeometry.get(tris);
    if (!geo) {
      geo = triangleGeometry(tris);
      this.customGeometry.set(tris, geo);
    }
    return geo;
  }

  private edges(geo: THREE.BufferGeometry, shape: string): THREE.EdgesGeometry {
    let e = this.edgeCache.get(geo);
    if (!e) {
      e = new THREE.EdgesGeometry(geo, OUTLINE_THRESHOLD[shape] ?? 15);
      this.edgeCache.set(geo, e);
    }
    return e;
  }

  private material(color: string, hole: boolean): THREE.MeshStandardMaterial {
    const key = `${hole ? 'h' : 's'}${color}`;
    let m = this.materials.get(key);
    if (!m) {
      m = hole
        ? new THREE.MeshStandardMaterial({ color: 0xcbd5e1, map: this.holeTexture, transparent: true, opacity: 0.55, roughness: 0.7, metalness: 0.05, side: THREE.DoubleSide, depthWrite: false })
        : new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.72, metalness: 0.04, side: THREE.DoubleSide });
      this.materials.set(key, m);
    }
    return m;
  }

  private edgeMaterial(hole: boolean): THREE.LineBasicMaterial {
    const key = hole ? 'h' : 's';
    let m = this.edgeMaterials.get(key);
    if (!m) {
      m = new THREE.LineBasicMaterial({ color: hole ? 0x64748b : 0x4a443f, transparent: true, opacity: hole ? 0.55 : 0.35 });
      this.edgeMaterials.set(key, m);
    }
    return m;
  }

  // --- gizmos ----------------------------------------------------------------

  private buildMoveGizmo(): void {
    const specs: { axis: 'x' | 'y' | 'z'; dirSign: number; name: string }[] = [
      { axis: 'x', dirSign: 1, name: 'move_x_pos' }, { axis: 'x', dirSign: -1, name: 'move_x_neg' },
      { axis: 'y', dirSign: 1, name: 'move_y_pos' }, { axis: 'y', dirSign: -1, name: 'move_y_neg' },
      { axis: 'z', dirSign: 1, name: 'move_z_pos' }, { axis: 'z', dirSign: -1, name: 'move_z_neg' },
    ];
    for (const s of specs) {
      const arrow = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: AXIS_COLOR[s.axis], depthTest: false });
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.9, 16), mat);
      shaft.position.y = 0.45;
      shaft.renderOrder = 998;
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.48, 20), mat);
      tip.position.y = 1.1;
      tip.renderOrder = 998;
      // Larger, invisible target for fingers.
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.5, 12), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.y = 0.75;
      hit.userData = { gizmoType: 'move', axis: s.axis, dirSign: s.dirSign } satisfies GizmoHit;
      arrow.add(shaft, tip, hit);
      if (s.axis === 'x') arrow.rotation.z = s.dirSign > 0 ? -Math.PI / 2 : Math.PI / 2;
      else if (s.axis === 'y') { if (s.dirSign < 0) arrow.rotation.z = Math.PI; }
      else arrow.rotation.x = s.dirSign > 0 ? Math.PI / 2 : -Math.PI / 2;
      arrow.name = s.name;
      this.moveArrows.set(s.name, arrow);
      this.moveGroup.add(arrow);
    }
    this.moveGroup.visible = false;
  }

  private buildResizeGizmo(): void {
    const specs: { name: string; axis: 'x' | 'y' | 'z' | 'all'; dir: [number, number, number]; color: number }[] = [
      { name: 'x_pos', axis: 'x', dir: [1, 0, 0], color: AXIS_COLOR.x },
      { name: 'x_neg', axis: 'x', dir: [-1, 0, 0], color: AXIS_COLOR.x },
      { name: 'y_pos', axis: 'y', dir: [0, 1, 0], color: AXIS_COLOR.y },
      { name: 'z_pos', axis: 'z', dir: [0, 0, 1], color: AXIS_COLOR.z },
      { name: 'z_neg', axis: 'z', dir: [0, 0, -1], color: AXIS_COLOR.z },
      { name: 'uniform', axis: 'all', dir: [1, 1, 1], color: 0xf59e0b },
    ];
    for (const spec of specs) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.24, 20, 20), new THREE.MeshBasicMaterial({ color: spec.color, depthTest: false }));
      ball.renderOrder = 999;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.31, 24), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false }));
      ball.add(ring);
      const hit = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 12), new THREE.MeshBasicMaterial({ visible: false }));
      hit.userData = { gizmoType: 'resize', handleName: spec.name, axis: spec.axis, dir: new THREE.Vector3(...spec.dir) } satisfies GizmoHit;
      ball.add(hit);
      this.resizeGroup.add(ball);
      this.resizeHandles.push(ball);
      this.resizeHandleDirs.set(ball, new THREE.Vector3(...spec.dir));
    }
    this.resizeGroup.visible = false;
  }

  private buildRotateGizmo(labels: GizmoLabels): void {
    const makeRing = (axis: 'x' | 'y' | 'z', color: number, label: string, labelBg: string, knobAngle: number) => {
      const holder = new THREE.Group();
      const radius = 1.65;
      const ringGeo = new THREE.TorusGeometry(radius, 0.036, 12, 64);
      const pass = (opacity: number, depthFunc: DepthFunc) => new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthTest: true, depthFunc, depthWrite: false,
      });
      const front = pass(0.9, THREE.LessEqualDepth);
      const back = pass(0.14, THREE.GreaterDepth);
      const frontRing = new THREE.Mesh(ringGeo, front);
      frontRing.renderOrder = 998;
      const backRing = new THREE.Mesh(ringGeo, back);
      backRing.renderOrder = 997;
      holder.add(frontRing, backRing);

      // Curved direction arrows next to the knob.
      const arrowOffset = 0.34;
      const arrowGeo = new THREE.ConeGeometry(0.11, 0.24, 14);
      const frontArrowMat = pass(0.95, THREE.LessEqualDepth);
      const backArrowMat = pass(0.15, THREE.GreaterDepth);
      const a1 = knobAngle + arrowOffset;
      const a2 = knobAngle - arrowOffset;
      for (const [angle, flip] of [[a1, 0], [a2, Math.PI]] as const) {
        for (const mat of [frontArrowMat, backArrowMat]) {
          const arrow = new THREE.Mesh(arrowGeo, mat);
          arrow.position.set(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
          arrow.rotation.z = angle + flip;
          arrow.renderOrder = mat === frontArrowMat ? 999 : 997;
          holder.add(arrow);
        }
      }

      // Grab knob on the ring, front and back.
      const kx = Math.cos(knobAngle) * radius;
      const ky = Math.sin(knobAngle) * radius;
      const knobGeo = new THREE.SphereGeometry(0.2, 20, 20);
      const knobFront = new THREE.Mesh(knobGeo, pass(0.98, THREE.LessEqualDepth));
      knobFront.position.set(kx, ky, 0);
      knobFront.renderOrder = 999;
      const knobBack = new THREE.Mesh(knobGeo, pass(0.18, THREE.GreaterDepth));
      knobBack.position.set(kx, ky, 0);
      knobBack.renderOrder = 997;
      holder.add(knobFront, knobBack);

      const label3d = createLabelSprite(label, labelBg);
      label3d.position.set(Math.cos(knobAngle) * (radius + 0.85), Math.sin(knobAngle) * (radius + 0.85), 0);
      holder.add(label3d);

      // Wide invisible hit ring for fingers.
      const hit = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.34, 8, 36), new THREE.MeshBasicMaterial({ visible: false }));
      hit.userData = { gizmoType: 'rotate', axis } satisfies GizmoHit;
      holder.add(hit);

      if (axis === 'y') {
        holder.rotation.order = 'YXZ';
        holder.rotation.x = Math.PI / 2;
      } else if (axis === 'x') {
        holder.rotation.y = Math.PI / 2;
      }
      return holder;
    };

    this.rotateGroup.add(makeRing('y', AXIS_COLOR.y, labels.spin, '#059669', Math.PI * 0.25));
    this.rotateGroup.add(makeRing('x', AXIS_COLOR.x, labels.tilt, '#dc2626', Math.PI * 0.65));
    this.rotateGroup.add(makeRing('z', AXIS_COLOR.z, labels.roll, '#2563eb', Math.PI * 0.35));
    this.rotateGroup.visible = false;
  }
}

function createLabelSprite(text: string, bg: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(12, 12, 232, 72, 36);
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 38px Nunito, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 50);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false }));
  sprite.scale.set(1.35, 0.5, 1);
  sprite.renderOrder = 1000;
  return sprite;
}

function makeHoleTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(203, 213, 225, 0.35)';
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(-16, 16);
  ctx.lineTo(16, -16);
  ctx.moveTo(0, 64);
  ctx.lineTo(64, 0);
  ctx.moveTo(48, 80);
  ctx.lineTo(80, 48);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

