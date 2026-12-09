import { createServerFn } from "@tanstack/react-start";
import Papa from "papaparse";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  generateReferralCode,
  isValidEmail,
  normalizeEmail,
  normalizePhone,
  requireAdmin,
  type SupabaseLike,
} from "./shared";

export type { SupabaseLike };

async function getAdminClient() {
  const mod = await import("@/integrations/supabase/client.server");
  return mod.supabaseAdmin;
}

const BUCKET = "waitlist-imports";
// Per Priority 1 requirement #3: ~500-2,000 records per server call. 1,000
// keeps each request comfortably fast (a single bulk insert, typically well
// under a second) while needing only ~14 round trips for the full
// TECHCON26 file.
export const DEFAULT_BATCH_SIZE = 1000;

export const getWaitlistImportUploadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { filename: string }) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    // globalThis.crypto (Web Crypto API), not Node's "crypto" module — see
    // shared.ts's generateReferralCode comment for why: this module is
    // imported client-side too (admin.waitlist.tsx), and a Node-only import
    // here would crash Vite's dev-mode client the moment the module loads.
    const batch_id = globalThis.crypto.randomUUID();
    const safe = data.filename.replace(/[^\w.-]+/g, "_").slice(0, 120);
    const path = `${batch_id}/${safe}`;
    const signed = await context.supabase.storage.from(BUCKET).createSignedUploadUrl(path);
    if (signed.error || !signed.data) throw new Error(signed.error?.message ?? "signing failed");
    return { url: signed.data.signedUrl, token: signed.data.token, path, batch_id };
  });

// ---- header mapping -------------------------------------------------------

const HEADER_ALIASES: Record<"full_name" | "email" | "phone" | "timestamp", string[]> = {
  full_name: ["full name", "fullname", "name"],
  email: ["email", "email address"],
  phone: ["mobile number", "mobile", "phone", "phone number", "whatsapp number"],
  timestamp: ["timestamp", "joined at", "date", "registered at"],
};

export function buildHeaderMap(
  headers: string[],
): Partial<Record<"full_name" | "email" | "phone" | "timestamp", string>> {
  const normalized = new Map(headers.map((h) => [h.trim().toLowerCase(), h]));
  const map: Partial<Record<"full_name" | "email" | "phone" | "timestamp", string>> = {};
  for (const [field, aliases] of Object.entries(HEADER_ALIASES) as [
    keyof typeof HEADER_ALIASES,
    string[],
  ][]) {
    for (const alias of aliases) {
      const match = normalized.get(alias);
      if (match) {
        map[field] = match;
        break;
      }
    }
  }
  return map;
}

export type ParsedCsvRow = {
  full_name: string;
  raw_email: string;
  email: string | null;
  raw_phone: string;
  phone: string | null;
  country_code: string;
  joined_at: string | null;
};

export function parseWaitlistCsv(text: string): ParsedCsvRow[] {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
  });
  const headers = parsed.meta.fields ?? [];
  const map = buildHeaderMap(headers);
  if (!map.full_name || !map.email) {
    throw new Error(
      "CSV is missing a recognizable Name/Email column. Expected headers like 'Full Name' and 'Email'.",
    );
  }

  return parsed.data.map((row) => {
    const full_name = (map.full_name ? row[map.full_name] : "")?.trim() ?? "";
    const rawEmail = (map.email ? row[map.email] : "")?.trim() ?? "";
    const email = normalizeEmail(rawEmail);
    const rawPhone = (map.phone ? row[map.phone] : "")?.trim() ?? "";
    // CSV rows carry no per-row country selection — the TECHCON26 export
    // (and this importer's supported inputs generally) is India-only, so
    // +91 is the correct default here, distinct from the public form where
    // the submitter explicitly picks their own country.
    const normalizedPhone = normalizePhone(rawPhone, "+91");
    const rawTimestamp = map.timestamp ? row[map.timestamp] : "";
    const parsedDate = rawTimestamp ? new Date(rawTimestamp) : null;
    return {
      full_name,
      raw_email: rawEmail,
      email: isValidEmail(email) ? email : null,
      raw_phone: rawPhone,
      phone: normalizedPhone?.phone ?? null,
      country_code: normalizedPhone?.country_code ?? "+91",
      joined_at:
        parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null,
    };
  });
}

