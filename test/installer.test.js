import assert from 'node:assert/strict';
import test from 'node:test';

import { md5 } from '@noble/hashes/legacy';

import { inspectRelease, selectReleases } from '../catalog.js';
import { install, planUpdate } from '../flash.js';
import { parseTag, validateImage, sha256 } from '../firmware.js';

function table(large = false) {
  const result = new Uint8Array(4096).fill(255);
  const view = new DataView(result.buffer);
  const entries = [
    [1, 2, 0x9000, 0x5000], [1, 0, 0xe000, 0x2000],
    [0, 16, 0x10000, large ? 0x770000 : 0x640000],
    [0, 17, large ? 0x780000 : 0x650000, large ? 0x770000 : 0x640000],
    [1, 130, large ? 0xef0000 : 0xc90000, large ? 0x100000 : 0x360000],
    [1, 3, 0xff0000, 0x10000],
  ];
  entries.forEach(([type, subtype, offset, size], i) => {
    const start = 32 * i;
    result.set([0xaa, 0x50, type, subtype], start);
    view.setUint32(start + 4, offset, true);
    view.setUint32(start + 8, size, true);
    view.setUint32(start + 28, 0, true);
  });
  result.set([0xeb, 0xeb], 192);
  result.set(md5(result.slice(0, 192)), 208);
  return result;
}

function boot() {
  // Arduino boot_app0.bin on the tested X3, including the zero sequence placeholder.
  const data = new Uint8Array(8192).fill(255);
  data.set([1, 0, 0, 0]);
  data.set([0x9a, 0x98, 0x43, 0x47], 28);
  data.fill(0, 4096, 4100);
  return data;
}

test('choose the inactive application and preserve the current boot record', () => {
  const data = boot();
  const first = planUpdate('X3', table(), data);
  assert.equal(first.address, 0x650000);
  assert.equal(first.selector.address, 0xf000);
  assert.equal(first.selector.data.length, 4096);
  assert.equal(first.selector.data[0], 2);
  data.set(first.selector.data, 4096);
  const second = planUpdate('X4 Pro', table(), data);
  assert.equal(second.address, 0x10000);
  assert.equal(second.selector.address, 0xe000);
  assert.equal(second.selector.data[0], 3);
  assert.equal(planUpdate('X3', table(true), boot()).address, 0x780000);
  assert.throws(() => planUpdate('X4', table(true), boot()));
});

test('reject corrupt, pending, ambiguous and unknown layouts', () => {
  for (const index of [0, 4, 208, 227]) {
    const corrupt = table();
    corrupt[index] ^= 1;
    assert.throws(() => planUpdate('X4', corrupt, boot()));
  }
  const wrong = table();
  wrong[100] = 4;
  wrong.set(md5(wrong.slice(0, 192)), 208);
  assert.throws(() => planUpdate('X3', wrong, boot()));
  for (const offset of [24, 28, 4096]) {
    const data = boot();
    data[offset] ^= 1;
    assert.throws(() => planUpdate('X3', table(), data));
  }
  assert.throws(() => planUpdate('X3', table(), new Uint8Array(8192).fill(255)));
});

test('numbered releases and historical production tags', () => {
  for (const tag of ['2.1.0-0', '2.1.0-2', '2.1.0-12']) assert.deepEqual(parseTag(tag), ['cl', 'dg', 'gc']);
  for (const tag of ['2.1.0-02', '2.1.0/2', '2.1.0-2/dev', '2.1.0/../2']) assert.equal(parseTag(tag), null);
  assert.deepEqual(parseTag('v2.0.0-cl-dg-gc.2'), ['cl', 'dg', 'gc']);
  for (const tag of ['v2.0.0', 'v2.0.0-st.1', 'v2.0.0-gc-cl.2', 'v2.0.0-cl-cl.2', '../bad']) {
    assert.equal(parseTag(tag), null);
  }
});

test('prefer GitHub Latest and exclude drafts, prereleases and development builds', () => {
  const latest = { tag_name: '2.1.0-2' };
  const old = { tag_name: 'v2.0.0-cl.1' };
  const releases = [old, { ...old, draft: true }, { ...old, prerelease: true }, { tag_name: 'v2.0.0-st.1' }, latest];
  assert.deepEqual(selectReleases(releases, latest.tag_name), [latest, old]);
  assert.throws(() => selectReleases(releases, 'v2.0.0-st.1'));
});

