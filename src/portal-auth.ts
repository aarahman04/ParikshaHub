import { createHmac, randomUUID } from 'node:crypto'
import type { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { equal, operatorToken } from './http.js'

export const examId = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/)
export const profile = z.object({
  name: z.string().trim().min(2).max(80),
  birthDate: z.iso.date().refine(value => value >= '1920-01-01' && value <= '2010-01-01'),
}).strict()
export type Profile = z.infer<typeof profile>

export function accessToken(id: string) {
  const secret = process.env.CANDIDATE_KEY ?? 'loopback-demo-candidate-key'
  return `${id}.${createHmac('sha256', secret).update(id).digest('base64url')}`
}
export function canRead(req: Request, candidate: string) {
  const token = req.get('authorization') ?? ''
  return equal(token, `Bearer ${accessToken(candidate)}`) || equal(token, `Bearer ${operatorToken}`)
}
export function ownCandidate(req: Request, res: Response, next: NextFunction) {
  const candidate = z.uuid().parse(req.params.id)
  if (!canRead(req, candidate)) {
    res.status(401).json({ error: 'Use the access code issued to this candidate.' })
    return
  }
  next()
}
export function publicBase() {
  return process.env.PUBLIC_URL ?? 'http://localhost:4178'
}
export function trace(req: Request) {
  const candidate = req.get('x-trace-id')
  return candidate && /^[\w-]{1,80}$/.test(candidate) ? candidate : randomUUID()
}
