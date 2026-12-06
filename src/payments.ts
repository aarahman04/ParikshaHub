import { Router } from 'express'
import { createHash, randomUUID } from 'node:crypto'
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
type Applicant = Omit<Candidate, 'submittedAt' | 'exam' | 'profile'> & { submittedAt: string; waived: boolean; lapsed: boolean; reference: string | null; exam: string; profile: Candidate['profile'] | null; lateRefund: boolean }
const applicantColumns = sql`id, preferences, needs, waived, exam, profile, capture_reference AS reference, lapsed_at IS NOT NULL AS lapsed,
  late_refund_at IS NOT NULL AS "lateRefund",
  to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt"`

async function confirm(payment: Receipt, traceId: string): Promise<200 | 404 | 409> {
  const outcome = await db.transaction(async tx => {
    const { rows: [applicant] } = await tx.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${payment.applicantId} FOR UPDATE
    `)
    if (!applicant) return 404
    // Money taken after the fee cutoff is returned rather than kept against a lapsed application.
    if (applicant.lapsed) return 'refund' as const
    if (applicant.waived || (applicant.reference && applicant.reference !== payment.reference)) return 409
    if (applicant.reference) return 200
    await tx.execute(sql`
      UPDATE applications SET capture_reference = ${payment.reference} WHERE id = ${applicant.id}
    `)
    const { id, preferences, needs, submittedAt, exam, profile } = applicant
    await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt, exam, profile: profile ?? undefined, trace: traceId })
    return 200 as const
  })
  if (outcome !== 'refund') return outcome
  const refund = await fetch(`${gatewayUrl}/captures/${payment.applicantId}/refund`, { method: 'POST',
    headers: { ...upstreamHeaders, 'x-trace-id': traceId }, signal: AbortSignal.timeout(5000) }).catch(() => undefined)
  if (refund?.ok) await db.execute(sql`UPDATE applications SET late_refund_at = COALESCE(late_refund_at, now()) WHERE id = ${payment.applicantId}`)
  else console.warn('late capture refund failed; the next callback or reconcile retries it', { applicant: payment.applicantId })
  return 409
}

/** Asks the gateway whether a pending applicant was charged and records it. Throws when the gateway cannot answer. */
async function settle(applicantId: string, traceId: string) {
  const response = await fetch(`${gatewayUrl}/captures/${applicantId}`, {
    headers: { ...upstreamHeaders, 'x-trace-id': traceId }, signal: AbortSignal.timeout(5000) })
  if (response.status === 404) return
  const value = receipt.safeParse(response.ok ? await response.json() : undefined)
  if (!value.success || value.data.applicantId !== applicantId) throw new Error('gateway unavailable')
  await confirm(value.data, traceId)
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

  routes.post('/captures/:id/refund', async (req, res) => {
    const { rows: [refund] } = await db.execute(sql`UPDATE captures SET refunded_at = COALESCE(refunded_at, now())
      WHERE applicant_id = ${id.parse(req.params.id)} RETURNING refunded_at AS "refundedAt"`)
    if (refund) res.json(refund)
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
      count(*) FILTER (WHERE NOT waived AND capture_reference IS NULL AND lapsed_at IS NULL)::int AS pending,
      count(*) FILTER (WHERE lapsed_at IS NOT NULL)::int AS lapsed,
      EXISTS(SELECT 1 FROM closed_intakes WHERE exam=${exam}) AS closed
      FROM applications WHERE exam=${exam}`)
    res.json(counts)
  })
  routes.get('/cycles/:exam/unpaid', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT id, profile->>'name' AS name,
      to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "submittedAt"
      FROM applications WHERE exam=${exam} AND NOT waived AND capture_reference IS NULL AND lapsed_at IS NULL
      ORDER BY submitted_at, id LIMIT 1500`)
    res.json(rows)
  })
  routes.post('/applications/:id/waiver', operator, async (req, res) => {
    const applicantId = id.parse(req.params.id)
    try { await settle(applicantId, trace(req)) } catch {
      res.status(503).json({ error: 'The payment gateway did not answer. Try the waiver again shortly.' }); return
    }
    const status = await db.transaction(async tx => {
      const { rows: [applicant] } = await tx.execute<Applicant>(sql`
        SELECT ${applicantColumns} FROM applications WHERE id = ${applicantId} FOR UPDATE`)
      if (!applicant) return 404
      if (applicant.waived) return 200
      if (applicant.reference || applicant.lapsed) return 409
      await tx.execute(sql`UPDATE applications SET waived = true WHERE id = ${applicantId}`)
      const { id, preferences, needs, submittedAt, exam, profile } = applicant
      await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt, exam, profile: profile ?? undefined, trace: trace(req) })
      return 200
    })
    res.status(status).json(status === 200 ? { waived: true } :
      { error: status === 404 ? 'Application not found.' : 'Only an unpaid, open application can be waived.' })
  })
  routes.post('/cycles/:exam/close', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { lapseUnpaid } = z.object({ lapseUnpaid: z.boolean().default(false) }).parse(req.body ?? {})
    const result = await db.transaction(async tx => {
      // Payments hold this lock (shared) while they talk to the gateway, so no charge can start once it is taken.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${exam}))`)
      const { rows: [prior] } = await tx.execute<{ expected: number }>(sql`SELECT expected FROM closed_intakes WHERE exam=${exam}`)
      if (prior) return prior
      if (lapseUnpaid) {
        // A candidate charged before the cutoff, whose confirmation timed out, must not lapse.
        const { rows: unpaid } = await tx.execute<{ id: string }>(sql`SELECT id FROM applications
          WHERE exam=${exam} AND NOT waived AND capture_reference IS NULL AND lapsed_at IS NULL`)
        try { for (const { id } of unpaid) await settle(id, trace(req)) } catch { return 'gateway' as const }
      }
      const lapsed = lapseUnpaid ? (await tx.execute(sql`UPDATE applications SET lapsed_at = now()
        WHERE exam=${exam} AND NOT waived AND capture_reference IS NULL AND lapsed_at IS NULL RETURNING id`)).rows.length : 0
      const { rows: [count] } = await tx.execute<{ expected: number; pending: number }>(sql`
        SELECT count(*) FILTER (WHERE lapsed_at IS NULL)::int AS expected,
          count(*) FILTER (WHERE NOT waived AND capture_reference IS NULL AND lapsed_at IS NULL)::int AS pending
        FROM applications WHERE exam=${exam}`)
      if (count.pending || !count.expected) return null
      await tx.execute(sql`INSERT INTO closed_intakes VALUES (${exam},${count.expected})`)
      await enqueue(tx, intakeClosedTopic, { exam, expected: count.expected, trace: trace(req) })
      return { expected: count.expected, lapsed }
    })
    if (result === 'gateway') { res.status(503).json({ error: 'The payment gateway did not answer, so no application was lapsed. Try again shortly.' }); return }
    res.status(result ? 202 : 409).json(result ?? { error: lapseUnpaid ? 'Intake needs at least one paid or waived application to close.' :
      'Intake can close once at least one application exists and all payments are settled. Close with the fee cutoff to lapse unpaid applications.' })
  })

  type Created = { id: string } | 'closed' | false
  async function create(value: z.infer<typeof application>, traceId: string, requestKey?: string): Promise<Created> {
    return db.transaction(async tx => {
      const exam = value.exam ?? 'legacy'
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${exam}))`)
      // Only a hash of the browser's one-time key is stored, so the database alone cannot replay it for an access code.
      const hex = requestKey ? createHash('sha256').update(requestKey).digest('hex') : undefined
      const keyHash = hex && `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
      let storedKey = keyHash
      if (keyHash) {
        // The same form submitted again (double click, retry after a timeout) gets the same application back.
        const { rows: [repeat] } = await tx.execute<{ id: string; fresh: boolean }>(sql`SELECT id,
          exam = ${exam} AND submitted_at > now() - interval '15 minutes' AS fresh FROM applications WHERE request_key = ${keyHash}`)
        if (repeat?.fresh) return { id: repeat.id }
        if (repeat) storedKey = undefined
      }
      const closed = await tx.execute(sql`SELECT 1 FROM closed_intakes WHERE exam=${exam}`)
      if (closed.rows.length) return 'closed'
      const { rows: [applicant] } = await tx.execute<Applicant>(sql`
        INSERT INTO applications (id, preferences, needs, waived, exam, profile, request_key)
        VALUES (${value.id}, ${JSON.stringify(value.preferences)}::jsonb, ${value.needs}, ${value.waived},
          ${value.exam ?? 'legacy'}, ${JSON.stringify(value.profile ?? null)}::jsonb, ${storedKey ?? null})
        ON CONFLICT (id) DO NOTHING RETURNING ${applicantColumns}
      `)
      if (!applicant) return false
      if (applicant.waived) {
        const { id, preferences, needs, submittedAt, exam, profile } = applicant
        await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt, exam, profile: profile ?? undefined, trace: traceId })
      }
      return { id: applicant.id }
    })
  }

  routes.get('/demo-session', async (_req, res) => {
    if (process.env.ALLOW_FAULTS !== 'true') { res.sendStatus(404); return }
    const found = await db.execute(sql`SELECT 1 FROM applications WHERE id=${demoCandidate} AND exam='demo'`)
    if (!found.rows.length) { res.status(503).json({ error: 'Demo data is still being prepared.' }); return }
    res.json({ id: demoCandidate, token: accessToken(demoCandidate) })
  })

  routes.post('/enrolments', async (req, res) => {
    const { requestKey, ...value } = application.omit({ id: true }).required({ exam: true, profile: true })
      .extend({ requestKey: id.optional() }).parse(req.body)
    // Board approval is required for a waiver. Open enrolment always starts with a fee due.
    const created = await create({ ...value, id: randomUUID(), waived: false }, trace(req), requestKey)
    if (created === 'closed') { res.status(409).json({ error: 'Intake for this exam cycle has closed.' }); return }
    if (!created) { res.status(409).json({ error: 'This application could not be created.' }); return }
    res.status(201).json({ id: created.id, token: accessToken(created.id) })
  })

  routes.post('/applications', operator, async (req, res) => {
    const value = application.parse(req.body)
    res.status(typeof await create(value, trace(req)) === 'object' ? 201 : 409).json({ id: value.id })
  })

  routes.get('/applications/:id', ownCandidate, async (req, res) => {
    const { rows: [applicant] } = await db.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${id.parse(req.params.id)}
    `)
    if (!applicant) { res.status(404).json({ error: 'application not found' }); return }
    // Pending: the gateway holds a capture that this service has not confirmed yet (a timed-out payment).
    let paymentPending = false
    if (!applicant.reference && !applicant.waived) {
      const response = await fetch(`${gatewayUrl}/captures/${applicant.id}`, {
        headers: { ...upstreamHeaders, 'x-trace-id': trace(req) }, signal: AbortSignal.timeout(3000) }).catch(() => undefined)
      paymentPending = response?.status === 200
    }
    res.json({ ...applicant, paymentPending })
  })

  // Demo fault: the gateway sends its signed success callback twice at once. Exactly one payment is recorded.
  routes.post('/applications/:id/redeliver', ownCandidate, async (req, res) => {
    const applicantId = id.parse(req.params.id)
    const send = () => fetch(`${gatewayUrl}/captures/${applicantId}/deliver`, { method: 'POST',
      headers: { ...upstreamHeaders, 'x-trace-id': trace(req) }, signal: AbortSignal.timeout(5000) })
      .then(response => response.status).catch(() => 503)
    const statuses = await Promise.all([send(), send()])
    if (statuses.every(status => status === 404)) {
      res.status(409).json({ error: 'The gateway has no payment for this application. Pay first.' })
      return
    }
    const { rows: [applicant] } = await db.execute<Applicant>(sql`SELECT ${applicantColumns} FROM applications WHERE id = ${applicantId}`)
    res.json({ callbacks: statuses, reference: applicant?.reference ?? null })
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
    // Reconciling a lapsed application still runs, so a late charge found at the gateway is refunded.
    if (applicant.lapsed && !req.path.endsWith('/reconcile')) {
      res.status(409).json({ error: 'This application lapsed because the fee was not paid before intake closed.' })
      return
    }
    if (applicant.waived || applicant.reference) {
      res.json({ status: applicant.waived ? 'waived' : 'captured', reference: applicant.reference })
      return
    }
    const reconcile = req.path.endsWith('/reconcile')
    const options = reconcile ? undefined : captureOptions.parse(req.body ?? {})
    // Charge under the exam's shared lock and recheck the cutoff inside it, so intake cannot close mid-payment.
    const response = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${applicant.exam}))`)
      const { rows: [now] } = await tx.execute<{ lapsed: boolean }>(sql`SELECT lapsed_at IS NOT NULL AS lapsed FROM applications WHERE id = ${applicantId}`)
      if (now.lapsed && !reconcile) return 'lapsed' as const
      return fetch(`${gatewayUrl}/captures/${applicantId}`, {
        method: reconcile ? 'GET' : 'POST', body: options ? JSON.stringify(options) : undefined,
        headers: { ...upstreamHeaders, 'x-trace-id': trace(req) }, signal: AbortSignal.timeout(5000),
      }).catch(() => undefined)
    })
    if (response === 'lapsed') {
      res.status(409).json({ error: 'This application lapsed because the fee was not paid before intake closed.' })
      return
    }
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
