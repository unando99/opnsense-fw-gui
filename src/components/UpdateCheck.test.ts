import { describe, expect, it } from "vitest";
import { isNewer } from "./UpdateCheck";

describe("isNewer", () => {
  it("compares dotted versions numerically", () => {
    expect(isNewer("0.1.31", "0.1.19")).toBe(true);
    expect(isNewer("0.1.9", "0.1.10")).toBe(false);
    expect(isNewer("0.2.0", "0.1.99")).toBe(true);
    expect(isNewer("0.1.19", "0.1.19")).toBe(false);
  });
});
