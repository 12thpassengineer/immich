// Uses the real Immich.exe: its window, the Windows folder picker, the limits, the tray, the startup entry, and what
// is left after it is closed or killed.
// Usage: node window.mjs <app folder> <work folder> <folder with sample photos> <folder with playwright-core> [--setup-only]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { until } from './engine-client.mjs';

const isSetupOnly = process.argv.at(-1) === '--setup-only';
const [app, work, samples, tools] = process.argv.slice(2, 6).map((folder) => path.resolve(folder));
const { chromium } = createRequire(path.join(tools, 'package.json'))('playwright-core');
const program = path.join(app, 'Immich.exe');
const photos = path.join(work, 'Family photos');
const mediaLocation = path.join(work, 'Phone photos');
const ok = (what) => console.log(`ok   ${what}`);
let page;

const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim();

const open = (...options) =>
  spawn(program, options, {
    stdio: 'ignore',
    env: {
      ...process.env,
      IMMICH_APP_DATA: path.join(work, 'Window data'),
      IMMICH_WEBVIEW2_ARGUMENTS: '--remote-debugging-port=9333',
      IMMICH_TRACE: '1',
    },
  });

const connect = () =>
  until('the window', async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
    const page = browser.contexts()[0].pages()[0];
    if (!page) {
      await browser.close();
      return false;
    }
    page.setDefaultTimeout(30_000);
    page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
    return page;
  }, 60);

/** Fills in the real Windows folder dialog and presses its "Select Folder" button. */
const chooseFolder = (title, folder) =>
  until(
    `the dialog "${title}"`,
    () =>
      powershell(`$ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
        Add-Type -Namespace Windows -Name Messages -MemberDefinition '
          [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, int message, IntPtr first, string text);
          [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, int message, IntPtr first, IntPtr second);'
        $element = [System.Windows.Automation.AutomationElement]
        function Find($parent, $scope, $property, $value) {
          $parent.FindFirst($scope, (New-Object System.Windows.Automation.PropertyCondition($property, $value)))
        }
        $dialog = Find $element::RootElement 'Descendants' $element::NameProperty '${title}'
        if ($dialog) {
          $field = (Find $dialog 'Descendants' $element::AutomationIdProperty '1152').Current.NativeWindowHandle
          $button = (Find $dialog 'Descendants' $element::NameProperty 'Select Folder').Current.NativeWindowHandle
          [void][Windows.Messages]::SendMessage($field, 0x000C, [IntPtr]::Zero, '${folder.replaceAll("'", "''")}')
          [void][Windows.Messages]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
          'chosen'
        }`) === 'chosen',
    30,
  );
const heading = (page, name, timeout = 30_000) =>
  page.getByRole('heading', { level: 1, name }).waitFor({ timeout });

const getPrograms = () =>
  JSON.parse(
    powershell(`ConvertTo-Json -Compress @(Get-Process | Where-Object { $_.Path -like '${app}\\*' -and $_.Path -ne '${program}' } |
      ForEach-Object { @{ name = $_.Name; affinity = [long]$_.ProcessorAffinity; priority = "$($_.PriorityClass)" } })`) || '[]',
  );
const isComplete = (programs) => ['node', 'postgres', 'valkey-server'].every((name) => programs.some((program) => program.name === name));
const getLimits = async () => {
  const folders = [path.join(work, 'Window data'), path.join(mediaLocation, 'system')];
  const logs = await Promise.all(folders.map((folder) => readFile(path.join(folder, 'logs', 'window.log'), 'utf8').catch(() => '')));
  return logs.join('').match(/limits: .*/g)?.at(-1).trim();
};
const ping = () =>
  fetch('http://127.0.0.1:2283/api/server/ping').then(
    (response) => response.ok,
    () => false,
  );
const startupEntry = () =>
  powershell("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue).Immich");
const closeWindow = () => powershell("(Get-Process Immich).CloseMainWindow()");
const hasWindow = () => powershell("@(Get-Process Immich | Where-Object MainWindowHandle -ne 0).Count") !== '0';
const everythingClosed = () =>
  until('everything to close', () => powershell(`@(Get-Process | Where-Object { $_.Path -like '${app}\\*' }).Count`) === '0', 60);

const checkLayout = async (page, name) => {
  const problems = await page.evaluate(() => {
    const limit = window.innerWidth;
    return [...document.querySelectorAll('main *, footer *')]
      .filter((element) => element.getClientRects().length > 0 && element.getBoundingClientRect().right > limit + 0.5)
      .map((element) => `${element.tagName} ${element.className}`);
  });
  assert.deepEqual(problems, [], `${name}: parts reach outside the window`);
};

