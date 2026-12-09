/**
 * In-memory Supabase-shaped mock for waitlist tests. Modeled on
 * src/lib/protection/test-utils.ts's createMockSupabase (same chainable,
 * thenable style) but extended with two things the waitlist tests actually
 * need to be meaningful rather than hand-waved:
 *
 *  - real unique-constraint enforcement on insert() (mirrors the DB's
 *    unique indexes on email / phone / referral_code — see the migration),
 *    returning the same {code:'23505'} shape supabase-js/PostgREST use, so
 *    the production error-handling paths (evaluateWaitlistJoin's 23505
 *    branch, processImportBatch's duplicate-vs-failed split) are exercised
 *    for real, not assumed.
 *  - an identity-style auto-incrementing column (waitlist_number), assigned
 *    synchronously at the moment insert() is called — mirroring how
 *    Postgres's GENERATED ALWAYS AS IDENTITY assigns a value during
 *    statement execution, not via any racy read-then-write.
 *
 * Not a full PostgREST reimplementation — only the operations the waitlist
 * server functions actually use.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export interface UniqueConfig {
  /** Columns that must be unique across all rows (NULLs also compared as equal — use uniqueIfNotNull for nullable columns). */
  unique?: string[];
  /** Columns that must be unique only among rows where the column is not null (mirrors a partial unique index). */
  uniqueIfNotNull?: string[];
}

export interface MockConfig {
  uniqueConstraints?: Record<string, UniqueConfig>;
  /** Table -> column that behaves like a Postgres IDENTITY: auto-assigned, unique, starting at 1. */
  identityColumns?: Record<string, string>;
  /**
   * Table -> callback fired once per successfully inserted row, given the
   * inserted row and the live table array (mutate in place, as a real
   * AFTER INSERT trigger's UPDATE would). Only used to simulate
   * bump_waitlist_referral_count() for referral-credit tests — DB triggers
   * are pure SQL and otherwise outside what a JS mock can exercise.
   */
  afterInsert?: Record<string, (row: Row, table: Row[]) => void>;
  /**
   * Table -> column defaults (static values, or a thunk for anything that
   * must be computed per-row, e.g. a timestamp) applied when the insert
   * payload doesn't set that column — mirrors the migration's `DEFAULT`
   * clauses (status, referral_count, joined_at, etc.), which real
   * production inserts rely on implicitly.
   */
  defaults?: Record<string, Record<string, unknown | (() => unknown)>>;
}

export interface PostgrestError {
  code: string;
  message: string;
}

function violatesUnique(existing: Row[], candidate: Row, cfg?: UniqueConfig): boolean {
  if (!cfg) return false;
  for (const col of cfg.unique ?? []) {
    if (existing.some((r) => r[col] === candidate[col])) return true;
  }
  for (const col of cfg.uniqueIfNotNull ?? []) {
    if (candidate[col] == null) continue;
    if (existing.some((r) => r[col] != null && r[col] === candidate[col])) return true;
  }
  return false;
}

