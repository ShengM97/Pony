#!/usr/bin/env node
/**
 * Regenerates all Pony Web, PWA, Desktop (macOS/Linux/Windows), and Mobile icons
 * from `assets/brand/pony-icon-source.png` (or a custom path passed as argv[2]).
 *
 * Usage:
 *   node scripts/apply-pony-icons.mjs
 *   node scripts/apply-pony-icons.mjs ~/Downloads/my-pony-logo.png
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const defaultSource = path.join(repoRoot, "assets/brand/pony-icon-source.png");
const inputPath = process.argv[2] ? path.resolve(process.argv[2]) : defaultSource;

if (!existsSync(inputPath)) {
  console.error(`Source icon not found: ${inputPath}`);
  process.exit(1);
}

async function createRoundedIcon(sourceBuffer, size, radiusFraction = 0.22) {
  const radius = Math.round(size * radiusFraction);
  const maskSvg = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#ffffff"/></svg>`,
  );
  return sharp(sourceBuffer)
    .resize(size, size, { fit: "cover" })
    .composite([{ input: maskSvg, blend: "dest-in" }])
    .png()
    .toBuffer();
}

async function createFavicon(sourceBuffer, size, dotColor = null) {
  const base = await createRoundedIcon(sourceBuffer, size, 0.22);
  if (!dotColor) {
    return base;
  }
  const dotRadius = Math.max(4, Math.round(size * 0.19));
  const ringRadius = dotRadius + Math.max(2, Math.round(size * 0.05));
  const cx = size - ringRadius - 1;
  const cy = size - ringRadius - 1;
  const dotSvg = Buffer.from(
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">` +
      `<circle cx="${cx}" cy="${cy}" r="${ringRadius}" fill="#0F1413"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${dotRadius}" fill="${dotColor}"/>` +
      `</svg>`,
  );
  return sharp(base)
    .composite([{ input: dotSvg, blend: "over" }])
    .png()
    .toBuffer();
}

function encodeIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(pngEntries.length, 4);

  let offset = 6 + pngEntries.length * 16;
  const dirEntries = [];
  for (const { size, buffer } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buffer.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += buffer.length;
    dirEntries.push(entry);
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.buffer)]);
}

async function writePng(targetRelative, buffer) {
  const abs = path.join(repoRoot, targetRelative);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, buffer);
}

async function main() {
  const sourcePng = await sharp(inputPath)
    .resize(1024, 1024, { fit: "cover" })
    .png()
    .toBuffer();

  if (inputPath !== defaultSource) {
    mkdirSync(path.dirname(defaultSource), { recursive: true });
    writeFileSync(defaultSource, sourcePng);
  }

  // App / Mobile / Splash icons
  await writePng("packages/app/assets/images/icon.png", sourcePng);
  await writePng("packages/app/assets/images/splash-icon.png", sourcePng);
  await writePng(
    "packages/app/assets/images/android-icon-foreground.png",
    await sharp(sourcePng).resize(432, 432).png().toBuffer(),
  );
  await writePng(
    "packages/app/assets/images/android-icon-monochrome.png",
    await sharp(sourcePng).resize(432, 432).grayscale().png().toBuffer(),
  );
  await writePng(
    "packages/app/assets/images/notification-icon.png",
    await sharp(sourcePng).resize(96, 96).png().toBuffer(),
  );

  // Web & Favicon icons (dark + light + running/attention dots)
  const favNone = await createFavicon(sourcePng, 64, null);
  const favRunning = await createFavicon(sourcePng, 64, "#10B981");
  const favAttention = await createFavicon(sourcePng, 64, "#F59E0B");
  await writePng("packages/app/assets/images/favicon.png", favNone);
  await writePng("packages/app/assets/images/favicon-dark.png", favNone);
  await writePng("packages/app/assets/images/favicon-light.png", favNone);
  await writePng("packages/app/assets/images/favicon-dark-running.png", favRunning);
  await writePng("packages/app/assets/images/favicon-light-running.png", favRunning);
  await writePng("packages/app/assets/images/favicon-dark-attention.png", favAttention);
  await writePng("packages/app/assets/images/favicon-light-attention.png", favAttention);

  // PWA & Apple Touch icons
  await writePng(
    "packages/app/public/apple-touch-icon.png",
    await sharp(sourcePng).resize(180, 180).png().toBuffer(),
  );
  await writePng("packages/app/public/pwa-icon-192.png", await createRoundedIcon(sourcePng, 192));
  await writePng("packages/app/public/pwa-icon-512.png", await createRoundedIcon(sourcePng, 512));
  await writePng(
    "packages/app/public/pwa-icon-maskable-192.png",
    await sharp(sourcePng).resize(192, 192).png().toBuffer(),
  );
  await writePng(
    "packages/app/public/pwa-icon-maskable-512.png",
    await sharp(sourcePng).resize(512, 512).png().toBuffer(),
  );

  // Desktop PNG icons
  await writePng("packages/desktop/assets/icon.png", await createRoundedIcon(sourcePng, 512));
  await writePng("packages/desktop/assets/icon-dev.png", await createRoundedIcon(sourcePng, 512));
  await writePng("packages/desktop/assets/32x32.png", await createRoundedIcon(sourcePng, 32));
  await writePng("packages/desktop/assets/64x64.png", await createRoundedIcon(sourcePng, 64));
  await writePng("packages/desktop/assets/128x128.png", await createRoundedIcon(sourcePng, 128));
  await writePng("packages/desktop/assets/128x128@2x.png", await createRoundedIcon(sourcePng, 256));

  // Windows .ico
  const icoSizes = [16, 32, 48, 64, 128, 256];
  const icoEntries = [];
  for (const size of icoSizes) {
    icoEntries.push({ size, buffer: await createRoundedIcon(sourcePng, size) });
  }
  await writePng("packages/desktop/assets/icon.ico", encodeIco(icoEntries));

  // macOS .icns (via iconutil when available on macOS)
  if (process.platform === "darwin") {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "pony-iconset-"));
    try {
      const iconsetDir = path.join(tmpDir, "Pony.iconset");
      mkdirSync(iconsetDir, { recursive: true });
      const specs = [
        ["icon_16x16.png", 16],
        ["icon_16x16@2x.png", 32],
        ["icon_32x32.png", 32],
        ["icon_32x32@2x.png", 64],
        ["icon_128x128.png", 128],
        ["icon_128x128@2x.png", 256],
        ["icon_256x256.png", 256],
        ["icon_256x256@2x.png", 512],
        ["icon_512x512.png", 512],
        ["icon_512x512@2x.png", 1024],
      ];
      for (const [name, size] of specs) {
        writeFileSync(path.join(iconsetDir, name), await createRoundedIcon(sourcePng, size));
      }
      const icnsPath = path.join(repoRoot, "packages/desktop/assets/icon.icns");
      execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", icnsPath]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log("Pony icons regenerated from:", inputPath);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
