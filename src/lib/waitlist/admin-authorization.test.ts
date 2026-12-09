import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { requireAdmin } from "./shared";
import { adminRoleRpc, createMockSupabase } from "./test-utils";

// requireAdmin() is the single, shared authorization gate every waitlist
// admin/import server function calls first (see admin.functions.ts and
// import.functions.ts) — this is the actual security boundary; AdminGuard
// on the client is UI-only. These two cases are the entire contract:

test("requireAdmin rejects an unauthenticated-shaped context (no matching role row at all)", async () => {
  const supabase = createMockSupabase();
  supabase._mockRpc("has_role", adminRoleRpc([])); // nobody is an admin
  await assert.rejects(requireAdmin({ supabase, userId: "anonymous-or-unknown" }), /Forbidden/);
});

test("requireAdmin rejects an authenticated non-admin caller", async () => {
  const supabase = createMockSupabase();
  supabase._mockRpc("has_role", adminRoleRpc(["real-admin"]));
  await assert.rejects(requireAdmin({ supabase, userId: "regular-user" }), /Forbidden/);
});

test("requireAdmin allows an actual admin through", async () => {
  const supabase = createMockSupabase();
  supabase._mockRpc("has_role", adminRoleRpc(["real-admin"]));
  await assert.doesNotReject(requireAdmin({ supabase, userId: "real-admin" }));
});

// Static guard: every exported admin/import server function must call
// requireAdmin(...) as its authorization check. This is what actually
// catches a regression (e.g. a new admin function added later that forgets
// the check) — the three unit tests above only prove requireAdmin() itself
// works, not that every function actually calls it.
test("every admin/import server function in admin.functions.ts calls requireAdmin(", () => {
  assertEveryServerFnCallsRequireAdmin("admin.functions.ts");
});

test("every admin/import server function in import.functions.ts calls requireAdmin(", () => {
  assertEveryServerFnCallsRequireAdmin("import.functions.ts");
});

function assertEveryServerFnCallsRequireAdmin(filename: string) {
  const text = readFileSync(join(import.meta.dirname, filename), "utf8");
  // Split the file into one chunk per `export const X = createServerFn(...)`
  // block (up to the next export or EOF) and check each one individually —
  // a single whole-file grep for "requireAdmin(" would pass even if just
  // ONE function had the call and the rest didn't.
  const blocks = text.split(/(?=^export const \w+ = createServerFn)/m).slice(1);
  assert.ok(
    blocks.length > 0,
    `expected to find at least one createServerFn export in ${filename}`,
  );
  const missing: string[] = [];
  for (const block of blocks) {
    const name = block.match(/^export const (\w+)/)?.[1] ?? "<unknown>";
    if (!block.includes("requireAdmin(")) missing.push(name);
  }
  assert.deepEqual(
    missing,
    [],
    `these exported server functions in ${filename} never call requireAdmin(): ${missing.join(", ")}`,
  );
}