async function downloadAndParseCsv(
  supabaseAdmin: SupabaseLike,
  storage_path: string,
): Promise<ParsedCsvRow[]> {
  const { data: blob, error } = await supabaseAdmin.storage.from(BUCKET).download(storage_path);
  if (error || !blob) throw new Error(error?.message ?? "Unable to read uploaded file");
  const text = await blob.text();
  return parseWaitlistCsv(text);
}

export async function fetchAllEmailsAndPhones(supabaseAdmin: SupabaseLike) {
  const emails = new Set<string>();
  const phones = new Set<string>();
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseAdmin
      .from("waitlist_members")
      .select("email, phone")
      .range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) break;
    for (const row of data) {
      emails.add(row.email);
      if (row.phone) phones.add(row.phone);
    }
    if (data.length < pageSize) break;
  }
  return { emails, phones };
}

export type WaitlistRowClassification = "new" | "duplicate" | "invalid_email" | "invalid_phone";

// The single classification implementation for CSV import rows — used by
// both preview and (indirectly, via its stored output) the batch runner.
export function classify(
  row: ParsedCsvRow,
  existingEmails: Set<string>,
  existingPhones: Set<string>,
  seenEmails: Set<string>,
  seenPhones: Set<string>,
): WaitlistRowClassification {
  if (!row.full_name || !row.email) return "invalid_email";
  if (!row.phone) return "invalid_phone";
  if (
    existingEmails.has(row.email) ||
    seenEmails.has(row.email) ||
    existingPhones.has(row.phone) ||
    seenPhones.has(row.phone)
  ) {
    return "duplicate";
  }
  return "new";
}

export function summarize(
  rows: ParsedCsvRow[],
  existingEmails: Set<string>,
  existingPhones: Set<string>,
) {
  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();
  const counts = { total: rows.length, new: 0, duplicate: 0, invalid_email: 0, invalid_phone: 0 };
  const newRows: ParsedCsvRow[] = [];
  for (const row of rows) {
    const cls = classify(row, existingEmails, existingPhones, seenEmails, seenPhones);
    counts[cls === "new" ? "new" : cls]++;
    if (cls === "new") {
      newRows.push(row);
      if (row.email) seenEmails.add(row.email);
      if (row.phone) seenPhones.add(row.phone);
    }
  }
  // Preserve original registration order so waitlist_number (an identity
  // column) reflects real join order for the imported cohort.
  newRows.sort((a, b) => {
    if (!a.joined_at) return 1;
    if (!b.joined_at) return -1;
    return a.joined_at.localeCompare(b.joined_at);
  });
  return { counts, newRows };
}

export const previewWaitlistImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: { storage_path: string; filename: string; source: string; source_event?: string | null }) =>
      d,
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();

    const rows = await downloadAndParseCsv(supabaseAdmin, data.storage_path);
    const { emails, phones } = await fetchAllEmailsAndPhones(supabaseAdmin);
    const { counts, newRows } = summarize(rows, emails, phones);
    const invalid_records = counts.invalid_email + counts.invalid_phone;

    const { data: batch, error } = await supabaseAdmin
      .from("waitlist_import_batches")
      .insert({
        admin_id: context.userId,
        filename: data.filename,
        storage_path: data.storage_path,
        source: data.source,
        source_event: data.source_event ?? null,
        status: "PREVIEWED",
        total_records: counts.total,
        new_records: counts.new,
        duplicate_records: counts.duplicate,
        invalid_email_records: counts.invalid_email,
        invalid_phone_records: counts.invalid_phone,
        invalid_records,
        new_rows: newRows as never,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    return {
      batch_id: batch.id,
      total_records: counts.total,
      new_records: counts.new,
      duplicate_records: counts.duplicate,
      invalid_email_records: counts.invalid_email,
      invalid_phone_records: counts.invalid_phone,
      invalid_records,
    };
  });

