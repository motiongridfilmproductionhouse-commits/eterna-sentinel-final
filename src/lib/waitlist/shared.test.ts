import assert from "node:assert/strict";
import test from "node:test";
import {
  formatRoundedCount,
  generateReferralCode,
  isValidEmail,
  normalizeEmail,
  normalizePhone,
  requireAdmin,
  safeParseWaitlistJoin,
} from "./shared";
import { adminRoleRpc, createMockSupabase } from "./test-utils";

// ---- normalizeEmail / isValidEmail ----------------------------------------

test("normalizeEmail trims and lowercases", () => {
  assert.equal(normalizeEmail("  Asha.Menon@Example.COM  "), "asha.menon@example.com");
});

test("isValidEmail accepts a normal address and rejects obviously malformed ones", () => {
  assert.equal(isValidEmail("asha@example.com"), true);
  assert.equal(isValidEmail("not-an-email"), false);
  assert.equal(isValidEmail("missing@domain"), false);
  assert.equal(isValidEmail("@example.com"), false);
});

// ---- normalizePhone --------------------------------------------------------

test("normalizePhone: India, plain 10-digit mobile", () => {
  const result = normalizePhone("9876543210", "+91");
  assert.deepEqual(result, { phone: "9876543210", country_code: "+91" });
});

test("normalizePhone: India, formatted with spaces/dashes", () => {
  const result = normalizePhone("98765-43210", "+91");
  assert.deepEqual(result, { phone: "9876543210", country_code: "+91" });
});

test("normalizePhone: UAE, number without leading trunk 0", () => {
  const result = normalizePhone("501234567", "+971");
  assert.deepEqual(result, { phone: "501234567", country_code: "+971" });
});

test("normalizePhone: UAE, number WITH leading trunk 0 normalizes to the same value as without", () => {
  const withZero = normalizePhone("0501234567", "+971");
  const withoutZero = normalizePhone("501234567", "+971");
  assert.deepEqual(withZero, withoutZero);
  assert.deepEqual(withZero, { phone: "501234567", country_code: "+971" });
});

test("normalizePhone: UAE, formatted with spaces and parens", () => {
  const result = normalizePhone("(050) 123 4567", "+971");
  assert.deepEqual(result, { phone: "501234567", country_code: "+971" });
});

test("normalizePhone: international (US) valid number", () => {
  const result = normalizePhone("(415) 555-2671", "+1");
  assert.equal(result?.country_code, "+1");
  assert.ok(result?.phone.length);
});

test("normalizePhone: never overrides the caller's selected country — rejects a number that belongs to a different country", () => {
  // A full US number pasted while UAE is selected must be rejected, not
  // silently reinterpreted as a UAE number (the exact audit finding #5 fix).
  const result = normalizePhone("+1 415 555 2671", "+971");
  assert.equal(result, null);
});

test("normalizePhone: invalid / too-short number is rejected", () => {
  assert.equal(normalizePhone("123", "+91"), null);
  assert.equal(normalizePhone("", "+91"), null);
  assert.equal(normalizePhone(null, "+91"), null);
});

test("normalizePhone: unsupported country code is rejected", () => {
  assert.equal(normalizePhone("9876543210", "+999"), null);
});

// ---- formatRoundedCount -----------------------------------------------------

test("formatRoundedCount rounds to the nearest hundred and formats as K+", () => {
  assert.equal(formatRoundedCount(13530), "13.5K+");
  assert.equal(formatRoundedCount(13499), "13.4K+");
  assert.equal(formatRoundedCount(999), "990+");
  assert.equal(formatRoundedCount(0), "0+");
  assert.equal(formatRoundedCount(1000), "1.0K+");
});

// ---- generateReferralCode ---------------------------------------------------

test("generateReferralCode produces distinct ETR-prefixed codes", () => {
  const codes = new Set(Array.from({ length: 200 }, () => generateReferralCode()));
  assert.equal(codes.size, 200, "200 generated codes should all be unique");
  for (const code of codes) {
    assert.match(code, /^ETR[0-9A-F]{8}$/);
  }
});

// ---- safeParseWaitlistJoin ---------------------------------------------------

test("safeParseWaitlistJoin accepts a well-formed submission", () => {
  const result = safeParseWaitlistJoin({
    full_name: "Asha Menon",
    email: "asha@example.com",
    phone: "9876543210",
    country_code: "+91",
    consent_marketing: true,
  });
  assert.equal(result.ok, true);
});

test("safeParseWaitlistJoin rejects without consent, and never throws", () => {
  assert.doesNotThrow(() => {
    const result = safeParseWaitlistJoin({
      full_name: "Asha Menon",
      email: "asha@example.com",
      phone: "9876543210",
      country_code: "+91",
      consent_marketing: false,
    });
    assert.equal(result.ok, false);
  });
});

test("safeParseWaitlistJoin rejects an unsupported/arbitrary country_code (Priority 5)", () => {
  const result = safeParseWaitlistJoin({
    full_name: "Asha Menon",
    email: "asha@example.com",
    phone: "9876543210",
    country_code: "+000-garbage",
    consent_marketing: true,
  });
  assert.equal(result.ok, false);
});

test("safeParseWaitlistJoin never throws on garbage input", () => {
  assert.doesNotThrow(() => safeParseWaitlistJoin(null));
  assert.doesNotThrow(() => safeParseWaitlistJoin("not an object"));
  assert.doesNotThrow(() => safeParseWaitlistJoin({}));
  assert.doesNotThrow(() => safeParseWaitlistJoin({ full_name: 12345 }));
});

// ---- requireAdmin (Priority 2 §D infrastructure) ----------------------------

test("requireAdmin resolves for an actual admin", async () => {
  const supabase = createMockSupabase();
  supabase._mockRpc("has_role", adminRoleRpc(["admin-1"]));
  await assert.doesNotReject(requireAdmin({ supabase, userId: "admin-1" }));
});

test("requireAdmin rejects an authenticated non-admin caller", async () => {
  const supabase = createMockSupabase();
  supabase._mockRpc("has_role", adminRoleRpc(["admin-1"]));
  await assert.rejects(requireAdmin({ supabase, userId: "regular-user" }), /Forbidden/);
});
