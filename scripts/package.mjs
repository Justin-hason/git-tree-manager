import { packager } from '@electron/packager';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8'),
).version;
const outDir = path.join(root, 'release');
const iconDir = path.join(root, 'build');
const iconPath = path.join(iconDir, 'icon.ico');

// 1. Render the application icon into build/icon.ico (multi-size ICO with PNG frames).
if (!fs.existsSync(iconPath) || process.env.GIT_TREE_REBUILD_ICON === '1') {
  const renderEnv = { ...process.env };
  delete renderEnv.ELECTRON_RUN_AS_NODE;
  const render = spawnSync(electronPath, [path.join(root, 'scripts', 'render-icon.cjs')], {
    cwd: root,
    stdio: 'inherit',
    env: renderEnv,
  });
  if (render.status !== 0) {
    throw new Error(`Icon rendering failed with exit code ${render.status}`);
  }
}

// 2. Package the already-built renderer + main bundles into a portable folder.
// The app has no runtime npm dependencies (main, preload and renderer are bundled),
// so node_modules, sources, tests and tooling are deliberately excluded.
const electronZipDir = path.join(root, '.deps', 'electron');
const appPaths = await packager({
  dir: root,
  out: outDir,
  name: 'GitTree',
  executableName: 'GitTree',
  platform: 'win32',
  arch: 'x64',
  electronVersion,
  // Locally we reuse the manually cached zip; on CI (@electron/packager without .deps)
  // the packager fetches Electron through its normal download cache.
  ...(fs.existsSync(electronZipDir) ? { electronZipDir } : {}),
  overwrite: true,
  asar: true,
  prune: true,
  icon: iconPath,
  appVersion: pkg.version,
  appCopyright: 'Copyright © 2026 GitTree',
  win32metadata: {
    CompanyName: 'GitTree',
    FileDescription: 'GitTree — Git Worktree 图形化管理工具',
    ProductName: 'GitTree',
    InternalName: 'GitTree',
    OriginalFilename: 'GitTree.exe',
    ShortcutName: 'GitTree',
  },
  ignore: [
    /^\/\.deps($|\/)/,
    /^\/\.runtime($|\/)/,
    /^\/\.git($|\/)/,
    /^\/\.github($|\/)/,
    /^\/\.vscode($|\/)/,
    /^\/node_modules($|\/)/,
    /^\/src($|\/)/,
    /^\/tests($|\/)/,
    /^\/scripts($|\/)/,
    /^\/screenshots($|\/)/,
    /^\/release($|\/)/,
    /^\/build($|\/)/,
    /^\/dist-electron($|\/).*\.map$/,
    /^\/\.gitignore$/,
    /^\/\.npmrc$/,
    /^\/package-lock\.json$/,
    /^\/vite\.config\.ts$/,
    /^\/tsconfig\.json$/,
    /^\/index\.html$/,
  ],
});

const outputPath = appPaths[0];
const exePath = path.join(outputPath, 'GitTree.exe');
if (!fs.existsSync(exePath)) throw new Error(`Packaged executable not found: ${exePath}`);
fs.writeFileSync(
  path.join(outputPath, 'README-使用说明.txt'),
  [
    `GitTree ${pkg.version} — Git Worktree 图形化管理工具`,
    '',
    '启动：双击 GitTree.exe。',
    '运行环境：Windows 10 / 11 x64，安装 Git for Windows 2.36.0 或更高版本。',
    'Git 2.36.0 是必需的，因为 GitTree 使用 git worktree list --porcelain -z 读取工作区。',
    '数据目录：首次启动后，设置、日志、默认 Worktree 和浏览器配置都保存在本文件旁的 data 文件夹中。',
    '请将整个 GitTree-win32-x64 文件夹放在当前用户有写入权限的位置，不要只复制 exe。',
    '',
    '所有版本控制操作均由本机 Git 完成；应用不联网、不需要账号，也不会上传仓库内容。',
    'SHA256 校验：在 PowerShell 中执行 Get-FileHash .\\GitTree-<版本>-win32-x64.zip -Algorithm SHA256，',
    '并与发布页或 .sha256 文件中的值比对。',
    '',
  ].join('\r\n'),
  'utf8',
);
const sizeMb = (fs.statSync(exePath).size / 1024 / 1024).toFixed(1);
console.log(`\nPackaged portable app: ${outputPath}`);
console.log(`Executable: ${exePath} (${sizeMb} MB, Electron ${electronVersion})`);
