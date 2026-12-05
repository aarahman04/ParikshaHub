import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { equal, operator, receipt, sign, upstreamHeaders } from './http.js'
import type { Receipt } from './http.js'
import { application, id } from './model.js'
import type { Candidate } from './model.js'
import { eligibleTopic } from './queue.js'

const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:3001'
const applicationsUrl = process.env.APPLICATIONS_URL ?? 'http://localhost:3000'
const captureOptions = z.object({ timeout: z.boolean().default(false) }).strict()
const captureColumns = sql`applicant_id AS "applicantId", reference,
  'captured' AS status, amount_paise AS "amountPaise"`
type Applicant = Omit<Candidate, 'submittedAt'> & { submittedAt: string; waived: boolean; reference: string | null }
const applicantColumns = sql`id, preferences, needs, waived, capture_reference AS reference,
  to_char(submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "submittedAt"`

async function confirm(payment: Receipt): Promise<200 | 404 | 409> {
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
    const { id, preferences, needs, submittedAt } = applicant
    await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt })
    return 200
  })
}

export function gatewayRoutes() {
  const routes = Router()
  routes.use(operator)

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
      headers: { 'content-type': 'application/json', 'x-gateway-signature': sign(payment) },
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
    const status = await confirm(payment)
    res.status(status).json({ accepted: status === 200 })
  })

  routes.use(operator)
  routes.post('/applications', async (req, res) => {
    const value = application.parse(req.body)
    const created = await db.transaction(async tx => {
      const { rows: [applicant] } = await tx.execute<Applicant>(sql`
        INSERT INTO applications (id, preferences, needs, waived)
        VALUES (${value.id}, ${JSON.stringify(value.preferences)}::jsonb, ${value.needs}, ${value.waived})
        ON CONFLICT (id) DO NOTHING RETURNING ${applicantColumns}
      `)
      if (!applicant) return false
      if (applicant.waived) {
        const { id, preferences, needs, submittedAt } = applicant
        await enqueue(tx, eligibleTopic, { id, preferences, needs, submittedAt })
      }
      return true
    })
    res.status(created ? 201 : 409).json({ id: value.id })
  })

  routes.get('/applications/:id', async (req, res) => {
    const { rows: [applicant] } = await db.execute<Applicant>(sql`
      SELECT ${applicantColumns} FROM applications WHERE id = ${id.parse(req.params.id)}
    `)
    if (applicant) res.json(applicant)
    else res.status(404).json({ error: 'application not found' })
  })

  routes.post(['/applications/:id/pay', '/applications/:id/reconcile'], async (req, res) => {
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
      headers: upstreamHeaders,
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
    res.status(await confirm(value.data)).json(value.data)
  })
  return routes
}
