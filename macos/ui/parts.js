// The pieces every page is built from.

export const h = (tag, props = {}, ...children) => {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith('on')) {
      element.addEventListener(name.slice(2), value);
    } else if (typeof value === 'boolean') {
      element.toggleAttribute(name, value);
    } else if (value !== undefined && value !== null) {
      element.setAttribute(name, value);
    }
  }
  element.append(...children.flat().filter((child) => child !== undefined && child !== null && child !== false));
  return element;
};

// Crisp inline SVG icons so macOS renders them sharply without Windows icon fonts.
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><line x1="3" y1="15" x2="21" y2="15"/><circle cx="7.5" cy="17.5" r="0.8" fill="currentColor"/></svg>',
  speed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16a8 8 0 1 1 16 0"/><line x1="12" y1="16" x2="16" y2="10"/></svg>',
  background: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M7.5 6.5a7 7 0 1 0 9 0"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  good: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 13 10 18 19 7"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4L3 20h18z"/><line x1="12" y1="10" x2="12" y2="14"/><circle cx="12" cy="17" r="0.8" fill="currentColor"/></svg>',
  bad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="8" r="0.8" fill="currentColor"/></svg>',
};

export const icon = (name) => {
  const el = h('span', { class: `icon icon-${name}`, 'aria-hidden': 'true' });
  el.innerHTML = ICONS[name] ?? '';
  return el;
};

const GIB = 1024 ** 3;
const numbers = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const fractions = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

export const count = (value, one, many) => `${numbers.format(value)} ${value === 1 ? one : many}`;

export const size = (bytes) => {
  for (const [unit, factor] of [
    ['TB', 1024 ** 4],
    ['GB', GIB],
    ['MB', 1024 ** 2],
  ]) {
    if (bytes >= factor) {
      const value = bytes / factor;
      return `${(value < 10 ? fractions : numbers).format(value)} ${unit}`;
    }
  }
  return bytes > 0 ? 'less than 1 MB' : '0 GB';
};

export const describePhotos = ({ photos, videos, bytes }) => {
  const parts = [count(photos, 'photo', 'photos')];
  if (videos > 0) {
    parts.push(count(videos, 'video', 'videos'));
  }
  const total = parts.join(' and ');
  return bytes > 0 ? `${total}, ${size(bytes)}` : total;
};

/** A button that shows it is busy, and reports what went wrong beside it. */
export const actionButton = ({ label, busy, kind = 'plain', report, disabled = false }, action) => {
  const button = h('button', { class: `button ${kind}`, type: 'button', disabled }, label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = busy ?? label;
    report?.('');
    try {
      await action();
    } catch (error) {
      report?.(error.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
  return button;
};

/** Where a page says what went wrong. Screen readers read it out when it changes. */
export const createReport = () => {
  const element = h('p', { class: 'report', role: 'alert' });
  const report = (message) => {
    element.textContent = message;
  };
  return { element, report };
};

export const checkbox = ({ label, note, checked, disabled }, onChange) => {
  const input = h('input', { type: 'checkbox', disabled: !!disabled });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked, input));
  return h('label', { class: 'choice' }, input, h('span', {}, h('span', { class: 'choice-label' }, label), note && h('span', { class: 'note' }, note)));
};

export const radios = ({ name, legend, options, value }, onChange) =>
  h(
    'fieldset',
    { class: 'radios' },
    h('legend', {}, legend),
    options.map((option) => {
      const input = h('input', { type: 'radio', name, value: String(option.value), disabled: !!option.disabled });
      input.checked = option.value === value;
      input.addEventListener('change', () => onChange(option.value));
      return h('label', { class: 'choice' }, input, h('span', {}, h('span', { class: 'choice-label' }, option.label), option.note && h('span', { class: 'note' }, option.note)));
    }),
  );

export const slider = ({ label, least, most, step = 1, value, describe }, onInput) => {
  const output = h('output', { class: 'slider-value' });
  const input = h('input', { type: 'range', min: least, max: most, step, 'aria-label': label, disabled: least >= most });
  const update = () => {
    const current = Number(input.value);
    output.textContent = describe(current);
    input.setAttribute('aria-valuetext', output.textContent);
    input.style.setProperty('--filled', `${((current - least) / Math.max(1, most - least)) * 100}%`);
  };
  input.value = value;
  input.addEventListener('input', () => {
    update();
    onInput(Number(input.value));
  });
  update();
  return h('div', { class: 'slider' }, h('div', { class: 'slider-head' }, h('span', {}, label), output), input);
};

/** A drive drawn to scale: what is on it, what Immich may use for new photos, and what stays free. */
export const createDriveMap = ({ drive, uploadedBytes, otherBytes, usedBytes, mappedBytes, limitBytes }) => {
  const used = drive.totalBytes - drive.freeBytes;
  const parts = {
    other: { label: 'Other files' },
    folders: { label: 'Your photo folders' },
    uploaded: { label: 'New photos' },
    previews: { label: 'Previews, database and cache' },
    room: { label: 'Room left for Immich' },
    free: { label: 'Stays free' },
  };
  for (const [name, part] of Object.entries(parts)) {
    part.segment = h('span', { class: `segment ${name}` });
    part.amount = h('span', { class: 'amount' });
    part.row = h('li', {}, h('span', { class: `swatch ${name}`, 'aria-hidden': 'true' }), h('span', {}, part.label), part.amount);
  }

  const update = (limit) => {
    const room = Math.max(0, Math.min(limit - usedBytes, drive.freeBytes));
    const amounts = {
      other: Math.max(0, used - usedBytes - mappedBytes),
      folders: mappedBytes,
      uploaded: uploadedBytes,
      previews: otherBytes,
      room,
      free: drive.freeBytes - room,
    };
    for (const [name, { segment, amount, row }] of Object.entries(parts)) {
      segment.style.width = `${(amounts[name] / drive.totalBytes) * 100}%`;
      amount.textContent = size(amounts[name]);
      row.hidden = amounts[name] === 0 && ['folders', 'uploaded', 'previews'].includes(name);
    }
  };
  update(limitBytes);

  const element = h(
    'figure',
    { class: 'drive' },
    h('figcaption', {}, `Drive ${drive.root.replace('\\', '')}`, h('span', { class: 'drive-size' }, size(drive.totalBytes))),
    h('div', { class: 'strip', 'aria-hidden': 'true' }, Object.values(parts).map(({ segment }) => segment)),
    h('ul', { class: 'legend' }, Object.values(parts).map(({ row }) => row)),
  );
  return { element, update };
};

/** The map with the slider that sets the limit. */
export const createLimitControl = (location, limitBytes, onInput) => {
  const { drive, leastBytes, mostBytes, usedBytes } = location;
  const map = createDriveMap({ ...location, limitBytes });
  const least = Math.ceil(leastBytes / GIB);
  const most = Math.floor(mostBytes / GIB);
  const describe = (gigabytes) => {
    const share = Math.round(((gigabytes * GIB - usedBytes) / drive.freeBytes) * 100);
    return `${size(gigabytes * GIB)}, ${Math.max(0, share)}% of the free space`;
  };
  const control = slider(
    { label: 'Limit for everything Immich stores', least, most, value: Math.round(limitBytes / GIB), describe },
    (gigabytes) => {
      map.update(gigabytes * GIB);
      onInput(gigabytes * GIB);
    },
  );
  return h('div', { class: 'limit' }, control, map.element);
};
