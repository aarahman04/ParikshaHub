import express from 'express'
import type { ErrorRequestHandler } from 'express'
import { ZodError } from 'zod'
import { sql } from 'drizzle-orm'
import { db, migrate } from './db.js'
import { relay } from './queue.js'
import { applicationRoutes, gatewayRoutes } from './payments.js'
import { allocationRoutes, consumeAllocation, consumeEligibility } from './allocation-service.js'

const service = process.env.SERVICE
if (service !== 'applications' && service !== 'gateway' && service !== 'allocation') {
  throw new Error('SERVICE must identify a database owner')
}
await migrate(service)

const mode = process.env.MODE ?? 'api'
if (mode === 'relay') {
  await relay()
} else if (mode === 'eligibility-worker') {
  consumeEligibility()
} else if (mode === 'allocation-worker') {
  consumeAllocation()
} else if (mode === 'api') {
  const app = express()
  const routes = { applications: applicationRoutes, gateway: gatewayRoutes, allocation: allocationRoutes }
  app.disable('x-powered-by')
  app.use(express.json({ limit: '1mb' }))
  app.get('/health', async (_req, res) => {
    await db.execute(sql`SELECT 1`)
    res.json({ service })
  })
  app.use(routes[service]())
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: 'invalid input', issues: error.issues })
    } else if (error.status === 400 || error.status === 413) {
      res.status(error.status).json({ error: 'invalid request body' })
    } else {
      console.error(service, error)
      res.status(500).json({ error: 'internal error' })
    }
  }
  app.use(errors)
  app.listen(Number(process.env.PORT ?? 3000), () => console.log(`${service} listening`))
} else {
  throw new Error(`unknown mode ${mode}`)
}
