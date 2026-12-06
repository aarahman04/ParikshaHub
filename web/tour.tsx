import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDownToLine, ArrowUpRight, Check, Landmark, RotateCcw, UserRound } from 'lucide-react'
import { AdmitCard } from './candidate'
import type { Card } from './candidate'
import { Brand, Message, centreName, demoToken, districtCodes, districts, number, pools, request, transition } from './shared'

type Role = 'candidate' | 'board'
type Step = { id: StepId; role: Role; title: string; real: string; action: string }
type StepId = 'apply' | 'pay' | 'close' | 'seats' | 'card' | 'exam' | 'mark' | 'result'

/** The eight stages of one exam, as the guided run and the home page describe them. */
export const tourSteps: Step[] = [
  { id: 'apply', role: 'candidate', title: 'Apply for the exam',
    real: 'Anyone who wants one of the posts fills in an application: their name, date of birth, three districts where they would like to sit the exam, and any help they need at the centre.',
    action: 'Fill in the form as yourself, or keep the example details, and submit it.' },
  { id: 'pay', role: 'candidate', title: 'Pay the ₹500 fee',
    real: 'An application only counts once the fee is paid. If a payment times out, the system checks with the bank instead of charging twice.',
    action: 'Pay with the practice payment system. No real money moves.' },
  { id: 'close', role: 'board', title: 'Close applications',
    real: 'On the closing date the exam board stops taking applications. Anyone who has not paid by then is dropped.',
    action: 'You are now the exam board. Close applications for this exam.' },
  { id: 'seats', role: 'board', title: 'Assign exam seats',
    real: 'Every candidate gets a seat at an exam centre. The system tries each person’s first district first, in the order they applied, and keeps ground-floor and scribe seats for the people who need them.',
    action: 'Assign seats to everyone who applied.' },
  { id: 'card', role: 'candidate', title: 'Get the admit card',
    real: 'Each candidate gets an admit card with their centre, shift and seat. Staff at the gate scan its QR code to check it is genuine and current.',
    action: 'Back as the candidate, fetch your admit card.' },
  { id: 'exam', role: 'board', title: 'Sit the exam and scan the sheets',
    real: 'Candidates answer 150 questions by filling in circles on a paper answer sheet. After the exam, the sheets are scanned and read by machine.',
    action: 'Scan everyone’s answer sheets. Example answers are already filled in for each candidate.' },
  { id: 'mark', role: 'board', title: 'Mark the answers',
    real: 'The board publishes the answer key and every sheet is marked: 1 mark for a right answer, minus a quarter for a wrong one, nothing for a blank. Each shift had a different paper, so scores are adjusted to be fair to compare.',
    action: 'Publish the answer key and show candidates their provisional scores.' },
  { id: 'result', role: 'board', title: 'Announce the final result',
    real: 'Candidates can object to an answer they think is wrong. The board then fixes the final key, and the top candidates, up to the number of posts, are selected.',
    action: 'Confirm the final key and announce who is selected for the 3 posts.' },
]
const vacancies = 3
const others = ['Farah Khan', 'Gopal Reddy', 'Hema Iyer', 'Imran Sheikh', 'Jaya Pillai']

type Session = { id: string; token: string }
type Score = { version: number; raw: number; correct: number; wrong: number; blank: number; normalised: number; rank: number; selected: boolean }
type Outcomes = { apply?: { id: string; token: string; code: string }; pay?: { reference: string }; close?: { expected: number }
  seats?: Card; card?: Card; exam?: { sheets: number }; mark?: Score; result?: Score }
type Tour = { cycle: string; step: number; name: string; keys: string[]; session?: Session; outcomes: Outcomes }

const storageKey = 'pariksha-tour'
const newTour = (): Tour => ({ cycle: `tour-${Math.random().toString(36).slice(2, 8)}`, step: 0, name: '',
  keys: Array.from({ length: others.length + 1 }, () => crypto.randomUUID()), outcomes: {} })
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const op = (path: string, method = 'GET', body?: object) => request(path, { method, body, token: demoToken })

