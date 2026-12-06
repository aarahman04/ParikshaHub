// Candidate run: the exam board's steps happen by themselves, with a visible countdown, so the tester stays in the portal.
import { useEffect, useRef, useState } from 'react'
import { apply, board, freeze, marks, releaseNow, samples, upload } from './demo'

export type Pilot = { stage: string; text: string; seconds?: number; error?: string }
type Snapshot = { intake?: any; roster?: any; scans?: any; scoring?: any; release?: any; key?: any }
const windowSeconds = 60
const manualKey = (exam: string) => `pariksha-manual:${exam}`
export const isManual = (exam: string) => localStorage.getItem(manualKey(exam)) === '1'
export const setManual = (exam: string, manual: boolean) => manual ? localStorage.setItem(manualKey(exam), '1') : localStorage.removeItem(manualKey(exam))
const hash = (value: string) => [...value].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7)

export function useAutopilot(input: { exam?: string; id: string; preferences?: string[]; feeSettled: boolean; lapsed: boolean;
  shift?: number; cardReady: boolean; enabled: boolean }) {
  const [pilot, setPilot] = useState<Pilot>({ stage: 'idle', text: '' })
  const due = useRef(new Map<string, number>())
  const working = useRef(false)
  const latest = useRef(input)
  latest.current = input

  useEffect(() => {
    if (!input.exam || !input.enabled) return
    const exam = input.exam
    let live = true
    due.current = new Map()
    // Wait `seconds` the first time a stage is seen, showing the countdown, then run `task` once.
    async function after(stage: string, seconds: number, text: string, task: () => Promise<unknown>) {
      const at = due.current.get(stage) ?? Date.now() + seconds * 1000
      due.current.set(stage, at)
      const left = Math.ceil((at - Date.now()) / 1000)
      if (left > 0) { setPilot({ stage, text, seconds: left }); return }
      setPilot({ stage, text })
      await task()
    }
    async function read(): Promise<Snapshot> {
      const base = `cycles/${exam}`
      const parts = await Promise.allSettled([board(`intake/${base}/applications`), board(`exam/${base}/roster`), board(`scan/${base}/scans`),
        board(`scan/${base}/scoring`), board(`results/${base}/publications`), board(`scan/${base}/keys/latest`)])
      const [intake, roster, scans, scoring, release, key] = parts.map(item => item.status === 'fulfilled' ? item.value : undefined)
      return { intake, roster, scans, scoring, release, key }
    }
    async function step() {
      const now = latest.current
      if (!now.feeSettled) {
        setPilot({ stage: 'fee', text: now.lapsed ? 'This application lapsed, so it stops here. Press Start over to try again.' : 'Pay the fee to continue. Everything after that runs by itself.' })
        return
      }
      const { intake, roster, scans, scoring, release, key } = await read()
      if (!intake) return
      if (!intake.closed) {
        if (intake.submitted < 4 && !localStorage.getItem(`pariksha-classmates:${exam}`)) {
          setPilot({ stage: 'classmates', text: 'Five made-up applicants are applying alongside you, so the exam has a ranking.' })
          // Only remembered once all five are in: a failure part-way is retried on the next tick with fresh people.
          await apply(exam, samples(5, intake.submitted).map(person => ({ ...person, pay: 'paid' as const })), now.preferences)
          localStorage.setItem(`pariksha-classmates:${exam}`, '1')
          return
        }
        return after('close', 6, 'The board closes applications', () => board(`intake/cycles/${exam}/close`, 'POST', { lapseUnpaid: true }))
      }
      if (!roster?.runId) return after('freeze', 3, 'The board assigns seats to everyone', () => freeze(exam))
      if (roster.ready < roster.eligible) { setPilot({ stage: 'cards', text: `Admit cards are being printed: ${roster.ready} of ${roster.eligible} ready.` }); return }
      const mine = scans?.missing?.find((seat: { candidate: string }) => seat.candidate === now.id)
      if (mine) { setPilot({ stage: 'exam', text: 'Exam day. Open the Exam tab, mark your answers and hand in your sheet.' }); return }
      if (scans?.missing?.length) {
        return after('others', 2, 'The other candidates hand in their sheets', async () => {
          for (const seat of scans.missing as { candidate: string; shift: number }[]) {
            const h = hash(seat.candidate)
            await upload(exam, seat.candidate, seat.shift, marks(seat.shift, 60 + h % 80, h % 30))
          }
        })
      }
      const runs = scoring?.runs ?? []
      const first = runs.find((run: { version: number }) => run.version === 1)
      const second = runs.find((run: { version: number }) => run.version === 2)
      const vacancies = Math.max(1, Math.floor((roster.eligible ?? 2) / 2))
      if (!first) {
        if (!scans?.accepted || scans.queued) { setPilot({ stage: 'reading', text: 'The scanner is reading the answer sheets.' }); return }
        return after('key1', 4, 'The board publishes the provisional answer key and marks every sheet', () =>
          board(`scan/cycles/${exam}/keys`, 'PUT', { version: 1, kind: 'provisional', reason: 'Provisional key after the exam', vacancies }))
      }
      if (!first.finishedAt) { setPilot({ stage: 'marking', text: `Marking: ${first.scored} of ${first.expectedCount} sheets.` }); return }
      const pub = (version: number) => release?.publications?.find((item: { version: number }) => item.version === version)
      if (!pub(1)?.published) {
        if (!pub(1)) { setPilot({ stage: 'snapshot', text: 'Preparing the provisional result.' }); return }
        return after('release1', 3, 'The board releases the provisional result', () => releaseNow(exam, 1))
      }
      if (!second) {
        const objections: { id: string; question: number; state: string }[] = scoring?.objections ?? []
        const opened = Number(localStorage.getItem(`pariksha-window:${exam}`) ?? 0) || Date.now()
        localStorage.setItem(`pariksha-window:${exam}`, String(opened))
        const left = Math.ceil((opened + windowSeconds * 1000 - Date.now()) / 1000)
        if (left > 0 && !localStorage.getItem(`pariksha-window-closed:${exam}`)) {
          setPilot({ stage: 'objections', text: 'Your provisional result is out. You can object to any answer on the Objections tab (₹100, refunded if upheld). The objection window closes', seconds: left })
          return
        }
        const filed = objections.filter(item => item.state === 'filed')
        if (filed.length) return after('decide', 2, 'The board reviews the objections and upholds them', async () => {
          for (const item of filed) await board(`scan/objections/${item.id}/decision`, 'POST', { uphold: true })
        })
        if (objections.some(item => ['pending', 'refund-pending'].includes(item.state))) {
          setPilot({ stage: 'refunds', text: 'Refunding the ₹100 objection fees.' }); return
        }
        const upheld = [...new Set(objections.filter(item => item.state === 'upheld').map(item => item.question))].sort((a, b) => a - b)
        return after('key2', 3, 'The board publishes the final answer key', async () => {
          const papers = structuredClone(key.papers)
          for (const question of upheld) for (const shift of ['1', '2', '3']) papers[shift][question - 1] = []
          await board(`scan/cycles/${exam}/keys`, 'PUT', { version: 2, kind: 'final', vacancies, papers,
            reason: upheld.length ? `Final key. Objections upheld: question ${upheld.join(', ')} dropped.` : 'Final key. No objections were upheld.' })
        })
      }
      if (!second.finishedAt) { setPilot({ stage: 'marking', text: `Marking against the final key: ${second.scored} of ${second.expectedCount} sheets.` }); return }
      if (!pub(2)?.published) {
        if (!pub(2)) { setPilot({ stage: 'snapshot', text: 'Preparing the final result.' }); return }
        return after('release2', 3, 'The board releases the final result', () => releaseNow(exam, 2))
      }
      setPilot({ stage: 'done', text: 'The final result is out. See the Result and Notices tabs.' })
    }
    async function tick() {
      if (working.current || !live) return
      working.current = true
      try { await step() } catch (error) {
        setPilot(current => ({ ...current, error: error instanceof Error ? error.message : 'A board step failed. Retrying.' }))
      } finally { working.current = false }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1000)
    return () => { live = false; clearInterval(timer) }
  }, [input.exam, input.enabled, input.id])

  return {
    pilot,
    closeWindow: () => input.exam && localStorage.setItem(`pariksha-window-closed:${input.exam}`, '1'),
    handIn: (answers: (string | null)[]) => {
      if (!input.exam || !input.shift) throw new Error('Your seat is not assigned yet.')
      return upload(input.exam, input.id, input.shift, answers)
    },
  }
}
