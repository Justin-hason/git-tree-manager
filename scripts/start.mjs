import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, electron_config_cache: path.join(root, '.deps', 'electron') };
// Some IDEs and harnesses export ELECTRON_RUN_AS_NODE=1; remove it so Electron starts as a GUI app.
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electronPath, ['.', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit', env });
child.on('close', (code) => process.exit(code ?? 0));
