// Generates every platform's app icon from one master: icon-src/master-1024.png.
//
// Why per-platform art instead of one shared image: the rounded "squircle" is a
// macOS convention with a generous transparent margin (Apple's grid: an 824x824
// body centred on a 1024 canvas, 185.4pt continuous-curvature radius). Windows
// and Linux don't shape an app's icon either, so they get the same curve, but
// nearly full-bleed: Apple's ~10% margin would look shrunken beside its
// neighbours in a taskbar or dock.
//
// macOS 26 (Tahoe) masks legacy .icns icons at render time, which hides a
// square master on Tahoe while it renders hard-cornered on macOS 15 and
// earlier, and on the dev dock icon (app.dock.setIcon) on every version.
// Baking the shape is what makes the icon consistent everywhere.
//
// Tahoe also shrinks an .icns onto a grey tile at 16 and 32 px, whatever its
// shape. Only an Icon Composer icon in an asset catalog avoids that, so the mac
// app ships both: Assets.car for macOS 26+, icon.icns for older versions.
//
// Outputs (all generated — do not hand-edit):
//   resources/icon.icns      mac app icon, 16 -> 1024, squircle
//   resources/Assets.car     mac app icon for macOS 26+ (CFBundleIconName "Icon")
//   resources/Assets.car.sha256  hash of what Assets.car was compiled from
//   resources/icon-512.png   dev dock icon; MUST match the .icns shape
//   resources/icon.ico       windows, rounded (continuous-curvature), near full-bleed
//   resources/icon-linux.png linux, same shape as windows
//
// Requires sips + iconutil + swift (macOS toolchain, already required by
// build-notification-status.mjs). Assets.car needs Xcode 26+, but is only
// recompiled when its source changed: actool's output differs on every run.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.dirname(scriptDir);
const resDir = path.join(desktopDir, 'resources');
const master = path.join(desktopDir, 'icon-src', 'master-1024.png');

// Apple's macOS icon grid, on a 1024 canvas.
const CANVAS = 1024;
const INSET = 100;
const RADIUS = 185.4;

const ICON_COMPOSER_DOCUMENT = JSON.stringify({
  fill: { solid: 'srgb:1.00000,1.00000,1.00000,1.00000' },
  groups: [
    {
      layers: [{ glass: false, 'image-name': 'master.png', name: 'master' }],
      shadow: { kind: 'none', opacity: 0 },
      translucency: { enabled: false, value: 0.5 },
    },
  ],
  'supported-platforms': { squares: ['macOS'] },
});

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });

if (!fs.existsSync(master)) {
  console.error(`make-icons: master not found at ${master}`);
  console.error('make-icons: expected a 1024x1024 square, full-bleed PNG.');
  process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(desktopDir, '.icon-build-'));
const cleanup = () => fs.rmSync(tmpDir, { recursive: true, force: true });

try {
  // --- macOS: bake the squircle, then derive every size from the shaped 1024.
  const shaped = path.join(tmpDir, 'shaped-1024.png');
  run('swift', [
    path.join(scriptDir, 'icon-shape.swift'),
    master, shaped, String(CANVAS), String(INSET), String(RADIUS),
  ]);

  const iconset = path.join(tmpDir, 'icon.iconset');
  fs.mkdirSync(iconset);
  // Every size macOS asks for, including the 1024 (512x512@2x) the old
  // 512-only pipeline could not produce.
  const macSizes = [
    [16, 'icon_16x16.png'], [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'], [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'], [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'], [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'], [1024, 'icon_512x512@2x.png'],
  ];
  for (const [size, name] of macSizes) {
    run('sips', ['-z', String(size), String(size), shaped, '--out', path.join(iconset, name)]);
  }
  run('iconutil', ['-c', 'icns', iconset, '-o', path.join(resDir, 'icon.icns')]);

  // The dev dock icon is set at runtime from this PNG, and runtime dock icons
  // are never auto-masked — so it has to carry the shape itself.
  run('sips', ['-z', '512', '512', shaped, '--out', path.join(resDir, 'icon-512.png')]);

  const catalogRecompiled = recompileAssetCatalogIfStale();

  // --- Windows and Linux
  const TILE_INSET = 24;
  const TILE_RADIUS = 205; // ~21% of the 976px body — a Win11-style rounded square
  const shapedTile = path.join(tmpDir, 'shaped-tile-1024.png');
  run('swift', [
    path.join(scriptDir, 'icon-shape.swift'),
    master, shapedTile, String(CANVAS), String(TILE_INSET), String(TILE_RADIUS),
  ]);
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoPngs = icoSizes.map((size) => {
    const out = path.join(tmpDir, `ico-${size}.png`);
    run('sips', ['-z', String(size), String(size), shapedTile, '--out', out]);
    return { size, data: fs.readFileSync(out) };
  });
  fs.writeFileSync(path.join(resDir, 'icon.ico'), buildIco(icoPngs));

  fs.copyFileSync(shapedTile, path.join(resDir, 'icon-linux.png'));

  console.log('make-icons: wrote icon.icns, icon-512.png, icon.ico, icon-linux.png');
  console.log(`make-icons: Assets.car ${catalogRecompiled ? 'recompiled' : 'already up to date'}`);
} finally {
  cleanup();
}

function recompileAssetCatalogIfStale() {
  const catalog = path.join(resDir, 'Assets.car');
  const stamp = path.join(resDir, 'Assets.car.sha256');
  const sourceHash = crypto
    .createHash('sha256')
    .update(ICON_COMPOSER_DOCUMENT)
    .update(fs.readFileSync(master))
    .digest('hex');
  if (
    fs.existsSync(catalog) &&
    fs.existsSync(stamp) &&
    fs.readFileSync(stamp, 'utf8').trim() === sourceHash
  ) {
    return false;
  }

  const actoolMajor = Number(
    /<key>short-bundle-version<\/key>\s*<string>(\d+)/.exec(
      run('xcrun', ['actool', '--version']).toString(),
    )?.[1],
  );
  if (!(actoolMajor >= 26)) {
    throw new Error(
      'make-icons: resources/Assets.car is out of date with icon-src/master-1024.png. ' +
        'Run `pnpm make:icon` on a Mac with Xcode 26 or later and commit the result.',
    );
  }

  const document = path.join(tmpDir, 'Icon.icon');
  const outDir = path.join(tmpDir, 'catalog');
  fs.mkdirSync(path.join(document, 'Assets'), { recursive: true });
  fs.mkdirSync(outDir);
  fs.copyFileSync(master, path.join(document, 'Assets', 'master.png'));
  fs.writeFileSync(path.join(document, 'icon.json'), ICON_COMPOSER_DOCUMENT);
  run('xcrun', [
    'actool', document,
    '--compile', outDir,
    '--app-icon', 'Icon',
    '--platform', 'macosx',
    '--target-device', 'mac',
    '--minimum-deployment-target', '26.0',
    '--output-partial-info-plist', path.join(outDir, 'partial-info.plist'),
  ]);
  fs.copyFileSync(path.join(outDir, 'Assets.car'), catalog);
  fs.writeFileSync(stamp, `${sourceHash}\n`);
  return true;
}

/**
 * Pack PNGs into an .ico. Windows Vista+ reads PNG-compressed entries
 * directly, so each image embeds as-is — no BMP re-encoding needed.
 */
function buildIco(images) {
  const HEADER = 6;
  const ENTRY = 16;
  const header = Buffer.alloc(HEADER);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);

  let offset = HEADER + ENTRY * images.length;
  const entries = [];
  for (const { size, data } of images) {
    const entry = Buffer.alloc(ENTRY);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // 0 means 256
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // palette size
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}
