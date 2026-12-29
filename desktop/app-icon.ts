import zlib from 'node:zlib';
import { nativeImage } from 'electron';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(size: number, rawScanlines: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (denom === 0) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function inHullTrapezoid(nx: number, ny: number, topY: number, botY: number): boolean {
  if (ny < topY || ny > botY) return false;
  const t = (ny - topY) / (botY - topY);
  const left = 0.14 + 0.11 * t;
  const right = 0.86 - 0.11 * t;
  return nx >= left && nx <= right;
}

/**
 * Generates a crisp emerald-and-ivory OneArk Sailboat RGBA PNG buffer.
 * Works identically on Windows, macOS, and Linux without external native dependencies
 * (Electron's nativeImage.createFromDataURL does NOT decode image/svg+xml).
 */
export function generateOneArkColorPngBuffer(size = 64): Buffer {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const margin = size * 0.04;
  const half = size / 2 - margin;
  const center = size / 2;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (1 + size * 4);
    raw[rowOffset] = 0;
    const ny = (y + 0.5) / size;

    for (let x = 0; x < size; x++) {
      const pxOffset = rowOffset + 1 + x * 4;
      const dx = Math.abs(x + 0.5 - center) / half;
      const dy = Math.abs(y + 0.5 - center) / half;
      const dist = Math.pow(Math.pow(dx, 4.4) + Math.pow(dy, 4.4), 1 / 4.4);
      if (dist > 1.03) continue;
      const edgeAlpha = dist <= 0.97 ? 1 : Math.max(0, Math.min(1, (1.03 - dist) / 0.06));

      const nx = (x + 0.5) / size;
      const grad = Math.min(1, Math.max(0, nx * 0.35 + ny * 0.75));
      let r = Math.round(39 * (1 - grad) + 21 * grad);
      let g = Math.round(112 * (1 - grad) + 66 * grad);
      let b = Math.round(86 * (1 - grad) + 51 * grad);

      // Sailboat silhouette in normalized [0, 1] coordinates
      const mainSail = pointInTriangle(nx, ny, 0.475, 0.16, 0.475, 0.64, 0.21, 0.64);
      const foreSail = pointInTriangle(nx, ny, 0.525, 0.25, 0.525, 0.64, 0.78, 0.64);
      const hull = inHullTrapezoid(nx, ny, 0.685, 0.805);
      const wave = ny >= 0.845 && ny <= 0.885 && nx >= 0.27 && nx <= 0.73;

      if (mainSail || hull) {
        r = 250;
        g = 250;
        b = 245;
      } else if (foreSail) {
        r = 228;
        g = 240;
        b = 233;
      } else if (wave) {
        r = 212;
        g = 166;
        b = 112;
      }

      raw[pxOffset] = r;
      raw[pxOffset + 1] = g;
      raw[pxOffset + 2] = b;
      raw[pxOffset + 3] = Math.round(edgeAlpha * 255);
    }
  }
  return encodeRgbaPng(size, raw);
}

/**
 * Generates a monochrome black-on-transparent PNG buffer for macOS Retina menu-bar template icons.
 */
export function generateOneArkTemplatePngBuffer(size = 36): Buffer {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowOffset = y * (1 + size * 4);
    raw[rowOffset] = 0;
    const ny = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size;
      const mainSail = pointInTriangle(nx, ny, 0.47, 0.08, 0.47, 0.64, 0.14, 0.64);
      const foreSail = pointInTriangle(nx, ny, 0.53, 0.2, 0.53, 0.64, 0.85, 0.64);
      const hull = inHullTrapezoid(nx, ny, 0.7, 0.86);
      if (!mainSail && !foreSail && !hull) continue;
      const pxOffset = rowOffset + 1 + x * 4;
      raw[pxOffset] = 0;
      raw[pxOffset + 1] = 0;
      raw[pxOffset + 2] = 0;
      raw[pxOffset + 3] = foreSail ? 210 : 245;
    }
  }
  return encodeRgbaPng(size, raw);
}

let cachedWindowIcon: Electron.NativeImage | null = null;
let cachedTrayIcon: Electron.NativeImage | null = null;

export function createAppWindowIcon(): Electron.NativeImage {
  if (cachedWindowIcon) return cachedWindowIcon;
  cachedWindowIcon = nativeImage.createFromBuffer(generateOneArkColorPngBuffer(64));
  return cachedWindowIcon;
}

export function createTrayNativeIcon(platform: NodeJS.Platform = process.platform): Electron.NativeImage {
  if (platform === process.platform && cachedTrayIcon) return cachedTrayIcon;
  const img =
    platform === 'darwin'
      ? nativeImage.createFromBuffer(generateOneArkTemplatePngBuffer(36), { scaleFactor: 2 })
      : nativeImage.createFromBuffer(generateOneArkColorPngBuffer(32));
  if (platform === 'darwin') {
    img.setTemplateImage(true);
  }
  if (platform === process.platform) {
    cachedTrayIcon = img;
  }
  return img;
}
