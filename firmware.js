import { bytesToHex } from '@noble/hashes/utils';

export const models = {
  X3: { board: 'x3-x4', chip: 'ESP32-C3', id: 5 },
  X4: { board: 'x3-x4', chip: 'ESP32-C3', id: 5 },
  'X4 Pro': { board: 'x4pro', chip: 'ESP32-S3', id: 9 },
};

export function parseTag(tag) {
  if (/^\d+\.\d+\.\d+-(?:0|[1-9]\d*)$/.test(tag)) return ['cl', 'dg', 'gc'];
  const match = /^v\d+\.\d+\.\d+((?:-[a-z]{2,3})+)\.[1-9]\d*$/.exec(tag);
  if (!match) return null;
  const codes = match[1].slice(1).split('-');
  if (codes.includes('st') || codes.some((code, i) => i && code <= codes[i - 1])) return null;
  return codes;
}

export async function sha256(data) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

export async function validateImage(data, asset, model) {
  if (data.length !== asset.size || data.length < 4096 || data.length > 0x640000 ||
      data.length % 16 || await sha256(data) !== asset.sha256) {
    throw new Error('Firmware download failed the size or SHA-256 check.');
  }
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  if (data[0] !== 0xe9 || view.getUint16(12, true) !== models[model].id ||
      view.getUint32(32, true) !== 0xabcd5432 || data[23] !== 1 ||
      await sha256(data.subarray(0, -32)) !== bytesToHex(data.subarray(-32))) {
    throw new Error('Invalid ESP application image for this reader.');
  }
  // The ESP app descriptor may carry a build ID. CrossPoint embeds its own version string.
  const version = new TextEncoder().encode(`${asset.version}\0`);
  for (let i = data.indexOf(version[0]); i !== -1; i = data.indexOf(version[0], i + 1)) {
    if (version.every((byte, j) => data[i + j] === byte)) return;
  }
  throw new Error('The embedded firmware version does not match the release.');
}
