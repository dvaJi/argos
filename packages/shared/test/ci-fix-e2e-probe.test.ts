import { describe, expect, it } from "bun:test";

describe("CI fix flow E2E probe", () => {
  it("deliberately fails so the CI fix trigger has something to handle", () => {
    // Scratch file for the ci-fix-e2e probe PR; the CI fix flow should flip
    // this assertion (or remove the file) and turn CI green. Safe to delete.
    expect(1).toBe(2);
  });
});
