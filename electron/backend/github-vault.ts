import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface GitHubTokenVault {
  isAvailable(): boolean;
  load(): Promise<string | null>;
  save(token: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Stores the GitHub PAT encrypted with Electron's OS-backed safeStorage (DPAPI on Windows).
 * The plaintext token never enters state.json, the renderer, logs or this module's errors.
 */
export function createSafeStorageVault(dataDir: string, safeStorage: SafeStorageLike): GitHubTokenVault {
  const tokenPath = path.join(dataDir, 'github-token.bin');
  return {
    isAvailable() {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    async load() {
      try {
        const encrypted = await fs.promises.readFile(tokenPath);
        return safeStorage.decryptString(encrypted);
      } catch {
        return null;
      }
    },
    async save(token: string) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new AppError(
          'GITHUB_SECURE_STORAGE_UNAVAILABLE',
          '系统安全凭据存储当前不可用，无法保存 GitHub Token。',
          undefined,
          '请确认当前 Windows 账户可以访问凭据服务后重试；应用不会将 Token 写入普通 JSON 文件。',
        );
      }
      await fs.promises.mkdir(dataDir, { recursive: true });
      const encrypted = safeStorage.encryptString(token);
      const tempPath = `${tokenPath}.${process.pid}.tmp`;
      await fs.promises.writeFile(tempPath, encrypted);
      await fs.promises.rename(tempPath, tokenPath);
    },
    async clear() {
      try {
        await fs.promises.rm(tokenPath, { force: true });
      } catch {
        // Disconnect remains best-effort if the credential file is already absent or locked.
      }
    },
  };
}
