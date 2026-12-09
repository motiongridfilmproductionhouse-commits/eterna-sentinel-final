import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { evaluateWaitlistJoin } from "./public.functions";
import { safeParseWaitlistJoin } from "./shared";
import { createMockSupabase } from "./test-utils";

const MOCK_CONFIG = {
  uniqueConstraints: {
    waitlist_members: { unique: ["email", "referral_code"], uniqueIfNotNull: ["phone"] },
  },
  identityColumns: { waitlist_members: "waitlist_number" },
  defaults: {
    waitlist_members: {
      status: "WAITLISTED",
      referral_count: 0,
      joined_at: () => new Date().toISOString(),
    },
  },
};

test("100 simultaneous joins each get a unique, non-colliding waitlist_number", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const submissions = Array.from({ length: 100 }, (_, i) => {
    const parsed = safeParseWaitlistJoin({
      full_name: `Person ${i}`,
      email: `person${i}@example.com`,
      phone: `90000${String(i).padStart(5, "0")}`,
      country_code: "+91",
      consent_marketing: true,
    });
    assert.equal(parsed.ok, true);
    return parsed.ok ? parsed.value : never();
  });

  const results = await Promise.all(
    submissions.map((data, i) =>
      evaluateWaitlistJoin(supabase, data, { ip: `203.0.113.${i % 250}`, ua: "test" }),
    ),
  );

  const numbers = results.map((r) => (r.ok && !r.already_registered ? r.waitlist_number : null));
  assert.ok(
    numbers.every((n) => typeof n === "number"),
    "every one of the 100 concurrent joins must succeed with a real number",
  );
  const unique = new Set(numbers);
  assert.equal(unique.size, 100, "all 100 waitlist_number values must be unique — no collisions");
  assert.equal(
    supabase._store.waitlist_members.length,
    100,
    "no duplicate rows were created despite the concurrency",
  );
});

test(
  "illustrative: a naive SELECT-MAX-then-INSERT pattern (what the app must NOT do) " +
    "DOES collide under concurrency — contrasting with the DB-identity approach above",
  async () => {
    // This does not exercise any production code — it exists to demonstrate
    // *why* Priority-5's "no MAX()+1" rule matters, by reproducing the
    // classic read-then-write race against the same mock store.
    const supabase = createMockSupabase({}, MOCK_CONFIG);

    async function naiveAssignNumber(): Promise<number> {
      const { data } = await supabase
        .from("waitlist_members")
        .select("waitlist_number")
        .order("waitlist_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      const current = data?.waitlist_number ?? 0;
      // A real read-then-write race needs a gap between the read and the
      // write for another caller to interleave in — exactly what happens
      // under real concurrent requests (network/DB round-trip latency).
      await new Promise((r) => setTimeout(r, 0));
      const assigned = current + 1;
      await supabase.from("waitlist_members").insert({
        full_name: "x",
        email: `naive-${assigned}-${Math.random()}@example.com`,
        waitlist_number: assigned,
      });
      return assigned;
    }

    const assigned = await Promise.all(Array.from({ length: 10 }, () => naiveAssignNumber()));
    const unique = new Set(assigned);
    assert.ok(
      unique.size < assigned.length,
      "the naive MAX()+1 pattern is expected to collide under concurrency — this is exactly why evaluateWaitlistJoin never uses it",
    );
  },
);

test("static guard: no MAX(waitlist_number)-style read-then-write pattern exists anywhere in the waitlist source", () => {
  const dir = join(import.meta.dirname, ".");
  const offenders: string[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file === "test-utils.ts") continue;
    const text = readFileSync(join(dir, file), "utf8");
    if (/waitlist_number.*desc/i.test(text) || /max\(\s*waitlist_number/i.test(text)) {
      offenders.push(file);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "waitlist_number must only ever be assigned by the DB's IDENTITY column, never read-then-incremented in application code",
  );
});

function never(): never {
  throw new Error("unreachable");
}
