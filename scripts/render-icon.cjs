/* Renders the GitTree brand mark with Electron and writes build/icon.png + build/icon.ico. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'build');
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; }
  .icon {
    width: 100vw; height: 100vh; box-sizing: border-box; border-radius: 22%;
    background: linear-gradient(152deg, #23956c 0%, #126b4c 46%, #0a4833 100%);
    display: flex; align-items: center; justify-content: center; color: #f3fcf7;
  }
  svg { width: 70%; height: 70%; display: block; }
</style></head><body><div class="icon">
  <svg viewBox="0 0 40 40" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M12 9v22" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>
    <path d="M12 20c0-5.4 4.1-9.2 16-9.2" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>
    <path d="M12 24c0 5.4 4.1 7.6 16 7.6" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>
    <circle cx="12" cy="9" r="3.4" fill="currentColor"/>
    <circle cx="12" cy="31" r="3.4" fill="currentColor"/>
    <circle cx="28" cy="10.8" r="3.4" fill="currentColor" opacity="0.76"/>
    <circle cx="28" cy="31.6" r="3.4" fill="currentColor"/>
  </svg>
</div></body></html>`;

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const directory = Buffer.alloc(16 * entries.length);
  let offset = 6 + directory.length;
  entries.forEach((entry, index) => {
    const base = index * 16;
    directory.writeUInt8(entry.size >= 256 ? 0 : entry.size, base);
    directory.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 1);
    directory.writeUInt8(0, base + 2);
    directory.writeUInt8(0, base + 3);
    directory.writeUInt16LE(1, base + 4);
    directory.writeUInt16LE(32, base + 6);
    directory.writeUInt32LE(entry.buffer.length, base + 8);
    directory.writeUInt32LE(offset, base + 12);
    offset += entry.buffer.length;
  });
  return Buffer.concat([header, directory, ...entries.map((entry) => entry.buffer)]);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true },
  });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const capture = await win.webContents.capturePage();
  const base = capture.resize({ width: 512, height: 512, quality: 'best' });
  const png256 = base.resize({ width: 256, height: 256, quality: 'best' }).toPNG();
  fs.writeFileSync(path.join(outDir, 'icon.png'), base.resize({ width: 512, height: 512, quality: 'best' }).toPNG());
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const entries = sizes.map((size) => ({
    size,
    buffer: base.resize({ width: size, height: size, quality: 'best' }).toPNG(),
  }));
  fs.writeFileSync(path.join(outDir, 'icon.ico'), buildIco(entries));
  fs.writeFileSync(path.join(outDir, 'icon-256.png'), png256);
  console.log(`[icons] wrote ${path.join(outDir, 'icon.ico')} and icon.png`);
  app.quit();
}).catch((error) => {
  console.error('[icons] failed', error);
  app.exit(1);
});