const version = '2.0.0-cl.1';
async function fixture(embeddedVersion = version) {
  const image = new Uint8Array(4096);
  image[0] = 0xe9;
  image[12] = 5;
  image[23] = 1;
  image.set([0x32, 0x54, 0xcd, 0xab], 32);
  image.set(new TextEncoder().encode(embeddedVersion), 128);
  image.set(new Uint8Array(await crypto.subtle.digest('SHA-256', image.slice(0, -32))), image.length - 32);
  const asset = { version, sha256: await sha256(image), size: image.length };
  const writes = [];
  const loader = {
    chip: { CHIP_NAME: 'ESP32-C3' }, IS_STUB: true,
    getSecurityInfo: async () => ({ parsedFlags: {}, flashCryptCnt: 0, chipId: 5 }),
    detectFlashSize: async () => '16MB',
    readFlash: async address => ({ 0x8000: table(), 0xe000: boot() })[address],
    writeFlash: async options => {
      assert.equal(options.eraseAll, false);
      assert.equal(options.compress, true);
      assert.equal(options.fileArray.length, 1);
      assert.match(options.calculateMD5Hash(options.fileArray[0].data), /^[0-9a-f]{32}$/);
      writes.push(options.fileArray[0].address);
    },
  };
  return { image, asset, loader, writes };
}

test('validate the release, board and embedded digest', async () => {
  const { image, asset } = await fixture();
  await validateImage(image, asset, 'X4');
  await assert.rejects(validateImage(image, asset, 'X4 Pro'));
  await assert.rejects(validateImage(image, { ...asset, version: '2.0.0-cl.2' }, 'X3'));
  await assert.rejects(validateImage(image, { ...asset, sha256: '0'.repeat(64) }, 'X3'));
  image[512] ^= 1;
  await assert.rejects(validateImage(image, { ...asset, sha256: await sha256(image) }, 'X3'));
});

async function checkRelease(tag, embedded, basename) {
  const { image } = await fixture(embedded);
  const pro = image.slice();
  pro[12] = 9;
  pro.set(new Uint8Array(await crypto.subtle.digest('SHA-256', pro.slice(0, -32))), pro.length - 32);
  const files = new Map([[`crosspoint-${basename}-x3-x4.bin`, image], [`crosspoint-${basename}-x4pro.bin`, pro]]);
  let sums = '';
  for (const [name, data] of files) sums += `${await sha256(data)}  ${name}\n`;
  files.set('SHA256SUMS', new TextEncoder().encode(sums));
  const assets = [];
  for (const [name, data] of files) {
    assets.push({ name, state: 'uploaded', size: data.length, digest: `sha256:${await sha256(data)}` });
  }
  const inspect = () => inspectRelease({ tag_name: tag, assets }, name => files.get(name));
  assert.equal((await inspect()).images['x3-x4'].version, embedded);
  assert.equal((await inspect()).images.x4pro.sha256, await sha256(pro));
  files.get('SHA256SUMS')[0] ^= 1;
  await assert.rejects(inspect(), /Invalid GitHub asset/);
  assets[2].digest = `sha256:${await sha256(files.get('SHA256SUMS'))}`;
  await assert.rejects(inspect(), /checksum/);
}

test('verify historical release assets', () => checkRelease(`v${version}`, version, version));
test('verify numbered release assets', () => checkRelease('2.1.0-2', '2.1.0/2', '2.1.0-r2'));

test('verify app before activating; stop on incompatible hardware or a failed write', async () => {
  const { image, asset, loader, writes } = await fixture();
  const run = () => install(loader, 'X3', image, asset, () => {});
  await run();
  assert.deepEqual(writes, [0x650000, 0xf000]);
  writes.length = 0;
  for (const overrides of [
    { chip: { CHIP_NAME: 'ESP32-S3' } }, { detectFlashSize: async () => '8MB' },
    { getSecurityInfo: async () => ({ parsedFlags: { SECURE_BOOT_EN: true }, flashCryptCnt: 0, chipId: 5 }) },
    { getSecurityInfo: async () => ({ parsedFlags: {}, flashCryptCnt: 1, chipId: 5 }) },
  ]) {
    await assert.rejects(install({ ...loader, ...overrides }, 'X3', image, asset, () => {}));
  }
  assert.deepEqual(writes, []);
  loader.writeFlash = async options => {
    writes.push(options.fileArray[0].address);
    throw new Error('Verification failed');
  };
  await assert.rejects(run(), /Verification failed/);
  assert.deepEqual(writes, [0x650000]);
});