// ================== Batched confirm ==================

export type WaitlistImportBatchRow = {
  id: string;
  status: string;
  storage_path: string;
  source: string;
  source_event: string | null;
  total_records: number;
  new_records: number;
  duplicate_records: number;
  invalid_email_records: number;
  invalid_phone_records: number;
  invalid_records: number;
  new_rows: ParsedCsvRow[];
  processed_records: number;
  imported_records: number;
  failed_records: number;
  last_processed_offset: number;
};

export type ImportBatchProgress = {
  total_records: number;
  new_records: number;
  duplicate_records: number;
  invalid_records: number;
  invalid_email_records: number;
  invalid_phone_records: number;
  processed_records: number;
  imported_records: number;
  failed_records: number;
  percentage_complete: number;
  status: "IMPORTING" | "COMPLETED";
  done: boolean;
};

/**
 * Processes the next chunk of a batch's already-frozen `new_rows` list,
 * starting from its persisted `last_processed_offset`, and writes the
 * updated counters + offset back in one atomic update. Pure with respect to
 * its inputs (no requireAdmin/middleware/audit-log side effects) so it can
 * be unit-tested directly with a mock client — the same function runs in
 * production, not a mirror of it.
 *
 * Retry-safe by construction: `last_processed_offset` lives on the row, not
 * in caller state, so calling this again for the same batch (browser
 * refresh, network retry, or a second concurrent call) always continues
 * from wherever the DB says it actually got to. Rows already inserted by an
 * earlier attempt at the same chunk hit the table's unique constraints on
 * retry and are counted as duplicates rather than inserted twice.
 */
export async function processImportBatch(
  supabaseAdmin: SupabaseLike,
  batch: WaitlistImportBatchRow,
  batchSize: number = DEFAULT_BATCH_SIZE,
): Promise<ImportBatchProgress> {
  const allRows = batch.new_rows ?? [];
  const start = batch.last_processed_offset;
  const chunk = allRows.slice(start, start + batchSize);

  let imported = 0;
  let failed = 0;
  let lateDuplicates = 0;

  if (chunk.length > 0) {
    const payload = chunk.map((row) => ({
      full_name: row.full_name,
      email: row.email as string,
      phone: row.phone,
      country_code: row.country_code,
      source: batch.source,
      source_event: batch.source_event,
      status: "WAITLISTED",
      referral_code: generateReferralCode(),
      consent_marketing: false,
      joined_at: row.joined_at ?? undefined,
    }));

    const { data: insertedRows, error: insertError } = await supabaseAdmin
      .from("waitlist_members")
      .insert(payload)
      .select("id");

    if (!insertError) {
      imported = insertedRows?.length ?? payload.length;
    } else {
      // A conflict (or other row-level error) somewhere in the chunk — fall
      // back to one row at a time so a single bad/duplicate row doesn't
      // sink the rest of the chunk. A unique-constraint violation (23505)
      // is counted as a late-discovered duplicate (e.g. a public signup
      // that landed between preview and this batch), not a generic failure.
      for (const row of payload) {
        const { error: rowError } = await supabaseAdmin.from("waitlist_members").insert(row);
        if (!rowError) imported++;
        else if (rowError.code === "23505") lateDuplicates++;
        else failed++;
      }
    }
  }

  const newOffset = start + chunk.length;
  const done = newOffset >= allRows.length;
  const nowIso = new Date().toISOString();

  const processed_records = batch.processed_records + chunk.length;
  const imported_records = batch.imported_records + imported;
  const failed_records = batch.failed_records + failed;
  const duplicate_records = batch.duplicate_records + lateDuplicates;
  const status = done ? "COMPLETED" : "IMPORTING";

  await supabaseAdmin
    .from("waitlist_import_batches")
    .update({
      status,
      processed_records,
      imported_records,
      failed_records,
      duplicate_records,
      last_processed_offset: newOffset,
      confirmed_at: done ? nowIso : undefined,
    })
    .eq("id", batch.id);

  return {
    total_records: batch.total_records,
    new_records: batch.new_records,
    duplicate_records,
    invalid_records: batch.invalid_records,
    invalid_email_records: batch.invalid_email_records,
    invalid_phone_records: batch.invalid_phone_records,
    processed_records,
    imported_records,
    failed_records,
    percentage_complete:
      batch.new_records > 0 ? Math.round((processed_records / batch.new_records) * 1000) / 10 : 100,
    status,
    done,
  };
}

