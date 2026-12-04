// SPDX-License-Identifier: Apache-2.0
// PNG helpers for drivers (PH1-T07): crop a screenshot to a region and paint masked regions over it. Regions are in
// the target's coordinates (CSS pixels, or points for a window); `scale` maps them to the image's pixels (2 on a
// Retina window). Masking happens in the driver, before the image leaves it, so a masked region never reaches a trace
// or a flow.

import { PNG } from "pngjs";

export interface Region {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface EditOptions {
  /** Keep only this region of the target. */
  readonly crop?: Region;
  /** Paint these regions of the target over, opaque. */
  readonly mask?: readonly Region[];
  /** Image pixels per target unit (default 1). */
  readonly scale?: number;
  /** The mask colour, `#rrggbb` (default black, as Playwright's redaction). */
  readonly color?: string;
}

/** The width and height of a PNG, in pixels. */
export function pngSize(png: Uint8Array): { width: number; height: number } {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("not a PNG image");
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function rgb(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) throw new Error(`mask colour must be #rrggbb, got "${color}"`);
  return [parseInt(m[1] as string, 16), parseInt(m[2] as string, 16), parseInt(m[3] as string, 16)];
}

/** A region in image pixels, clamped to the image; `undefined` when nothing of it is inside. */
function pixels(r: Region, scale: number, width: number, height: number) {
  const x0 = Math.max(0, Math.floor(r.x * scale));
  const y0 = Math.max(0, Math.floor(r.y * scale));
  const x1 = Math.min(width, Math.ceil((r.x + r.w) * scale));
  const y1 = Math.min(height, Math.ceil((r.y + r.h) * scale));
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : undefined;
}

/**
 * Crops and masks a PNG. Masks are painted before cropping, in the target's coordinates, so a mask that is partly
 * outside the crop still covers its part inside it. Throws when the crop region is entirely outside the image.
 */
export function editPng(png: Uint8Array, options: EditOptions): Uint8Array {
  const { crop, mask = [], scale = 1, color = "#000000" } = options;
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error(`scale must be a positive number, got ${scale}`);
  if (!crop && mask.length === 0) return png;
  const image = PNG.sync.read(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const [r, g, b] = rgb(color);
  for (const region of mask) {
    const p = pixels(region, scale, image.width, image.height);
    if (!p) continue;
    for (let y = p.y0; y < p.y1; y++) {
      for (let x = p.x0; x < p.x1; x++) {
        const i = (y * image.width + x) * 4;
        image.data[i] = r;
        image.data[i + 1] = g;
        image.data[i + 2] = b;
        image.data[i + 3] = 255;
      }
    }
  }
  if (!crop) return new Uint8Array(PNG.sync.write(image));
  const c = pixels(crop, scale, image.width, image.height);
  if (!c) throw new Error(`the region ${JSON.stringify(crop)} is outside the screenshot`);
  const out = new PNG({ width: c.x1 - c.x0, height: c.y1 - c.y0 });
  PNG.bitblt(image, out, c.x0, c.y0, out.width, out.height, 0, 0);
  return new Uint8Array(PNG.sync.write(out));
}

/** The RGBA value of one pixel (for tests and checks). */
export function pixelAt(png: Uint8Array, x: number, y: number): [number, number, number, number] {
  const image = PNG.sync.read(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const i = (y * image.width + x) * 4;
  return [image.data[i] ?? 0, image.data[i + 1] ?? 0, image.data[i + 2] ?? 0, image.data[i + 3] ?? 0];
}

/** A solid-colour PNG (for tests and fixtures). */
export function solidPng(width: number, height: number, color: string): Uint8Array {
  const image = new PNG({ width, height });
  const [r, g, b] = rgb(color);
  for (let i = 0; i < width * height * 4; i += 4) {
    image.data[i] = r;
    image.data[i + 1] = g;
    image.data[i + 2] = b;
    image.data[i + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(image));
}
