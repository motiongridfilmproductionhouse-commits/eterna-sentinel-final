import assert from "node:assert/strict";
import test from "node:test";
import { evaluateWaitlistJoin } from "./public.functions";
import { safeParseWaitlistJoin } from "./shared";
import { bumpReferralCountHook, createMockSupabase } from "./test-utils";

const MOCK_CONFIG = {
  uniqueConstraints: {
    waitlist_members: {
      unique: ["email", "referral_code"],
      uniqueIfNotNull: ["phone"],
    },
  },
  identityColumns: { waitlist_members: "waitlist_number" },
  afterInsert: { waitlist_members: bumpReferralCountHook },
  // Mirrors the migration's column DEFAULTs — real inserts (evaluateWaitlistJoin
  // never sets these explicitly) rely on the DB to fill them in.
  defaults: {
    waitlist_members: {
      status: "WAITLISTED",
      referral_count: 0,
      email_verified: false,
      phone_verified: false,
      priority: 0,
      joined_at: () => new Date().toISOString(),
    },
  },
};

const META = { ip: "203.0.113.10", ua: "test-agent" };

function validSubmission(overrides: Record<string, unknown> = {}) {
  const parsed = safeParseWaitlistJoin({
    full_name: "Asha Menon",
    email: "asha@example.com",
    phone: "9876543210",
    country_code: "+91",
    consent_marketing: true,
    ...overrides,
  });
  assert.equal(parsed.ok, true, "test fixture itself must be schema-valid");
  return parsed.ok ? parsed.value : never();
}
function never(): never {
  throw new Error("unreachable");
}

test("new registration succeeds and returns a waitlist position + referral code", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const result = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  assert.equal(result.ok, true);
  if (result.ok && !result.already_registered) {
    assert.equal(result.waitlist_number, 1);
    assert.match(result.referral_code, /^ETR/);
    assert.equal(result.status, "WAITLISTED");
  } else {
    assert.fail("expected a fresh registration");
  }
});

test("duplicate email returns the existing member idempotently, does not create a second row", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const first = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  const second = await evaluateWaitlistJoin(
    supabase,
    validSubmission({ phone: "9111111111" }),
    META,
  );
  assert.ok(first.ok && !first.already_registered && second.ok && !second.already_registered);
  if (first.ok && !first.already_registered && second.ok && !second.already_registered) {
    assert.equal(second.waitlist_number, first.waitlist_number);
  }
  assert.equal(supabase._store.waitlist_members.length, 1, "only one row should exist");
});

test("duplicate phone (different email) is also treated idempotently, no second row", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  await evaluateWaitlistJoin(supabase, validSubmission(), META);
  await evaluateWaitlistJoin(supabase, validSubmission({ email: "different@example.com" }), META);
  assert.equal(supabase._store.waitlist_members.length, 1);
});

test("duplicate email with different capitalization dedupes (normalized before comparison)", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  await evaluateWaitlistJoin(supabase, validSubmission({ email: "Asha@Example.COM" }), META);
  await evaluateWaitlistJoin(
    supabase,
    validSubmission({ email: "asha@example.com", phone: "9111111111" }),
    META,
  );
  assert.equal(supabase._store.waitlist_members.length, 1);
});

test("referral registration credits the referrer exactly once", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const referrer = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  assert.ok(referrer.ok && !referrer.already_registered);
  const referrerCode =
    referrer.ok && !referrer.already_registered ? referrer.referral_code : never();

  await evaluateWaitlistJoin(
    supabase,
    validSubmission({
      email: "friend@example.com",
      phone: "9222222222",
      referral_code: referrerCode,
    }),
    META,
  );

  const referrerRow = supabase._store.waitlist_members.find(
    (r: Record<string, unknown>) => r.referral_code === referrerCode,
  );
  assert.ok(referrerRow);
  assert.equal(referrerRow.referral_count, 1);
});

