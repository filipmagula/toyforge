import '../styles.css';
import './kidcad.css';
import { isKidCadRecipe, type KidCadRecipe } from '@toyforge/shared';
import { h } from '../dom';
import { icon } from '../icons';
import { applyI18n, initLang, t, type MessageKey } from '../i18n';
import { mountLangSwitcher } from '../i18n/switcher';
import { hasWebGL2 } from '../webgl';
import { memoryQueue, openQueue } from '../net/queue';
import { createSync } from '../net/sync';
import { createFinishModal, type ModelSource } from '../builder/ui/finishModal';
import { memoryLibrary, openLibrary, openedEntry } from '../device/library';
import { mountClassPill } from '../builder/ui/topBar';
import { createClassState } from '../builder/ui/classField';
import { captureThumbnail } from '../builder/thumbnail';
import { SHAPE_SVG } from './icons';
import { PRIMITIVES, type Primitive } from './geometry';
import { Editor, itemsFromRecipe } from './editor';
import { boundsOfNodes, nodeFrame, type SceneNode } from './model';
import { exportKidCadStl, kidcadRecipe } from './stl';
import { Interaction } from './interaction';
import { KidCadView, type CameraView, type Mode } from './view';

/** Pastel palette from the prototype. */
const PALETTE = ['#e88b73', '#a3bfa8', '#b8a9cc', '#e8a26b', '#95b8d1', '#f4d06f', '#f28482', '#ffffff', '#475569'];
const SHAPE_COLOR: Record<Primitive, string> = {
  cube: '#e88b73', cuboid: '#a3bfa8', sphere: '#b8a9cc', cylinder: '#e8a26b', cone: '#e57e68',
  pyramid: '#9db89e', prism: '#b8a6c9', dome: '#95b8d1', torus: '#e89d6b',
};
const SLIDER_MAX = 12;
const MODE_KEY: Record<Mode, MessageKey> = { move: 'kc.modeMove', resize: 'kc.modeResize', rotate: 'kc.modeRotate' };
const MODES: readonly Mode[] = ['move', 'resize', 'rotate'];

/** Stroke paths for the mode switch and history buttons (from the prototype). */
const ICON_PATH = {
  move: '<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>',
  resize: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><polyline points="21 3 21 8 16 8"/>',
  undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
  redo: '<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>',
} as const;

function strokeIcon(path: string, cls: string): SVGElement {
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" class="${cls}" aria-hidden="true">${path}</svg>`;
  return tpl.content.firstElementChild as SVGElement;
}

function shapeArt(shape: Primitive, cls: string): HTMLElement {
  const el = h('span', { class: cls });
  el.innerHTML = SHAPE_SVG[shape];
  return el;
}

function btn(cls: string, children: (Node | string)[], onClick: () => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  return h('button', { type: 'button', class: `kc-btn ${cls}`, onclick: onClick, ...attrs }, ...children);
}

