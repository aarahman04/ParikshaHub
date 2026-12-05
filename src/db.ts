import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { readdir, readFile } from 'node:fs/promises'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
export const db = drizzle(pool)
export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

const outbox = `
  CREATE TABLE outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    topic text NOT NULL,
    body jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    relayed_at timestamptz
  );
  CREATE INDEX outbox_unrelayed ON outbox (created_at, id) WHERE relayed_at IS NULL;
`

const initial = {
  gateway: `
    CREATE TABLE captures (
      applicant_id uuid PRIMARY KEY,
      reference uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
      amount_paise integer NOT NULL CHECK (amount_paise = 50000)
    );
  `,
  applications: `
    CREATE TABLE applications (
      id uuid PRIMARY KEY,
      submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      preferences jsonb NOT NULL,
      needs smallint NOT NULL CHECK (needs BETWEEN 0 AND 3),
      waived boolean NOT NULL,
      capture_reference uuid UNIQUE,
      CHECK (NOT waived OR capture_reference IS NULL)
    );
    ${outbox}
  `,
  scoring: '',
  results: '',
  allocation: `
    CREATE TABLE eligible_candidates (
      id uuid PRIMARY KEY,
      submitted_at timestamptz NOT NULL,
      preferences jsonb NOT NULL,
      needs smallint NOT NULL CHECK (needs BETWEEN 0 AND 3)
    );
    CREATE TABLE allocation_runs (
      id uuid PRIMARY KEY,
      input jsonb NOT NULL,
      digest text,
      allocated_count integer,
      waiting_count integer
    );
    CREATE TABLE seat_pools (
      run_id uuid NOT NULL REFERENCES allocation_runs (id),
      pool_id text NOT NULL,
      capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 1200),
      PRIMARY KEY (run_id, pool_id),
      UNIQUE (run_id, pool_id, capacity)
    );
    CREATE TABLE assignments (
      run_id uuid NOT NULL,
      candidate_id uuid NOT NULL REFERENCES eligible_candidates (id),
      pool_id text NOT NULL,
      capacity integer NOT NULL,
      ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND capacity),
      PRIMARY KEY (run_id, candidate_id),
      UNIQUE (run_id, pool_id, ordinal),
      FOREIGN KEY (run_id, pool_id, capacity) REFERENCES seat_pools (run_id, pool_id, capacity)
    );
    ${outbox}
  `,
}
export type Service = keyof typeof initial

export async function migrate(service: Service) {
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(718363)`)
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)`)
    const files = (await readdir('migrations')).filter(file => file.startsWith(`${service}-`)).sort()
    const migrations = files.map(file => ({ file, version: Number(file.slice(service.length + 1, -4)) }))
    const { rows } = await tx.execute<{ version: number }>(sql`SELECT version FROM schema_migrations`)
    const applied = new Set(rows.map(row => row.version))
    if (initial[service] && !applied.has(1)) {
      await tx.execute(sql.raw(initial[service]))
      await tx.execute(sql`INSERT INTO schema_migrations VALUES (1)`)
      applied.add(1)
    }
    for (const { file, version } of migrations) {
      if (applied.has(version)) continue
      if (!Number.isInteger(version) || version !== applied.size + 1) throw new Error(`Invalid migration order: ${file}`)
      await tx.execute(sql.raw(await readFile(`migrations/${file}`, 'utf8')))
      await tx.execute(sql`INSERT INTO schema_migrations VALUES (${version})`)
      applied.add(version)
    }
  })
}

export async function enqueue(tx: Transaction, topic: string, body: object) {
  await tx.execute(sql`INSERT INTO outbox (topic, body) VALUES (${topic}, ${JSON.stringify(body)}::jsonb)`)
}