/** Says what the page shows and what it loads, for when a check fails. */
const explain = async (shown) => {
  const notes = [];
  shown.on('console', (message) => notes.push(`console ${message.type()}: ${message.text()}`));
  shown.on('pageerror', (error) => notes.push(`page error: ${error.message}`));
  shown.on('requestfailed', (request) => notes.push(`failed ${request.failure()?.errorText} ${request.url()}`));
  shown.on('response', (response) => notes.push(`${response.status()} ${response.headers()['content-type']} ${response.url()}`));
  const describe = () =>
    shown.evaluate(() => ({ text: document.body.innerText.slice(0, 800), host: typeof window.chrome?.webview?.postMessage }));
  console.log('page:', await describe());
  await shown.reload();
  await sleep(4000);
  console.log('after loading it again:', await describe());
  console.log(notes.join('\n'));
};
process.on('uncaughtException', async (error) => {
  console.error(error);
  await explain(page).catch((other) => console.error(other.message));
  process.exit(1);
});

await mkdir(photos, { recursive: true });
await mkdir(mediaLocation, { recursive: true });
await copyFile(path.join(samples, 'plain.jpg'), path.join(photos, 'plain.jpg'));

// setup
open();
page = await connect();
await page.getByRole('button', { name: 'Check again' }).waitFor({ timeout: 45_000 });
console.log((await page.locator('.requirements').innerText()).replaceAll(/^/gm, '     '));
await checkLayout(page, 'This PC');
await page.getByRole('button', { name: 'Continue' }).click();

await page.getByRole('button', { name: 'Add a folder' }).click();
await chooseFolder('Choose a folder with photos', photos);
await page.getByText('1 photo, less than 1 MB').waitFor();
assert.ok(await page.getByRole('checkbox', { name: 'Read-only' }).isChecked(), 'read-only unless the user changes it');
ok('a folder chosen in the Windows dialog is counted, and is read-only');
await checkLayout(page, 'Your photos');
await page.getByRole('button', { name: 'Continue' }).click();

// These follow the window: closing and opening it again makes a new page.
const getLimit = () => page.getByRole('slider', { name: 'Limit for everything Immich stores' });
await getLimit().waitFor();
assert.match(await getLimit().getAttribute('aria-valuetext'), /, (79|80|81)% of the free space$/);
await page.getByRole('button', { name: 'Change' }).click();
await chooseFolder('Choose where Immich keeps everything', mediaLocation);
await page.getByText(mediaLocation, { exact: true }).waitFor();
await getLimit().fill('3');
assert.match(await getLimit().getAttribute('aria-valuetext'), /^3 GB, /);
await checkLayout(page, 'New photos');
await page.getByRole('button', { name: 'Continue' }).click();

assert.equal(await page.getByRole('checkbox', { name: 'Encrypt with a vault' }).isChecked(), false, 'off unless chosen');
await page.getByRole('checkbox', { name: 'Encrypt with a vault' }).check();
await page.getByRole('button', { name: 'Continue' }).click();
await page.getByText('The vault password needs at least 8 characters.').waitFor();
await checkLayout(page, 'Encryption');
await page.getByRole('checkbox', { name: 'Encrypt with a vault' }).uncheck();
await page.getByRole('button', { name: 'Continue' }).click();

await page.getByRole('slider', { name: 'Processor' }).fill('40');
await page.getByRole('slider', { name: 'Memory' }).fill('45');
await checkLayout(page, 'Performance');
await page.getByRole('button', { name: 'Continue' }).click();

const getKeepRunning = () => page.getByRole('checkbox', { name: 'Keep running when I close the window' });
const getStartWithWindows = () => page.getByRole('checkbox', { name: 'Start Immich when I sign in to Windows' });
assert.deepEqual([await getKeepRunning().isChecked(), await getStartWithWindows().isChecked()], [false, false], 'off unless chosen');
await page.getByText('it can use the processor, memory and graphics card').waitFor();
await getKeepRunning().check();
await getStartWithWindows().check();
ok('every step of the setup works');
if (isSetupOnly) {
  closeWindow();
  await everythingClosed();
  ok('closing the window during setup closes everything');
  process.exit(0);
}
await page.getByRole('button', { name: 'Start Immich' }).click();
await heading(page, 'Create the admin account');
await page.getByLabel('Name').fill('Admin');
await page.getByLabel('Email').fill('admin@example.com');
await page.getByLabel('Password, at least 8 characters').fill('admin-password');
await page.getByLabel('Password again').fill('admin-password');
await page.getByRole('button', { name: 'Create account' }).click();
await heading(page, 'Immich is running', 600_000);
await page.getByRole('heading', { name: 'Connect a phone' }).waitFor();
await page.getByRole('heading', { name: 'Resource usage' }).waitFor();
assert.match(await page.locator('.usage').innerText(), /Processor\s+\d+%[\s\S]*Memory\s+\d+%, [\d.]+ (GB|MB)/);
await checkLayout(page, 'Home');
ok('setup finishes with Immich running');

