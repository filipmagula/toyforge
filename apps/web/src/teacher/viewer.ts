import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { isKidCadRecipe, KIDCAD_MM_PER_UNIT, type ModelSummary } from '@toyforge/shared';
import { h } from '../dom';
import { t } from '../i18n';
import { hasWebGL2 } from '../webgl';
import { createScene } from '../builder/scene';
import { button } from './ui';

/**
 * Parses a KidCAD STL (mm, Z up, resting on z = 0) into scene units (Y up, resting on y = 0).
 * STL carries no colour, so the preview uses one neutral tone.
 */
export function kidCadStlToObject(buf: ArrayBuffer): THREE.Group {
  const geo = new STLLoader().parse(buf);
  geo.rotateX(-Math.PI / 2);
  geo.scale(1 / KIDCAD_MM_PER_UNIT, 1 / KIDCAD_MM_PER_UNIT, 1 / KIDCAD_MM_PER_UNIT);
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.5, metalness: 0.05 }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

/**
 * Shows a submitted model in an orbitable 3D view. Character models are rebuilt from their recipe;
 * KidCAD models have no recipe-level geometry, so their uploaded STL is downloaded and shown instead.
 */
export function openViewer(m: ModelSummary, loadStl: () => Promise<ArrayBuffer>): void {
  if (!hasWebGL2()) return;
  const box = h('div', { class: 'w-full h-[60dvh] rounded-2xl overflow-hidden bg-gradient-to-b from-sky-200 to-indigo-100' });
  const overlay = h('div', { class: 'fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3', role: 'dialog', 'aria-modal': 'true' });
  let handle: ReturnType<typeof createScene> | null = null;
  const close = () => { handle?.dispose(); overlay.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  overlay.append(h('div', { class: 'bg-white rounded-3xl max-w-3xl w-full p-4 space-y-3' },
    h('div', { class: 'flex items-center justify-between gap-2' },
      h('p', { class: 'font-bold text-slate-800 truncate' }, `${m.characterName} — ${t('dash.by', { maker: m.makerName })}`),
      button(t('dash.close3d'), close, { small: true, icon: 'X' })),
    box));
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  handle = createScene(box);
  if (isKidCadRecipe(m.recipe)) {
    const view = handle;
    void loadStl()
      .then((buf) => { if (handle === view) view.setObject(kidCadStlToObject(buf)); })
      .catch(() => box.replaceChildren(h('p', { class: 'p-6 text-center font-bold text-slate-500' }, t('error.internal', { code: '' }))));
  } else {
    handle.setCharacter(m.recipe);
  }
}
