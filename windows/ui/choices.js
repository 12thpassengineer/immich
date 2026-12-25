// The choices that appear both during setup and later in the settings.
import { checkbox, count, h, radios, slider } from './parts.js';

const NO_GRAPHICS = 'none';

/** How much of this PC Immich may use. Changes the given resources as the user moves the controls. */
export const performanceChoices = ({ limits, graphics }, resources, onChange = () => {}) => {
  const change = (patch) => {
    Object.assign(resources, patch);
    onChange();
  };
  return h(
    'div',
    { class: 'stack' },
    slider(
      {
        label: 'Processor',
        least: limits.cpus.least,
        most: limits.cpus.most,
        value: resources.cpus,
        describe: (value) => `${value} of ${count(limits.cpus.most, 'thread', 'threads')}`,
      },
      (cpus) => change({ cpus }),
    ),
    slider(
      {
        label: 'Memory',
        least: limits.memoryGb.least,
        most: limits.memoryGb.most,
        value: Math.round(resources.memoryMb / 1024),
        describe: (value) => `${value} of ${limits.memoryGb.total} GB`,
      },
      (gigabytes) => change({ memoryMb: gigabytes * 1024 }),
    ),
    radios(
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
      (value) => change({ graphics: value === NO_GRAPHICS ? null : value }),
    ),
  );
};

export const getSuggestedResources = ({ limits, suggestedGraphics }) => ({
  cpus: limits.cpus.suggested,
  memoryMb: limits.memoryGb.suggested * 1024,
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