async function main(): Promise<void> {
  initLang();
  const root = document.getElementById('app')!;
  document.title = `${t('kc.title')} · ToyForge 3D`;
  if (!hasWebGL2()) {
    root.replaceChildren(h('div', { class: 'min-h-dvh flex items-center justify-center p-6 text-center' },
      h('div', { class: 'max-w-md bg-white rounded-3xl border-4 border-sky-300 p-6 shadow-xl space-y-3' },
        h('h1', { class: 'text-xl font-bold text-slate-800' }, t('unsupported.title')),
        h('p', { class: 'text-slate-600' }, t('unsupported.body')))));
    return;
  }
  document.body.classList.add('builder');
  // The canvas labels use Nunito; make sure it is ready before the rotate rings are built.
  await document.fonts?.load('bold 38px Nunito').catch(() => undefined);

  const editor = new Editor();
  let mode: Mode = 'move';
  let fine = false;
  let multi = false;

  // --- 3D board and pointer handling -----------------------------------------
  const pill = h('div', { class: 'hidden fixed z-[80] pointer-events-none -translate-x-1/2 -translate-y-1/2 bg-white/95 px-4 py-2.5 rounded-2xl shadow-2xl border-2 border-sky-500 font-extrabold text-slate-800 text-base flex items-center gap-2', 'aria-hidden': 'true' });
  const canvasBox = h('div', { class: 'absolute inset-0' });
  const view = new KidCadView(canvasBox, { spin: t('kc.spin'), tilt: t('kc.tilt'), roll: t('kc.roll') });
  const interaction = new Interaction({
    view,
    editor,
    pill,
    getMode: () => mode,
    getFine: () => fine,
    getMultiSelect: () => multi,
    onShapeAdded: () => undefined,
  });

  // --- header ----------------------------------------------------------------
  const classPill = h('div', { class: 'flex items-center gap-2 min-w-0' });
  const langSlot = h('div');
  const brand = h('div', { class: 'pointer-events-auto flex items-center gap-2.5 bg-white/95 backdrop-blur-md px-3 py-2 rounded-2xl shadow-lg border border-slate-200/80' },
    h('a', { href: '/', class: 'w-10 h-10 rounded-xl bg-gradient-to-br from-orange-400 via-rose-500 to-indigo-500 flex items-center justify-center text-white shadow-inner', title: t('kc.backToBuilder'), 'data-i18n-title': 'kc.backToBuilder', 'aria-label': t('kc.backToBuilder') }, icon('Box', 'w-6 h-6')),
    h('div', { class: 'hidden lg:block leading-tight' },
      h('div', { class: 'font-extrabold text-lg text-slate-800' }, 'KidCAD ', h('span', { class: 'text-sky-600' }, '3D')),
      h('div', { class: 'text-[11px] font-bold text-slate-400 uppercase tracking-wide', 'data-i18n': 'kc.tagline' }, t('kc.tagline'))),
    langSlot);

  const modeButtons = {} as Record<Mode, HTMLButtonElement>;
  const modeSwitch = h('div', { class: 'pointer-events-auto flex items-center bg-white/95 backdrop-blur-md p-1.5 rounded-2xl shadow-lg border border-slate-200/80 gap-1.5' });
  for (const m of MODES) {
    modeButtons[m] = btn('flex items-center gap-2 px-4 sm:px-5 py-3 rounded-xl font-extrabold text-base sm:text-lg text-slate-700 min-h-[52px]',
      [strokeIcon(ICON_PATH[m], 'w-6 h-6'), h('span', { 'data-i18n': MODE_KEY[m] }, t(MODE_KEY[m]))],
      () => { mode = m; refresh(); });
    modeSwitch.append(modeButtons[m]);
  }

  const undoBtn = btn('w-12 h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 disabled:opacity-40 flex items-center justify-center', [strokeIcon(ICON_PATH.undo, 'w-6 h-6')], () => editor.undo(), { title: t('kc.undo'), 'data-i18n-title': 'kc.undo' });
  const redoBtn = btn('w-12 h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 disabled:opacity-40 flex items-center justify-center', [strokeIcon(ICON_PATH.redo, 'w-6 h-6')], () => editor.redo(), { title: t('kc.redo'), 'data-i18n-title': 'kc.redo' });
  const multiBtn = btn('h-12 px-3 rounded-xl font-extrabold text-sm border flex items-center gap-1.5', [icon('Grid3x3', 'w-5 h-5'), h('span', { class: 'hidden md:inline', 'data-i18n': 'kc.multi' }, t('kc.multi'))], () => { multi = !multi; refresh(); }, { title: t('kc.multi'), 'data-i18n-title': 'kc.multi' });
  const fineLabel = h('span', {}, t('kc.fineOff'));
  const fineBtn = btn('h-12 px-3 rounded-xl font-extrabold text-sm border flex items-center gap-1.5', [icon('Crosshair', 'w-5 h-5'), fineLabel], () => { fine = !fine; refresh(); }, { title: t('kc.fineTitle') });
  const clearBtn = btn('w-12 h-12 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 flex items-center justify-center', [icon('Trash2', 'w-6 h-6')], () => { clearModal.classList.remove('hidden'); }, { title: t('kc.clearTitle'), 'data-i18n-title': 'kc.clearTitle' });
  const finishBtn = h('button', { type: 'button', class: 'kc-btn h-12 px-3 sm:px-4 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 hover:from-amber-500 hover:to-orange-600 text-white font-extrabold text-sm shadow-[0_4px_0_#c2410c] flex items-center gap-2', title: t('builder.finish'), 'data-i18n-title': 'builder.finish', onclick: () => openFinish() },
    icon('Rocket', 'w-5 h-5'), h('span', { class: 'hidden sm:inline', 'data-i18n': 'builder.finish' }, t('builder.finish')));
  const actions = h('div', { class: 'pointer-events-auto flex items-center gap-1.5 bg-white/95 backdrop-blur-md p-1.5 rounded-2xl shadow-lg border border-slate-200/80' },
    undoBtn, redoBtn, h('div', { class: 'w-px h-7 bg-slate-200 mx-0.5' }), multiBtn, fineBtn, clearBtn);
  // Finish & Send sits alone in the bottom-right corner.
  const finishDock = h('div', { class: 'fixed bottom-3 right-3 z-20 pointer-events-auto' }, finishBtn);
  const header = h('header', { class: 'fixed top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none' },
    h('div', { class: 'flex items-center gap-2 flex-wrap' }, brand, h('div', { class: 'pointer-events-auto' }, classPill)),
    modeSwitch, actions);

  // --- shape library ---------------------------------------------------------
  const tileList = h('div', { class: 'flex-1 overflow-y-auto p-2 space-y-2 kc-scroll' });
  for (const shape of PRIMITIVES) {
    const tile = h('div', {
      class: 'kc-tile flex flex-col items-center justify-center p-2 rounded-2xl bg-slate-50 hover:bg-sky-50 border-2 border-slate-200/70 hover:border-sky-300 cursor-grab select-none',
      role: 'button', tabindex: '0', 'data-shape': shape,
    },
      shapeArt(shape, 'block'),
      h('span', { class: 'text-xs font-extrabold text-slate-700 mt-1 text-center leading-tight', 'data-i18n': `kc.shape.${shape}` }, t(`kc.shape.${shape}`)));
    tile.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pill.replaceChildren(shapeArt(shape, 'w-8 h-8 flex items-center justify-center'), h('span', {}, t(`kc.shape.${shape}`)));
      interaction.beginLibraryDrag(e, shape, SHAPE_COLOR[shape]);
    });
    tileList.append(tile);
  }
  const aside = h('aside', { class: 'fixed left-3 top-24 bottom-3 z-20 w-[108px] sm:w-[126px] pointer-events-none flex flex-col' },
    h('div', { class: 'pointer-events-auto bg-white/95 backdrop-blur-md rounded-3xl shadow-xl border border-slate-200/80 flex flex-col h-full overflow-hidden' },
      h('div', { class: 'px-2 pt-3 pb-2 text-center border-b border-slate-100' },
        h('span', { class: 'font-extrabold text-sm sm:text-base text-slate-700', 'data-i18n': 'kc.shapes' }, t('kc.shapes')),
        h('p', { class: 'text-[10px] font-bold text-slate-400 leading-tight', 'data-i18n': 'kc.shapesHint' }, t('kc.shapesHint'))),
      tileList));

  // --- camera ----------------------------------------------------------------
  const cameraBtn = (which: CameraView, key: MessageKey, cls: string) => btn(`w-12 h-12 rounded-xl bg-slate-100 hover:bg-sky-50 text-slate-700 hover:text-sky-600 flex items-center justify-center font-extrabold text-xs ${cls}`,
    [h('span', { 'data-i18n': key }, t(key))], () => view.setCameraView(which), { title: t(key), 'data-i18n-title': key });
  const cameraPanel = h('div', { class: 'fixed right-3 top-24 z-20 pointer-events-none flex flex-col gap-2' },
    h('div', { class: 'pointer-events-auto bg-white/95 backdrop-blur-md p-1.5 rounded-2xl shadow-lg border border-slate-200/80 flex flex-col gap-1.5' },
      cameraBtn('home', 'kc.view3d', ''),
      cameraBtn('top', 'kc.viewTop', ''),
      cameraBtn('front', 'kc.viewFront', ''),
      cameraBtn('side', 'kc.viewSide', ''),
      h('div', { class: 'h-px bg-slate-200 my-0.5' }),
      btn('w-12 h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xl', ['+'], () => view.zoom(0.82), { title: t('kc.zoomIn'), 'data-i18n-title': 'kc.zoomIn' }),
      btn('w-12 h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xl', ['−'], () => view.zoom(1.22), { title: t('kc.zoomOut'), 'data-i18n-title': 'kc.zoomOut' })));

  // --- bottom: helper, or inspector while something is selected ----------------
  const helperText = h('p', { class: 'text-sm sm:text-base font-bold text-slate-700', 'data-i18n': 'kc.helper' }, t('kc.helper'));
  const helper = h('div', { class: 'pointer-events-auto bg-white/95 backdrop-blur-md px-5 py-3.5 rounded-2xl shadow-xl border border-slate-200/80 flex items-center gap-3 max-w-xl' },
    h('span', { class: 'text-2xl' }, '✨'), helperText);

  const badge = h('span', { class: 'px-3 py-1 rounded-xl bg-sky-100 text-sky-800 font-extrabold text-sm sm:text-base' });
  const holeDot = h('span', { class: 'w-3.5 h-3.5 rounded-full border border-slate-500' });
  const holeLabel = h('span', { 'data-i18n': 'kc.solid' }, t('kc.solid'));
  const holeBtn = btn('px-3 py-1.5 rounded-xl font-extrabold text-xs sm:text-sm border-2 flex items-center gap-1.5', [holeDot, holeLabel], () => {
    const sel = editor.selectedNodes();
    if (sel.length) editor.setHole(!sel.every((n) => n.hole));
  }, { title: t('kc.holeTitle'), 'data-i18n-title': 'kc.holeTitle' });
  const swatches = h('div', { class: 'flex items-center gap-1.5 flex-wrap' },
    ...PALETTE.map((hex) => h('button', { type: 'button', class: 'kc-btn w-7 h-7 sm:w-8 sm:h-8 rounded-full border-2 border-slate-300 shadow-sm', style: `background-color:${hex}`, 'aria-label': hex, onclick: () => { if (editor.selection.length) editor.setColor(hex); } })));
  const labelled = (key: MessageKey) => h('span', { 'data-i18n': key }, t(key));
  const actionBtn = (cls: string, key: MessageKey, onClick: () => void) => btn(`px-3 py-2 rounded-xl font-extrabold text-xs sm:text-sm min-h-[44px] flex items-center gap-1.5 ${cls}`, [labelled(key)], onClick);
  const mergeBtn = actionBtn('bg-amber-500 hover:bg-amber-600 text-white shadow-md shadow-amber-500/25 hidden', 'kc.merge', () => editor.mergeSelected());
  const groupBtn = actionBtn('bg-emerald-600 hover:bg-emerald-700 text-white shadow-md hidden', 'kc.group', () => editor.groupSelected());
  const ungroupBtn = actionBtn('bg-teal-100 hover:bg-teal-200 text-teal-800 hidden', 'kc.ungroup', () => editor.ungroupSelected());
  const copyBtn = actionBtn('bg-indigo-50 hover:bg-indigo-100 text-indigo-700', 'kc.copy', () => editor.duplicateSelected());
  const deleteBtn = actionBtn('bg-rose-100 hover:bg-rose-200 text-rose-700', 'kc.delete', () => editor.deleteSelected());
  const topRow = h('div', { class: 'flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100' },
    h('div', { class: 'flex items-center gap-2 flex-wrap' }, badge, holeBtn, swatches),
    h('div', { class: 'flex items-center gap-1.5 flex-wrap' }, mergeBtn, groupBtn, ungroupBtn, copyBtn, deleteBtn));

  const moveControls = h('div', { class: 'pt-3 flex flex-col sm:flex-row items-center justify-between gap-3' },
    h('span', { class: 'text-sm font-bold text-slate-600', 'data-i18n': 'kc.moveHint' }, t('kc.moveHint')),
    h('div', { class: 'flex items-center gap-2' },
      actionBtn('bg-slate-100 hover:bg-slate-200 text-slate-700 px-3.5 py-2.5 min-h-[48px]', 'kc.down', () => editor.nudgeHeight(-0.5)),
      actionBtn('bg-emerald-100 hover:bg-emerald-200 text-emerald-800 px-3.5 py-2.5 min-h-[48px]', 'kc.floor', () => editor.dropToFloor()),
      actionBtn('bg-slate-100 hover:bg-slate-200 text-slate-700 px-3.5 py-2.5 min-h-[48px]', 'kc.up', () => editor.nudgeHeight(0.5))));

  type Axis = 'x' | 'y' | 'z';
  const sliders = {} as Record<Axis, { input: HTMLInputElement; value: HTMLElement }>;
  const sizeCard = (axis: Axis, key: MessageKey, tone: string) => {
    const value = h('span', { class: 'text-xs font-extrabold text-slate-700 bg-white px-2 py-0.5 rounded-md border' }, '2.0');
    const input = h('input', { type: 'range', min: '0.2', max: String(SLIDER_MAX), step: '0.5', value: '2', class: 'kc-slider w-full' });
    input.addEventListener('input', () => onSlider(axis, input.value, false));
    input.addEventListener('change', () => onSlider(axis, input.value, true));
    sliders[axis] = { input, value };
    return h('div', { class: 'bg-slate-50 p-2.5 rounded-2xl border border-slate-200/70' },
      h('div', { class: 'flex justify-between items-center mb-1' },
        h('span', { class: `text-xs font-extrabold uppercase tracking-wider ${tone}`, 'data-i18n': key }, t(key)),
        value),
      input);
  };
  const resizeControls = h('div', { class: 'pt-3 grid grid-cols-1 sm:grid-cols-4 gap-3' },
    h('p', { class: 'text-sm font-bold text-slate-600 sm:self-center', 'data-i18n': 'kc.resizeHint' }, t('kc.resizeHint')),
    sizeCard('x', 'kc.width', 'text-rose-600'),
    sizeCard('y', 'kc.height', 'text-emerald-600'),
    sizeCard('z', 'kc.depth', 'text-sky-600'));

  const turnCard = (axis: Axis, key: MessageKey, tone: string) => h('div', { class: 'bg-slate-50 p-2 rounded-2xl border border-slate-200/70 flex flex-col items-center' },
    h('span', { class: `text-xs font-extrabold uppercase mb-1.5 ${tone}`, 'data-i18n': key }, t(key)),
    h('div', { class: 'flex items-center gap-1.5 w-full' },
      btn('flex-1 justify-center py-2.5 rounded-xl bg-white border border-slate-200 shadow-sm font-extrabold text-slate-700 text-sm min-h-[46px]', ['−15°'], () => turn(axis, -15)),
      btn('flex-1 justify-center py-2.5 rounded-xl bg-white border border-slate-200 shadow-sm font-extrabold text-slate-700 text-sm min-h-[46px]', ['+15°'], () => turn(axis, 15))));
  const rotateControls = h('div', { class: 'pt-3 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-center' },
    h('p', { class: 'text-sm font-bold text-slate-600', 'data-i18n': 'kc.rotateHint' }, t('kc.rotateHint')),
    turnCard('y', 'kc.spin', 'text-emerald-600'),
    turnCard('x', 'kc.tilt', 'text-rose-600'),
    turnCard('z', 'kc.roll', 'text-sky-600'));

  const modeControls: Record<Mode, HTMLElement> = { move: moveControls, resize: resizeControls, rotate: rotateControls };
  const inspector = h('div', { class: 'hidden pointer-events-auto bg-white/95 backdrop-blur-md rounded-3xl shadow-2xl border border-slate-200/90 p-3 sm:p-4 w-full max-w-3xl' },
    topRow, moveControls, resizeControls, rotateControls);
  const bottom = h('section', { class: 'fixed bottom-3 left-[120px] sm:left-[140px] right-[4.5rem] md:right-[11.5rem] z-20 pointer-events-none flex justify-center' }, helper, inspector);

  // --- clear confirmation (no browser confirm()) ------------------------------
  const clearModal = h('div', { class: 'hidden fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'bg-white rounded-3xl p-6 max-w-sm w-full shadow-2xl border-2 border-slate-100 text-center' },
      h('div', { class: 'w-16 h-16 rounded-2xl bg-rose-100 text-rose-600 mx-auto flex items-center justify-center mb-4' }, icon('Trash2', 'w-9 h-9')),
      h('h3', { class: 'font-extrabold text-2xl text-slate-800 mb-2', 'data-i18n': 'kc.clearQ' }, t('kc.clearQ')),
      h('p', { class: 'text-slate-500 font-semibold mb-6', 'data-i18n': 'kc.clearBody' }, t('kc.clearBody')),
      h('div', { class: 'flex gap-3' },
        btn('flex-1 py-3.5 rounded-2xl bg-slate-100 hover:bg-slate-200 font-extrabold text-slate-700 text-base', [labelled('kc.keep')], () => clearModal.classList.add('hidden')),
        btn('flex-1 py-3.5 rounded-2xl bg-rose-500 hover:bg-rose-600 font-extrabold text-white text-base shadow-lg shadow-rose-500/30', [labelled('kc.clearAll')], () => {
          clearModal.classList.add('hidden');
          editor.clearAll();
        }))));

  root.className = 'h-dvh w-screen overflow-hidden text-slate-800';
  root.append(canvasBox, header, aside, cameraPanel, bottom, finishDock, pill, clearModal);

  // --- sync the panels with the editor ----------------------------------------
  function turn(axis: Axis, degrees: number): void {
    const n = editor.primary;
    if (!n) return;
    const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    n.rotation[idx] += (degrees * Math.PI) / 180;
    const lowest = boundsOfNodes([n]).min.y;
    if (lowest < 0) n.position[1] += -lowest;
    editor.commit();
  }

  function onSlider(axis: Axis, raw: string, final: boolean): void {
    const n = editor.primary;
    if (!n) return;
    const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    const next = Number(raw);
    const diff = next - n.scale[idx];
    n.scale[idx] = next;
    // Changing height keeps the bottom where it was.
    if (axis === 'y') n.position[1] = Math.max(next / 2, n.position[1] + diff / 2);
    if (final) editor.commit();
    else editor.touch();
  }

  function shapeName(n: SceneNode): string {
    if (n.shape === 'group') return t('kc.shape.group');
    if (n.shape === 'custom') return t('kc.shape.custom');
    return t(`kc.shape.${n.shape}`);
  }

  function updateInspector(sel: SceneNode[]): void {
    helper.classList.toggle('hidden', sel.length > 0);
    inspector.classList.toggle('hidden', sel.length === 0);
    if (!sel.length) return;
    const primary = editor.primary!;
    badge.textContent = sel.length > 1 ? t('kc.nShapes', { count: sel.length }) : shapeName(primary);

    const anyHole = sel.some((n) => n.hole);
    holeBtn.className = `kc-btn px-3 py-1.5 rounded-xl font-extrabold text-xs sm:text-sm border-2 flex items-center gap-1.5 ${anyHole ? 'bg-slate-700 text-white border-slate-800' : 'bg-slate-100 text-slate-700 border-slate-300'}`;
    holeDot.style.backgroundColor = anyHole ? '#94a3b8' : primary.color;
    holeLabel.textContent = t(anyHole ? 'kc.hole' : 'kc.solid');
    holeLabel.setAttribute('data-i18n', anyHole ? 'kc.hole' : 'kc.solid');

    mergeBtn.classList.toggle('hidden', sel.length < 2);
    groupBtn.classList.toggle('hidden', sel.length < 2);
    ungroupBtn.classList.toggle('hidden', !sel.some((n) => n.shape === 'group'));
    const mergeLabel = anyHole ? 'kc.cut' : 'kc.merge';
    mergeBtn.firstElementChild!.textContent = t(mergeLabel);
    mergeBtn.firstElementChild!.setAttribute('data-i18n', mergeLabel);

    (['x', 'y', 'z'] as const).forEach((axis, idx) => {
      const v = Number(primary.scale[idx]!.toFixed(1));
      sliders[axis].input.value = String(v);
      sliders[axis].value.textContent = v.toFixed(1);
    });
    for (const m of MODES) modeControls[m].classList.toggle('hidden', m !== mode);
  }

  function updateToolbar(): void {
    for (const m of MODES) {
      const on = m === mode;
      modeButtons[m].className = `kc-btn flex items-center gap-2 px-4 sm:px-5 py-3 rounded-xl font-extrabold text-base sm:text-lg min-h-[52px] ${on ? 'mode-active' : 'text-slate-700 hover:bg-slate-100'}`;
    }
    undoBtn.disabled = !editor.canUndo;
    redoBtn.disabled = !editor.canRedo;
    multiBtn.className = `kc-btn h-12 px-3 rounded-xl font-extrabold text-sm border flex items-center gap-1.5 ${multi ? 'bg-indigo-600 text-white border-indigo-700' : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'}`;
    fineBtn.className = `kc-btn h-12 px-3 rounded-xl font-extrabold text-sm border flex items-center gap-1.5 ${fine ? 'bg-amber-100 text-amber-800 border-amber-300' : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200'}`;
    fineLabel.textContent = t(fine ? 'kc.fineOn' : 'kc.fineOff');
    const step = fine ? '0.1' : '0.5';
    for (const axis of ['x', 'y', 'z'] as const) sliders[axis].input.step = step;
  }

  function refresh(): void {
    const sel = editor.selectedNodes();
    view.sync(editor.items, editor.selection);
    view.updateGizmos(mode, sel.length ? boundsOfNodes(sel) : null, editor.primary ? nodeFrame(editor.primary) : null);
    updateToolbar();
    updateInspector(sel);
  }

  // --- finish: same dialog as the character builder, with a KidCAD source -----------
  const classState = createClassState();
  const queue = await openQueue().catch(() => memoryQueue());
  const sync = createSync(queue);
  const library = await openLibrary().catch(() => memoryLibrary());
  // ?open=ID reopens a model from the library; finishing it again updates that entry.
  const opened = await openedEntry(library, 'kidcad');
  const source: ModelSource = {
    kind: 'kidcad',
    libraryId: opened?.id,
    stl: () => exportKidCadStl(editor.items),
    thumbnail: () => captureThumbnail(view),
    recipe: (): KidCadRecipe => kidcadRecipe(editor.items),
    nameKeys: { label: 'kc.modelName', placeholder: 'kc.modelNamePlaceholder' },
  };
  const modal = createFinishModal({ source, classState, queue, sync, library, onNameChange: () => undefined });
  function openFinish(): void {
    if (!editor.items.length) {
      helperText.textContent = t('kc.helperEmpty');
      helper.classList.remove('hidden');
      return;
    }
    void modal.open();
  }
  sync.onChange(() => { if (modal.isOpen()) void modal.refresh(); });
  classState.subscribe(() => { if (modal.isOpen()) void modal.refresh(); });
  mountClassPill(classPill, classState);
  mountLangSwitcher(langSlot);

  // --- keyboard shortcuts (Tinkercad-style) -------------------------------------
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    if (document.querySelector('[role=dialog]')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); editor.undo(); }
    else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); editor.redo(); }
    else if (mod && key === 'd') { e.preventDefault(); editor.duplicateSelected(); }
    else if ((key === 'delete' || key === 'backspace') && editor.selection.length) { e.preventDefault(); editor.deleteSelected(); }
    else if (key === 'escape') editor.select([]);
  });

  // --- language switch --------------------------------------------------------
  window.addEventListener('langchange', () => {
    applyI18n(root);
    document.title = `${t('kc.title')} · ToyForge 3D`;
    view.setGizmoLabels({ spin: t('kc.spin'), tilt: t('kc.tilt'), roll: t('kc.roll') });
    refresh();
  });

  // --- start ------------------------------------------------------------------
  editor.subscribe(refresh);
  applyI18n(root);
  if (opened && isKidCadRecipe(opened.recipe)) editor.items = itemsFromRecipe(opened.recipe.nodes);
  else editor.addShape('cube', [0, 1, 0], SHAPE_COLOR.cube);
  refresh();
  sync.start();
  void classState.refresh();

  // ?class=CODE from the teacher's link or QR code
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('class');
  if (fromUrl) {
    params.delete('class');
    history.replaceState(null, '', `${location.pathname}${params.size ? `?${params}` : ''}${location.hash}`);
    await classState.join(fromUrl);
  }
}

void main();
