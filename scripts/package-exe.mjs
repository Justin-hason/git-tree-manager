import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(root, '.deps', 'electron-builder');
fs.mkdirSync(cache, { recursive: true });
const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  throw new Error('electron-builder is not installed. Run npm ci first.');
}

const env = {
  ...process.env,
  ELECTRON_BUILDER_CACHE: cache,
  CSC_IDENTITY_AUTO_DISCOVERY: 'false',
};
if (!process.env.CI && !env.ELECTRON_BUILDER_BINARIES_MIRROR) {
  env.ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/';
}
delete env.ELECTRON_RUN_AS_NODE;

const result = spawnSync(process.execPath, [cli, '--win', '--x64', '--publish', 'never'], {
  cwd: root,
  stdio: 'inherit',
  env,
});
if (result.status !== 0) {
  throw new Error(`electron-builder failed with exit code ${result.status ?? 'unknown'}`);
}

const outDir = path.join(root, 'release', 'exe');
const artifacts = fs
  .readdirSync(outDir)
  .filter((name) => /^GitTree-.*-win32-x64-portable\.exe$/.test(name));
if (artifacts.length === 0) {
  throw new Error(`No portable EXE was produced in ${outDir}`);
}
for (const artifact of artifacts) {
  const fullPath = path.join(outDir, artifact);
  console.log(`Portable EXE: ${fullPath} (${(fs.statSync(fullPath).size / 1024 / 1024).toFixed(1)} MB)`);
}