// limits
const programs = getPrograms();
console.log(`     ${[...new Set(programs.map(({ name }) => name))].join(', ')}`);
assert.ok(isComplete(programs));
for (const { name, priority } of programs) {
  assert.equal(priority, 'BelowNormal', name);
}
assert.match(await getLimits(), /processor 40%, memory \d+ MB, graphics card 100%/);
ok('Windows is given the chosen limits, and every part of Immich runs at a lower priority');

// the folder from setup
await page.getByRole('button', { name: 'Photo folders' }).click();
await page.getByText('1 photo, less than 1 MB').waitFor({ timeout: 90_000 });
await page.getByRole('button', { name: 'Remove from Immich' }).waitFor();
await checkLayout(page, 'Photo folders');
ok('the folder from setup is in Immich');

// phones
const callHost = (method, params = {}) =>
  page.evaluate(
    ([name, values]) =>
      new Promise((resolve) => {
        const id = `check-${name}`;
        const listen = ({ data }) => {
          if (data.id === id) {
            window.chrome.webview.removeEventListener('message', listen);
            resolve(data);
          }
        };
        window.chrome.webview.addEventListener('message', listen);
        window.chrome.webview.postMessage({ id, method: name, params: values });
      }),
    [method, params],
  );
assert.equal((await callHost('allowPhones')).result, true);
assert.equal((await callHost('getPhoneAccess')).result.isAllowed, true);
assert.equal(powershell("(Get-NetFirewallRule -DisplayName Immich | Get-NetFirewallApplicationFilter).Program"), path.join(app, 'node', 'node.exe'));
powershell('Remove-NetFirewallRule -DisplayName Immich');
ok('phones can be allowed through Windows Firewall');

// tray and startup
assert.equal(startupEntry(), `"${program}" --background`);
closeWindow();
await until('the window to close', () => !hasWindow());
assert.ok(await ping(), 'Immich keeps running without its window');
open();
page = await connect();
await heading(page, 'Immich is running');
assert.equal(powershell('@(Get-Process Immich).Count'), '1', 'opening it twice shows the same one');
ok('it keeps running in the tray, and opening it again brings the window back');

// locked after the window was closed
for (const name of ['Photo folders', 'Storage', 'Performance', 'Background', 'Security']) {
  await page.getByRole('navigation').getByRole('button', { name, exact: true }).click();
  await page.getByText('Settings are locked').waitFor();
}
assert.ok(!(await page.locator('body').innerText()).includes(work), 'no folder is shown');
for (const [method, params] of [['setBackground', { keepInTray: false }], ['pickFolder', {}], ['openFolder', { path: work }]]) {
  assert.equal((await callHost(method, params)).code, 'SIGN_IN_REQUIRED', method);
}
await checkLayout(page, 'Locked');
await page.getByLabel('Email').fill('admin@example.com');
await page.getByLabel('Password').fill('admin-password');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.getByRole('checkbox', { name: 'Lock settings' }).waitFor();
ok('settings are locked again once the window has been closed');

// changing the limits later
await page.getByRole('button', { name: 'Performance' }).click();
await page.getByRole('slider', { name: 'Processor' }).fill('60');
await page.getByRole('button', { name: 'Save and restart Immich' }).click();
await until('the restart', async () => {
  return /processor 60%/.test(await getLimits()) && isComplete(getPrograms()) && (await ping());
});
ok('new limits apply after a restart');

await page.getByRole('button', { name: 'Storage' }).click();
await getLimit().waitFor();
await getLimit().fill('4');
await page.getByRole('button', { name: 'Save limit' }).click();
await until('the new limit', async () => (await getLimit().getAttribute('aria-valuetext'))?.startsWith('4 GB') && (await page.getByRole('button', { name: 'Save limit' }).isDisabled()));
await checkLayout(page, 'Storage');
ok('the storage limit can be changed while Immich runs');

await page.getByRole('button', { name: 'Background' }).click();
await getStartWithWindows().uncheck();
await until('the startup entry to go', () => startupEntry() === '');
await getKeepRunning().uncheck();
await sleep(500);
ok('starting with Windows can be turned off again');

// closing
closeWindow();
await page.getByRole('dialog').getByRole('button', { name: 'Close Immich' }).click();
await everythingClosed();
assert.equal(await ping(), false);
ok('closing the window stops everything');

// killed, as by Task Manager
open();
page = await connect();
await heading(page, 'Immich is running', 180_000);
powershell('Stop-Process -Name Immich -Force');
await everythingClosed();
ok('killing it leaves nothing running');

open();
page = await connect();
await heading(page, 'Immich is running', 180_000);
closeWindow();
await page.getByRole('dialog').getByRole('button', { name: 'Close Immich' }).click();
await everythingClosed();
ok('it starts normally after being killed');
assert.deepEqual((await readdir(path.join(work, 'Window data'))).toSorted(), ['location.json', 'window.json']);
assert.ok((await readdir(path.join(mediaLocation, 'system'))).includes('window'), 'the cache of the window is in the folder too');
ok('the profile only has the pointer and the choice about the tray');
process.exit(0);
