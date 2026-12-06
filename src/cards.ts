import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import PDFDocument from 'pdfkit'
import QRCode from 'qrcode'
import { PNG } from 'pngjs'
import { db, enqueue } from './db.js'
import { operator, upstreamHeaders } from './http.js'
import { allocate } from './allocate.js'
import { examId, ownCandidate, publicBase, trace } from './portal-auth.js'
import type { Profile } from './portal-auth.js'
import type { Candidate, Pool, RunRequest } from './model.js'
import { cardTopic, consume, rosterAmendedTopic, rosterTopic } from './queue.js'
import { get, hashBytes, put } from './storage.js'

const crash = z.object({ crashOnce: z.boolean().default(false) }).default({ crashOnce: false })
const cardJob = z.object({ token: z.uuid(), trace: z.string(), crashOnce: z.boolean().optional() })
type Card = { token: string; candidate_id: string; exam: string; pool: Pool; ordinal: number;
  photo_key: string | null; state: 'queued' | 'ready' | 'replaced' }
const cardKey = (token: string) => `admit/${token}.pdf`
const scoringUrl = process.env.SCORING_URL ?? 'http://localhost:3000'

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
    // A candidate moved off a cancelled centre is told so in the portal, beside the replacement card.
    const { rows: [moved] } = await db.execute<{ centre: string; reason: string }>(sql`SELECT x.center AS centre, x.reason
      FROM cards c JOIN cancelled_centres x ON x.exam = c.exam AND x.center = c.pool->>'center'
      WHERE c.candidate_id = ${id} AND c.state = 'replaced' AND c.exam = ${card.exam} LIMIT 1`)
    res.set('Cache-Control', 'no-store').json({ state: card.state, token: card.token, exam: card.exam,
      centre: card.pool.center, district: card.pool.district, shift: card.pool.shift,
      // Seat numbers restart in each pool, so the label carries the pool, as on the PDF.
      seat: `${card.pool.id}-${card.ordinal}`, relocated: moved ?? null })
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

  routes.get('/candidates/:id/photo', ownCandidate, async (req, res) => {
    const id = z.uuid().parse(req.params.id)
    const { rows: [photo] } = await db.execute<{ object_key: string }>(sql`SELECT object_key FROM candidate_photos WHERE candidate_id = ${id}`)
    if (!photo) { res.status(404).json({ error: 'No photo uploaded.' }); return }
    res.set('Cache-Control', 'no-store').type('image/png').send(await get(photo.object_key))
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

  routes.post('/cycles/:exam/centres/:center/cancel', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const center = z.string().regex(/^[A-Z0-9-]{1,24}$/).parse(req.params.center)
    const { reason } = z.object({ reason: z.string().trim().min(5).max(300) }).parse(req.body)
    const traceId = trace(req)
    // Reseating is only safe before the exam: once a sheet arrives, the shift and paper are fixed.
    const hub = await fetch(`${scoringUrl}/cycles/${exam}/scans`, { headers: { ...upstreamHeaders, 'x-trace-id': traceId },
      signal: AbortSignal.timeout(5000) }).catch(() => undefined)
    const scans = hub?.ok ? await hub.json() as { accepted: number; review: number; queued: number; locked: boolean; uploads: unknown[] } : undefined
    if (!scans) { res.status(503).json({ error: 'The scanning hub did not answer. Try again shortly.' }); return }
    // Any upload, even a partial one, means the exam has happened.
    if (scans.accepted || scans.review || scans.queued || scans.locked || scans.uploads?.length) {
      res.status(409).json({ error: 'Answer sheets have already arrived for this cycle, so its centres can no longer be cancelled.' }); return
    }
    const outcome = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(741001)`)
      const { rows: [run] } = await tx.execute<{ input: RunRequest }>(sql`SELECT r.input FROM active_rosters a
        JOIN allocation_runs r ON r.id = a.run_id WHERE a.exam = ${exam}`)
      if (!run) return { status: 409, error: 'Freeze the roster before cancelling a centre.' }
      if (!run.input.pools.some(pool => pool.center === center)) return { status: 404, error: 'That centre is not in this cycle.' }
      const { rows: [prior] } = await tx.execute<{ moved: number }>(sql`SELECT moved FROM cancelled_centres WHERE exam=${exam} AND center=${center}`)
      if (prior) return { status: 202, moved: prior.moved }
      const { rows: cancelled } = await tx.execute<{ center: string }>(sql`SELECT center FROM cancelled_centres WHERE exam=${exam}`)
      const closed = new Set([center, ...cancelled.map(row => row.center)])
      const { rows: cards } = await tx.execute<Card & Pick<Candidate, 'needs' | 'preferences'> & { submitted: string }>(sql`
        SELECT c.*, e.needs, e.preferences,
          to_char(e.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS submitted
        FROM cards c JOIN eligible_candidates e ON e.id = c.candidate_id WHERE c.exam = ${exam} AND c.state <> 'replaced'`)
      const affected = cards.filter(card => card.pool.center === center)
      // Free seat numbers per open pool, after the seats other candidates already hold.
      const free = new Map(run.input.pools.filter(pool => !closed.has(pool.center)).map(pool => {
        const taken = new Set(cards.filter(card => card.pool.id === pool.id).map(card => card.ordinal))
        return [pool.id, { pool, seats: Array.from({ length: pool.capacity }, (_, i) => i + 1).filter(seat => !taken.has(seat)) }]
      }))
      const inventory = [...free.values()].filter(item => item.seats.length).map(item => ({ ...item.pool, capacity: item.seats.length }))
      const plan = allocate(affected.map(card => ({ id: card.candidate_id, needs: card.needs, preferences: card.preferences,
        submittedAt: card.submitted })), inventory)
      if (plan.waiting.length) {
        return { status: 409, error: `${plan.waiting.length} of ${affected.length} candidates have no compatible free seat elsewhere. Nothing was changed.` }
      }
      const moves = plan.seats.map(seat => {
        const target = free.get(seat.poolId)!
        return { old: affected.find(card => card.candidate_id === seat.candidateId)!, pool: target.pool, ordinal: target.seats[seat.ordinal - 1] }
      })
      // The draft allocation run stays as the historical record; active cards are the current seating.
      for (const move of moves) {
        await tx.execute(sql`UPDATE cards SET state = 'replaced' WHERE token = ${move.old.token}`)
        const { rows: [next] } = await tx.execute<{ token: string }>(sql`
          INSERT INTO cards (candidate_id, exam, pool, ordinal, photo_key)
          VALUES (${move.old.candidate_id}, ${exam}, ${JSON.stringify(move.pool)}::jsonb, ${move.ordinal}, ${move.old.photo_key})
          RETURNING token`)
        await enqueue(tx, cardTopic, { token: next.token, priority: 1, trace: traceId })
      }
      await tx.execute(sql`INSERT INTO cancelled_centres (exam, center, reason, moved) VALUES (${exam}, ${center}, ${reason}, ${moves.length})`)
      if (moves.length) await enqueue(tx, rosterAmendedTopic, { exam, trace: traceId,
        seats: moves.map(move => ({ candidate: move.old.candidate_id, shift: move.pool.shift })) })
      return { status: 202, moved: moves.length }
    })
    res.status(outcome.status).json(outcome)
  })

  routes.get('/cycles/:exam/roster', operator, async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const offset = z.coerce.number().int().min(0).max(1500).parse(req.query.offset ?? 0)
    // A live cycle holds at most 1,500 people, so the board can ask for all of them at once.
    const limit = z.coerce.number().int().min(1).max(1500).parse(req.query.limit ?? 100)
    const { rows } = await db.execute(sql`SELECT e.id, e.profile->>'name' AS name, e.needs, e.preferences, c.state AS card,
      c.pool->>'center' AS centre, (c.pool->>'shift')::int AS shift, (c.pool->>'id') || '-' || c.ordinal AS seat
      FROM eligible_candidates e LEFT JOIN cards c ON e.id = c.candidate_id AND c.state <> 'replaced'
      WHERE e.exam = ${exam} ORDER BY e.submitted_at, e.id LIMIT ${limit} OFFSET ${offset}`)
    const { rows: [counts] } = await db.execute(sql`
      SELECT count(*)::int AS eligible,
        count(*) FILTER (WHERE c.state = 'ready')::int AS ready,
        count(*) FILTER (WHERE c.state = 'queued')::int AS queued,
        (SELECT count(*)::int FROM card_crash_latches l JOIN cards x ON x.token = l.token WHERE x.exam = ${exam}) AS crashes
      FROM eligible_candidates e LEFT JOIN cards c ON e.id = c.candidate_id AND c.state <> 'replaced' WHERE e.exam = ${exam}`)
    const { rows: [roster] } = await db.execute(sql`SELECT run_id AS "runId" FROM active_rosters WHERE exam = ${exam}`)
    const { rows: [intake] } = await db.execute<{ expected: number }>(sql`SELECT expected FROM closed_intakes WHERE exam=${exam}`)
    const { rows: centres } = roster ? await db.execute(sql`SELECT p.center, p.district, min(p.shift)::int AS shift,
        sum(p.capacity)::int AS capacity, (SELECT count(*)::int FROM cards c WHERE c.exam=${exam} AND c.state <> 'replaced'
          AND c.pool->>'center' = p.center) AS seated, x.reason AS cancelled
      FROM allocation_runs r CROSS JOIN jsonb_to_recordset(r.input->'pools') AS p(center text, district text, shift int, capacity int)
      LEFT JOIN cancelled_centres x ON x.exam=${exam} AND x.center=p.center
      WHERE r.id = ${roster.runId} GROUP BY p.center, p.district, x.reason ORDER BY p.center`) : { rows: [] }
    res.json({ ...counts, closed: Boolean(intake), expected: intake?.expected ?? null, runId: roster?.runId ?? null, centres, candidates: rows })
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
