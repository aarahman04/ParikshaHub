import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import { PNG } from 'pngjs'
import { db, enqueue } from './db.js'
import { operator } from './http.js'
import { examId, ownCandidate, publicBase, trace } from './portal-auth.js'
import type { Profile } from './portal-auth.js'
import type { Pool, RunRequest } from './model.js'
import { cardTopic, consume, rosterTopic } from './queue.js'
import { get, hashBytes, put } from './storage.js'

const crash = z.object({ crashOnce: z.boolean().default(false) }).default({ crashOnce: false })
const cardJob = z.object({ token: z.uuid(), trace: z.string(), crashOnce: z.boolean().optional() })
type Card = { token: string; candidate_id: string; exam: string; pool: Pool; ordinal: number;
  photo_key: string | null; state: 'queued' | 'ready' | 'replaced' }
const cardKey = (token: string) => `admit/${token}.pdf`

export function cardRoutes() {
  const routes = Router()
  routes.get('/verify/:token', async (req, res) => {
    const token = z.uuid().parse(req.params.token)
    const { rows: [record] } = await db.execute<{ state: Card['state'] }>(sql`
      SELECT state FROM cards WHERE token = ${token}
    `)
    res.set('Cache-Control', 'no-store').json({ valid: record?.state === 'ready',
      state: record?.state === 'replaced' ? 'replaced' : record?.state ?? 'unknown' })
  })

  routes.get('/candidates/:id/card', ownCandidate, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { rows: [card] } = await db.execute<Card>(sql`SELECT * FROM cards
      WHERE candidate_id = ${id} AND state <> 'replaced'`)
    if (!card) {
      res.json({ state: 'awaiting-allocation' })
      return
    }
    res.set('Cache-Control', 'no-store').json({ state: card.state, token: card.token, exam: card.exam,
      centre: card.pool.center, district: card.pool.district, shift: card.pool.shift, seat: card.ordinal })
  })

  routes.get('/candidates/:id/card.pdf', ownCandidate, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { rows: [card] } = await db.execute<Card>(sql`SELECT * FROM cards
      WHERE candidate_id = ${id} AND state = 'ready'`)
    if (!card) {
      res.status(409).json({ error: 'Your admit card is being prepared or your seat is still pending.' })
      return
    }
    const bytes = await get(cardKey(card.token))
    const { rows } = await db.execute(sql`SELECT 1 FROM cards WHERE token = ${card.token} AND state = 'ready'`)
    if (!rows.length) {
      res.status(409).json({ error: 'This card was replaced. Refresh and try the new card.' })
      return
    }
    res.set({ 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="ParikshaHub-admit-card.pdf"' })
      .type('application/pdf').send(bytes)
  })

  routes.put('/candidates/:id/photo', ownCandidate, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { image } = z.object({ image: z.base64().max(600_000) }).parse(req.body)
    const bytes = Buffer.from(image, 'base64')
    try {
      const width = bytes.readUInt32BE(16)
      const height = bytes.readUInt32BE(20)
      if (width < 1 || width > 700 || height < 1 || height > 700) throw new Error('photo size')
      PNG.sync.read(bytes)
    } catch {
      res.status(400).json({ error: 'Choose a valid PNG photo no larger than 700 × 700 pixels.' })
      return
    }
    const key = `photos/${id}/${hashBytes(bytes)}.png`
    await put(key, bytes, 'image/png')
    await db.transaction(async tx => {
      // Coordinate uploads with roster activation and with other photo updates.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(741001)`)
      const changed = await tx.execute(sql`INSERT INTO candidate_photos VALUES (${id}, ${key})
        ON CONFLICT (candidate_id) DO UPDATE SET object_key = excluded.object_key
        WHERE candidate_photos.object_key <> excluded.object_key RETURNING candidate_id`)
      if (!changed.rows.length) return
      const { rows: [old] } = await tx.execute<Card>(sql`UPDATE cards SET state = 'replaced'
        WHERE candidate_id = ${id} AND state <> 'replaced' RETURNING *`)
      if (!old) return
      const { rows: [next] } = await tx.execute<{ token: string }>(sql`
        INSERT INTO cards (candidate_id, exam, pool, ordinal, photo_key)
        VALUES (${id}, ${old.exam}, ${JSON.stringify(old.pool)}::jsonb, ${old.ordinal}, ${key}) RETURNING token`)
      await enqueue(tx, cardTopic, { token: next.token, priority: 1, trace: trace(req) })
    })
    res.status(202).json({ accepted: true })
  })

  routes.post('/allocation-runs/:id/activate', operator, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { crashOnce } = crash.parse(req.body ?? {})
    const traceId = trace(req)
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(741001)`)
      const { rows: [run] } = await tx.execute<{ input: RunRequest; digest: string | null; waiting_count: number }>(sql`
        SELECT input, digest, waiting_count FROM allocation_runs WHERE id = ${id}
      `)
      if (!run) return { status: 404, error: 'Allocation run not found.' }
      const exam = run.input.exam
      if (!exam || exam === 'legacy' || run.input.expectedCount > 1500) {
        return { status: 409, error: 'Activate a named demo cycle with at most 1,500 applications.' }
      }
      if (!run.digest || run.waiting_count) return { status: 409, error: 'Finish allocation with a compatible seat for every candidate.' }
      const seal = await tx.execute(sql`SELECT 1 FROM closed_intakes WHERE exam=${exam} AND expected=${run.input.expectedCount}`)
      if (!seal.rows.length) return { status: 409, error: 'Close intake for this cycle before activating the roster.' }
      const { rows: [active] } = await tx.execute<{ run_id: string }>(sql`SELECT run_id FROM active_rosters WHERE exam = ${exam}`)
      if (active) return active.run_id === id ? { status: 202, exam } : { status: 409, error: 'This cycle already has a frozen roster.' }
      const { rows: assigned } = await tx.execute<{ candidate: string; pool_id: string; ordinal: number; birth_date: string | null }>(sql`
        SELECT a.candidate_id AS candidate, a.pool_id, a.ordinal, e.profile->>'birthDate' AS birth_date
        FROM assignments a JOIN eligible_candidates e ON e.id = a.candidate_id
        WHERE a.run_id = ${id} ORDER BY a.candidate_id
      `)
      if (assigned.some(seat => !seat.birth_date)) return { status: 409, error: 'Each candidate needs a date of birth before activation.' }
      const pools = new Map(run.input.pools.map(pool => [pool.id, pool]))
      const cards = assigned.map((seat, index) => ({
        ...seat, pool: pools.get(seat.pool_id)!, crash: crashOnce && index === Math.floor(assigned.length / 2),
      }))
      await tx.execute(sql`INSERT INTO active_rosters VALUES (${exam}, ${id})`)
      await tx.execute(sql`
        WITH issued AS (
          INSERT INTO cards (candidate_id, exam, pool, ordinal, photo_key)
          SELECT draft.candidate, ${exam}, draft.pool, draft.ordinal, p.object_key
          FROM jsonb_to_recordset(${JSON.stringify(cards)}::jsonb)
            AS draft(candidate uuid, pool jsonb, ordinal int, crash boolean)
          LEFT JOIN candidate_photos p ON p.candidate_id = draft.candidate
          RETURNING token, candidate_id
        )
        INSERT INTO outbox (topic, body)
        SELECT ${cardTopic}, jsonb_build_object('token', issued.token, 'trace', ${traceId}::text,
          'crashOnce', draft.crash, 'priority', 10)
        FROM issued JOIN jsonb_to_recordset(${JSON.stringify(cards)}::jsonb)
          AS draft(candidate uuid, crash boolean) ON draft.candidate = issued.candidate_id
      `)
      await enqueue(tx, rosterTopic, { exam, trace: traceId, seats: cards.map(seat => ({
        candidate: seat.candidate, shift: seat.pool.shift, birthDate: seat.birth_date,
      })) })
      return { status: 202, exam }
    })
    res.status(outcome.status).json(outcome)
  })

  routes.get('/cycles/:exam/roster', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const offset = z.coerce.number().int().min(0).max(1500).parse(req.query.offset ?? 0)
    const { rows } = await db.execute(sql`SELECT e.id, e.needs, e.preferences, c.state AS card,
      c.pool->>'center' AS centre, (c.pool->>'shift')::int AS shift, c.ordinal AS seat
      FROM eligible_candidates e LEFT JOIN cards c ON e.id = c.candidate_id AND c.state <> 'replaced'
      WHERE e.exam = ${exam} ORDER BY e.submitted_at, e.id LIMIT 100 OFFSET ${offset}`)
    const { rows: [counts] } = await db.execute(sql`
      SELECT count(*)::int AS eligible,
        count(*) FILTER (WHERE c.state = 'ready')::int AS ready,
        count(*) FILTER (WHERE c.state = 'queued')::int AS queued,
        (SELECT count(*)::int FROM card_crash_latches l JOIN cards x ON x.token = l.token WHERE x.exam = ${exam}) AS crashes
      FROM eligible_candidates e LEFT JOIN cards c ON e.id = c.candidate_id AND c.state <> 'replaced' WHERE e.exam = ${exam}`)
    const { rows: [roster] } = await db.execute(sql`SELECT run_id AS "runId" FROM active_rosters WHERE exam = ${exam}`)
    const { rows: [intake] } = await db.execute<{ expected: number }>(sql`SELECT expected FROM closed_intakes WHERE exam=${exam}`)
    res.json({ ...counts, closed: Boolean(intake), expected: intake?.expected ?? null, runId: roster?.runId ?? null, candidates: rows })
  })
  return routes
}

export function consumeCards() {
  consume(cardTopic, async body => {
    const { token, trace, crashOnce } = cardJob.parse(body)
    const { rows: [card] } = await db.execute<Card & { profile: Profile | null }>(sql`
      SELECT c.*, e.profile FROM cards c JOIN eligible_candidates e ON e.id = c.candidate_id
      WHERE token = ${token}
    `)
    if (!card || card.state !== 'queued') return
    const doc = new PDFDocument({ size: 'A4', margin: 48,
      info: { Title: 'ParikshaHub admit card', CreationDate: new Date(0) } })
    const parts: Buffer[] = []
    const pdf = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', chunk => parts.push(chunk))
      doc.on('end', () => resolve(Buffer.concat(parts)))
      doc.on('error', reject)
    })
    const qr = await QRCode.toBuffer(`${publicBase()}/verify/${token}`, { width: 180 })
    doc.rect(0, 0, 596, 142).fill('#0f2926')
    doc.fillColor('#b5e6c8').fontSize(11).text('SAPTAGIRI STATE RECRUITMENT BOARD', 48, 46)
    doc.fillColor('#ffffff').fontSize(33).text('Examination admit card', 48, 71)
    doc.fillColor('#18342d').fontSize(16).text(card.profile?.name ?? 'Demo candidate', 48, 177)
    doc.fontSize(10).text(card.candidate_id, 48, 201).moveDown(2)
    doc.fontSize(12).text(`Exam cycle   ${card.exam}`).moveDown()
    doc.text(`Centre   ${card.pool.center}  /  ${card.pool.district} district`).moveDown()
    doc.text(`Shift   ${card.pool.shift}       Seat   ${card.pool.id}-${card.ordinal}`).moveDown()
    if (card.photo_key) doc.image(await get(card.photo_key), 429, 173, { fit: [115, 140] })
    else {
      doc.rect(430, 173, 114, 114).stroke('#b8c9c2')
      doc.fontSize(9).text('DEMO / NO PHOTO', 442, 223)
    }
    doc.image(qr, 43, 352, { width: 105 })
    doc.fontSize(10).text('Scan to check that this card is current.', 156, 388)
    doc.text('Carry the current card and photo ID to the centre.', 48, 502)
    doc.end()
    await put(cardKey(token), await pdf, 'application/pdf')
    if (crashOnce && process.env.ALLOW_FAULTS === 'true') {
      const { rows } = await db.execute(sql`INSERT INTO card_crash_latches VALUES (${token})
        ON CONFLICT DO NOTHING RETURNING token`)
      if (rows.length) {
        console.warn('card worker killed after object write', { trace, token })
        process.kill(process.pid, 'SIGKILL')
      }
    }
    await db.execute(sql`UPDATE cards SET state = 'ready', issued_at = now()
      WHERE token = ${token} AND state = 'queued'`)
  }, { concurrency: 3, stalledInterval: 1000, lockDuration: 5000, maxStalledCount: 2 })
}
