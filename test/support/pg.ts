import { randomBytes } from "node:crypto"
import pg from "pg"

/** The PostgreSQL server for integration tests (needs pgvector), or undefined to skip them. */
export const PG_URL = process.env.STRATA_TEST_PG_URL

export interface PgTestSchema {
  /** A pool whose connections use the run's own schema (then `public`, where pgvector lives). */
  pool: pg.Pool
  schema: string
  /** Opens an extra pool on the same schema, e.g. with another role. */
  connect(options?: pg.PoolConfig): pg.Pool
  /**
   * A pool that acts as a role of its own without superuser rights (row-level security applies),
   * with all privileges on the run's schema. The test server's user is a superuser.
   */
  appPool(): Promise<pg.Pool>
  drop(): Promise<void>
}

/**
 * Creates a schema of its own for one test file, so parallel runs on a shared server do not
 * collide; `drop()` removes it with everything in it. pgvector is installed into `public` once.
 */
export async function pgTestSchema(prefix = "strata_test"): Promise<PgTestSchema> {
  if (!PG_URL) throw new Error("STRATA_TEST_PG_URL is not set")
  const schema = `${prefix}_${randomBytes(6).toString("hex")}`
  const admin = new pg.Client({ connectionString: PG_URL })
  await admin.connect()
  try {
    await admin.query("CREATE EXTENSION IF NOT EXISTS vector SCHEMA public")
  } catch (err) {
    // Two runs creating the extension at the same moment: the other one won.
    if ((err as { code?: string }).code !== "23505") throw err
  }
  await admin.query(`CREATE SCHEMA "${schema}"`)
  await admin.end()
  const pools: pg.Pool[] = []
  const connect = (options: pg.PoolConfig = {}) => {
    const pool = new pg.Pool({
      connectionString: PG_URL,
      max: 4,
      options: `-c search_path=${schema},public`,
      ...options,
    })
    pools.push(pool)
    return pool
  }
  const pool = connect()
  const role = `${schema}_app`
  let roleCreated = false
  return {
    pool,
    schema,
    connect,
    async appPool() {
      if (!roleCreated) {
        await pool.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`)
        roleCreated = true
        await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`)
        await pool.query(`GRANT ALL ON ALL TABLES IN SCHEMA "${schema}" TO "${role}"`)
        await pool.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA "${schema}" TO "${role}"`)
      }
      return connect({ options: `-c search_path=${schema},public -c role=${role}` })
    },
    async drop() {
      await Promise.all(pools.map((p) => p.end()))
      const c = new pg.Client({ connectionString: PG_URL })
      await c.connect()
      await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      if (roleCreated) {
        await c.query(`DROP OWNED BY "${role}"`)
        await c.query(`DROP ROLE IF EXISTS "${role}"`)
      }
      await c.end()
    },
  }
}
