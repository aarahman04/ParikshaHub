import express from 'express'
import http from 'node:http'
import path from 'node:path'
import { trace } from './portal-auth.js'

const app = express()
const destinations = { intake: 'applications', exam: 'allocation', scan: 'scoring', results: 'results', department: 'gateway' }
app.disable('x-powered-by')
app.use((_req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' })
  next()
})
app.use('/api/:service', (req, res) => {
  const service = destinations[req.params.service as keyof typeof destinations]
  if (!service || !Object.hasOwn(destinations, req.params.service)) {
    res.sendStatus(404)
    return
  }
  // Browsers may read and toggle the department simulator, never post signed events to it.
  if (service === 'gateway' && !/^\/[a-z][a-z0-9-]{1,39}\/(availability|inbox)(\?|$)/.test(req.url)) {
    res.sendStatus(404)
    return
  }
  const requestId = trace(req)
  const { connection, host, ...headers } = req.headers
  // The gateway also hosts the payment simulator, so only its /department routes are exposed.
  const upstream = http.request({ hostname: service, port: 3000, path: service === 'gateway' ? `/department${req.url}` : req.url,
    method: req.method, headers: { ...headers, 'x-trace-id': requestId }, timeout: 25000 }, api => {
    res.writeHead(api.statusCode ?? 502, { ...api.headers, 'x-trace-id': requestId })
    api.pipe(res)
  })
  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')))
  upstream.on('error', () => {
    if (res.headersSent) res.end()
    else res.status(503).json({ error: 'This service is temporarily unavailable. Try again shortly.' })
  })
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
})
const root = path.resolve('dist/web')
app.use(express.static(root))
app.get(['/', '/board', '/candidate', '/sheet', '/verify/:token'], (_req, res) => res.sendFile(path.join(root, 'index.html')))
app.listen(4178, '0.0.0.0', () => console.log('Portal ready on 4178'))
