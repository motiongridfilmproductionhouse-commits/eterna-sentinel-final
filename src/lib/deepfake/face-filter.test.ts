import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bucketForFaceVerificationStatus } from "./face-filter.server";

/**
 * Phase P0-A item 5 — face-filter.server.ts and
 * auto-reference-face-filter.server.ts previously disagreed on whether
 * "no_image" / "comparison_failed" count as a match. These must always be
 * an uncertainty/error state, never folded into "matched" — an inability to
 * verify is not the same as a positive verification.
 */
describe("bucketForFaceVerificationStatus", () => {
  it("a genuine match is bucketed as matched", () => {
    assert.equal(bucketForFaceVerificationStatus("matched"), "matched");
  });

  it("a real comparison in the uncertain-but-positive band is still matched", () => {
    assert.equal(bucketForFaceVerificationStatus("needs_review"), "matched");
  });

  it("no image available to compare is an error, never a match", () => {
    assert.equal(bucketForFaceVerificationStatus("no_image"), "errors");
  });

  it("a failed comparison attempt is an error, never a match", () => {
    assert.equal(bucketForFaceVerificationStatus("comparison_failed"), "errors");
  });

  it("a confirmed different person is rejected", () => {
    assert.equal(bucketForFaceVerificationStatus("different_person"), "rejected");
  });
});
