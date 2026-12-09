import assert from "node:assert/strict";
import test from "node:test";
import {
  buildHeaderMap,
  classify,
  parseWaitlistCsv,
  processImportBatch,
  summarize,
  type ParsedCsvRow,
  type WaitlistImportBatchRow,
} from "./import.functions";
import { createMockSupabase } from "./test-utils";

function reloadBatch(
  supabase: ReturnType<typeof createMockSupabase>,
  id: string,
): WaitlistImportBatchRow {
  const found = supabase._store.waitlist_import_batches.find((b) => b.id === id);
  assert.ok(found, `expected a waitlist_import_batches row with id ${id}`);
  return found as unknown as WaitlistImportBatchRow;
}

const MOCK_CONFIG = {
  uniqueConstraints: {
    waitlist_members: { unique: ["email", "referral_code"], uniqueIfNotNull: ["phone"] },
  },
  identityColumns: { waitlist_members: "waitlist_number" },
  defaults: {
    waitlist_members: { status: "WAITLISTED", referral_count: 0 },
    waitlist_import_batches: {
      processed_records: 0,
      imported_records: 0,
      failed_records: 0,
      duplicate_records: 0,
      last_processed_offset: 0,
    },
  },
};

function row(overrides: Partial<ParsedCsvRow> = {}): ParsedCsvRow {
  return {
    full_name: "Test Person",
    raw_email: "test@example.com",
    email: "test@example.com",
    raw_phone: "9876543210",
    phone: "9876543210",
    country_code: "+91",
    joined_at: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeBatch(overrides: Partial<WaitlistImportBatchRow> = {}): WaitlistImportBatchRow {
  return {
    id: "batch-1",
    status: "PREVIEWED",
    storage_path: "batch-1/file.csv",
    source: "EVENT",
    source_event: "TECHCON26",
    total_records: 0,
    new_records: 0,
    duplicate_records: 0,
    invalid_email_records: 0,
    invalid_phone_records: 0,
    invalid_records: 0,
    new_rows: [],
    processed_records: 0,
    imported_records: 0,
    failed_records: 0,
    last_processed_offset: 0,
    ...overrides,
  };
}

// ---- header mapping / CSV parsing ------------------------------------------

test("buildHeaderMap recognizes the real TECHCON26 header names", () => {
  const headers = [
    "Sl. No.",
    "Timestamp",
    "ID",
    "Ticket Number",
    "Full Name",
    "Email",
    "Mobile Number",
  ];
  const map = buildHeaderMap(headers);
  assert.equal(map.full_name, "Full Name");
  assert.equal(map.email, "Email");
  assert.equal(map.phone, "Mobile Number");
  assert.equal(map.timestamp, "Timestamp");
});

test("parseWaitlistCsv maps rows and normalizes email/phone", () => {
  const csv =
    'Full Name,Email,Mobile Number,Timestamp\n"Asha Menon","Asha@Example.com","9876543210","2026-09-01T00:00:00.000Z"\n';
  const rows = parseWaitlistCsv(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].email, "asha@example.com");
  assert.equal(rows[0].phone, "9876543210");
  assert.equal(rows[0].country_code, "+91");
});

test("parseWaitlistCsv throws a clear error when it can't find Name/Email columns", () => {
  assert.throws(() => parseWaitlistCsv("Foo,Bar\n1,2\n"), /Name\/Email column/);
});

// ---- classify / summarize ---------------------------------------------------

test("classify: a malformed row (missing name) is invalid", () => {
  assert.equal(
    classify(row({ full_name: "" }), new Set(), new Set(), new Set(), new Set()),
    "invalid_email",
  );
});

test("classify: an invalid email is flagged invalid_email", () => {
  assert.equal(
    classify(row({ email: null }), new Set(), new Set(), new Set(), new Set()),
    "invalid_email",
  );
});

test("classify: an invalid/unparseable phone is flagged invalid_phone", () => {
  assert.equal(
    classify(row({ phone: null }), new Set(), new Set(), new Set(), new Set()),
    "invalid_phone",
  );
});

test("classify: a genuinely new row is new", () => {
  assert.equal(classify(row(), new Set(), new Set(), new Set(), new Set()), "new");
});

test("summarize: duplicate rows inside the same CSV are only counted once as new, the rest as duplicate", () => {
  const rows = [row(), row(), row({ email: "other@example.com", phone: "9111111111" })];
  const { counts, newRows } = summarize(rows, new Set(), new Set());
  assert.equal(counts.total, 3);
  assert.equal(counts.new, 2);
  assert.equal(counts.duplicate, 1);
  assert.equal(newRows.length, 2);
});

test("summarize: rows matching existing DB emails/phones are duplicates, not new", () => {
  const rows = [row()];
  const { counts } = summarize(rows, new Set(["test@example.com"]), new Set());
  assert.equal(counts.new, 0);
  assert.equal(counts.duplicate, 1);
});

test("summarize: re-running against the SAME CSV a second time (existing set now includes everything imported the first time) produces zero new records — importing the identical file twice is a no-op", () => {
  const rows = [row(), row({ email: "b@example.com", phone: "9222222222" })];
  const first = summarize(rows, new Set(), new Set());
  assert.equal(first.counts.new, 2);

  const existingEmails = new Set(first.newRows.map((r) => r.email as string));
  const existingPhones = new Set(first.newRows.map((r) => r.phone as string));
  const second = summarize(rows, existingEmails, existingPhones);
  assert.equal(second.counts.new, 0);
  assert.equal(second.counts.duplicate, 2);
});

// ---- processImportBatch -----------------------------------------------------

test("processImportBatch: a successful batch inserts all rows and marks the batch COMPLETED", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const rows = Array.from({ length: 5 }, (_, i) =>
    row({ email: `p${i}@example.com`, phone: `900000000${i}` }),
  );
  const batch = makeBatch({ new_records: 5, total_records: 5, new_rows: rows });

  const progress = await processImportBatch(supabase, batch, 1000);

  assert.equal(progress.imported_records, 5);
  assert.equal(progress.failed_records, 0);
  assert.equal(progress.done, true);
  assert.equal(progress.status, "COMPLETED");
  assert.equal(supabase._store.waitlist_members.length, 5);
});

