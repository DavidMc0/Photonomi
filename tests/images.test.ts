import { describe, expect, it } from "vitest";
import { fitWithin, PREVIEW_EDGE, THUMB_EDGE } from "../src/lib/images";

describe("fitWithin", () => {
  it("scales the longest edge down to the limit", () => {
    expect(fitWithin(7952, 5304, PREVIEW_EDGE)).toEqual({ width: 2048, height: 1366 });
    expect(fitWithin(3000, 4000, THUMB_EDGE)).toEqual({ width: 300, height: 400 });
  });

  it("never enlarges a small image", () => {
    expect(fitWithin(320, 200, THUMB_EDGE)).toEqual({ width: 320, height: 200 });
  });

  it("keeps at least one pixel on each side", () => {
    expect(fitWithin(10000, 3, THUMB_EDGE)).toEqual({ width: 400, height: 1 });
  });
});
