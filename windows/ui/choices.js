// The choices that appear both during setup and later in the settings.
import { checkbox, count, h, radios, slider } from './parts.js';

const NO_GRAPHICS = 'none';

/** How much of this PC Immich may use. Changes the given resources as the user moves the controls. */
export const performanceChoices = ({ limits, graphics }, resources, onChange = () => {}) => {
  const change = (patch) => {
    Object.assign(resources, patch);
    onChange();
  };
  const least = (part, value) => Math.min(part.most, Math.max(part.least, value));
  const card = h(
    'div',
    {},
    slider(
      {
        label: 'Graphics card limit',
        ...limits.graphics,
        step: 5,
        value: resources.graphicsPercent,
        describe: (value) => (value === 100 ? 'No limit' : `At most ${value}%`),
      },
      (graphicsPercent) => change({ graphicsPercent }),
    ),
  );
  card.hidden = !resources.graphics;
  return h(
    'div',
    { class: 'stack' },
    slider(
      {
        label: 'Processor',
        ...limits.cpu,
        step: 5,
        value: least(limits.cpu, resources.cpuPercent),
        describe: (value) => `At most ${value}%, spread over ${count(limits.cpu.threads, 'thread', 'threads')}`,
      },
      (cpuPercent) => change({ cpuPercent }),
    ),
    slider(
      {
        label: 'Memory',
        ...limits.memory,
        step: 5,
        value: least(limits.memory, resources.memoryPercent),
        describe: (value) => `At most ${value}%, ${((limits.memory.totalGb * value) / 100).toFixed(1)} of ${limits.memory.totalGb.toFixed(1)} GB`,
      },
      (memoryPercent) => change({ memoryPercent }),
    ),    radios(
      {
        name: 'graphics',
        legend: 'Graphics card for converting videos',
        value: resources.graphics ?? NO_GRAPHICS,
        options: [
          ...graphics.map(({ id, name, works, reason, isDedicated }) => ({
            value: id,
            label: name,
            disabled: !works,
            note: works ? (isDedicated ? 'Dedicated graphics card' : 'Built into the processor') : reason,
          })),
          { value: NO_GRAPHICS, label: 'No graphics card', note: 'The processor converts videos, which takes longer' },
        ],
      },
      (value) => {
        card.hidden = value === NO_GRAPHICS;
        change({ graphics: value === NO_GRAPHICS ? null : value });
      },
    ),
    card,
  );
};

export const getSuggestedResources = ({ limits, suggestedGraphics }) => ({
  cpuPercent: limits.cpu.suggested,
  memoryPercent: limits.memory.suggested,
  graphicsPercent: limits.graphics.suggested,
  graphics: suggestedGraphics,
});

/** Running in the background. Both are off until the user turns them on. */
export const backgroundChoices = (background, onChange = () => {}) =>
  h(
    'div',
    { class: 'stack' },
    h(
      'div',
      {},
      checkbox(
        {
          label: 'Keep running when I close the window',
          note: 'Immich stays in the system tray, next to the clock.',
          checked: background.keepInTray,
        },
        (keepInTray) => onChange(Object.assign(background, { keepInTray })),
      ),
      checkbox(
        {
          label: 'Start Immich when I sign in to Windows',
          note: 'You can also change this in Windows Settings, under Startup apps.',
          checked: background.startWithWindows,
        },
        (startWithWindows) => onChange(Object.assign(background, { startWithWindows })),
      ),
    ),
    h(
      'p',
      { class: 'notice' },
      'While Immich runs in the background it can use the processor, memory and graphics card, for example when a phone backs up. On a laptop that also uses the battery.',
    ),
  );
