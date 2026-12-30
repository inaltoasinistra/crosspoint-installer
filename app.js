import { ESPLoader, Transport } from 'esptool-js';

import { models, parseTag, validateImage } from './firmware.js';
import { install } from './flash.js';

const byId = id => document.getElementById(id);
const release = byId('release');
const button = byId('install');
const status = byId('status');
const dialog = document.querySelector('dialog');
const serial = Boolean(navigator.serial?.requestPort);
const features = { cl: 'Controls Lock', dg: 'Dayglyph', gc: 'Generated Covers' };
const repo = 'https://github.com/inaltoasinistra/crosspoint-reader';
let catalog = [];
let busy = false;

function selection() {
  const model = document.querySelector('input[name=model]:checked')?.value;
  const entry = catalog[release.selectedIndex];
  const asset = model && entry?.images[models[model].board];
  return { model, entry, asset };
}

function refresh() {
  const { model, entry, asset } = selection();
  button.disabled = busy || !asset || !serial;
  button.textContent = busy ? 'Installing…' : !serial ? 'USB unavailable in this browser' :
    asset ? `Install on ${model} via USB` : 'Choose your device first';
  if (!entry || busy) return;
  byId('known').hidden = entry.tag !== 'v2.0.0-cl-dg-gc.1' || model === 'X4 Pro';
  byId('features').replaceChildren(...entry.codes.map(code => {
    const item = document.createElement('span');
    const label = model === 'X4 Pro' && code === 'cl' ? 'Controls Lock unavailable on Pro' : features[code];
    item.textContent = `${code} · ${label ?? 'See release notes'}`;
    return item;
  }));
  byId('notes').href = `${repo}/releases/tag/${entry.tag}`;
  byId('notes').hidden = false;
  byId('sums').href = `${entry.tag}/SHA256SUMS`;
  byId('sums').hidden = false;
  byId('download').hidden = !asset;
  if (asset) byId('download').href = `${entry.tag}/${asset.name}`;
}

function progress(message, value) {
  status.textContent = `${message} · ${value}%`;
  byId('progress').value = value;
}

async function download(path) {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error('Download unavailable. Reload the page and try again.');
  return response;
}

async function flash({ model, entry, asset }) {
  // Web Serial requires the port picker to run directly inside the user's click handler.
  const port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x303a, usbProductId: 0x1001 }] });
  progress('Downloading and checking firmware', 1);
  const response = await download(`${entry.tag}/${asset.name}`);
  const image = new Uint8Array(await response.arrayBuffer());
  await validateImage(image, asset, model);
  const transport = new Transport(port, false);
  const loader = new ESPLoader({ transport, baudrate: 115200, romBaudrate: 115200, enableTracing: false });
  let connected = false;
  try {
    progress('Connecting to reader', 3);
    await loader.main();
    connected = true;
    await install(loader, model, image, asset, progress);
  } finally {
    try {
      if (connected) await loader.after('hard_reset');
    } finally {
      await transport.disconnect();
    }
  }
  progress(`Firmware verified. Check ${asset.version} in Settings after restart`, 100);
}

byId('unsupported').hidden = serial;
byId('choices').onchange = () => {
  if (!catalog.length) return;
  status.textContent = '';
  status.className = '';
  byId('progress').hidden = true;
  refresh();
};
button.onclick = () => {
  const { model, entry } = selection();
  byId('summary').textContent = `Install CrossPoint ${entry.tag} on Xteink ${model}?`;
  dialog.showModal();
};
byId('cancel').onclick = () => dialog.close();
byId('connect').onclick = async () => {
  const selected = selection();
  dialog.close();
  busy = true;
  byId('choices').disabled = true;
  byId('progress').hidden = false;
  status.className = '';
  refresh();
  progress('Select the Espressif USB serial port', 0);
  try {
    await flash(selected);
  } catch (error) {
    byId('progress').hidden = true;
    status.className = 'error';
    status.textContent = error.name === 'NotFoundError' ? 'No port selected. Nothing was written.' :
      `Installation stopped. ${error.message} See installation help below.`;
  } finally {
    busy = false;
    byId('choices').disabled = false;
    refresh();
  }
};
window.addEventListener('beforeunload', event => {
  if (busy) {
    event.preventDefault();
    event.returnValue = true;
  }
});

async function init() {
  const releases = await (await download('releases.json')).json();
  if (!releases.length || releases.some(r => !parseTag(r.tag))) throw new Error('Invalid release catalog.');
  catalog = releases;
  release.replaceChildren(...catalog.map(({ tag }, i) => new Option(tag + (i ? '' : ' · Latest'), tag)));
  release.disabled = false;
  refresh();
}

init().catch(error => {
  release.replaceChildren(new Option('Releases unavailable'));
  status.className = 'error';
  status.textContent = `${error.message} Check the Releases link above.`;
});
