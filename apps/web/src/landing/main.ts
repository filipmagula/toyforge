import '../styles.css';
import { formatClassCode, stlDownloadName, UNTITLED_CHARACTER, validateName } from '@toyforge/shared';
import { downloadBlob, h } from '../dom';
import { icon, type IconName } from '../icons';
import { applyI18n, initLang, t } from '../i18n';
import { mountLangSwitcher } from '../i18n/switcher';
import { getPref, setPref } from '../prefs';
import { classErrorText, createClassState, type ClassState } from '../builder/ui/classField';
import { createFinishModal, type ModelSource } from '../builder/ui/finishModal';
import { memoryLibrary, openLibrary, type Library, type LibraryEntry, type ModelKind } from '../device/library';
import { memoryQueue, openQueue } from '../net/queue';
import { createSync, type Sync } from '../net/sync';

const ROUTE: Record<ModelKind, string> = { toyforge: '/toyforge', kidcad: '/kidcad' };

const CARD = 'block rounded-3xl bg-white/95 p-5 md:p-6 shadow-lg border-4 border-white hover:-translate-y-0.5 hover:shadow-xl transition text-left';
const BTN = 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-sm font-bold border border-slate-200 bg-white hover:bg-slate-50 text-slate-700';

interface Deps {
  classState: ClassState;
  queue: Awaited<ReturnType<typeof openQueue>>;
  sync: Sync;
  library: Library;
}

