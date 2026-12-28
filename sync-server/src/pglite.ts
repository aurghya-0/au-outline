import { PGlite } from "@electric-sql/pglite";
import type { Db, DbClient, QueryResult } from "./db";

/**
 * In-process Postgres-compatible engine used by tests and the local Playwright
 * harness. Production uses PgDb against a real Postgres server.
 */
export class PGliteDb implements Db {
  readonly #pg: PGlite;
  #queue: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(pg: PGlite = new PGlite("memory://")) {
    this.#pg = pg;
  }

  #run<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult<R>> {
    return this.#run(async () => {
      const res = params.length === 0 ? await this.#pg.query<R>(sql) : await this.#pg.query<R>(sql, params);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rowCount ?? res.rows.length };
    });
  }

  tx<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
    return this.#run(async () => {
      const pg = this.#pg;
      await pg.query("BEGIN");
      try {
        const client: DbClient = {
          async query<R extends Record<string, unknown> = Record<string, unknown>>(
            sql: string,
            params: unknown[] = [],
          ): Promise<QueryResult<R>> {
            const res = params.length === 0 ? await pg.query<R>(sql) : await pg.query<R>(sql, params);
            return { rows: res.rows, rowCount: res.affectedRows ?? res.rowCount ?? res.rows.length };
          },
        };
        const result = await fn(client);
        await this.#pg.query("COMMIT");
        return result;
      } catch (error) {
        await this.#pg.query("ROLLBACK").catch(() => {});
        throw error;
      }
    });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#pg.close();
  }
}
