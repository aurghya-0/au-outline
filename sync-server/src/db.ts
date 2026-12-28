import { Pool } from "pg";

export interface QueryResult<R> {
  rows: R[];
  rowCount: number;
}

export interface DbClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<R>>;
}

export interface Db extends DbClient {
  tx<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class PgDb implements Db {
  readonly #pool: Pool;
  #closed = false;

  constructor(connectionString: string) {
    this.#pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX ?? "10"),
      connectionTimeoutMillis: 10_000,
    });
  }

  async query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<R>> {
    const res = await this.#pool.query(sql, params);
    return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
  }

  async tx<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    const conn = await this.#pool.connect();
    try {
      await conn.query("BEGIN");
      const client: DbClient = {
        async query<R extends Record<string, unknown> = Record<string, unknown>>(
          sql: string,
          params: unknown[] = [],
        ): Promise<QueryResult<R>> {
          const res = await conn.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(client);
      await conn.query("COMMIT");
      return result;
    } catch (error) {
      await conn.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      conn.release();
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#pool.end();
  }
}
