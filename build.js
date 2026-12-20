import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { build } from 'esbuild';

import { inspectRelease, selectReleases } from './catalog.js';

const repo = 'inaltoasinistra/crosspoint-reader';
const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`], { maxBuffer: 8_000_000 }));
const latest = api('releases/latest').tag_name;
const releases = selectReleases(api('releases?per_page=30'), latest);

await rm('dist', { recursive: true, force: true });
await cp('public', 'dist', { recursive: true });
await build({ entryPoints: ['app.js'], bundle: true, minify: true, target: 'es2022', outfile: 'dist/app.js' });

const licenses = [];
for (const dependency of ['esptool-js', '@noble/hashes', 'pako', 'atob-lite']) {
  const file = dependency === 'atob-lite' ? 'LICENSE.md' : 'LICENSE';
  licenses.push(`${dependency}\n\n${await readFile(join('node_modules', dependency, file), 'utf8')}`);
}
await writeFile('dist/licenses.txt', licenses.join('\n\n'));

// Host checked copies on Pages so Web Serial never depends on cross-origin release redirects.
const catalog = [];
for (const release of releases) {
  const tag = release.tag_name;
  const directory = join('dist', tag);
  await mkdir(directory);
  const patterns = ['SHA256SUMS', ...['x3-x4', 'x4pro'].map(board => `crosspoint-${tag.slice(1)}-${board}.bin`)];
  execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--dir', directory,
    ...patterns.flatMap(name => ['--pattern', name])], { stdio: 'inherit' });
  catalog.push(await inspectRelease(release, name => readFile(join(directory, name))));
  console.log(`Verified ${tag}`);
}
await writeFile('dist/releases.json', JSON.stringify(catalog, null, 2));
