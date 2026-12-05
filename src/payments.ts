import { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { accessToken, examId, ownCandidate, trace } from './portal-auth.js'
import { simulatorRoutes } from './simulators.js'
import { departmentRoutes } from './department.js'
import { demoCandidate } from './fixtures.js'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { equal, operator, receipt, sign, upstreamHeaders } from './http.js'
import type { Receipt } from './http.js'
import { application, id } from './model.js'
import type { Candidate } from './model.js'
import { eligibleTopic, intakeClosedTopic } from './queue.js'

const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:3001'
const applicationsUrl = process.env.APPLICATIONS_URL ?? 'http://localhost:3000'
const captureOptions = z.object({ timeout: z.boolean().default(false) }).strict()
const captureColumns = sql`applicant_id AS "applicantId", reference,
  'captured' AS status, amount_paise AS "amountPaise"`
type Applicant = Omit<Candidate, 'submittedAt' | 'exam' | 'profile'> & { submittedAt: string; waived: boolean; reference: string | null; exam: string; profile: Candidate['profile'] | null }
const applicantColumns = sql`id, preferences, needs, waived, exam, profile, capture_reference AS reference,
  to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt"`

async function confirm(payment: Receipt, traceId: string): Promise<200 | 404 | 409> {
  return db.transaction(async tx => {
    const { rows: [applicant] } = await tx.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${payment.applicantId} FOR UPDATE
    `)
    if (!applicant) return 404
    if (applicant.waived || (applicant.reference && applicant.reference !== payment.reference)) return 409
    if (applicant.reference) return 200
    await tx.execute(sql`
      UPDATE applications SET capture_reference = ${payment.reference} WHERE id = ${applicant.id}
    `)
    const { id, preferences, needs, submittedAt, exam, profile } = applicant
    await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt, exam, profile: profile ?? undefined, trace: traceId })
    return 200
  })
}

export function gatewayRoutes() {
  const routes = Router()
  routes.use(departmentRoutes())
  routes.use(operator)
  routes.use(simulatorRoutes())

  routes.post('/captures/:id', async (req, res) => {
    const candidateId = id.parse(req.params.id)
    const { timeout } = captureOptions.parse(req.body ?? {})
    const result = await db.transaction(async tx => {
      const { rows: [created] } = await tx.execute<Receipt>(sql`
        INSERT INTO captures (applicant_id, amount_paise) VALUES (${candidateId}, 50000)
        ON CONFLICT (applicant_id) DO NOTHING RETURNING ${captureColumns}
      `)
      if (created) return { receipt: created, created: true }
      const { rows: [existing] } = await tx.execute<Receipt>(sql`
        SELECT ${captureColumns} FROM captures WHERE applicant_id = ${candidateId}
      `)
      return { receipt: existing, created: false }
    })
    if (timeout && result.created) {
      res.status(504).json({ status: 'unknown' })
      return
    }
    res.json(result.receipt)
  })

  routes.get('/captures/:id', async (req, res) => {
    const { rows: [payment] } = await db.execute<Receipt>(sql`
      SELECT ${captureColumns} FROM captures WHERE applicant_id = ${id.parse(req.params.id)}
    `)
    if (payment) res.json(payment)
    else res.status(404).json({ error: 'capture not found' })
  })

  routes.post('/captures/:id/deliver', async (req, res) => {
    const { rows: [payment] } = await db.execute<Receipt>(sql`
      SELECT ${captureColumns} FROM captures WHERE applicant_id = ${id.parse(req.params.id)}
    `)
    if (!payment) {
      res.status(404).json({ error: 'capture not found' })
      return
    }
    const response = await fetch(`${applicationsUrl}/payment-callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gateway-signature': sign(payment), 'x-trace-id': trace(req) },
      body: JSON.stringify(payment),
      signal: AbortSignal.timeout(5000),
    })
    res.status(response.status).json(await response.json())
  })
  return routes
}

