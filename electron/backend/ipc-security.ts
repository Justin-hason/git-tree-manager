/** Small, side-effect-free helpers used by the Electron main process for origin checks. */

/** True only when the invoking frame is the exact main frame of the main window. */
export function isTrustedIpcFrame(frame: unknown, mainFrame: unknown): boolean {
  return frame !== null && frame !== undefined && mainFrame !== null && mainFrame !== undefined && frame === mainFrame;
}

/**
 * Restrict main-frame navigation to the embedded Vite dev server (same protocol, host
 * and port) in development, and to the exact bundled index.html file in production.
 * String prefix checks are deliberately avoided: "http://127.0.0.1:5173.evil.example"
 * or an arbitrary file:// URL must never be treated as trusted.
 */
export function isTrustedNavigation(
  url: string,
  options: { devServerUrl?: string; productionEntryUrl: string },
): boolean {
  if (options.devServerUrl) {
    try {
      const target = new URL(url);
      const trusted = new URL(options.devServerUrl);
      return (
        target.protocol === trusted.protocol &&
        target.hostname === trusted.hostname &&
        target.port === trusted.port
      );
    } catch {
      return false;
    }
  }
  return url === options.productionEntryUrl;
}
