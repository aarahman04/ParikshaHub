// Board actions a demo run can perform by itself, so a tester can stay in one app.
// They use the local demo operator code, which the board's "Open the local demo" button already hands to any browser.
import { demoToken, pools, request } from './shared'

export const board = (path: string, method = 'GET', body?: object) => request(path, { method, body, token: demoToken })
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type Person = { id: string; token: string; name: string; exam: string }
export function remember(person: Person) {
  const people: Person[] = (() => { try { return JSON.parse(localStorage.getItem('pariksha-people') ?? '[]') } catch { return [] } })()
  localStorage.setItem('pariksha-people', JSON.stringify([person, ...people.filter(item => item.id !== person.id)].slice(0, 40)))
}

/** Files an objection as the first remembered applicant of this exam, as if they had used their own portal. */
export async function object(exam: string, question: number, reason: string) {
  const people: Person[] = (() => { try { return JSON.parse(localStorage.getItem('pariksha-people') ?? '[]') } catch { return [] } })()
  // Only seated applicants may object, so skip anyone who lapsed unpaid.
  const { candidates } = await board(`exam/cycles/${exam}/roster`) as { candidates: { id: string }[] }
  const person = people.find(item => item.exam === exam && candidates.some(seat => seat.id === item.id))
  if (!person) throw new Error('No seated applicant of this exam was created in this browser. Object from the candidate portal instead.')
  await request(`scan/candidates/${person.id}/objections`, { method: 'POST', token: person.token, body: { exam, id: crypto.randomUUID(), question, reason } })
  return person.name
}

const names = ['Aditi Sharma', 'Bhavesh Patel', 'Chitra Nair', 'Deepak Yadav', 'Esha Gupta', 'Farhan Ali', 'Gauri Kulkarni',
  'Harish Reddy', 'Ishita Bose', 'Jatin Mehra']
export type Sample = { name: string; birthDate: string; needs: number; pay: 'paid' | 'pending' | 'unpaid' }
/** Made-up applicants. They share one first district, so they sit one shift and raw marks decide their order. */
export function samples(count: number, offset = 0): Sample[] {
  return Array.from({ length: count }, (_, i) => {
    const n = (i + offset) % names.length
    return { name: names[n], birthDate: `199${n % 10}-0${1 + (n % 9)}-1${n % 10}`, needs: i === 1 ? 1 : i === 2 ? 2 : 0,
      pay: i === count - 1 && count > 4 ? 'unpaid' : i === count - 2 && count > 4 ? 'pending' : 'paid' }
  })
}
export async function apply(exam: string, people: Sample[], preferences = ['NANDIPUR', 'VELAGIRI', 'KAVERI']) {
  for (const person of people) {
    const created = await request('intake/enrolments', { method: 'POST', body: { exam, preferences, needs: person.needs, waived: false,
      profile: { name: person.name, birthDate: person.birthDate } } })
    remember({ id: created.id, token: created.token, name: person.name, exam })
    if (person.pay !== 'unpaid') await request(`intake/applications/${created.id}/pay`, { method: 'POST', token: created.token,
      body: person.pay === 'pending' ? { timeout: true } : {} })
  }
}

/** A stable allocation run id per cycle, so two tabs running the demo create one run, not two. */
async function runId(exam: string) {
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`demo-run/${exam}`)))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
/** Waits for eligibility to sync after intake closes, then drafts and activates seating. */
export async function freeze(exam: string) {
  let roster: { closed: boolean; eligible: number; expected: number | null; runId: string | null } | undefined
  for (let i = 0; i < 60; i++) {
    roster = await board(`exam/cycles/${exam}/roster`)
    if (roster?.runId) return
    if (roster?.closed && roster.eligible === roster.expected) break
    await wait(500)
  }
  if (!roster?.closed || roster.eligible !== roster.expected) throw new Error('Eligibility is still syncing. It retries in a moment.')
  const id = await runId(exam)
  // The run id is stable per cycle, so a second tab or a retry gets "already exists"; any other failure is real.
  const created = await board('exam/allocation-runs', 'POST', { id, exam, expectedCount: roster.eligible, pools }).catch((error: Error) => error)
  if (created instanceof Error && !(await board(`exam/allocation-runs/${id}`).catch(() => undefined))) throw created
  for (let i = 0; i < 60; i++) {
    const run = await board(`exam/allocation-runs/${id}`).catch(() => undefined)
    if (run?.digest) {
      if (run.waitingCount) throw new Error(`${run.waitingCount} people could not be given a compatible seat.`)
      const activated = await board(`exam/allocation-runs/${id}/activate`, 'POST').catch((error: Error) => error)
      if (activated instanceof Error && !(await board(`exam/cycles/${exam}/roster`))?.runId) throw activated
      return
    }
    await wait(500)
  }
  throw new Error('The allocation worker is still preparing the seating plan.')
}

const options = ['A', 'B', 'C', 'D']
/** Sample marks: questions in order, `right` matching the sample key for the shift, then `wrong`, then blanks. */
export function marks(shift: number, right: number, wrong: number) {
  return Array.from({ length: 150 }, (_, i) => {
    const key = options[(i + shift - 1) % 4]
    return i < right ? key : i < right + wrong ? options[(options.indexOf(key) + 1) % 4] : null
  })
}
export async function upload(exam: string, candidate: string, shift: number, answers: (string | null)[]) {
  const image = await board('scan/fixture-sheet', 'POST', { candidate, shift, answers })
  const path = `scan/uploads/${exam}/${candidate}/${image.sha}`
  await board(path, 'PUT', { size: image.size })
  await board(`${path}/chunks/0`, 'PUT', { data: image.data })
  await board(`${path}/complete`, 'POST')
}
/** Releases a scored revision at the next minute of the cycle's demo clock, then moves that clock to it. */
export async function releaseNow(exam: string, version: number) {
  const { now } = await board(`results/cycles/${exam}/publications`)
  const releaseAt = new Date((Math.floor(new Date(now).getTime() / 60000) + 1) * 60000).toISOString()
  await board(`results/cycles/${exam}/publications/${version}`, 'PUT', { releaseAt })
  await board(`results/cycles/${exam}/clock`, 'PUT', { value: releaseAt })
}
