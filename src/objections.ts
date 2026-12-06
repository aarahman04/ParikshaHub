import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { operator, upstreamHeaders } from './http.js'
import { examId, ownCandidate, trace } from './portal-auth.js'
import { consume } from './queue.js'

const refundTopic = 'objection-refund-v1'
const gateway = process.env.GATEWAY_URL ?? 'http://localhost:3001'
const resultsUrl = process.env.RESULTS_URL ?? 'http://localhost:3000'

export function objectionRoutes() {
  const routes = Router()
  routes.get('/candidates/:id/objections', ownCandidate, async (req, res) => {
    const candidate = z.uuid().parse(req.params.id)
    const { rows } = await db.execute(sql`SELECT id, exam, question, version, reason, state
      FROM objections WHERE candidate=${candidate} ORDER BY version,question`)
    res.json(rows)
  })
  // The candidate's own scanned answers beside one key revision, for the answer-sheet page.
  routes.get('/candidates/:id/sheets/:exam', ownCandidate, async (req, res) => {
    const candidate = z.uuid().parse(req.params.id)
    const exam = examId.parse(req.params.exam)
    const version = z.coerce.number().int().min(1).max(1000).parse(req.query.version)
    // Only a revision already released to this candidate may be shown; the results service owns the release time.
    const released = await fetch(`${resultsUrl}/candidates/${candidate}/results/${exam}?revision=${version}`, {
      headers: { authorization: req.get('authorization') ?? '' }, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
    if (!released?.ok) {
      res.status(released?.status === 404 ? 404 : 503).json({ error: released?.status === 404
        ? 'This revision has not been released to you yet.' : 'The results service did not answer. Try again shortly.' })
      return
    }
    const { rows: [row] } = await db.execute<{ shift: number; answers: (string | null)[]; kind: string; papers: Record<string, string[][]> }>(sql`
      SELECT r.shift, s.answers, k.kind, k.papers FROM roster_seats r
      JOIN sheets s ON s.exam=r.exam AND s.candidate=r.candidate
      JOIN answer_keys k ON k.exam=r.exam AND k.version=${version}
      WHERE r.exam=${exam} AND r.candidate=${candidate}`)
    if (!row) { res.status(404).json({ error: 'No scanned sheet or answer key for this revision yet.' }); return }
    res.set('Cache-Control', 'private, no-store').json({ exam, version, kind: row.kind, shift: row.shift, answers: row.answers,
      key: row.papers[String(row.shift)] })
  })
  routes.post('/candidates/:id/objections', ownCandidate, async (req, res) => {
    const candidate = z.uuid().parse(req.params.id)
    const value = z.object({ exam: examId, id: z.uuid(), question: z.number().int().min(1).max(150),
      reason: z.string().trim().min(5).max(300) }).parse(req.body)
    const outcome = await db.transaction(async tx => {
      const { rows: [roster] } = await tx.execute(sql`SELECT exam FROM rosters WHERE exam=${value.exam} FOR UPDATE`)
      if (!roster) return undefined
      const { rows: [key] } = await tx.execute<{ version: number; kind: string }>(sql`SELECT version,kind
        FROM answer_keys WHERE exam=${value.exam}
        AND EXISTS (SELECT 1 FROM roster_seats WHERE exam=${value.exam} AND candidate=${candidate})
        ORDER BY version DESC LIMIT 1`)
      if (key?.kind !== 'provisional') return undefined
      await tx.execute(sql`INSERT INTO objections VALUES
        (${value.id},${value.exam},${candidate},${key.version},${value.question},${value.reason},'pending')
        ON CONFLICT DO NOTHING`)
      const { rows: [objection] } = await tx.execute<{ id: string; state: string }>(sql`SELECT id,state FROM objections
        WHERE exam=${value.exam} AND candidate=${candidate} AND version=${key.version} AND question=${value.question}`)
      return objection
    })
    if (!outcome) {
      res.status(409).json({ error: 'Objections can be filed against an open provisional key for your cycle.' })
      return
    }
    if (outcome.state === 'pending') {
      const receipt = await fetch(`${gateway}/objection-payments/${outcome.id}`, {
        method: 'PUT', headers: upstreamHeaders, signal: AbortSignal.timeout(5000),
      }).catch(() => undefined)
      if (!receipt?.ok) {
        res.status(202).json(outcome)
        return
      }
      await db.execute(sql`UPDATE objections SET state='filed' WHERE id=${outcome.id} AND state='pending'`)
    }
    const { rows: [state] } = await db.execute(sql`SELECT id,state FROM objections WHERE id=${outcome.id}`)
    res.json(state)
  })
  routes.post('/objections/:id/decision', operator, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { uphold } = z.object({ uphold: z.boolean() }).parse(req.body)
    const valid = await db.transaction(async tx => {
      const { rows: [item] } = await tx.execute<{ state: string }>(sql`SELECT state FROM objections WHERE id=${id} FOR UPDATE`)
      if (!item) return false
      if (item.state !== 'filed') return uphold ? ['upheld','refund-pending'].includes(item.state) : item.state === 'rejected'
      await tx.execute(sql`UPDATE objections SET state=${uphold ? 'refund-pending' : 'rejected'} WHERE id=${id}`)
      if (uphold) await enqueue(tx, refundTopic, { id, trace: trace(req) })
      return true
    })
    res.status(valid ? 202 : 409).json(valid ? { id } : { error: 'This objection has no open paid decision.' })
  })
  return routes
}

export function consumeRefunds() {
  consume(refundTopic, async body => {
    const { id } = z.object({ id: z.uuid() }).parse(body)
    const response = await fetch(`${gateway}/objection-payments/${id}/refund`, {
      method: 'PUT', headers: upstreamHeaders, signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`Refund gateway replied ${response.status}`)
    await db.execute(sql`UPDATE objections SET state='upheld' WHERE id=${id} AND state='refund-pending'`)
  })
}