async function poll<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, tries = 90): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const value = await read().catch(() => undefined)
    if (value !== undefined && done(value)) return value
    await wait(500)
  }
  throw new Error(`${what} is taking longer than usual. Press the button again to keep waiting.`)
}

export function Tour() {
  const [tour, setTour] = useState<Tour>(() => {
    const saved = sessionStorage.getItem(storageKey)
    return saved ? JSON.parse(saved) : newTour()
  })
  const [viewing, setViewing] = useState(tour.step)
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const save = (next: Tour) => { sessionStorage.setItem(storageKey, JSON.stringify(next)); setTour(next) }
  const { cycle, session } = tour
  const me = (path: string, method = 'GET', body?: object) => request(path, { method, body, token: session?.token })
  const finished = tour.step >= tourSteps.length

  function go(index: number) {
    if (index === viewing) return
    transition(() => { setViewing(index); setError('') }, index > viewing ? 'forward' : 'back')
    window.scrollTo({ top: 0 })
  }
  function restart() {
    const fresh = newTour()
    sessionStorage.setItem(storageKey, JSON.stringify(fresh))
    transition(() => { setTour(fresh); setViewing(0); setError('') }, 'back')
  }

  async function release(version: number) {
    const path = `results/cycles/${cycle}/publications`
    let state = await poll('Preparing the result', () => op(path), r => r.publications.some((p: { version: number }) => p.version === version))
    const item = state.publications.find((p: { version: number }) => p.version === version)
    if (!item.published) {
      state = await op(path)
      const at = item.releaseAt ?? new Date((Math.floor(new Date(state.now).getTime() / 60000) + 1) * 60000).toISOString()
      if (!item.releaseAt) await op(`${path}/${version}`, 'PUT', { releaseAt: at })
      await op(`results/cycles/${cycle}/clock`, 'PUT', { value: at }).catch(() => {})
    }
    return poll('Publishing the result', () => me(`results/candidates/${session!.id}/results/${cycle}`), (r: Score) => r.version === version) as Promise<Score>
  }
  async function score(version: number, kind: 'provisional' | 'final', reason: string) {
    await op(`scan/cycles/${cycle}/keys`, 'PUT', { version, kind, reason, vacancies })
    await poll('Marking the sheets', () => op(`scan/cycles/${cycle}/scoring`),
      r => r.runs.some((run: { version: number; finishedAt: string | null }) => run.version === version && run.finishedAt))
    return release(version)
  }

  const actions: Record<StepId, () => Promise<Partial<Tour>>> = {
    async apply() {
      const value = new FormData(form.current!)
      const name = String(value.get('name')).trim()
      const preferences = [1, 2, 3].map(rank => String(value.get(`district${rank}`)))
      if (new Set(preferences).size !== 3) throw new Error('Choose three different districts.')
      const mine = await request('intake/enrolments', { method: 'POST', body: { exam: cycle, preferences,
        needs: Number(value.has('ground')), waived: false, profile: { name, birthDate: value.get('birth') }, requestKey: tour.keys[0] } })
      setPending('Other people are applying too…')
      for (const [index, other] of others.entries()) {
        const person = await request('intake/enrolments', { method: 'POST', body: { exam: cycle,
          preferences: [0, 1, 2].map(step => districtCodes[(index + step) % 3]), needs: 0, waived: false,
          profile: { name: other, birthDate: `199${index}-0${index + 1}-15` }, requestKey: tour.keys[index + 1] } })
        await request(`intake/applications/${person.id}/pay`, { method: 'POST', body: {}, token: person.token })
      }
      return { name, session: { id: mine.id, token: mine.token }, outcomes: { apply: { id: mine.id, token: mine.token, code: mine.token } } }
    },
    async pay() {
      const receipt = await me(`intake/applications/${session!.id}/pay`, 'POST', {})
      return { outcomes: { pay: { reference: receipt.reference } } }
    },
    async close() {
      const closed = await op(`intake/cycles/${cycle}/close`, 'POST')
      return { outcomes: { close: { expected: closed.expected } } }
    },
    async seats() {
      const roster = await poll('Collecting the paid applications', () => op(`exam/cycles/${cycle}/roster`),
        r => r.closed && r.eligible === r.expected)
      if (!roster.runId) {
        const id = crypto.randomUUID()
        await op('exam/allocation-runs', 'POST', { id, exam: cycle, expectedCount: roster.eligible, pools })
        const run = await poll('Working out the seating', () => op(`exam/allocation-runs/${id}`), r => Boolean(r.digest))
        if (run.waitingCount) throw new Error(`${run.waitingCount} candidates could not be given a suitable seat.`)
        await op(`exam/allocation-runs/${id}/activate`, 'POST')
      }
      const card = await poll('Recording your seat', () => me(`exam/candidates/${session!.id}/card`), (c: Card) => Boolean(c.centre))
      return { outcomes: { seats: card } }
    },
    async card() {
      const card = await poll('Printing your admit card', () => me(`exam/candidates/${session!.id}/card`), (c: Card) => c.state === 'ready')
      return { outcomes: { card } }
    },
    async exam() {
      const hub = await poll('Opening the scanning centre', () => op(`scan/cycles/${cycle}/scans`), r => r.expected > 0)
      for (const seat of hub.missing as { candidate: string; shift: number }[]) {
        const image = await op('scan/fixture-sheet', 'POST', { candidate: seat.candidate, shift: seat.shift })
        const upload = `scan/uploads/${cycle}/${seat.candidate}/${image.sha}`
        await op(upload, 'PUT', { size: image.size })
        await op(`${upload}/chunks/0`, 'PUT', { data: image.data })
        await op(`${upload}/complete`, 'POST')
      }
      setPending('Reading the marks on each sheet…')
      const done = await poll('Reading the sheets', () => op(`scan/cycles/${cycle}/scans`), r => r.accepted === r.expected)
      return { outcomes: { exam: { sheets: done.accepted } } }
    },
    async mark() {
      return { outcomes: { mark: await score(1, 'provisional', 'Answer key published after the exam') } }
    },
    async result() {
      return { outcomes: { result: await score(2, 'final', 'Final key after reviewing objections') } }
    },
  }
  const waiting: Record<StepId, string> = { apply: 'Submitting your application…', pay: 'Contacting the payment system…',
    close: 'Closing applications…', seats: 'Assigning seats…', card: 'Printing your admit card…', exam: 'Scanning answer sheets…',
    mark: 'Marking every sheet…', result: 'Marking against the final key and publishing…' }

  async function run(step: Step) {
    setError(''); setPending(waiting[step.id])
    try {
      const update = await actions[step.id]()
      save({ ...tour, ...update, outcomes: { ...tour.outcomes, ...update.outcomes }, step: Math.max(tour.step, tourSteps.indexOf(step) + 1) })
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.')
    } finally { setPending('') }
  }
  async function download() {
    const response = await fetch(`/api/exam/candidates/${session!.id}/card.pdf`, { headers: { Authorization: `Bearer ${session!.token}` } })
    if (!response.ok) { setError('The PDF is not ready yet.'); return }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(await response.blob())
    link.download = 'ParikshaHub-admit-card.pdf'
    link.click()
  }
  function explore(where: 'candidate' | 'board') {
    if (where === 'candidate') sessionStorage.setItem('pariksha-candidate', JSON.stringify(session))
    else { sessionStorage.setItem('pariksha-board', demoToken); sessionStorage.setItem('pariksha-cycle', cycle) }
    location.href = where === 'candidate' ? '/candidate' : '/board'
  }

  const step = tourSteps[viewing]
  const outcome = step && tour.outcomes[step.id]
  const o = tour.outcomes

  return <div className="public-shell tour">
    <header className="public-header"><Brand/>
      <div className="inline-actions"><span className="hint">Practice exam <span className="mono">{cycle}</span></span>
        <button className="button ghost small" onClick={restart}><RotateCcw size={15}/> Start over</button></div></header>
    <main className="tour-layout">
      <nav className="tour-rail" aria-label="Steps">
        <p className="rail-title">One candidate’s journey</p>
        <ol>{tourSteps.map((item, index) => {
          const reached = index <= tour.step
          return <li key={item.id}><button disabled={!reached} onClick={() => go(index)} aria-current={index === viewing ? 'step' : undefined}
            className={index === viewing ? 'active' : ''}>
            <span className={`bubble small${index < tour.step ? ' filled' : ''}${index === tour.step ? ' current' : ''}`} aria-hidden="true"><span>{index + 1}</span></span>
            <span className="bubble-text"><b>{item.title}</b><small>{item.role === 'candidate' ? 'Candidate' : 'Exam board'}</small></span></button></li>
        })}
          <li><button disabled={!finished} onClick={() => go(tourSteps.length)} className={viewing === tourSteps.length ? 'active' : ''}>
            <span className={`bubble small${finished ? ' filled' : ''}`} aria-hidden="true"><span><Check size={13}/></span></span>
            <span className="bubble-text"><b>Look around</b><small>Both apps, with your data</small></span></button></li></ol>
      </nav>

      <section className="tour-stage stage" key={viewing}>
        {step ? <>
          <p className={`role-tag ${step.role}`}>{step.role === 'candidate' ? <UserRound size={15}/> : <Landmark size={15}/>}
            {step.role === 'candidate' ? 'You are the candidate' : 'You are the exam board'}<span>Step {viewing + 1} of {tourSteps.length}</span></p>
          <h1>{step.title}</h1>
          <p className="tour-real">{step.real}</p>

          {!outcome ? <div className="tour-box">
            <h2>Your turn</h2><p>{step.action}</p>
            {step.id === 'apply' && <form ref={form} className="tour-form" onSubmit={event => { event.preventDefault(); void run(step) }}>
              <label>Full name<input name="name" required minLength={2} maxLength={80} defaultValue="Asha Verma"/></label>
              <label>Date of birth<input name="birth" type="date" required defaultValue="1998-06-14" min="1920-01-01" max="2010-01-01"/></label>
              <fieldset><legend>Where would you like to sit the exam? First choice first.</legend><div className="district-inputs">
                {districtCodes.map((_, rank) => <label key={rank}>Choice {rank + 1}<select name={`district${rank + 1}`} defaultValue={districtCodes[rank]}>
                  {districts.map((label, index) => <option key={label} value={districtCodes[index]}>{label}</option>)}</select></label>)}</div></fieldset>
              <label className="checkbox"><input type="checkbox" name="ground"/> I need a ground-floor seat</label>
              <button className="button primary" disabled={Boolean(pending)}>Submit application</button></form>}
            {step.id !== 'apply' && <button className="button primary" disabled={Boolean(pending)} onClick={() => void run(step)}>{({
              pay: 'Pay ₹500', close: 'Close applications', seats: 'Assign seats', card: 'Get my admit card', exam: 'Scan the answer sheets',
              mark: 'Publish the answer key', result: 'Announce the final result' } as Record<string, string>)[step.id]}</button>}
            <Message pending={pending} error={error}/>
          </div> : <div className="tour-box done">
            <h2>What happened</h2>
            {step.id === 'apply' && o.apply && <>
              <p>Your application is in. You were given an access code: it is the only way back into your application, like a password.</p>
              <p className="code-line mono">{o.apply.code}</p>
              <p>{others.length} other people applied and paid as well, so you are not alone in this exam.</p></>}
            {step.id === 'pay' && o.pay && <><p>Payment received. Your application now counts.</p>
              <Fact label="Payment reference" value={o.pay.reference} mono/></>}
            {step.id === 'close' && o.close && <><p>Applications are closed. {o.close.expected} paid applications go forward to the exam, including yours.</p></>}
            {step.id === 'seats' && o.seats && <><p>You have a seat. The other {others.length} candidates were seated too, by district choice and in the order they applied.</p>
              <div className="facts"><Fact label="Centre" value={centreName(o.seats.centre)}/><Fact label="Shift" value={String(o.seats.shift)}/><Fact label="Seat" value={String(o.seats.seat)}/></div></>}
            {step.id === 'card' && o.card && <><AdmitCard card={o.card} name={tour.name} id={session!.id}/>
              <div className="inline-actions"><button className="button secondary" onClick={() => void download()}><ArrowDownToLine size={16}/> Download the PDF</button>
                <a className="button ghost" href={`/verify/${o.card.token}`} target="_blank" rel="noreferrer">Check the QR code <ArrowUpRight size={15}/></a></div></>}
            {step.id === 'exam' && o.exam && <p>All {o.exam.sheets} answer sheets were scanned and read, including yours. Nothing is marked yet: that needs the answer key.</p>}
            {(step.id === 'mark' || step.id === 'result') && (step.id === 'mark' ? o.mark : o.result) && <ScoreView score={(step.id === 'mark' ? o.mark : o.result)!}
              total={o.close?.expected ?? others.length + 1} final={step.id === 'result'}/>}
            <div className="inline-actions next-row"><button className="button primary" onClick={() => go(viewing + 1)}>
              {viewing + 1 < tourSteps.length ? `Next: ${tourSteps[viewing + 1].title.toLowerCase()}` : 'See what to explore next'}</button></div>
          </div>}
        </> : <>
          <p className="role-tag board"><Check size={15}/> Finished</p>
          <h1>That was the whole exam</h1>
          <p className="tour-real">You applied, paid, got a seat and an admit card, sat the paper, and saw your marks and the final result. The real system does the same for hundreds of thousands of people at once. Everything you did is saved in the two apps below.</p>
          <div className="doors">
            <article className="door"><UserRound size={22}/><h2>Candidate portal</h2>
              <p>See your application the way a candidate does: fee, admit card, result with what changed between revisions, and the result notices sent to you.</p>
              <button className="button primary" onClick={() => explore('candidate')}>Open it as {tour.name || 'yourself'}</button></article>
            <article className="door"><Landmark size={22}/><h2>Board workspace</h2>
              <p>See this exam the way the board does: every applicant, seat, sheet, score and publication, with a note on each page saying what to do there.</p>
              <button className="button secondary" onClick={() => explore('board')}>Open the board for this exam</button></article>
          </div>
          <button className="button ghost" onClick={restart}><RotateCcw size={15}/> Run a new exam</button>
        </>}
      </section>
    </main>
  </div>
}

function Fact({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return <div className="fact"><span>{label}</span><b className={mono ? 'mono' : undefined}>{value}</b></div>
}

function ScoreView({ score, total, final }: { score: Score; total: number; final: boolean }) {
  return <>
    {final ? <p className={`verdict ${score.selected ? 'good' : ''}`}>{score.selected ? `You are selected. You ranked ${score.rank} of ${total}, inside the ${vacancies} posts.` :
      `Not selected this time. You ranked ${score.rank} of ${total}, and only the top ${vacancies} are selected.`}</p> :
      <p>Your provisional score is out. It can still change if the board corrects the answer key after objections.</p>}
    <div className="facts"><Fact label="Marks out of 150" value={score.raw.toFixed(2)}/><Fact label="Right" value={number(score.correct)}/>
      <Fact label="Wrong" value={number(score.wrong)}/><Fact label="Blank" value={number(score.blank)}/>
      <Fact label="Adjusted score" value={score.normalised.toFixed(2)}/><Fact label="Rank" value={`${score.rank} of ${total}`}/></div>
    {final && <p className="hint">The final key accepted a second answer for three questions and dropped one, so marks may differ from the provisional score.</p>}
  </>
}
