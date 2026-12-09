import assert from "node:assert/strict";
import test from "node:test";
import { evaluateWaitlistConversion } from "./conversion.functions";
import { createMockSupabase } from "./test-utils";

const MOCK_CONFIG = {
  uniqueConstraints: { waitlist_members: { unique: ["email"] } },
};

test("ONBOARDING then ACTIVATED: full WAITLISTED -> ONBOARDING -> ACTIVATED transition sets converted_user_id and activated_at", async () => {
  const supabase = createMockSupabase(
    {
      waitlist_members: [
        { id: "w1", email: "asha@example.com", status: "WAITLISTED", converted_user_id: null },
      ],
    },
    MOCK_CONFIG,
  );

  const onboarding = await evaluateWaitlistConversion(
    supabase,
    "asha@example.com",
    "user-1",
    "ONBOARDING",
  );
  assert.equal(onboarding.linked, true);
  let member = supabase._store.waitlist_members[0];
  assert.equal(member.status, "ONBOARDING");
  assert.equal(member.converted_user_id, "user-1");
  assert.equal(member.activated_at, undefined);

  const activated = await evaluateWaitlistConversion(
    supabase,
    "asha@example.com",
    "user-1",
    "ACTIVATED",
  );
  assert.equal(activated.linked, true);
  member = supabase._store.waitlist_members[0];
  assert.equal(member.status, "ACTIVATED");
  assert.equal(member.converted_user_id, "user-1");
  assert.ok(member.activated_at, "activated_at must be set");
});

test("idempotency: calling ACTIVATED again on an already-ACTIVATED row is a safe no-op", async () => {
  const supabase = createMockSupabase(
    {
      waitlist_members: [
        {
          id: "w1",
          email: "asha@example.com",
          status: "ACTIVATED",
          converted_user_id: "user-1",
          activated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    },
    MOCK_CONFIG,
  );

  const result = await evaluateWaitlistConversion(
    supabase,
    "asha@example.com",
    "user-1",
    "ACTIVATED",
  );
  assert.equal(result.linked, false);
  const member = supabase._store.waitlist_members[0];
  assert.equal(member.activated_at, "2026-01-01T00:00:00.000Z", "original timestamp is untouched");
});

test("converted_user_id points to the actual calling user, never a client-supplied value (there is no such input)", async () => {
  const supabase = createMockSupabase(
    { waitlist_members: [{ id: "w1", email: "asha@example.com", status: "WAITLISTED" }] },
    MOCK_CONFIG,
  );
  await evaluateWaitlistConversion(
    supabase,
    "asha@example.com",
    "the-real-authenticated-user-id",
    "ONBOARDING",
  );
  assert.equal(
    supabase._store.waitlist_members[0].converted_user_id,
    "the-real-authenticated-user-id",
  );
});

test("no duplicate active user: linking never creates a new waitlist_members row, only updates the matching one", async () => {
  const supabase = createMockSupabase(
    { waitlist_members: [{ id: "w1", email: "asha@example.com", status: "WAITLISTED" }] },
    MOCK_CONFIG,
  );
  await evaluateWaitlistConversion(supabase, "asha@example.com", "user-1", "ACTIVATED");
  assert.equal(supabase._store.waitlist_members.length, 1);
});

test("waitlist history remains available after activation — the row is updated, never deleted", async () => {
  const supabase = createMockSupabase(
    { waitlist_members: [{ id: "w1", email: "asha@example.com", status: "WAITLISTED" }] },
    MOCK_CONFIG,
  );
  await evaluateWaitlistConversion(supabase, "asha@example.com", "user-1", "ACTIVATED");
  assert.equal(supabase._store.waitlist_members.length, 1);
  assert.equal(supabase._store.waitlist_members[0].id, "w1");
});

test("a caller's own verified email that doesn't match any waitlist row is a safe no-op", async () => {
  const supabase = createMockSupabase({ waitlist_members: [] }, MOCK_CONFIG);
  const result = await evaluateWaitlistConversion(
    supabase,
    "nobody@example.com",
    "user-1",
    "ONBOARDING",
  );
  assert.equal(result.linked, false);
});

test("wrong authenticated email cannot activate another person's record: linking only ever matches the caller's OWN email, never touches an unrelated row", async () => {
  const supabase = createMockSupabase(
    {
      waitlist_members: [
        {
          id: "victim",
          email: "victim@example.com",
          status: "WAITLISTED",
          converted_user_id: null,
        },
      ],
    },
    MOCK_CONFIG,
  );
  // An authenticated attacker's own verified email is "attacker@example.com"
  // — evaluateWaitlistConversion is only ever called with the CALLER's own
  // JWT-derived email (see conversion.functions.ts's linkWaitlistOnAuth),
  // so there is no code path by which an attacker's request could supply
  // "victim@example.com" here. This test locks in that the function itself
  // has no side channel (e.g. an id/email parameter) that would let it.
  const result = await evaluateWaitlistConversion(
    supabase,
    "attacker@example.com",
    "attacker-id",
    "ACTIVATED",
  );
  assert.equal(result.linked, false);
  const victim = supabase._store.waitlist_members[0];
  assert.equal(victim.status, "WAITLISTED", "the victim's row must be completely untouched");
  assert.equal(victim.converted_user_id, null);
});

test("no email on the JWT claims (e.g. an OAuth provider that withheld it) is a safe no-op, never throws", async () => {
  const supabase = createMockSupabase({ waitlist_members: [] }, MOCK_CONFIG);
  await assert.doesNotReject(async () => {
    const result = await evaluateWaitlistConversion(supabase, undefined, "user-1", "ONBOARDING");
    assert.equal(result.linked, false);
  });
});