export function applicationRoutes() {
  const routes = Router()
  routes.post('/payment-callback', async (req, res) => {
    const payment = receipt.parse(req.body)
    if (!equal(req.get('x-gateway-signature') ?? '', sign(payment))) {
      res.status(401).json({ error: 'invalid gateway signature' })
      return
    }
    const status = await confirm(payment, trace(req))
    res.status(status).json({ accepted: status === 200 })
  })

  routes.get('/cycles/:exam/applications', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows: [counts] } = await db.execute(sql`SELECT count(*)::int AS submitted,
      count(*) FILTER (WHERE waived)::int AS waived,
      count(*) FILTER (WHERE capture_reference IS NOT NULL)::int AS paid,
      count(*) FILTER (WHERE NOT waived AND capture_reference IS NULL)::int AS pending,
      EXISTS(SELECT 1 FROM closed_intakes WHERE exam=${exam}) AS closed
      FROM applications WHERE exam=${exam}`)
    res.json(counts)
  })
  routes.post('/cycles/:exam/close', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${exam}))`)
      const { rows: [prior] } = await tx.execute<{ expected: number }>(sql`SELECT expected FROM closed_intakes WHERE exam=${exam}`)
      if (prior) return prior
      const { rows: [count] } = await tx.execute<{ expected: number; pending: number }>(sql`
        SELECT count(*)::int AS expected, count(*) FILTER (WHERE NOT waived AND capture_reference IS NULL)::int AS pending
        FROM applications WHERE exam=${exam}`)
      if (count.pending || !count.expected) return null
      await tx.execute(sql`INSERT INTO closed_intakes VALUES (${exam},${count.expected})`)
      await enqueue(tx, intakeClosedTopic, { exam, expected: count.expected, trace: trace(req) })
      return { expected: count.expected }
    })
    res.status(result ? 202 : 409).json(result ?? { error: 'Intake can close once at least one application exists and all payments are settled.' })
  })

  async function create(value: z.infer<typeof application>, traceId: string) {
    return db.transaction(async tx => {
      const exam = value.exam ?? 'legacy'
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${exam}))`)
      const closed = await tx.execute(sql`SELECT 1 FROM closed_intakes WHERE exam=${exam}`)
      if (closed.rows.length) return false
      const { rows: [applicant] } = await tx.execute<Applicant>(sql`
        INSERT INTO applications (id, preferences, needs, waived, exam, profile)
        VALUES (${value.id}, ${JSON.stringify(value.preferences)}::jsonb, ${value.needs}, ${value.waived},
          ${value.exam ?? 'legacy'}, ${JSON.stringify(value.profile ?? null)}::jsonb)
        ON CONFLICT (id) DO NOTHING RETURNING ${applicantColumns}
      `)
      if (!applicant) return false
      if (applicant.waived) {
        const { id, preferences, needs, submittedAt, exam, profile } = applicant
        await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt, exam, profile: profile ?? undefined, trace: traceId })
      }
      return true
    })
  }

  routes.get('/demo-session', async (_req, res) => {
    if (process.env.ALLOW_FAULTS !== 'true') { res.sendStatus(404); return }
    const found = await db.execute(sql`SELECT 1 FROM applications WHERE id=${demoCandidate} AND exam='demo'`)
    if (!found.rows.length) { res.status(503).json({ error: 'Demo data is still being prepared.' }); return }
    res.json({ id: demoCandidate, token: accessToken(demoCandidate) })
  })

  routes.post('/enrolments', async (req, res) => {
    const value = application.omit({ id: true }).required({ exam: true, profile: true }).parse(req.body)
    const id = randomUUID()
    // Board approval is required for a waiver. Open enrolment always starts with a fee due.
    if (!await create({ ...value, id, waived: false }, trace(req))) {
      res.status(409).json({ error: 'Intake for this exam cycle has closed.' }); return
    }
    res.status(201).json({ id, token: accessToken(id) })
  })

  routes.post('/applications', operator, async (req, res) => {
    const value = application.parse(req.body)
    res.status(await create(value, trace(req)) ? 201 : 409).json({ id: value.id })
  })

  routes.get('/applications/:id', ownCandidate, async (req, res) => {
    const { rows: [applicant] } = await db.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${id.parse(req.params.id)}
    `)
    if (applicant) res.json(applicant)
    else res.status(404).json({ error: 'application not found' })
  })

  routes.post(['/applications/:id/pay', '/applications/:id/reconcile'], ownCandidate, async (req, res) => {
    const applicantId = id.parse(req.params.id)
    const { rows: [applicant] } = await db.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${applicantId}
    `)
    if (!applicant) {
      res.status(404).json({ error: 'application not found' })
      return
    }
    if (applicant.waived || applicant.reference) {
      res.json({ status: applicant.waived ? 'waived' : 'captured', reference: applicant.reference })
      return
    }
    const reconcile = req.path.endsWith('/reconcile')
    const response = await fetch(`${gatewayUrl}/captures/${applicantId}`, {
      method: reconcile ? 'GET' : 'POST',
      body: reconcile ? undefined : JSON.stringify(captureOptions.parse(req.body ?? {})),
      headers: { ...upstreamHeaders, 'x-trace-id': trace(req) },
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined)
    if (!response || response.status === 504 || (reconcile && response.status === 404)) {
      res.status(202).json({ status: 'unknown' })
      return
    }
    if (!response.ok) {
      res.status(502).json({ error: 'gateway request failed' })
      return
    }
    const value = receipt.safeParse(await response.json().catch(() => undefined))
    if (!value.success || value.data.applicantId !== applicantId) {
      res.status(502).json({ error: 'invalid gateway receipt' })
      return
    }
    res.status(await confirm(value.data, trace(req))).json(value.data)
  })
  return routes
}
