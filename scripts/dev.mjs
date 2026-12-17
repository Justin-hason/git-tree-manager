import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import electronPath from 'electron';
import { buildElectron } from './build-electron.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
await buildElectron();

const server = await createServer({ root, server: { host: '127.0.0.1' } });
await server.listen();
const address = server.httpServer?.address();
const port = typeof address === 'object' && address ? address.port : 5173;
const url = `http://127.0.0.1:${port}`;
server.printUrls();

const child = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  cwd: root,
  env: (() => {
    const env = {
    ...process.env,
    VITE_DEV_SERVER_URL: url,
    electron_config_cache: path.join(root, '.deps', 'electron'),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
  })(),
});

const shutdown = async () => {
  try {
    await server.close();
  } catch {
    // Ignore shutdown errors.
  }
};
child.on('close', async (code) => {
  await shutdown();
  process.exit(code ?? 0);
});
process.on('SIGINT', () => child.kill());
process.on('SIGTERM', () => child.kill());
