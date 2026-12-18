import fs from 'node:fs';
import path from 'node:path';

/** Resolve an absolute path, following symlinks when the path exists. */
export function canonicalPath(input: string): string {
  const resolved = path.resolve(input);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function pathKey(input: string): string {
  const resolved = path.resolve(input);
  const trimmed = resolved.length > 3 ? resolved.replace(/[\\/]+$/, '') : resolved;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** Validate a single worktree folder name (not a path). */
export function folderNameProblem(folderName: string, platform: string): string | null {
  if (!folderName) return '请输入工作区目录名。';
  if (folderName === '.' || folderName === '..') return '目录名不能是“.”或“..”。';
  if (/[<>:"|?*\u0000-\u001f]/.test(folderName)) return '目录名包含系统不允许的字符（< > : " | ? *）。';
  if (folderName.includes('/') || folderName.includes('\\')) return '目录名只能是一级文件夹名称，不能包含斜杠。';
  if (platform === 'win32') {
    if (/[. ]$/.test(folderName)) return 'Windows 目录名不能以空格或句点结尾。';
    // Windows treats names before the first dot as device names, so CON.txt is also reserved.
    const deviceStem = folderName.split('.')[0].replace(/[ .]+$/g, '');
    if (/^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(deviceStem)) {
      return '该名称是 Windows 保留的设备名，请更换目录名。';
    }
  }
  return null;
}
