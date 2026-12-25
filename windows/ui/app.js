import { call, on } from './bridge.js';
import { ask } from './dialogs.js';
import { h, icon } from './parts.js';
import { PAGES } from './pages.js';
import { showSetup } from './setup.js';

// What every page may need. Kept up to date from the moment this file runs, so no event is missed.
const store = { status: undefined, assessment: undefined };
let isQuitting = false;

on('assessed', (assessment) => {
  store.assessment = assessment;
});
on('state', (state) => {
  if (store.status) {
    store.status.state = state;
  }
});

const showPages = () => {
  const main = h('main');
  let controller = new AbortController();
  const buttons = PAGES.map((page) => {
    const button = h('button', { type: 'button', onclick: () => open(page) }, icon(page.icon), page.name);
    return { page, button };
  });
  const open = (page) => {
    controller.abort();
    controller = new AbortController();
    for (const other of buttons) {
      if (other.page === page) {
        other.button.setAttribute('aria-current', 'page');
      } else {
        other.button.removeAttribute('aria-current');
      }
    }
    main.replaceChildren(h('div', { class: 'page' }, page.render({ store, signal: controller.signal })));
    main.scrollTop = 0;
  };
  document.body.replaceChildren(
    h(
      'div',
      { class: 'frame' },
      h(
        'nav',
        { class: 'rail', 'aria-label': 'Pages' },
        h('div', { class: 'brand' }, h('img', { src: 'logo.svg', alt: '' }), 'Immich'),
        h('ul', { class: 'pages' }, buttons.map(({ button }) => h('li', {}, button))),
      ),
      main,
    ),
  );
  open(PAGES[0]);
};

const showQuitting = () => {
  isQuitting = true;
  document.body.replaceChildren(
    h('main', { class: 'alone' }, h('h1', {}, 'Closing Immich'), h('p', { class: 'intro', role: 'status' }, 'Saving everything. This window closes by itself.')),
  );
};

on('quitting', showQuitting);

on('closeAsked', async () => {
  if (isQuitting || document.querySelector('dialog')) {
    return;
  }
  if (!store.status || store.status.state.phase === 'stopped') {
    await call('quit');
    return;
  }
  const choice = await ask({
    title: 'Close Immich?',
    text: "Phones and browsers can't connect while it is closed. You can also keep it running in the background, next to the clock.",
    buttons: [
      { label: 'Close Immich', value: 'quit', kind: 'primary' },
      { label: 'Keep it running', value: 'background' },
      { label: 'Cancel' },
    ],
  });
  if (choice === 'quit') {
    await call('quit');
  } else if (choice === 'background') {
    await call('setBackground', { ...(await call('getBackground')), keepInTray: true });
    await call('closeWindow');
  }
});

const start = async () => {
  store.status = await call('load');
  store.assessment ??= store.status.assessment;
  const needsAccount = store.status.state.phase === 'ready' && store.status.hasAdmin === false;
  if (store.status.setupComplete && !needsAccount) {
    showPages();
    return;
  }
  await showSetup({
    store,
    onDone: async ({ problems }) => {
      store.status = await call('load');
      showPages();
      if (problems.length > 0) {
        await ask({ title: 'Some folders were not added', text: problems.join('\n'), buttons: [{ label: 'OK', kind: 'primary' }] });
      }
    },
  });
};

start().catch((error) => {
  document.body.replaceChildren(h('main', { class: 'alone' }, h('h1', {}, 'Immich could not start'), h('p', { class: 'intro' }, error.message)));
});
