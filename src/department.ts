import { createHmac } from 'node:crypto'
import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db.js'
import { equal, operator } from './http.js'
import { examId } from './portal-auth.js'
import { consume, departmentTopic } from './queue.js'

const selectionEvent = z.object({
  type: z.literal('SelectionPublished'), schemaVersion: z.literal(1),
  exam: examId, revision: z.number().int().positive(),
  releasedAt: z.iso.datetime(), reason: z.string(),
  trace: z.string(), selected: z.array(z.object({ candidate: z.uuid(), rank: z.number().int().positive() })).max(1500),
}).strict()
type Selection = z.infer<typeof selectionEvent>
const key = process.env.DEPARTMENT_KEY ?? 'loopback-demo-department-key'
const signature = (data: Selection) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex')

export function departmentRoutes() {
  const routes = Router()
  routes.post('/department/events', async (req, res) => {
    const data = selectionEvent.parse(req.body)
    if (!equal(req.get('x-pariksha-signature') ?? '', signature(data))) {
      res.status(401).json({ error: 'Invalid selection signature.' })
      return
    }
    const { rows } = await db.execute(sql`SELECT 1 FROM department_outages WHERE exam=${data.exam}`)
    if (rows.length) {
      res.status(503).json({ error: 'The simulated department is offline.' })
      return
    }
    await db.execute(sql`INSERT INTO department_inbox (exam, revision, payload)
      VALUES (${data.exam},${data.revision},${JSON.stringify(data)}::jsonb) ON CONFLICT DO NOTHING`)
    res.status(202).json({ accepted: true })
  })
  routes.put('/department/:exam/availability', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { online } = z.object({ online: z.boolean() }).parse(req.body)
    if (online) await db.execute(sql`DELETE FROM department_outages WHERE exam=${exam}`)
    else await db.execute(sql`INSERT INTO department_outages VALUES (${exam}) ON CONFLICT DO NOTHING`)
    res.json({ online })
  })
  routes.get('/department/:exam/availability', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT 1 FROM department_outages WHERE exam=${exam}`)
    res.json({ online: !rows.length })
  })
  routes.get('/department/:exam/inbox', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows } = await db.execute(sql`SELECT payload FROM department_inbox WHERE exam=${exam} ORDER BY revision DESC`)
    res.json(rows.map(row => row.payload))
  })
  return routes
}

export function consumeDepartment() {
  consume(departmentTopic, async input => {
    const data = selectionEvent.parse(input)
    const url = process.env.GATEWAY_URL ?? 'http://localhost:3001'
    const response = await fetch(`${url}/department/events`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-pariksha-signature': signature(data), 'x-trace-id': data.trace },
      body: JSON.stringify(data),
    })
    if (!response.ok) throw new Error(`Department did not acknowledge revision ${data.revision}: ${response.status}`)
  })
}
