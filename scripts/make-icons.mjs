// Draws Omega's app icon (a white Ω on a black rounded square) as PNGs, with no image libraries.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

function png(size) {
  const px = Buffer.alloc(size * size * 4);
  const r = size * 0.22; // corner radius
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    // rounded square mask (anti-aliased)
    const dx = Math.max(r - x, 0, x - (size - 1 - r)), dy = Math.max(r - y, 0, y - (size - 1 - r));
    const edge = Math.min(1, Math.max(0, r - Math.hypot(dx, dy) + 0.5));
    if (edge <= 0) continue;
    const t = (x + y) / (2 * size); // gradient
    let R = 38 - 26 * t, G = 38 - 26 * t, B = 42 - 26 * t; // near-black gradient
    // Omega: a ring open at the bottom, plus two feet.
    const cx = size / 2, cy = size * 0.46, ro = size * 0.27, w = size * 0.075;
    const d = Math.hypot(x - cx, y - cy), ang = Math.atan2(y - cy, x - cx);
    const onRing = Math.abs(d - ro) < w && !(ang > Math.PI * 0.28 && ang < Math.PI * 0.72);
    const footY = cy + ro * Math.sin(Math.PI * 0.28);
    const onFoot = Math.abs(y - (footY + w * 0.2)) < w * 0.9 && ((x > cx - ro * 1.05 && x < cx - ro * 0.25) || (x < cx + ro * 1.05 && x > cx + ro * 0.25));
    if (onRing || onFoot) (R = 255), (G = 255), (B = 255);
    px[i] = R; px[i + 1] = G; px[i + 2] = B; px[i + 3] = Math.round(255 * edge);
  }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function crc32(buf) {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c;
}
const out = new URL("../src/web/", import.meta.url);
for (const s of [192, 512]) writeFileSync(new URL(`icon-${s}.png`, out), png(s));
writeFileSync(new URL("icon.png", out), png(64));
