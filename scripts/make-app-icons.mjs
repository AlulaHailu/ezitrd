// D-155 step 7: the "Add to home screen" icons, all made from one EziTrd mark (an SVG).
//   node scripts/make-app-icons.mjs [--source path/to/mark.svg]
// Default source: apps/web/public/site/assets/logo.svg (the mark the landing page and sign-in pages show).
// Writes apps/web/public/icons/:
//   icon-192.png, icon-512.png      Android / Chrome ("any": mark on a white square)
//   icon-maskable-512.png           Android may cut the icon to a circle or squircle: the mark stays inside the
//                                   middle 80 % circle (the "safe zone")
//   apple-touch-icon.png  (180)     iPhone / iPad home screen (must be opaque: iOS fills see-through parts black)
//   favicon.svg, favicon-48.png     browser tab: the mark on a white circle, see-through around it, so it stands
//                                   out on dark and coloured tab bars (owner, 2026-12-04); the SVG stays sharp at
//                                   any screen density, the PNG is for browsers without SVG tab icons (Safari)
// When the official logo arrives as an SVG, run this again with --source; the file names stay the same.
// The icon is EziTrd's, never a business's logo: one address serves every business (D-152).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// sharp is a dependency of @ezitrd/api (logo re-encoding); pnpm does not hoist it to the root.
const sharp = createRequire(join(root, 'packages/api/package.json'))('sharp');

const args = process.argv.slice(2);
const at = args.indexOf('--source');
const source = at >= 0 ? args[at + 1] : join(root, 'apps/web/public/site/assets/logo.svg');
const outDir = join(root, 'apps/web/public/icons');

const svg = readFileSync(source, 'utf8');
const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
// The mark's shapes, without its comments (they would be copied into favicon.svg).
const inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1]?.replace(/<!--[\s\S]*?-->\s*/g, '');
if (!viewBox || !inner) throw new Error(`${source}: not an SVG with a viewBox`);
const [vx, vy, vw, vh] = viewBox.split(/\s+/).map(Number);

// The mark's own drawn area (its shapes' bounding box), so "share" below means the mark itself, not its margin.
// Only <rect> shapes are measured; any other shape counts as the whole viewBox.
function markBox() {
  const rects = [...inner.matchAll(/<rect\b([^>]*)>/g)].map((m) => {
    const n = (a) => Number(new RegExp(`\\b${a}="([^"]+)"`).exec(m[1])?.[1] ?? 0);
    return { x: n('x'), y: n('y'), w: n('width'), h: n('height') };
  });
  const otherShapes = /<(path|circle|ellipse|polygon|polyline|line|image|text)\b/.test(inner);
  if (rects.length === 0 || otherShapes) return { x: vx, y: vy, w: vw, h: vh };
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}
const box = markBox();

/**
 * A size x size picture: the mark centred on white, its longer side = share of the picture. shape 'square' fills
 * the picture; 'circle' is a white disc with see-through corners.
 */
function iconSvg(size, share, shape = 'square') {
  const side = size * share;
  const scale = side / Math.max(box.w, box.h);
  const w = box.w * scale;
  const h = box.h * scale;
  const back =
    shape === 'circle'
      ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#ffffff"/>`
      : `<rect width="${size}" height="${size}" fill="#ffffff"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${back}
  <svg x="${(size - w) / 2}" y="${(size - h) / 2}" width="${w}" height="${h}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">${inner}</svg>
</svg>`;
}

const icons = [
  // share: the mark's longer side as a part of the square (ESTIMATED by eye, checked on the screenshots).
  { file: 'icon-192.png', size: 192, share: 0.66 },
  { file: 'icon-512.png', size: 512, share: 0.66 },
  // A square mark of side s fits the 80 % circle when s * sqrt(2) <= 0.8, i.e. s <= 0.566.
  { file: 'icon-maskable-512.png', size: 512, share: 0.52 },
  { file: 'apple-touch-icon.png', size: 180, share: 0.66 },
  // On a circle a square mark fits when share * sqrt(2) <= 1 (0.707); 0.64 leaves a thin white rim at the corners.
  { file: 'favicon-48.png', size: 48, share: 0.64, shape: 'circle' },
];

mkdirSync(outDir, { recursive: true });
for (const { file, size, share, shape } of icons) {
  let img = sharp(Buffer.from(iconSvg(size, share, shape)));
  // Home-screen icons must be opaque (iOS paints see-through parts black); the round tab icon keeps its corners clear.
  if (shape !== 'circle') img = img.flatten({ background: '#ffffff' });
  const png = await img.png({ compressionLevel: 9 }).toBuffer();
  writeFileSync(join(outDir, file), png);
  console.log(`${file}  ${size}x${size}  ${png.length} bytes`);
}
const tabSvg = iconSvg(48, 0.64, 'circle');
writeFileSync(join(outDir, 'favicon.svg'), `${tabSvg}\n`);
console.log(`favicon.svg  ${tabSvg.length} bytes`);
