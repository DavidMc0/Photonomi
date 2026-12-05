import { describe, expect, it } from "vitest";
import { clampView, FIT, MAX_SCALE, zoomAbout } from "../src/lib/zoom";

describe("zoomAbout", () => {
  it("keeps the chosen point fixed on screen", () => {
    const v = zoomAbout(FIT, 2, 100, 50);
    // A point 100 px right of centre stays 100 px right: 100 = x + 100 * 2.
    expect(v).toEqual({ scale: 2, x: -100, y: -50 });
    // Zooming back out about the same point returns to the start.
    expect(zoomAbout(v, 1, 100, 50)).toEqual(FIT);
  });

  it("zooms about the centre without moving", () => {
    expect(zoomAbout(FIT, 3, 0, 0)).toEqual({ scale: 3, x: 0, y: 0 });
  });
});

describe("clampView", () => {
  it("keeps the scale between 1 and the maximum", () => {
    expect(clampView({ scale: 0.5, x: 10, y: 10 }, 400, 300)).toEqual(FIT);
    expect(clampView({ scale: 20, x: 0, y: 0 }, 400, 300).scale).toBe(MAX_SCALE);
  });

  it("stops the image being dragged off its box", () => {
    // At 2×, a 400 × 300 box can move at most 200 × 150 each way.
    expect(clampView({ scale: 2, x: 999, y: -999 }, 400, 300)).toEqual({ scale: 2, x: 200, y: -150 });
  });
});