export const runWaitlistImportBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { batch_id: string }) => d)
  .handler(async ({ data, context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();

    const { data: batch, error } = await supabaseAdmin
      .from("waitlist_import_batches")
      .select("*")
      .eq("id", data.batch_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!batch) throw new Error("Import batch not found");

    if (batch.status === "COMPLETED") {
      return {
        total_records: batch.total_records,
        new_records: batch.new_records,
        duplicate_records: batch.duplicate_records,
        invalid_records: batch.invalid_records,
        invalid_email_records: batch.invalid_email_records,
        invalid_phone_records: batch.invalid_phone_records,
        processed_records: batch.processed_records,
        imported_records: batch.imported_records,
        failed_records: batch.failed_records,
        percentage_complete: 100,
        status: "COMPLETED" as const,
        done: true,
      };
    }

    const wasStarting = batch.status === "PREVIEWED";

    try {
      const progress = await processImportBatch(
        supabaseAdmin,
        batch as unknown as WaitlistImportBatchRow,
      );

      if (wasStarting) {
        await supabaseAdmin.from("waitlist_audit_log").insert({
          actor_id: context.userId,
          action: "csv_import_started",
          payload: {
            batch_id: batch.id,
            filename: batch.filename,
            new_records: batch.new_records,
          } as never,
        });
      }

      if (progress.done) {
        await supabaseAdmin.from("waitlist_audit_log").insert({
          actor_id: context.userId,
          action: "csv_import_completed",
          payload: {
            batch_id: batch.id,
            filename: batch.filename,
            imported_records: progress.imported_records,
            duplicate_records: progress.duplicate_records,
            failed_records: progress.failed_records,
          } as never,
        });
        // Data is now committed to waitlist_members — drop the raw file so
        // PII doesn't linger in blob storage any longer than necessary.
        try {
          await supabaseAdmin.storage.from(BUCKET).remove([batch.storage_path]);
        } catch {
          /* best-effort cleanup — a leftover file is not a correctness issue */
        }
      }

      return progress;
    } catch (err) {
      try {
        await supabaseAdmin
          .from("waitlist_import_batches")
          .update({ status: "FAILED" })
          .eq("id", batch.id);
      } catch {
        /* best-effort — the original error below is what matters */
      }
      throw err instanceof Error
        ? err
        : new Error("Import batch failed. It is safe to resume by running the batch again.");
    }
  });

export const listWaitlistImportBatches = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context as never);
    const supabaseAdmin = await getAdminClient();
    // Deliberately excludes `new_rows` (can be large) and `storage_path`
    // (an internal detail) — this view is for the admin's import-history /
    // resume list, not for reprocessing.
    const { data } = await supabaseAdmin
      .from("waitlist_import_batches")
      .select(
        "id, filename, source, source_event, status, total_records, new_records, duplicate_records, invalid_records, invalid_email_records, invalid_phone_records, processed_records, imported_records, failed_records, created_at, confirmed_at",
      )
      .order("created_at", { ascending: false })
      .limit(20);
    return data ?? [];
  });
