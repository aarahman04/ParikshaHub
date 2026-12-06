import { Router } from 'express'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db, enqueue } from './db.js'
import { operator } from './http.js'
import { examId, trace } from './portal-auth.js'
import { answers, baseKey, drawSheet, readSheet } from './omr.js'
import { get, hashBytes, put } from './storage.js'
import { consume, rosterAmendedTopic, rosterTopic, sheetTopic } from './queue.js'

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const locator = z.object({ exam: examId, candidate: z.uuid(), sha: sha256 })
type Upload = z.infer<typeof locator> & { size: number; state: string; reason: string | null }
const uploadPath = sql`exam, candidate, sha, size, state, reason`
const sheetKey = (x: z.infer<typeof locator>) => `sheets/${x.exam}/${x.candidate}/${x.sha}.png`
const valueJson = (value: unknown) => JSON.stringify(value)

export function scanRoutes() {
  const routes = Router()
  routes.use(operator)
  routes.post('/fixture-sheet', async (req, res) => {
    const input = z.object({ shift: z.number().int().min(1).max(3), candidate: z.uuid(),
      unreadable: z.boolean().optional(), answers: answers.optional() }).parse(req.body)
    const bias = parseInt(input.candidate.slice(-4), 16) % 23
    // Staff can draw a sheet with the candidate's own marks; without them the fixture stays deterministic.
    const sheet = input.answers ?? baseKey(input.shift).map(([choice], i) => i < bias ? null : choice)
    const bytes = drawSheet(sheet, input.unreadable)
    res.json({ sha: hashBytes(bytes), size: bytes.length, data: bytes.toString('base64') })
  })
  routes.put('/uploads/:exam/:candidate/:sha', async (req, res) => {
    const p = locator.parse(req.params)
    const { size } = z.object({ size: z.number().int().min(1).max(262144) }).parse(req.body)
    // The seat row is locked so an absence and an upload for the same person cannot both be recorded.
    const outcome = await db.transaction(async tx => {
      const { rows: [owner] } = await tx.execute<{ absent: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM absences a
        WHERE a.exam = r.exam AND a.candidate = r.candidate) AS absent FROM roster_seats r
        WHERE exam = ${p.exam} AND candidate = ${p.candidate} FOR UPDATE`)
      if (!owner) return { status: 404, body: { error: 'This candidate is missing from the frozen roster.' } }
      if (owner.absent) return { status: 409, body: { error: 'This candidate is recorded absent. Remove the absence before uploading a sheet.' } }
      await tx.execute(sql`INSERT INTO uploads (exam,candidate,sha,size)
        VALUES (${p.exam},${p.candidate},${p.sha},${size}) ON CONFLICT DO NOTHING`)
      const { rows: [upload] } = await tx.execute<Upload>(sql`SELECT ${uploadPath}
        FROM uploads WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
      return { status: upload.size === size ? 200 : 409, body: upload }
    })
    res.status(outcome.status).json(outcome.body)
  })
  routes.get('/uploads/:exam/:candidate/:sha', async (req, res) => {
    const p = locator.parse(req.params)
    const { rows: [upload] } = await db.execute<Upload>(sql`SELECT ${uploadPath}
      FROM uploads WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
    if (!upload) {
      res.status(404).json({ error: 'Upload not found.' })
      return
    }
    const { rows: chunks } = await db.execute(sql`
      SELECT offset_bytes AS offset, size FROM chunks
      WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} ORDER BY offset_bytes`)
    res.json({ ...upload, chunks })
  })
  // The bytes received so far, as the reviewer's preview of the scanned sheet.
  routes.get('/uploads/:exam/:candidate/:sha/image', async (req, res) => {
    const p = locator.parse(req.params)
    const { rows } = await db.execute<{ object_key: string }>(sql`SELECT object_key FROM chunks
      WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} ORDER BY offset_bytes`)
    if (!rows.length) { res.status(404).json({ error: 'No bytes received for this upload.' }); return }
    res.set('Cache-Control', 'private, no-store').type('image/png').send(Buffer.concat(await Promise.all(rows.map(row => get(row.object_key)))))
  })
  routes.put('/uploads/:exam/:candidate/:sha/chunks/:offset', async (req, res) => {
    const p = locator.parse(req.params)
    const off = z.coerce.number().int().min(0).max(262143).parse(req.params.offset)
    const { data } = z.object({ data: z.base64().min(4).max(88000) }).parse(req.body)
    const bytes = Buffer.from(data, 'base64')
    const object = `chunks/${hashBytes(bytes)}`
    const outcome = await db.transaction(async tx => {
      const { rows: [upload] } = await tx.execute<Upload>(sql`SELECT ${uploadPath} FROM uploads
        WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} FOR UPDATE`)
      if (!upload) return { status: 404, error: 'Start an upload first.' }
      const { rows: overlapping } = await tx.execute<{ offset_bytes: number; object_key: string }>(sql`
        SELECT offset_bytes, object_key FROM chunks WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}
          AND offset_bytes < ${off + bytes.length} AND offset_bytes + size > ${off}`)
      if (overlapping.length === 1 && overlapping[0].offset_bytes === off && overlapping[0].object_key === object) {
        return { status: 200, received: bytes.length }
      }
      if (upload.state !== 'uploading' || overlapping.length || off + bytes.length > upload.size) {
        return { status: 409, error: 'This range overlaps existing data or is outside the open upload.' }
      }
      await put(object, bytes)
      await tx.execute(sql`INSERT INTO chunks VALUES (${p.exam},${p.candidate},${p.sha},${off},${bytes.length},${object})`)
      return { status: 200, received: bytes.length }
    })
    res.status(outcome.status).json(outcome)
  })
  routes.post('/uploads/:exam/:candidate/:sha/complete', async (req, res) => {
    const p = locator.parse(req.params)
    const outcome = await db.transaction(async tx => {
      const { rows: [upload] } = await tx.execute<Upload>(sql`SELECT ${uploadPath} FROM uploads
        WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} FOR UPDATE`)
      if (!upload) return { status: 404, error: 'Upload not found.' }
      if (upload.state !== 'uploading') return { status: 202, state: upload.state }
      const { rows: [range] } = await tx.execute<{ size: number }>(sql`SELECT COALESCE(sum(size),0)::int AS size
        FROM chunks WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
      if (range.size !== upload.size) return { status: 409, error: 'Resume the upload before completing it.' }
      await tx.execute(sql`UPDATE uploads SET state='queued' WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
      await enqueue(tx, sheetTopic, { ...p, trace: trace(req) })
      return { status: 202, state: 'queued' }
    })
    res.status(outcome.status).json(outcome)
  })
  routes.get('/cycles/:exam/scans', async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const { rows: [counts] } = await db.execute(sql`
      SELECT (SELECT count(*)::int FROM roster_seats WHERE exam=${exam}) AS expected,
        (SELECT count(*)::int FROM sheets WHERE exam=${exam}) AS accepted,
        count(*) FILTER (WHERE state='review')::int AS review,
        count(*) FILTER (WHERE state='queued')::int AS queued FROM uploads WHERE exam=${exam}`)
    const { rows: reviews } = await db.execute(sql`SELECT candidate, sha, reason FROM uploads
      WHERE exam=${exam} AND state='review' ORDER BY candidate LIMIT 1500`)
    // Roster seats that still have neither an accepted sheet nor a recorded absence.
    const { rows: missing } = await db.execute(sql`SELECT r.candidate, r.shift FROM roster_seats r
      WHERE r.exam=${exam} AND NOT EXISTS (SELECT 1 FROM sheets s WHERE s.exam=r.exam AND s.candidate=r.candidate)
        AND NOT EXISTS (SELECT 1 FROM absences a WHERE a.exam=r.exam AND a.candidate=r.candidate)
      ORDER BY r.candidate LIMIT 1500`)
    const { rows: absent } = await db.execute(sql`SELECT candidate, reason FROM absences WHERE exam=${exam} ORDER BY candidate`)
    // Every upload with the bytes received so far, so staff can see a partial upload and resume it.
    const { rows: uploads } = await db.execute(sql`SELECT u.candidate, u.sha, u.size, u.state, u.reason, r.shift,
        COALESCE((SELECT sum(c.size) FROM chunks c WHERE c.exam=u.exam AND c.candidate=u.candidate AND c.sha=u.sha), 0)::int AS received,
        EXISTS (SELECT 1 FROM sheets s WHERE s.exam=u.exam AND s.candidate=u.candidate AND s.sha=u.sha) AS scored
      FROM uploads u JOIN roster_seats r ON r.exam=u.exam AND r.candidate=u.candidate
      WHERE u.exam=${exam} ORDER BY u.candidate, u.sha LIMIT 4500`)
    const { rows: [key] } = await db.execute(sql`SELECT 1 AS one FROM answer_keys WHERE exam=${exam} LIMIT 1`)
    res.json({ ...counts, absent, missing, reviews, uploads, locked: Boolean(key) })
  })
  routes.put('/cycles/:exam/absences/:candidate', async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const candidate = z.uuid().parse(req.params.candidate)
    const { reason } = z.object({ reason: z.string().trim().min(5).max(300) }).parse(req.body)
    const error = await db.transaction(async tx => {
      const { rows: [roster] } = await tx.execute(sql`SELECT exam FROM rosters WHERE exam=${exam} FOR UPDATE`)
      if (!roster) return 'Freeze the examination roster first.'
      if ((await tx.execute(sql`SELECT 1 FROM answer_keys WHERE exam=${exam} LIMIT 1`)).rows.length) return 'Attendance is locked once an answer key exists.'
      const { rows: [seat] } = await tx.execute<{ upload: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM uploads u
        WHERE u.exam=r.exam AND u.candidate=r.candidate AND u.state <> 'duplicate') AS upload
        FROM roster_seats r WHERE exam=${exam} AND candidate=${candidate} FOR UPDATE`)
      if (!seat) return 'This candidate is missing from the frozen roster.'
      if (seat.upload) return 'An answer sheet for this candidate has been uploaded or started, so they cannot be recorded absent. Dismiss that upload first.'
      await tx.execute(sql`INSERT INTO absences (exam,candidate,reason) VALUES (${exam},${candidate},${reason}) ON CONFLICT DO NOTHING`)
    })
    res.status(error ? 409 : 200).json(error ? { error } : { absent: true })
  })
  routes.delete('/cycles/:exam/absences/:candidate', async (req, res) => {
    const exam = examId.parse(req.params.exam)
    const candidate = z.uuid().parse(req.params.candidate)
    const locked = await db.transaction(async tx => {
      await tx.execute(sql`SELECT exam FROM rosters WHERE exam=${exam} FOR UPDATE`)
      if ((await tx.execute(sql`SELECT 1 FROM answer_keys WHERE exam=${exam} LIMIT 1`)).rows.length) return true
      await tx.execute(sql`DELETE FROM absences WHERE exam=${exam} AND candidate=${candidate}`)
      return false
    })
    res.status(locked ? 409 : 200).json(locked ? { error: 'Attendance is locked once an answer key exists.' } : { absent: false })
  })
  routes.post('/uploads/:exam/:candidate/:sha/review', async (req, res) => {
    const p = locator.parse(req.params)
    const update = z.object({ answers: answers.optional(), reason: z.string().trim().min(5).max(300) }).parse(req.body)
    const outcome = await db.transaction(async tx => {
      const { rows: [upload] } = await tx.execute<Upload>(sql`SELECT ${uploadPath} FROM uploads
        WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} FOR UPDATE`)
      if (!upload || upload.state !== 'review') return 409
      if (update.answers) {
        if (upload.reason === 'Uploaded bytes do not match the declared fingerprint.') return 409
        const result = await tx.execute(sql`INSERT INTO sheets VALUES
          (${p.exam},${p.candidate},${p.sha},${sheetKey(p)},${valueJson(update.answers)}::jsonb,${update.reason})
          ON CONFLICT DO NOTHING RETURNING candidate`)
        if (!result.rows.length) return 409
      }
      await tx.execute(sql`UPDATE uploads SET state=${update.answers ? 'accepted' : 'duplicate'},
        reason=${update.reason} WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
      return 200
    })
    res.status(outcome).json(outcome === 200 ? { accepted: Boolean(update.answers) } : { error: 'This upload cannot be accepted for that candidate.' })
  })
  return routes
}

export function consumeRoster() {
  consume(rosterTopic, async body => {
    const { exam, seats } = z.object({ exam: examId, seats: z.array(z.object({ candidate: z.uuid(),
      shift: z.number().int().min(1).max(3), birthDate: z.iso.date() })).min(1).max(1500) }).parse(body)
    await db.transaction(async tx => {
      const { rows } = await tx.execute(sql`INSERT INTO rosters VALUES (${exam}) ON CONFLICT DO NOTHING RETURNING exam`)
      if (!rows.length) return
      await tx.execute(sql`INSERT INTO roster_seats SELECT ${exam}, candidate, shift, "birthDate"
        FROM jsonb_to_recordset(${valueJson(seats)}::jsonb) AS r(candidate uuid, shift int, "birthDate" date)`)
    })
  })
}
/** A cancelled centre moved these candidates, which can change their shift and so their paper. */
export function consumeRosterAmendments() {
  consume(rosterAmendedTopic, async body => {
    const { exam, seats } = z.object({ exam: examId, seats: z.array(z.object({ candidate: z.uuid(),
      shift: z.number().int().min(1).max(3) })).min(1).max(1500) }).parse(body)
    const { rows } = await db.execute(sql`SELECT 1 FROM rosters WHERE exam=${exam}`)
    if (!rows.length) throw new Error('Roster not frozen at the scan hub yet')
    // The admit card is the seating record, so the shift always follows it. A sheet that arrived for a moved candidate
    // (the cancel check raced an upload) was marked against the wrong paper, so it goes back to staff review.
    await db.transaction(async tx => {
      const { rows: moved } = await tx.execute<{ candidate: string }>(sql`UPDATE roster_seats r SET shift = m.shift
        FROM jsonb_to_recordset(${valueJson(seats)}::jsonb) AS m(candidate uuid, shift int)
        WHERE r.exam = ${exam} AND r.candidate = m.candidate AND r.shift <> m.shift RETURNING r.candidate`)
      const ids = moved.map(row => row.candidate)
      if (!ids.length) return
      await tx.execute(sql`DELETE FROM sheets WHERE exam=${exam} AND candidate IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`)
      const { rows: flagged } = await tx.execute(sql`UPDATE uploads SET state='review',
        reason='The centre was cancelled and this candidate moved shift. Check which paper they sat, then re-enter the marks.'
        WHERE exam=${exam} AND candidate IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) AND state IN ('uploading','queued','accepted') RETURNING candidate`)
      if (flagged.length) console.warn('roster amendment sent uploads to review', { exam, uploads: flagged.length })
    })
  })
}

export function consumeSheets() {
  consume(sheetTopic, async body => {
    const p = locator.parse(body)
    const { rows: [upload] } = await db.execute<Upload>(sql`SELECT ${uploadPath} FROM uploads
      WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
    if (!upload || upload.state !== 'queued') return
    const { rows } = await db.execute<{ object_key: string }>(sql`SELECT object_key FROM chunks
      WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} ORDER BY offset_bytes`)
    const bytes = Buffer.concat(await Promise.all(rows.map(row => get(row.object_key))))
    let reason = bytes.length === upload.size && hashBytes(bytes) === p.sha ? null : 'Uploaded bytes do not match the declared fingerprint.'
    let read: z.infer<typeof answers> | undefined
    if (!reason) {
      await put(sheetKey(p), bytes, 'image/png')
      try { read = readSheet(bytes) } catch (error) {
        reason = error instanceof Error ? error.message : 'The image could not be read.'
      }
    }
    await db.transaction(async tx => {
      const { rows: [current] } = await tx.execute<Upload>(sql`SELECT ${uploadPath} FROM uploads
        WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha} FOR UPDATE`)
      if (current.state !== 'queued') return
      if (read) {
        const { rows: canonical } = await tx.execute(sql`INSERT INTO sheets VALUES
          (${p.exam},${p.candidate},${p.sha},${sheetKey(p)},${valueJson(read)}::jsonb,NULL)
          ON CONFLICT DO NOTHING RETURNING candidate`)
        if (!canonical.length) reason = 'Another fingerprint already owns the scored sheet for this candidate.'
      }
      await tx.execute(sql`UPDATE uploads SET state=${reason ? 'review' : 'accepted'}, reason=${reason}
        WHERE exam=${p.exam} AND candidate=${p.candidate} AND sha=${p.sha}`)
    })
  }, { concurrency: 4 })
}
