import { parseTag, sha256, validateImage } from './firmware.js';

export function selectReleases(releases, latest) {
  const stable = releases.filter(r => !r.draft && !r.prerelease && parseTag(r.tag_name));
  const first = stable.find(r => r.tag_name === latest);
  if (!first) throw new Error('Latest release is missing or not a production tag.');
  return [first, ...stable.filter(r => r !== first)].slice(0, 12);
}

export function imageName(tag, board) {
  const version = tag.startsWith('v') ? tag.slice(1) : tag.replace('-', '-r');
  return `crosspoint-${version}-${board}.bin`;
}

export async function inspectRelease(release, read) {
  // Numbered releases embed the branch revision separator in Settings → About.
  const tag = release.tag_name;
  const version = tag.startsWith('v') ? tag.slice(1) : tag.replace('-', '/');
  const images = {};
  async function checkedFile(name) {
    const asset = release.assets.find(a => a.name === name);
    const data = await read(name);
    if (!asset || asset.state !== 'uploaded' || asset.size !== data.length ||
        asset.digest !== `sha256:${await sha256(data)}`) throw new Error(`Invalid GitHub asset: ${name}`);
    return data;
  }
  const text = new TextDecoder().decode(await checkedFile('SHA256SUMS'));
  const lines = text.trim().split(/\r?\n/);
  for (const [board, model] of [['x3-x4', 'X3'], ['x4pro', 'X4 Pro']]) {
    const name = imageName(release.tag_name, board);
    const data = await checkedFile(name);
    const hash = await sha256(data);
    if (lines.filter(line => line === `${hash}  ${name}`).length !== 1) {
      throw new Error(`Missing or mismatched checksum: ${name}`);
    }
    const asset = { version, name, size: data.length, sha256: hash };
    await validateImage(data, asset, model);
    images[board] = asset;
  }
  return { tag: release.tag_name, codes: parseTag(release.tag_name), images };
}