test("processImportBatch: processes in batches smaller than the full file and resumes correctly across calls", async () => {
  const rows = Array.from({ length: 10 }, (_, i) =>
    row({ email: `p${i}@example.com`, phone: `900000000${i}` }),
  );
  let batch = makeBatch({ new_records: 10, total_records: 10, new_rows: rows });
  // Seed the batches table itself so the update() calls inside
  // processImportBatch land on a real row we can re-fetch, exactly as
  // runWaitlistImportBatch re-loads the batch from the DB between calls.
  const supabase = createMockSupabase({ waitlist_import_batches: [batch] }, MOCK_CONFIG);

  // First call processes only 4 of the 10.
  const first = await processImportBatch(supabase, batch, 4);
  assert.equal(first.done, false);
  assert.equal(first.status, "IMPORTING");
  assert.equal(first.processed_records, 4);
  assert.equal(supabase._store.waitlist_members.length, 4);

  // Simulate the wrapper re-loading the (now updated) batch row before the
  // next call — exactly what runWaitlistImportBatch does.
  batch = reloadBatch(supabase, "batch-1");
  batch.new_rows = rows; // JSONB column — the mock doesn't round-trip this automatically

  const second = await processImportBatch(supabase, batch, 4);
  assert.equal(second.done, false);
  assert.equal(second.processed_records, 8);
  assert.equal(supabase._store.waitlist_members.length, 8);

  batch = reloadBatch(supabase, "batch-1");
  batch.new_rows = rows;
  const third = await processImportBatch(supabase, batch, 4);
  assert.equal(third.done, true);
  assert.equal(third.status, "COMPLETED");
  assert.equal(third.processed_records, 10);
  assert.equal(supabase._store.waitlist_members.length, 10);
});

test("processImportBatch: retrying the exact same batch call after a simulated crash does not create duplicates", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const rows = Array.from({ length: 5 }, (_, i) =>
    row({ email: `p${i}@example.com`, phone: `900000000${i}` }),
  );
  // Simulate a crash AFTER 2 of the 5 rows were physically inserted but
  // BEFORE the batch's own last_processed_offset/counters were updated —
  // i.e. the worst-case partial-failure window.
  supabase._store.waitlist_members = [
    { id: "existing-1", email: "p0@example.com", phone: "9000000000", waitlist_number: 1 },
    { id: "existing-2", email: "p1@example.com", phone: "9000000001", waitlist_number: 2 },
  ];
  const staleBatch = makeBatch({
    new_records: 5,
    total_records: 5,
    new_rows: rows,
    last_processed_offset: 0, // never advanced — as if the earlier attempt crashed first
  });

  const progress = await processImportBatch(supabase, staleBatch, 5);

  assert.equal(progress.done, true);
  assert.equal(
    progress.imported_records,
    3,
    "only the 3 genuinely-missing rows are newly imported",
  );
  assert.equal(
    progress.duplicate_records,
    2,
    "the 2 already-inserted rows are recognized as duplicates, not errors",
  );
  assert.equal(
    supabase._store.waitlist_members.length,
    5,
    "exactly 5 rows exist afterwards — no duplicates were created by the retry",
  );
});

test("processImportBatch: an already-COMPLETED-equivalent empty remaining slice is a safe no-op (idempotent double-call)", async () => {
  const supabase = createMockSupabase({}, MOCK_CONFIG);
  const rows = [row()];
  const batch = makeBatch({
    new_records: 1,
    total_records: 1,
    new_rows: rows,
    last_processed_offset: 1, // already fully processed
    processed_records: 1,
    imported_records: 1,
  });

  const progress = await processImportBatch(supabase, batch, 1000);
  assert.equal(progress.done, true);
  assert.equal(progress.imported_records, 1, "does not re-count an already-processed row");
  assert.equal(
    supabase._store.waitlist_members?.length ?? 0,
    0,
    "does not re-insert anything (never even touches waitlist_members for an empty remaining slice)",
  );
});
