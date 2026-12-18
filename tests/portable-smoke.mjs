import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const exeName = `GitTree-${pkg.version}-win32-x64-portable.exe`;
const source = path.join(projectRoot, 'release', 'exe', exeName);
assert.ok(fs.existsSync(source), `portable executable missing: ${source}`);

const smokeRoot = path.join(projectRoot, '.runtime', 'portable-exe-smoke');
fs.rmSync(smokeRoot, { recursive: true, force: true });
fs.mkdirSync(smokeRoot, { recursive: true });
const exePath = path.join(smokeRoot, exeName);
fs.copyFileSync(source, exePath);

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.GIT_TREE_DATA_DIR;
const child = spawn(exePath, [], { cwd: smokeRoot, env, stdio: 'ignore', windowsHide: false });
let started = false;
const deadline = Date.now() + 75_000;
try {
  while (Date.now() < deadline) {
    // electron-profile is created by the main process during startup and proves the
    // portable executable resolved its data directory beside the original EXE.
    if (fs.existsSync(path.join(smokeRoot, 'data', 'electron-profile'))) {
      started = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  assert.ok(started, 'portable EXE did not create data beside its own executable');
  console.log(`Portable smoke passed: ${exeName} created data beside itself`);
} finally {
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  try {
    fs.rmSync(smokeRoot, { recursive: true, force: true });
  } catch {
    // The OS can hold a transient lock after taskkill; the next run clears the folder.
  }
}
