import { Resvg } from "@resvg/resvg-js";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Renders every derived icon from public/mark.svg.
 *
 * They are generated rather than drawn separately so the favicon, the Apple
 * touch icon, the installed-app icons and the mark can never drift apart — a
 * favicon that no longer matches the logo is the kind of thing nobody notices
 * for a year. The Windows tray app's icon is in the list for the same reason,
 * even though it lives in a sibling package: there is one mark, so there is
 * one place it is drawn.
 *
 * Run with: pnpm --filter @menu/web icons
 */
const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "..");
const svg = readFileSync(join(web, "public/mark.svg"));

/** Next serves the favicon from this path by file convention. */
copyFileSync(join(web, "public/mark.svg"), join(web, "app/icon.svg"));
console.log(`${"app/icon.svg".padEnd(24)} copied from public/mark.svg`);

const OUTPUTS = [
  // Apple touch icon: no transparency, so the rounded corners are baked in by
  // the SVG itself rather than left to iOS.
  { path: "app/apple-icon.png", size: 180 },
  { path: "public/icon-192.png", size: 192 },
  { path: "public/icon-512.png", size: 512 },
  // A 32px raster fallback for anything that will not take an SVG favicon.
  { path: "public/favicon-32.png", size: 32 },
];

const render = (size) =>
  new Resvg(svg, { fitTo: { mode: "width", value: size }, background: "transparent" })
    .render()
    .asPng();

for (const { path, size } of OUTPUTS) {
  const png = render(size);
  writeFileSync(join(web, path), png);
  console.log(`${path.padEnd(24)} ${size}×${size}  ${(png.length / 1024).toFixed(1)}kB`);
}

/*
 * The Windows installer and title bar need an .ico. Every size inside one of
 * these is just a PNG with a 16-byte directory entry in front of it, so there
 * is no encoder to pull in — Windows has read PNG-in-ICO since Vista, which
 * is well below anything electron-builder will install onto.
 */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const icoPath = resolve(web, "../print-windows/assets/icon.ico");
writeFileSync(icoPath, ico(ICO_SIZES.map((size) => ({ size, png: render(size) }))));
console.log(
  `${"print-windows icon.ico".padEnd(24)} ${ICO_SIZES.join(",")}  ` +
    `${(readFileSync(icoPath).length / 1024).toFixed(1)}kB`,
);

function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(images.length, 4);

  let offset = header.length + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    // 256 is written as 0: the field is one byte and 256 does not fit.
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}