/** The landing page: pick an app, set up class and name, and find models made on this device. */
async function main(): Promise<void> {
  initLang();
  // The builder used to live at "/?class=CODE" (teacher links and QR codes): forward those to ToyForge.
  if (new URLSearchParams(location.search).has('class')) {
    location.replace(`${ROUTE.toyforge}${location.search}${location.hash}`);
    return;
  }
  const root = document.getElementById('app')!;
  document.title = t('app.title');

  const deps: Deps = {
    classState: createClassState(),
    queue: await openQueue().catch(() => memoryQueue()),
    sync: undefined as unknown as Sync,
    library: await openLibrary().catch(() => memoryLibrary()),
  };
  deps.sync = createSync(deps.queue);
  deps.sync.start();
  void deps.classState.refresh();

  let entries: LibraryEntry[] = [];
  let maker: string | null = null;
  let setupOpen = false;
  let objectUrls: string[] = [];

  async function reload(): Promise<void> {
    entries = await deps.library.list().catch(() => []);
    render();
  }

  function render(): void {
    objectUrls.forEach((u) => URL.revokeObjectURL(u));
    objectUrls = [];
    root.replaceChildren(page());
    applyI18n(root);
  }

  function page(): HTMLElement {
    const langSlot = h('div');
    const header = h('header', { class: 'flex items-center justify-between gap-3' },
      h('div', { class: 'min-w-0' },
        h('h1', { class: 'text-2xl md:text-3xl font-extrabold text-slate-800' }, t('app.title')),
        h('p', { class: 'text-sm md:text-base font-semibold text-slate-600' }, t('landing.tagline'))),
      langSlot);
    mountLangSwitcher(langSlot);

    const actions = h('section', { class: 'grid gap-4 md:grid-cols-3' },
      // The same marks as the apps' own logos (ToyForge: amber Package tile; KidCAD: gradient Box tile).
      actionLink('/toyforge', 'Package', 'landing.toyforge', 'landing.toyforgeDesc', 'bg-amber-400 text-white shadow-inner'),
      actionLink('/kidcad', 'Box', 'landing.kidcad', 'landing.kidcadDesc', 'bg-gradient-to-br from-orange-400 via-rose-500 to-indigo-500 text-white shadow-inner'),
      h('button', { type: 'button', class: CARD, onclick: () => { setupOpen = true; render(); } },
        cardIcon('School', 'bg-sky-100 text-sky-600'),
        h('h2', { class: 'mt-3 text-lg font-extrabold text-slate-800', 'data-i18n': 'landing.setup' }, t('landing.setup')),
        h('p', { class: 'text-sm font-medium text-slate-600', 'data-i18n': 'landing.setupDesc' }, t('landing.setupDesc'))));

    return h('div', { class: 'min-h-dvh bg-gradient-to-b from-sky-200 via-sky-100 to-indigo-100 text-slate-800' },
      h('div', { class: 'max-w-6xl mx-auto p-4 md:p-8 space-y-6 md:space-y-8' },
        header, actions, libraryView()),
      setupOpen ? setupDialog() : null);
  }

  function actionLink(href: string, iconName: IconName, titleKey: 'landing.toyforge' | 'landing.kidcad', descKey: 'landing.toyforgeDesc' | 'landing.kidcadDesc', tint: string): HTMLElement {
    return h('a', { href, class: CARD },
      cardIcon(iconName, tint),
      h('h2', { class: 'mt-3 text-lg font-extrabold text-slate-800', 'data-i18n': titleKey }, t(titleKey)),
      h('p', { class: 'text-sm font-medium text-slate-600', 'data-i18n': descKey }, t(descKey)));
  }

  function cardIcon(name: IconName, tint: string): HTMLElement {
    return h('div', { class: `w-12 h-12 rounded-2xl flex items-center justify-center ${tint}` }, icon(name, 'w-7 h-7'));
  }

  function libraryView(): HTMLElement {
    const makers = [...new Set(entries.map((e) => e.makerName))].sort((a, b) => a.localeCompare(b));
    const shown = maker ? entries.filter((e) => e.makerName === maker) : entries;
    const chip = (label: string, value: string | null) => h('button', {
      type: 'button',
      class: `px-3 py-1.5 rounded-full text-sm font-bold border ${maker === value ? 'bg-sky-500 border-sky-500 text-white' : 'bg-white border-slate-200 text-slate-700'}`,
      onclick: () => { maker = value; render(); },
    }, label);
    return h('section', { class: 'space-y-4' },
      h('h2', { class: 'text-xl font-extrabold text-slate-800', 'data-i18n': 'library.title' }, t('library.title')),
      makers.length > 1 ? h('div', { class: 'flex flex-wrap gap-2' }, chip(t('library.all'), null), ...makers.map((m) => chip(m, m))) : null,
      shown.length
        ? h('div', { class: 'grid gap-4 grid-cols-2 md:grid-cols-3 lg:grid-cols-4' }, ...shown.map(card))
        : h('div', { class: 'rounded-3xl bg-white/80 p-8 text-center font-bold text-slate-500', 'data-i18n': 'library.empty' }, t('library.empty')));
  }

  function card(e: LibraryEntry): HTMLElement {
    const url = URL.createObjectURL(new Blob([e.thumbnail], { type: 'image/png' }));
    objectUrls.push(url);
    const when = new Date(e.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const title = e.title || UNTITLED_CHARACTER;
    return h('article', { class: 'rounded-2xl bg-white shadow-md border border-slate-200 overflow-hidden flex flex-col' },
      h('img', { src: url, alt: '', class: 'w-full aspect-square object-contain bg-gradient-to-b from-sky-100 to-indigo-50' }),
      h('div', { class: 'p-3 space-y-1 flex-1' },
        h('div', { class: 'flex items-center justify-between gap-2' },
          h('span', { class: 'text-[11px] font-extrabold uppercase tracking-wide text-sky-700' }, t(e.kind === 'kidcad' ? 'library.kindKidcad' : 'library.kindToyforge')),
          h('span', { class: 'text-[11px] font-semibold text-slate-400' }, when)),
        h('h3', { class: 'font-extrabold text-slate-800 truncate' }, title),
        h('p', { class: 'text-sm font-semibold text-slate-500 truncate' }, t('library.by', { name: e.makerName }))),
      h('div', { class: 'p-3 pt-0 grid grid-cols-2 gap-2' },
        h('a', { href: `${ROUTE[e.kind]}?open=${encodeURIComponent(e.id)}`, class: `${BTN} col-span-2`, title: t('library.open') },
          icon('Pencil', 'w-4 h-4'), h('span', { 'data-i18n': 'library.open' }, t('library.open'))),
        h('button', { type: 'button', class: BTN, title: t('library.download'), onclick: () => download(e) },
          icon('Download', 'w-4 h-4'), h('span', { class: 'hidden sm:inline', 'data-i18n': 'library.download' }, t('library.download'))),
        h('button', { type: 'button', class: BTN, title: t('library.send'), onclick: () => openSend(e) },
          icon('Send', 'w-4 h-4'), h('span', { class: 'hidden sm:inline', 'data-i18n': 'library.send' }, t('library.send'))),
        h('button', { type: 'button', class: `${BTN} col-span-2 text-rose-600`, onclick: () => void remove(e) },
          icon('Trash2', 'w-4 h-4'), h('span', { 'data-i18n': 'library.delete' }, t('library.delete')))));
  }

  function download(e: LibraryEntry): void {
    const file = stlDownloadName(e.makerName, e.title, new Date(e.createdAt));
    downloadBlob(new Blob([e.stl], { type: 'model/stl' }), file);
  }

  /** Sends a stored model with the same finish dialog the editors use. Nothing new is saved to the library. */
  function openSend(e: LibraryEntry): void {
    const source: ModelSource = {
      kind: e.kind,
      stl: () => e.stl,
      thumbnail: async () => new Blob([e.thumbnail], { type: 'image/png' }),
      recipe: () => e.recipe,
      defaultName: e.title,
      nameKeys: e.kind === 'kidcad' ? { label: 'kc.modelName', placeholder: 'kc.modelNamePlaceholder' } : undefined,
    };
    const modal = createFinishModal({ source, classState: deps.classState, queue: deps.queue, sync: deps.sync, onNameChange: () => undefined });
    void modal.open();
  }

  async function remove(e: LibraryEntry): Promise<void> {
    if (!window.confirm(t('library.deleteConfirm'))) return;
    await deps.library.remove(e.id);
    await reload();
  }

  function setupDialog(): HTMLElement {
    const close = () => { setupOpen = false; render(); };
    const cls = deps.classState.get();
    const msg = h('p', { class: 'min-h-5 text-sm font-bold text-slate-500', role: 'status' });
    const codeInput = h('input', {
      type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 9, placeholder: 'ABC DEF',
      class: 'w-full text-center tracking-[0.3em] uppercase text-xl font-bold px-3 py-2.5 rounded-xl border-2 border-slate-300 focus:border-sky-500 focus:outline-none',
      'aria-label': t('setup.classCode'),
    });
    const join = h('form', { class: 'space-y-2' }, codeInput, h('button', { type: 'submit', class: 'toy-btn w-full bg-emerald-500 hover:bg-emerald-600 text-white font-bold py-2.5 rounded-xl shadow-[0_4px_0_#065f46]', 'data-i18n': 'class.join' }, t('class.join')));
    join.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      msg.className = 'min-h-5 text-sm font-bold text-slate-500';
      msg.textContent = t('class.checking');
      const r = await deps.classState.join(codeInput.value);
      if (r.ok) {
        msg.className = 'min-h-5 text-sm font-bold text-emerald-600';
        msg.textContent = t('class.joined', { name: r.info.name || formatClassCode(r.info.code) });
        setTimeout(render, 700);
      } else {
        msg.className = 'min-h-5 text-sm font-bold text-rose-500';
        msg.textContent = classErrorText(r.error, codeInput.value.toUpperCase());
      }
    });

    const nameInput = h('input', {
      type: 'text', maxlength: 20, autocomplete: 'nickname', value: getPref('makerName') ?? '', placeholder: t('finish.nicknamePlaceholder'),
      class: 'w-full px-3 py-2.5 rounded-xl border-2 border-slate-300 font-bold focus:border-sky-500 focus:outline-none',
    });
    const nameMsg = h('p', { class: 'min-h-4 text-xs font-bold text-rose-500' });
    nameInput.addEventListener('input', () => {
      const v = nameInput.value.trim();
      const check = v ? validateName('maker', v) : null;
      nameMsg.textContent = check && !check.ok ? t(`name.${check.error}` as Parameters<typeof t>[0]) : '';
      if (!check || check.ok) setPref('makerName', v);
    });

    return h('div', { class: 'fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4', role: 'dialog', 'aria-modal': 'true', onclick: (ev: Event) => { if (ev.target === ev.currentTarget) close(); } },
      h('div', { class: 'bg-white rounded-3xl max-w-md w-full p-5 md:p-6 shadow-2xl border-4 border-emerald-300 space-y-5' },
        h('div', { class: 'flex items-center gap-3' },
          cardIcon('School', 'bg-sky-100 text-sky-600'),
          h('h2', { class: 'text-xl font-extrabold text-slate-800', 'data-i18n': 'setup.title' }, t('setup.title'))),
        h('section', { class: 'space-y-2' },
          h('h3', { class: 'text-sm font-extrabold uppercase tracking-wide text-slate-500', 'data-i18n': 'setup.classCode' }, t('setup.classCode')),
          cls
            ? h('div', { class: 'space-y-2' },
              h('p', { class: 'font-bold text-slate-700' }, `${cls.name || formatClassCode(cls.code)}`),
              h('button', { type: 'button', class: 'text-rose-500 font-bold text-sm', onclick: () => { deps.classState.leave(); render(); }, 'data-i18n': 'class.leave' }, t('class.leave')))
            : h('div', { class: 'space-y-2' }, h('p', { class: 'text-sm font-semibold text-slate-500', 'data-i18n': 'setup.noClass' }, t('setup.noClass')), join),
          msg),
        h('section', { class: 'space-y-2' },
          h('h3', { class: 'text-sm font-extrabold uppercase tracking-wide text-slate-500', 'data-i18n': 'setup.name' }, t('setup.name')),
          nameInput, nameMsg,
          h('p', { class: 'text-xs font-semibold text-slate-500', 'data-i18n': 'setup.hint' }, t('setup.hint')),
          h('p', { class: 'text-xs font-semibold text-emerald-600', 'data-i18n': 'setup.saved' }, t('setup.saved'))),
        h('button', { type: 'button', class: 'toy-btn w-full bg-sky-500 hover:bg-sky-600 text-white font-bold py-2.5 rounded-xl shadow-[0_4px_0_#0369a1]', onclick: close, 'data-i18n': 'setup.done' }, t('setup.done'))));
  }

  window.addEventListener('langchange', () => { document.title = t('app.title'); render(); });
  await reload();
}

void main();
