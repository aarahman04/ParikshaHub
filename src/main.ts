import express from 'express'
import type { ErrorRequestHandler } from 'express'
import { ZodError } from 'zod'
import { sql } from 'drizzle-orm'
import { db, migrate } from './db.js'
import { relay } from './queue.js'
import { applicationRoutes, gatewayRoutes } from './payments.js'
import { allocationRoutes, consumeAllocation, consumeEligibility } from './allocation-service.js'
import { cardRoutes, consumeCards } from './cards.js'
import { scanRoutes, consumeRoster, consumeRosterAmendments, consumeSheets } from './scans.js'
import { scoringRoutes, consumeScores } from './scoring.js'
import { consumeRefunds } from './objections.js'
import { consumeNotifications, consumeSnapshots, dispatchPublications, resultRoutes } from './results.js'
import { trace } from './portal-auth.js'

const service = process.env.SERVICE
const routes = {
  applications: [applicationRoutes], gateway: [gatewayRoutes], allocation: [cardRoutes, allocationRoutes],
  scoring: [scoringRoutes, scanRoutes], results: [resultRoutes],
}
if (service !== 'applications' && service !== 'gateway' && service !== 'allocation' &&
    service !== 'scoring' && service !== 'results') throw new Error('SERVICE must identify a database owner')
await migrate(service)

const workers: Record<string, () => void | Promise<void>> = {
  relay, 'eligibility-worker': consumeEligibility, 'allocation-worker': consumeAllocation,
  'card-worker': consumeCards, 'scan-worker': () => { consumeRoster(); consumeRosterAmendments(); consumeSheets() },
  'score-worker': () => { consumeScores(); consumeRefunds() },
  'snapshot-worker': consumeSnapshots, 'notification-worker': consumeNotifications,
  dispatch: dispatchPublications,
}
const mode = process.env.MODE ?? 'api'
if (mode === 'api') {
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    const id = trace(req)
    req.headers['x-trace-id'] = id
    res.set({ 'X-Trace-Id': id, 'Cache-Control': 'no-store' })
    next()
  })
  app.use(express.json({ limit: '1mb' }))
  app.get('/health', async (_req, res) => {
    await db.execute(sql`SELECT 1`)
    res.json({ service })
  })
  for (const route of routes[service]) app.use(route())
  app.use((_req, res) => res.status(404).json({ error: 'Route not found.' }))
  const errors: ErrorRequestHandler = (error, req, res, _next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: error.issues.map(issue => `${issue.path.join('.') || 'request'}: ${issue.message}`).join(' · ') })
    } else if (error.status === 400 || error.status === 413) {
      res.status(error.status).json({ error: 'Invalid request body.' })
    } else {
      console.error(service, req.get('x-trace-id'), error)
      res.status(500).json({ error: 'The service encountered an error. Use the trace ID when reporting it.' })
    }
  }
  app.use(errors)
  app.listen(Number(process.env.PORT ?? 3000), () => console.log(`${service} listening`))
} else {
  const worker = workers[mode]
  if (!worker || !Object.hasOwn(workers, mode)) throw new Error(`unknown mode ${mode}`)
  await worker()
}
