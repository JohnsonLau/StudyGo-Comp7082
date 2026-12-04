/**
 * A small in-memory stand-in for the Supabase browser client, used by feature tests.
 *
 * Tables are plain arrays of rows. Only the calls the app actually makes are
 * supported: select/insert/delete with eq, order, limit, returns, single and
 * maybeSingle; rpc; auth.getUser; storage remove; and edge function invoke.
 * RPCs and edge functions are answered by handlers the test registers, so these
 * tests check how the app's code strings steps together. They do not check SQL,
 * RLS, or the real server-side logic.
 */

export type Row = Record<string, unknown>;
type ErrorLike = { message: string };
export type RpcResult = { data: unknown; error: ErrorLike | null };
export type RpcHandler = (args: Record<string, unknown>) => RpcResult | Promise<RpcResult>;
export type InvokeResult = { data: unknown; error: { message?: string; context?: unknown } | null };
export type InvokeHandler = (body: unknown) => InvokeResult | Promise<InvokeResult>;

type Query = {
  select: (columns?: string) => Query;
  // Ordering is ignored: tests add rows in the order they expect to read them.
  order: (column?: string, options?: unknown) => Query;
  limit: (count: number) => Query;
  eq: (column: string, value: unknown) => Query;
  insert: (row: Row) => Query;
  delete: () => Query;
  returns: <T>() => Promise<{ data: T; error: null }>;
  single: () => Promise<{ data: Row | null; error: ErrorLike | null }>;
  maybeSingle: () => Promise<{ data: Row | null; error: null }>;
};

export class FakeSupabase {
  readonly rpcCalls: string[] = [];
  readonly invokeCalls: string[] = [];
  readonly removedPaths: string[] = [];
  readonly handlers = new Map<string, RpcHandler>();
  readonly functionHandlers = new Map<string, InvokeHandler>();
  /** Set this to make storage removals fail. */
  storageError: ErrorLike | null = null;
  readonly user: { id: string } | null;
  readonly tables: Record<string, Row[]>;

  constructor(user: { id: string } | null, tables: Record<string, Row[]>) {
    this.user = user;
    this.tables = tables;
  }

  /** The object app code receives in place of a Supabase client. */
  asClient() {
    const fake = this;
    return {
      auth: {
        getUser: async () => ({ data: { user: fake.user }, error: null }),
      },
      from(table: string): Query {
        type Mode = "select" | "insert" | "delete";
        let mode: Mode = "select";
        let rowLimit: number | null = null;
        let newRow: Row = {};
        const filters: [string, unknown][] = [];

        const run = (): Row[] => {
          const rows = fake.tables[table] ?? (fake.tables[table] = []);
          if (mode === "insert") {
            const row = { id: crypto.randomUUID(), ...newRow };
            rows.push(row);
            return [row];
          }
          const matched = rows.filter(row => filters.every(([column, value]) => row[column] === value));
          if (mode === "delete") {
            for (const row of matched) rows.splice(rows.indexOf(row), 1);
            return matched;
          }
          return rowLimit === null ? matched : matched.slice(0, rowLimit);
        };

        const query: Query = {
          select: () => query,
          order: () => query,
          limit: (count: number) => {
            rowLimit = count;
            return query;
          },
          eq: (column: string, value: unknown) => {
            filters.push([column, value]);
            return query;
          },
          insert: (row: Row) => {
            mode = "insert";
            newRow = row;
            return query;
          },
          delete: () => {
            mode = "delete";
            return query;
          },
          returns: async <T>() => ({ data: run() as unknown as T, error: null }),
          single: async () => {
            const row = run()[0] ?? null;
            return { data: row, error: row ? null : { message: "No rows returned." } };
          },
          maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        };
        return query;
      },
      rpc: async (name: string, args: Record<string, unknown> = {}): Promise<RpcResult> => {
        fake.rpcCalls.push(name);
        const handler = fake.handlers.get(name);
        if (!handler) return { data: null, error: { message: `No handler for ${name}` } };
        return handler(args);
      },
      functions: {
        invoke: async (name: string, options: { body?: unknown } = {}): Promise<InvokeResult> => {
          fake.invokeCalls.push(name);
          const handler = fake.functionHandlers.get(name);
          if (!handler) return { data: null, error: { message: `No handler for ${name}` } };
          return handler(options.body);
        },
      },
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            if (fake.storageError) return { error: fake.storageError };
            fake.removedPaths.push(...paths);
            return { error: null };
          },
        }),
      },
    };
  }
}
