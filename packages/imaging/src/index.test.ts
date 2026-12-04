import { describe, expect, it } from "vitest";
import { editPng, pixelAt, pngSize, solidPng } from "./index.js";

// PH1-T07: masks are painted in target coordinates, whatever the image scale, before any crop.

describe("@taskwright/imaging", () => {
  it("paints masked regions over, opaque, and leaves the rest", () => {
    const png = solidPng(100, 50, "#ffffff");
    const out = editPng(png, { mask: [{ x: 10, y: 10, w: 20, h: 5 }] });
    expect(pngSize(out)).toEqual({ width: 100, height: 50 });
    expect(pixelAt(out, 10, 10)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(out, 29, 14)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(out, 30, 14)).toEqual([255, 255, 255, 255]); // just outside
    expect(pixelAt(out, 15, 15)).toEqual([255, 255, 255, 255]);
  });

  it("scales target coordinates to image pixels (a Retina window is 2x)", () => {
    const png = solidPng(200, 100, "#ffffff"); // a 100x50-point window at 2x
    const out = editPng(png, { mask: [{ x: 10, y: 10, w: 20, h: 5 }], scale: 2 });
    expect(pixelAt(out, 20, 20)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(out, 59, 29)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(out, 60, 29)).toEqual([255, 255, 255, 255]);
    // A fractional mask edge is rounded outwards: never a sliver of the masked region left showing.
    const frac = editPng(solidPng(10, 10, "#ffffff"), { mask: [{ x: 2.5, y: 2.5, w: 1, h: 1 }] });
    expect(pixelAt(frac, 2, 2)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(frac, 3, 3)).toEqual([0, 0, 0, 255]);
  });

  it("crops to a region after masking, so a mask across the crop edge still covers its part", () => {
    const png = solidPng(200, 100, "#ffffff");
    const out = editPng(png, { crop: { x: 50, y: 0, w: 50, h: 50 }, mask: [{ x: 40, y: 0, w: 20, h: 10 }], scale: 2 });
    expect(pngSize(out)).toEqual({ width: 100, height: 100 });
    expect(pixelAt(out, 0, 0)).toEqual([0, 0, 0, 255]); // the mask's right half, inside the crop
    expect(pixelAt(out, 19, 19)).toEqual([0, 0, 0, 255]);
    expect(pixelAt(out, 20, 0)).toEqual([255, 255, 255, 255]);
  });

  it("refuses a crop outside the image, a bad scale or colour, and a non-PNG", () => {
    const png = solidPng(10, 10, "#ffffff");
    expect(() => editPng(png, { crop: { x: 20, y: 20, w: 5, h: 5 } })).toThrow("outside the screenshot");
    expect(() => editPng(png, { mask: [{ x: 0, y: 0, w: 1, h: 1 }], scale: 0 })).toThrow("scale");
    expect(() => editPng(png, { mask: [{ x: 0, y: 0, w: 1, h: 1 }], color: "red" })).toThrow("#rrggbb");
    expect(() => pngSize(new Uint8Array([1, 2, 3]))).toThrow("not a PNG");
    expect(editPng(png, {})).toBe(png); // nothing to do: the same bytes
  });
});
