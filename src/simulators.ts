import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db.js'

export function simulatorRoutes() {
  const routes = Router()
  routes.put('/objection-payments/:id', async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    await db.execute(sql`INSERT INTO objection_transactions (id) VALUES (${id}) ON CONFLICT DO NOTHING`)
    res.json({ id, amountPaise: 10000 })
  })
  routes.put('/objection-payments/:id/refund', async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { rows: [row] } = await db.execute(sql`UPDATE objection_transactions
      SET refunded_at = COALESCE(refunded_at, now()) WHERE id = ${id}
      RETURNING refunded_at AS "refundedAt"`)
    res.status(row ? 200 : 404).json(row ?? { error: 'Payment missing' })
  })
  const keySchema = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/)
  routes.put('/deliveries/:key', async (req, res) => {
    const key = keySchema.parse(req.params.key)
    const { channel, drop } = z.object({ channel: z.enum(['sms', 'whatsapp']), drop: z.boolean() }).parse(req.body)
    await db.execute(sql`INSERT INTO simulator_deliveries (delivery_key, channel, delivered)
      VALUES (${key}, ${channel}, ${!drop}) ON CONFLICT DO NOTHING`)
    res.status(202).json({ accepted: true })
  })
  routes.get('/deliveries/:key', async (req, res) => {
    const key = keySchema.parse(req.params.key)
    const { rows: [row] } = await db.execute(sql`SELECT delivered FROM simulator_deliveries
      WHERE delivery_key = ${key} AND sent_at < clock_timestamp() - interval '250 milliseconds'`)
    res.json({ delivered: row?.delivered === true })
  })
  return routes
}
