import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeRemovalVerificationUpdate } from "./worker";

/**
 * Phase P0-A item 3 — persist verified removal outcomes.
 * VerificationEngine's existing skeptical rules (401/403/network error is
 * never removal) must survive into the persisted columns unchanged.
 */
describe("computeRemovalVerificationUpdate", () => {
  const noPrior = { removal_verified: null, removed_at: null };

  it("SOURCE_REMOVED sets removal_verified true and stamps removed_at once", () => {
    const result = computeRemovalVerificationUpdate(
      "SOURCE_REMOVED",
      404,
      noPrior,
      "2026-08-24T00:00:00.000Z",
    );
    assert.equal(result.removal_verified, true);
    assert.equal(result.removed_at, "2026-08-24T00:00:00.000Z");
    assert.equal(result.verification_http_status, 404);
  });

  it("a later recheck does not overwrite an already-set removed_at", () => {
    const result = computeRemovalVerificationUpdate(
      "SOURCE_REMOVED",
      404,
      { removal_verified: true, removed_at: "2026-08-20T00:00:00.000Z" },
      "2026-08-24T00:00:00.000Z",
    );
    assert.equal(result.removed_at, "2026-08-20T00:00:00.000Z");
  });

  it("STILL_LIVE sets removal_verified false and never sets removed_at", () => {
    const result = computeRemovalVerificationUpdate("STILL_LIVE", 200, noPrior);
    assert.equal(result.removal_verified, false);
    assert.equal(result.removed_at, null);
  });

  it("401 (ACCESS_BLOCKED) never marks removal_verified true", () => {
    const result = computeRemovalVerificationUpdate("ACCESS_BLOCKED", 401, noPrior);
    assert.notEqual(result.removal_verified, true);
    assert.equal(result.removed_at, null);
  });

  it("403 (ACCESS_BLOCKED) never marks removal_verified true", () => {
    const result = computeRemovalVerificationUpdate("ACCESS_BLOCKED", 403, noPrior);
    assert.notEqual(result.removal_verified, true);
  });

  it("a network failure (FAILED, no http status) never marks removal_verified true", () => {
    const result = computeRemovalVerificationUpdate("FAILED", null, noPrior);
    assert.notEqual(result.removal_verified, true);
    assert.equal(result.removed_at, null);
  });

  it("an inconclusive outcome leaves a prior confirmed value untouched rather than resetting it", () => {
    const result = computeRemovalVerificationUpdate("ACCESS_BLOCKED", 403, {
      removal_verified: true,
      removed_at: "2026-08-20T00:00:00.000Z",
    });
    assert.equal(result.removal_verified, true);
    assert.equal(result.removed_at, "2026-08-20T00:00:00.000Z");
  });
});
