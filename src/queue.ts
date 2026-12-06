import { Queue, Worker } from 'bullmq'
import type { WorkerOptions } from 'bullmq'
import { sql } from 'drizzle-orm'
import { setTimeout as delay } from 'node:timers/promises'
import { db } from './db.js'

export const eligibleTopic = 'candidate-eligible-v1'
export const allocationTopic = 'allocation-requested-v1'
export const intakeClosedTopic = 'intake-closed-v1'
export const cardTopic = 'card-requested-v1'
export const rosterTopic = 'roster-frozen-v1'
export const rosterAmendedTopic = 'roster-amended-v1'
export const sheetTopic = 'sheet-uploaded-v1'
export const scoreTopic = 'score-requested-v1'
export const snapshotTopic = 'snapshot-ready-v1'
export const departmentTopic = 'department-selection-v1'
export const notificationTopic = 'notification-requested-v1'
export const topics = [eligibleTopic, allocationTopic, intakeClosedTopic, cardTopic, rosterTopic, rosterAmendedTopic, sheetTopic, scoreTopic, snapshotTopic, notificationTopic, departmentTopic, 'objection-refund-v1']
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
          const retries = topic === departmentTopic ?
            { attempts: 1200, backoff: { type: 'fixed', delay: process.env.ALLOW_FAULTS === 'true' ? 1000 : 120000 } } :
            { attempts: 10, backoff: { type: 'exponential', delay: 500 } }
          await queue.add(topic, body, { jobId: id, ...retries, priority: (body as { priority?: number })?.priority ?? 10 })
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

const activeWorkers = new Set<Worker>()

export function consume(topic: string, handler: (body: unknown) => Promise<void>, options: Omit<WorkerOptions, 'connection'> = {}) {
  const worker = new Worker(topic, async job => handler(job.data), { connection, ...options })
  worker.on('failed', (job, error) => console.error(topic, { job: job?.id, trace: job?.data?.trace,
    attempt: job?.attemptsMade, error: error.cause instanceof Error ? error.cause.message : error.message.split('\n')[0] }))
  worker.on('error', error => console.error(topic, error))
  if (!activeWorkers.size) for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void Promise.all([...activeWorkers].map(item => item.close())).then(() => process.exit()))
  }
  activeWorkers.add(worker)
}

let inspectors: Map<string, Queue> | undefined
/** Queue counts and recent jobs per topic, without job bodies (they carry candidate data). */
export async function jobReport(limit = 15) {
  inspectors ??= new Map(topics.map(topic => [topic, new Queue(topic, { connection })]))
  return Promise.all([...inspectors].map(async ([topic, queue]) => {
    const counts = await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed', 'prioritized')
    const jobs = await queue.getJobs(['active', 'failed', 'completed', 'delayed', 'waiting', 'prioritized'], 0, limit - 1)
    return { topic, counts, jobs: await Promise.all(jobs.filter(Boolean).map(async job => ({
      id: job.id, state: await job.getState(), attempts: job.attemptsMade, stalled: job.stalledCounter ?? 0, trace: (job.data as { trace?: string })?.trace ?? null,
      exam: (job.data as { exam?: string })?.exam ?? null, failedReason: job.failedReason || null,
      queuedAt: new Date(job.timestamp).toISOString(), finishedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : null,
    }))) }
  }))
}
