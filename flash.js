import { md5 } from '@noble/hashes/legacy';
import { bytesToHex } from '@noble/hashes/utils';

import { models, validateImage } from './firmware.js';

const sector = 4096;
const ota = 0xe000;

function applicationOffsets(model, table) {
  const invalid = new Error('Unsupported or damaged partition table. Use the recovery guide.');
  const end = 6 * 32;
  if (table.length !== sector || table[end] !== 0xeb || table[end + 1] !== 0xeb ||
      !table.subarray(end + 32).every(b => b === 255) ||
      !md5(table.subarray(0, end)).every((b, i) => b === table[end + 16 + i])) throw invalid;
  const view = new DataView(table.buffer, table.byteOffset, table.length);
  // X3 readers can have their original large slots or the shared CrossPoint layout.
  const large = model === 'X3' && view.getUint32(72, true) === 0x770000;
  const size = large ? 0x770000 : 0x640000;
  const second = 0x10000 + size;
  const expected = [
    [1, 2, 0x9000, 0x5000],
    [1, 0, ota, 2 * sector],
    [0, 16, 0x10000, size],
    [0, 17, second, size],
    [1, 130, second + size, 0xff0000 - second - size],
    [1, 3, 0xff0000, 0x10000],
  ];
  expected.forEach(([type, subtype, offset, length], i) => {
    const p = i * 32;
    if (view.getUint16(p, true) !== 0x50aa || table[p + 2] !== type || table[p + 3] !== subtype ||
        view.getUint32(p + 4, true) !== offset || view.getUint32(p + 8, true) !== length ||
        view.getUint32(p + 28, true) !== 0) throw invalid;
  });
  return [0x10000, second];
}

// ESP-IDF bootloader_common_ota_select_crc covers only the four little-endian sequence bytes.
function sequenceCrc(record) {
  let crc = 0;
  for (const byte of record.subarray(0, 4)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function bootSequence(record) {
  const view = new DataView(record.buffer, record.byteOffset, record.length);
  const sequence = view.getUint32(0, true);
  const state = view.getUint32(24, true);
  // Arduino boot_app0.bin initializes the unused entry with a zero sequence.
  if ((sequence === 0 || sequence === 0xffffffff) && record.subarray(4).every(b => b === 255)) return 0;
  if (!sequence || sequence >= 0xfffffffe || ![2, 0xffffffff].includes(state) ||
      sequenceCrc(record) !== view.getUint32(28, true)) {
    throw new Error('Unconfirmed or invalid boot record. Boot the reader normally before retrying.');
  }
  return sequence;
}

export function planUpdate(model, table, records) {
  const offsets = applicationOffsets(model, table);
  if (records.length !== sector * 2) throw new Error('Incomplete boot records.');
  const a = bootSequence(records.subarray(0, sector));
  const b = bootSequence(records.subarray(sector));
  if (a === b) throw new Error('Cannot identify the active firmware slot.');

  // The sequence selects the app, independently of which metadata sector holds the record.
  const current = Math.max(a, b);
  const data = new Uint8Array(sector).fill(255);
  const view = new DataView(data.buffer);
  view.setUint32(0, current + 1, true);
  view.setUint32(24, 2, true); // ESP_OTA_IMG_VALID
  view.setUint32(28, sequenceCrc(data), true);
  return { address: offsets[current % 2], selector: { address: a > b ? ota + sector : ota, data } };
}

export async function install(loader, model, image, asset, progress) {
  await validateImage(image, asset, model);
  const security = await loader.getSecurityInfo();
  if (!loader.IS_STUB || loader.chip.CHIP_NAME !== models[model].chip || security.chipId !== models[model].id ||
      security.parsedFlags.SECURE_BOOT_EN || security.parsedFlags.SECURE_DOWNLOAD_ENABLE ||
      security.flashCryptCnt !== 0 || await loader.detectFlashSize() !== '16MB') {
    throw new Error('Wrong chip, protected reader or unsupported flash size. Check the selected model.');
  }
  progress('Checking partitions and boot records', 5);
  const table = await loader.readFlash(0x8000, sector);
  const records = await loader.readFlash(ota, sector * 2);
  const plan = planUpdate(model, table, records);
  const options = {
    flashMode: 'keep', flashSize: 'keep', flashFreq: 'keep', eraseAll: false, compress: true,
    // esptool verifies each write using the chip's native flash digest command.
    calculateMD5Hash: bytes => bytesToHex(md5(bytes)),
  };
  await loader.writeFlash({
    ...options,
    fileArray: [{ address: plan.address, data: image }],
    reportProgress: (_, done, total) => progress(done === total ? 'Verifying firmware' : 'Writing firmware',
      10 + Math.round(82 * done / total)),
  });
  // Leave the previous image and its boot record intact, even if USB disconnects mid-write.
  progress('Activating verified firmware', 95);
  await loader.writeFlash({ ...options, fileArray: [plan.selector] });
}
