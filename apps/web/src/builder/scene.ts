import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Recipe } from '@toyforge/shared';
import { buildCharacter, disposeObject } from './character';
import { buildBackdrop, DEFAULT_FOG, type Backdrop, type BackdropId } from './backdrops';

export interface SceneHandle {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  setCharacter(recipe: Recipe): void;
  /** Shows any model in the same framing as a character (used for uploaded STL previews). */
  setObject(obj: THREE.Group): void;
  setBackdrop(id: BackdropId): void;
  current(): THREE.Group;
  render(): void;
  /** Renders without the backdrop (used for thumbnails). Leaves the visible frame unchanged. */
  renderPlain(): void;
  resize(): void;
  dispose(): void;
}

export function createScene(container: HTMLElement): SceneHandle {
  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2(DEFAULT_FOG, 0.015);
  scene.fog = fog;

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 7, 18);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.style.display = 'block';
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.target.set(0, 4.5, 0);
  controls.minDistance = 7;
  controls.maxDistance = 35;
  controls.maxPolarAngle = Math.PI / 2 + 0.1;
  controls.enablePan = false;

  // Lighting re-tuned for physically based intensities (three r155+) to match the r128 prototype look.
  scene.add(new THREE.HemisphereLight(0xffffff, 0xdbeafe, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(10, 20, 15);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -8;
  key.shadow.camera.right = 8;
  key.shadow.camera.top = 12;
  key.shadow.camera.bottom = -4;
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbae6fd, 0.9);
  fill.position.set(-10, 8, -10);
  scene.add(fill);

  const bed = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 0.2, 48), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }));
  bed.position.y = -0.1;
  bed.receiveShadow = true;
  scene.add(bed);
  const grid = new THREE.GridHelper(12, 12, 0x38bdf8, 0xcbd5e1);
  grid.position.y = 0.01;
  scene.add(grid);

  let character = new THREE.Group();
  scene.add(character);

  const backdropRoot = new THREE.Group();
  scene.add(backdropRoot);
  let backdrop: Backdrop = buildBackdrop('plain');
  backdropRoot.add(backdrop.group);

  const setObject = (obj: THREE.Group) => {
    scene.remove(character);
    disposeObject(character);
    character = obj;
    scene.add(character);
  };
  const render = () => renderer.render(scene, camera);
  const renderPlain = () => {
    const bg = scene.background;
    const fogColor = fog.color.getHex();
    const visible = backdropRoot.visible;
    scene.background = null;
    fog.color.setHex(DEFAULT_FOG);
    backdropRoot.visible = false;
    renderer.render(scene, camera);
    // Restore immediately so the on-screen frame keeps the backdrop
    scene.background = bg;
    fog.color.setHex(fogColor);
    backdropRoot.visible = visible;
    renderer.render(scene, camera);
  };
  const resize = () => {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, true);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  let raf = 0;
  let last = performance.now();
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    backdrop.update?.(Math.min(0.1, (now - last) / 1000));
    last = now;
    controls.update();
    render();
  };
  loop();

  return {
    renderer, scene, camera, controls, render, resize,
    current: () => character,
    setBackdrop(id) {
      const next = buildBackdrop(id);
      backdropRoot.remove(backdrop.group);
      disposeObject(backdrop.group);
      backdrop.textures.forEach((t) => t.dispose());
      backdrop = next;
      backdropRoot.add(next.group);
      scene.background = next.background;
      fog.color.setHex(next.fog);
    },
    renderPlain,
    setCharacter: (recipe) => setObject(buildCharacter(recipe)),
    setObject,
    dispose() {
      cancelAnimationFrame(raf);
      backdrop.textures.forEach((t) => t.dispose());
      ro.disconnect();
      controls.dispose();
      disposeObject(scene);
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
