import assert from "node:assert/strict";
import test from "node:test";
import { normalizeIdentityName, resolveActiveIdentityName } from "./identity-state";

test("selected scan identity works without a selected profile", () => {
  const active = resolveActiveIdentityName({
    scan: { target_name: "Jordan Vale" },
  });
  assert.equal(active, "Jordan Vale");
});

test("active identity source priority prefers profile, scan, selected scan, then input", () => {
  assert.equal(
    resolveActiveIdentityName({
      selectedProfileName: "Jordan Vale",
      scan: { target_name: "Other Identity" },
      selectedScan: { target_name: "Another Identity" },
      targetName: "Last Identity",
    }),
    "Jordan Vale",
  );
  assert.equal(
    resolveActiveIdentityName({
      scan: { identity_name: "Jordan Vale" },
      selectedScan: { target_name: "Other Identity" },
      targetName: "Last Identity",
    }),
    "Jordan Vale",
  );
});

test("profile selection and target input resolve to the expected identity", () => {
  assert.equal(resolveActiveIdentityName({ selectedProfileName: "Jordan Vale" }), "Jordan Vale");
  assert.equal(resolveActiveIdentityName({ targetName: "jordan vale" }), "jordan vale");
});

test("spacing variants normalize to the same identity key", () => {
  assert.equal(normalizeIdentityName("Jordan Vale"), "jordanvale");
  assert.equal(normalizeIdentityName("jordan vale"), "jordanvale");
  assert.equal(normalizeIdentityName("J o r d a n   V a l e"), "jordanvale");
  assert.notEqual(normalizeIdentityName("Maya Kapoor"), "jordanvale");
});
