import 'server-only';

import type { DesktopUrls } from '@/components/download/download-catalog';

/**
 * Resolves the latest published desktop build from GitHub Releases.
 *
 * Asset names carry the version (`Vicoa-0.1.13-arm64.dmg`, `Vicoa-0.1.13.dmg`,
 * `Vicoa-Setup-0.1.13.exe`, `Vicoa-0.1.13.AppImage`), so there's no static
 * "latest" URL to link — we read the release feed and pull the two macOS DMGs,
 * the Windows installer and the Linux AppImage out of it.
 */

const RELEASES_API = 'https://api.github.com/repos/vicoa-ai/vicoa/releases/latest';

const NO_URLS: DesktopUrls = { macArm64: null, macX64: null, winX64: null, linuxX64: null };

type GithubAsset = { name: string; browser_download_url: string };

export async function getDesktopDownloadUrls(): Promise<DesktopUrls> {
  try {
    const res = await fetch(RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
      next: { revalidate: 3600 },
    });
    if (!res.ok) return NO_URLS;

    const data = (await res.json()) as { assets?: GithubAsset[] };
    const assets = data.assets ?? [];
    const dmgs = assets.filter((a) => a.name.toLowerCase().endsWith('.dmg'));

    const macArm64 = dmgs.find((a) => /arm64/i.test(a.name))?.browser_download_url ?? null;
    const macX64 = dmgs.find((a) => !/arm64/i.test(a.name))?.browser_download_url ?? null;
    // Windows ships as a single 64-bit NSIS installer (`Vicoa-Setup-<v>.exe`).
    const winX64 =
      assets.find((a) => a.name.toLowerCase().endsWith('.exe'))?.browser_download_url ?? null;
    // Linux ships a single x64 AppImage — the only target electron-updater can
    // auto-update. The arch guard is future-proofing: an arm64 AppImage would
    // carry `-arm64` in its name, and handing it to an x64 visitor is worse
    // than offering nothing.
    const linuxX64 =
      assets.find(
        (a) => a.name.toLowerCase().endsWith('.appimage') && !/arm64|aarch64/i.test(a.name)
      )?.browser_download_url ?? null;

    return { macArm64, macX64, winX64, linuxX64 };
  } catch {
    return NO_URLS;
  }
}