export function createMockSupabase(initial: Record<string, Row[]> = {}, config: MockConfig = {}) {
  const store: Record<string, Row[]> = {};
  for (const [table, rows] of Object.entries(initial)) {
    store[table] = rows.map((r) => ({ ...r }));
  }
  let nextId = 1;
  const genId = () => `mock-${nextId++}`;

  const identityCounters: Record<string, number> = {};
  function nextIdentity(table: string): number {
    const start = identityCounters[table] ?? 0;
    // Seed the counter from any pre-existing rows on first use, so tests
    // that pre-populate rows with explicit waitlist_number values don't
    // collide with freshly-assigned ones.
    if (identityCounters[table] === undefined) {
      const col = config.identityColumns?.[table];
      const existingMax = col
        ? Math.max(0, ...(store[table] ?? []).map((r) => Number(r[col]) || 0))
        : 0;
      identityCounters[table] = Math.max(start, existingMax);
    }
    identityCounters[table] += 1;
    return identityCounters[table];
  }

  function from(table: string) {
    if (!store[table]) store[table] = [];
    let filtered = store[table];
    let selectOpts: { count?: string; head?: boolean } | undefined;

    let orderKey: string | null = null;
    let orderAsc = true;
    let limitN: number | null = null;
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;

    let pendingUpdate: Row | null = null;

    const applyOrderLimit = (rows: Row[]) => {
      let out = rows;
      if (orderKey) {
        const key = orderKey;
        out = [...out].sort((a, b) => {
          const av = a[key];
          const bv = b[key];
          if (av === bv) return 0;
          return (av < bv ? -1 : 1) * (orderAsc ? 1 : -1);
        });
      }
      if (rangeFrom !== null && rangeTo !== null) out = out.slice(rangeFrom, rangeTo + 1);
      else if (limitN !== null) out = out.slice(0, limitN);
      return out;
    };

    const applyPendingMutation = () => {
      if (!pendingUpdate) return;
      const patch = pendingUpdate;
      pendingUpdate = null;
      const targetIds = new Set(filtered.map((r) => r.id));
      store[table] = store[table].map((r) => (targetIds.has(r.id) ? { ...r, ...patch } : r));
      filtered = store[table].filter((r) => targetIds.has(r.id));
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        selectOpts = opts;
        return chain;
      },
      eq(col: string, val: unknown) {
        filtered = filtered.filter((r) => r[col] === val);
        return chain;
      },
      neq(col: string, val: unknown) {
        filtered = filtered.filter((r) => r[col] !== val);
        return chain;
      },
      in(col: string, vals: unknown[]) {
        filtered = filtered.filter((r) => vals.includes(r[col]));
        return chain;
      },
      gte(col: string, val: string | number) {
        filtered = filtered.filter((r) => r[col] !== undefined && r[col] >= val);
        return chain;
      },
      lte(col: string, val: string | number) {
        filtered = filtered.filter((r) => r[col] !== undefined && r[col] <= val);
        return chain;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderKey = col;
        orderAsc = opts?.ascending ?? true;
        return chain;
      },
      limit(n: number) {
        limitN = n;
        return chain;
      },
      range(from_: number, to: number) {
        rangeFrom = from_;
        rangeTo = to;
        return chain;
      },
      async maybeSingle() {
        applyPendingMutation();
        const rows = applyOrderLimit(filtered);
        if (selectOpts?.count === "exact" && selectOpts.head) {
          return { data: null, count: filtered.length, error: null };
        }
        return { data: rows[0] ?? null, error: null };
      },
      async single() {
        applyPendingMutation();
        const rows = applyOrderLimit(filtered);
        return { data: rows[0] ?? null, error: rows[0] ? null : { message: "not found" } };
      },
      insert(payload: Row | Row[]) {
        const rows = Array.isArray(payload) ? payload : [payload];
        const cfg = config.uniqueConstraints?.[table];
        const identityCol = config.identityColumns?.[table];
        const defaults = config.defaults?.[table];

        const toInsert: Row[] = [];
        for (const r of rows) {
          const candidate: Row = {
            id: r.id ?? genId(),
            created_at: new Date().toISOString(),
            ...r,
          };
          if (defaults) {
            for (const [col, def] of Object.entries(defaults)) {
              if (candidate[col] === undefined) {
                candidate[col] = typeof def === "function" ? (def as () => unknown)() : def;
              }
            }
          }
          if (identityCol && candidate[identityCol] === undefined) {
            candidate[identityCol] = nextIdentity(table);
          }
          // Checked against both already-committed rows AND rows already
          // queued earlier in this same insert() call — mirrors Postgres
          // processing a multi-row INSERT row-by-row within one statement.
          if (violatesUnique([...store[table], ...toInsert], candidate, cfg)) {
            const err: PostgrestError = {
              code: "23505",
              message: `duplicate key value violates unique constraint on ${table}`,
            };
            filtered = [];
            // Signal failure via the thenable/maybeSingle/single paths.
            chain.__insertError = err;
            chain.__insertedRows = [];
            return chain;
          }
          toInsert.push(candidate);
        }

        store[table].push(...toInsert);
        const hook = config.afterInsert?.[table];
        if (hook) for (const row of toInsert) hook(row, store[table]);
        filtered = toInsert;
        chain.__insertError = null;
        chain.__insertedRows = toInsert;
        return chain;
      },
      update(patch: Row) {
        pendingUpdate = patch;
        return chain;
      },
      then(
        resolve: (v: { data: Row[] | null; count?: number; error: PostgrestError | null }) => void,
      ) {
        if (chain.__insertError !== undefined) {
          const err = chain.__insertError;
          const rows = chain.__insertedRows;
          resolve({ data: err ? null : rows, error: err });
          return;
        }
        applyPendingMutation();
        const rows = applyOrderLimit(filtered);
        if (selectOpts?.count === "exact" && selectOpts.head) {
          resolve({ data: null, count: filtered.length, error: null });
          return;
        }
        resolve({ data: rows, error: null });
      },
    };
    return chain;
  }

  const rpcHandlers: Record<string, (args: unknown) => unknown> = {};

  return {
    from,
    /** Register a canned response for supabase.rpc(name, args) — used to simulate has_role(). */
    _mockRpc(name: string, handler: (args: unknown) => unknown) {
      rpcHandlers[name] = handler;
    },
    async rpc(name: string, args: unknown) {
      const handler = rpcHandlers[name];
      return { data: handler ? handler(args) : null, error: null };
    },
    _store: store,
  };
}

/** A supabase.rpc('has_role', ...) stub — resolves true only for the given admin user id. */
export function adminRoleRpc(adminUserIds: string[]) {
  return (args: unknown) => {
    const { _user_id, _role } = args as { _user_id: string; _role: string };
    return _role === "admin" && adminUserIds.includes(_user_id);
  };
}

/**
 * Mirrors the migration's bump_waitlist_referral_count() trigger exactly:
 * after insert, if the new row has referred_by_id set, increment that
 * referrer's referral_count by 1. Pass as the waitlist_members entry in
 * createMockSupabase's `afterInsert` config.
 */
export function bumpReferralCountHook(row: Row, table: Row[]): void {
  if (!row.referred_by_id) return;
  const referrer = table.find((r) => r.id === row.referred_by_id);
  if (referrer) referrer.referral_count = (referrer.referral_count ?? 0) + 1;
}
