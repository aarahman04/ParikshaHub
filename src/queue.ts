import { Queue, Worker } from 'bullmq'
import { sql } from 'drizzle-orm'
import { setTimeout as delay } from 'node:timers/promises'
import { db } from './db.js'

export const eligibleTopic = 'candidate-eligible-v1'
export const allocationTopic = 'allocation-requested-v1'
const topics = [eligibleTopic, allocationTopic]
const connection = { host: process.env.REDIS_HOST ?? 'localhost', port: 6379 }

export async function relay() {
  const queues = new Map(topics.map(topic => [topic, new Queue(topic, { connection })]))
  while (true) {
    try {
      const sent = await db.transaction(async tx => {
        const { rows } = await tx.execute<{ id: string; topic: string; body: unknown }>(sql`
          SELECT id, topic, body FROM outbox WHERE relayed_at IS NULL
          ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
        `)
        for (const { id, topic, body } of rows) {
          const queue = queues.get(topic)
          if (!queue) throw new Error(`Unknown topic ${topic}`)
          await queue.add(topic, body, { jobId: id, attempts: 10, backoff: { type: 'exponential', delay: 500 } })
          await tx.execute(sql`UPDATE outbox SET relayed_at = now() WHERE id = ${id}`)
        }
        return rows.length
      })
      if (sent === 0) await delay(100)
    } catch (error) {
      console.error('outbox retry', error)
      await delay(1000)
    }
  }
}

export function consume(topic: string, handler: (body: unknown) => Promise<void>) {
  const worker = new Worker(topic, async job => handler(job.data), { connection })
  worker.on('failed', (job, error) => console.error(topic, job?.id, job?.attemptsMade, error.message))
  worker.on('error', error => console.error(topic, error))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void worker.close().then(() => process.exit()))
  }
}
