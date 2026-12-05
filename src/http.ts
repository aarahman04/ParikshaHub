import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Request, Response, NextFunction } from 'express'
import { z } from 'zod'
import { id } from './model.js'

export const operatorToken = process.env.OPERATOR_TOKEN ?? 'local-demo-operator'
const gatewayKey = process.env.GATEWAY_KEY ?? 'local-demo-gateway'

export function equal(a: string, b: string) {
  const hash = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(hash(a), hash(b))
}

export function operator(req: Request, res: Response, next: NextFunction) {
  if (!equal(req.get('authorization') ?? '', `Bearer ${operatorToken}`)) {
    res.status(401).json({ error: 'operator token required' })
    return
  }
  next()
}

export const receipt = z.object({
  applicantId: id,
  reference: id,
  status: z.literal('captured'),
  amountPaise: z.literal(50000),
}).strict()
export type Receipt = z.infer<typeof receipt>
export function sign(value: Receipt) {
  return createHmac('sha256', gatewayKey)
    .update(`${value.applicantId}.${value.reference}.${value.status}.${value.amountPaise}`)
    .digest('hex')
}

export const upstreamHeaders = { authorization: `Bearer ${operatorToken}`, 'content-type': 'application/json' }