test("duplicate referral credit prevention: re-submitting the same referred email again does not double-credit", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const referrer = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  const referrerCode =
    referrer.ok && !referrer.already_registered ? referrer.referral_code : never();

  const friendSubmission = validSubmission({
    email: "friend@example.com",
    phone: "9222222222",
    referral_code: referrerCode,
  });
  await evaluateWaitlistJoin(supabase, friendSubmission, META);
  // Same person (same email/phone) "re-submits" — the idempotent path must
  // return the existing row, not run the insert (and its trigger) again.
  await evaluateWaitlistJoin(supabase, friendSubmission, META);

  const referrerRow = supabase._store.waitlist_members.find(
    (r: Record<string, unknown>) => r.referral_code === referrerCode,
  );
  assert.ok(referrerRow);
  assert.equal(referrerRow.referral_count, 1, "referral credit must not double-count on resubmit");
});

test("self-referral is not credited: resubmitting your own email with your own referral code doesn't self-credit", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const self = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  assert.ok(self.ok && !self.already_registered);
  const ownCode = self.ok && !self.already_registered ? self.referral_code : never();

  // Attempt to "refer yourself": same email/phone as the row that owns
  // ownCode, submitted again together with that same code as referral_code.
  // The idempotent existing-member check runs before referral resolution,
  // so this resolves to the existing row rather than a self-credited insert.
  const result = await evaluateWaitlistJoin(
    supabase,
    validSubmission({ referral_code: ownCode }),
    META,
  );
  assert.ok(result.ok && !result.already_registered);

  assert.equal(supabase._store.waitlist_members.length, 1, "no second row was created");
  const ownRow = supabase._store.waitlist_members[0];
  assert.equal(ownRow.referral_count, 0, "a member can never credit themselves a referral");
});

test("invalid country code is rejected before any DB write", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const parsed = safeParseWaitlistJoin({
    full_name: "Asha Menon",
    email: "asha@example.com",
    phone: "9876543210",
    country_code: "+000",
    consent_marketing: true,
  });
  assert.equal(parsed.ok, false);
  assert.equal(supabase._store.waitlist_members?.length ?? 0, 0);
});

test("invalid email is rejected by schema validation", () => {
  const parsed = safeParseWaitlistJoin({
    full_name: "Asha Menon",
    email: "not-an-email",
    phone: "9876543210",
    country_code: "+91",
    consent_marketing: true,
  });
  assert.equal(parsed.ok, false);
});

test("invalid phone is rejected with a controlled error, not a thrown exception", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  // "1234" clears the schema's min(4) length check but is not a valid
  // Indian mobile number — this exercises evaluateWaitlistJoin's own
  // normalizePhone rejection, not the outer zod schema's length check.
  const result = await evaluateWaitlistJoin(supabase, validSubmission({ phone: "1234" }), META);
  assert.equal(result.ok, false);
});

test("honeypot field rejects the submission", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const result = await evaluateWaitlistJoin(
    supabase,
    { ...validSubmission(), hp_field: "i-am-a-bot" },
    META,
  );
  assert.equal(result.ok, false);
  assert.equal(supabase._store.waitlist_members?.length ?? 0, 0);
});

test("submissions faster than the minimum fill time are rejected", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const result = await evaluateWaitlistJoin(
    supabase,
    { ...validSubmission(), form_rendered_at: Date.now() },
    META,
  );
  assert.equal(result.ok, false);
  assert.equal(supabase._store.waitlist_members?.length ?? 0, 0);
});

test("rate limiting blocks a 6th join from the same IP within an hour", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  for (let i = 0; i < 5; i++) {
    const res = await evaluateWaitlistJoin(
      supabase,
      validSubmission({ email: `person${i}@example.com`, phone: `900000000${i}` }),
      META,
    );
    assert.equal(res.ok, true, `join #${i + 1} should succeed`);
  }
  const sixth = await evaluateWaitlistJoin(
    supabase,
    validSubmission({ email: "person6@example.com", phone: "9000000006" }),
    META,
  );
  assert.equal(sixth.ok, false);
  assert.equal(supabase._store.waitlist_members.length, 5);
});

test("an email already tied to an active Eterna account is told so, without creating a duplicate waitlist row", async () => {
  const supabase = createMockSupabase(
    { client_profiles: [{ id: "profile-1", email: "asha@example.com" }] },
    MOCK_CONFIG,
  );
  const result = await evaluateWaitlistJoin(supabase, validSubmission(), META);
  assert.deepEqual(result, { ok: true, already_registered: true });
  assert.equal(supabase._store.waitlist_members.length, 0);
});
