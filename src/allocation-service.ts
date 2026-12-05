import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { operator } from './http.js'
import { allocate } from './allocate.js'
import { eligible, id, runRequest } from './model.js'
import type { Candidate, RunRequest } from './model.js'
import { allocationTopic, consume, eligibleTopic } from './queue.js'

const allocationRequested = z.object({ runId: id })

export function consumeEligibility() {
  consume(eligibleTopic, async body => {
    const value = eligible.parse(body)
    await db.execute(sql`
      INSERT INTO eligible_candidates (id, preferences, needs, submitted_at)
      VALUES (${value.id}, ${JSON.stringify(value.preferences)}::jsonb, ${value.needs}, ${value.submittedAt})
      ON CONFLICT (id) DO NOTHING
    `)
  })
}

export function consumeAllocation() {
  consume(allocationTopic, async body => {
    const { runId } = allocationRequested.parse(body)
    await db.transaction(async tx => {
      const { rows: [run] } = await tx.execute<{ input: RunRequest; digest: string | null }>(sql`
        SELECT input, digest FROM allocation_runs WHERE id = ${runId} FOR UPDATE
      `)
      if (!run) throw new Error('allocation run missing')
      if (run.digest) return
      const { rows: candidates } = await tx.execute<Candidate>(sql`
        SELECT id, needs, preferences,
          to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt"
        FROM eligible_candidates LIMIT ${run.input.expectedCount + 1}
      `)
      if (candidates.length !== run.input.expectedCount) {
        throw new Error(`expected ${run.input.expectedCount} eligible candidates, got ${candidates.length}`)
      }
      const plan = allocate(candidates, run.input.pools)
      await tx.execute(sql`
        INSERT INTO seat_pools (run_id, pool_id, capacity)
        SELECT ${runId}, inventory.id, inventory.capacity
        FROM jsonb_to_recordset(${JSON.stringify(run.input.pools)}::jsonb) AS inventory(id text, capacity int)
      `)
      for (let offset = 0; offset < plan.seats.length; offset += 5000) {
        const batch = plan.seats.slice(offset, offset + 5000)
        await tx.execute(sql`
          INSERT INTO assignments (run_id, candidate_id, pool_id, capacity, ordinal)
          SELECT p.run_id, assignment."candidateId", p.pool_id, p.capacity, assignment.ordinal
          FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS assignment("candidateId" uuid, "poolId" text, ordinal int)
          JOIN seat_pools p ON p.run_id = ${runId} AND p.pool_id = assignment."poolId"
        `)
      }
      await tx.execute(sql`
        UPDATE allocation_runs SET digest = ${plan.digest}, allocated_count = ${plan.seats.length},
          waiting_count = ${plan.waiting.length} WHERE id = ${runId}
      `)
    })
  })
}

export function allocationRoutes() {
  const routes = Router()
  routes.use(operator)
  routes.get('/eligible-count', async (_req, res) => {
    const { rows: [result] } = await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM eligible_candidates
    `)
    res.json(result)
  })

  routes.get('/eligible/:id', async (req, res) => {
    const { rows } = await db.execute(sql`
      SELECT id FROM eligible_candidates WHERE id = ${id.parse(req.params.id)}
    `)
    res.status(rows.length ? 200 : 404).json({ eligible: rows.length > 0 })
  })

  routes.post('/allocation-runs', async (req, res) => {
    const request = runRequest.parse(req.body)
    const result = await db.transaction(async tx => {
      const input = JSON.stringify(request)
      const created = await tx.execute(sql`
        INSERT INTO allocation_runs (id, input) VALUES (${request.id}, ${input}::jsonb)
        ON CONFLICT (id) DO NOTHING RETURNING id
      `)
      if (created.rows.length) {
        await enqueue(tx, allocationTopic, { runId: request.id })
        return 202
      }
      const { rows: [previous] } = await tx.execute<{ same: boolean }>(sql`
        SELECT input = ${input}::jsonb AS same FROM allocation_runs WHERE id = ${request.id}
      `)
      return previous.same ? 202 : 409
    })
    res.status(result).json({ id: request.id })
  })

  routes.get('/allocation-runs/:id', async (req, res) => {
    const { rows: [run] } = await db.execute(sql`
      SELECT id, digest, allocated_count AS "allocatedCount", waiting_count AS "waitingCount"
      FROM allocation_runs WHERE id = ${id.parse(req.params.id)}
    `)
    if (run) res.json(run)
    else res.status(404).json({ error: 'run not found' })
  })

  routes.get('/allocation-runs/:id/seats/:candidate', async (req, res) => {
    const { rows: [seat] } = await db.execute(sql`
      SELECT pool_id AS "poolId", ordinal FROM assignments
      WHERE run_id = ${id.parse(req.params.id)} AND candidate_id = ${id.parse(req.params.candidate)}
    `)
    if (seat) res.json(seat)
    else res.status(404).json({ error: 'seat not found' })
  })
  return routes
}
