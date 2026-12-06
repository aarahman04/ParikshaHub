import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import QRCode from 'qrcode'
import { ArrowDownToLine, ArrowUpRight, BadgeCheck, BellRing, CalendarClock, Copy, CreditCard, FileClock, ImagePlus,
  Clock3, LogOut, MessageSquareWarning, ShieldAlert, ShieldCheck, Ticket } from 'lucide-react'
import { Brand, Bubbles, Message, SheetArt, Status, Toast, centreName, dateTime, districtCodes, districts, request, transition } from './shared'
import type { Activity } from './shared'
import { isManual, setManual, useAutopilot } from './autopilot'
import { marks as sampleMarks } from './demo'
import { handOverSheet } from './sheet'

type Session = { id: string; token: string }
type Application = { exam: string; preferences?: string[]; profile: { name: string }; reference: string | null; waived: boolean; lapsed: boolean; lateRefund?: boolean; paymentPending?: boolean }
type Person = Session & { name: string; exam: string }
// Everyone who applied or signed in from this browser, so a tester can switch between people.
const readPeople = (): Person[] => { try { return JSON.parse(localStorage.getItem('pariksha-people') ?? '[]') } catch { return [] } }
function rememberPerson(person: Person) {
  const people = readPeople().filter(item => item.id !== person.id)
  localStorage.setItem('pariksha-people', JSON.stringify([person, ...people].slice(0, 30)))
}
async function pngBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
}
/** Any image the browser can open, redrawn as a PNG no larger than 700 × 700, the size the card service accepts. */
async function photoPng(file: File) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('That file is not an image this browser can open.') })
  // Shrink until the PNG fits the 450 KB upload limit; detailed photos compress poorly as PNG.
  for (const side of [700, 520, 400, 300, 220]) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (blob && blob.size <= 440000) return blob
  }
  throw new Error('This photo could not be made small enough. Use a simpler image.')
}
/** Draws a plain PNG portrait with the person's initials, for testers without a photo to hand. */
function initialsPhoto(name: string) {
  const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 280
  const ctx = canvas.getContext('2d')!
  const hue = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360
  ctx.fillStyle = `hsl(${hue} 35% 88%)`; ctx.fillRect(0, 0, 240, 280)
  ctx.fillStyle = `hsl(${hue} 40% 32%)`; ctx.font = 'bold 96px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase(), 120, 140)
  return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not draw a photo.')), 'image/png'))
}
export type Card = { state: string; token?: string; centre?: string; shift?: number; seat?: string; relocated?: { centre: string; reason: string } | null }
type Result = { version: number; kind: string; current: boolean; reason: string; publishedAt: string; raw: number;
  normalised: number; rank: number; selected: boolean; method: string; sha: string; correct: number; wrong: number; blank: number;
  candidates: number; selectedCount: number; cutoff: number | null;
  differences: { question: number; before: string[]; after: string[]; delta: number }[];
  history: { version: number; kind: string; publishedAt: string }[] }
type Notice = { channel: string; state: string; version: number }
type Key = { version: number; kind: string }
type Objection = { id: string; question: number; reason: string; state: string }
// ?start=1 (from the home page) opens a clean application form, whoever was signed in before.
const starting = new URLSearchParams(location.search).has('start')
if (starting) {
  sessionStorage.removeItem('pariksha-candidate')
  // A reload must not start over again, so keep only the cycle in the address.
  const cycleParam = new URLSearchParams(location.search).get('cycle')
  history.replaceState(null, '', cycleParam ? `/candidate?cycle=${encodeURIComponent(cycleParam)}` : '/candidate')
}
const saved = sessionStorage.getItem('pariksha-candidate')
const initialSession: Session | null = saved ? JSON.parse(saved) : null
const queryCycle = new URLSearchParams(location.search).get('cycle')
const validCycle = queryCycle && /^[a-z][a-z0-9-]{1,39}$/.test(queryCycle) ? queryCycle : undefined
// Each candidate run gets its own exam cycle, because a cycle's board steps run once.
const freshCycle = () => `run-${Math.random().toString(36).slice(2, 7)}`
const tabs = [
  { id: 'home', label: 'Overview' }, { id: 'card', label: 'Admit card' }, { id: 'exam', label: 'Exam' }, { id: 'result', label: 'Result' },
  { id: 'objections', label: 'Objections' }, { id: 'notices', label: 'Notices' },
] as const
type Tab = typeof tabs[number]['id']
const tabIndex = (id: Tab) => tabs.findIndex(item => item.id === id)

export function Candidate() {
  const [session, setSession] = useState<Session | null>(initialSession)
  const [app, setApp] = useState<Application | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [key, setKey] = useState<Key | null>(null)
  const [notices, setNotices] = useState<Notice[]>([])
  const [objections, setObjections] = useState<Objection[]>([])
  const [revision, setRevision] = useState<number | undefined>()
  const [mode, setMode] = useState<'sign-in' | 'apply'>(starting ? 'apply' : 'sign-in')
  const [tab, setTab] = useState<Tab>('home')
  const [access, setAccess] = useState('')
  const [newCode, setNewCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [activity, setActivity] = useState<Activity>({})
  const [statusError, setStatusError] = useState('')
  const [photo, setPhoto] = useState<File>()
  const [question, setQuestion] = useState(1)
  const [claim, setClaim] = useState('')
  // One key per filled form, so a double submit or a retry returns the same application.
  const enrolKey = useRef(crypto.randomUUID())
  const [formCycle, setFormCycle] = useState(validCycle ?? freshCycle())
  const [right, setRight] = useState(110)
  const [wrong, setWrong] = useState(20)
  const [sheet, setSheet] = useState('')
  const [, setFlip] = useState(0)
  const [photoVersion, setPhotoVersion] = useState(0)
  // The newest released result version seen for this person; a higher one moves the page to the Result tab.
  const seen = useRef<{ id: string; version: number }>(undefined)
  const busy = Boolean(activity.pending)

  const [people, setPeople] = useState<Person[]>(readPeople)
  const [checkout, setCheckout] = useState(false)
  function login(value: Session) {
    sessionStorage.setItem('pariksha-candidate', JSON.stringify(value))
    transition(() => {
      setApp(null); setCard(null); setResult(null); setKey(null); setNotices([]); setObjections([]); setRevision(undefined); setTab('home')
      setSession(value); setPeople(readPeople())
    }, 'forward')
  }
  const signed = (path: string, method = 'GET', body?: object) => request(path, { method, body, token: session?.token })
  async function act(pending: string, success: string, work: () => Promise<unknown>) {
    setActivity({ pending })
    try {
      await work()
      setActivity({ text: success })
    } catch (error) { setActivity({ error: error instanceof Error ? error.message : 'The request could not be completed.' }) }
  }
  function open(next: Tab) {
    if (next === tab) return
    transition(() => setTab(next), tabIndex(next) > tabIndex(tab) ? 'forward' : 'back')
  }
  function switchMode(next: 'sign-in' | 'apply') {
    if (next === mode) return
    transition(() => { setMode(next); setActivity({}) }, next === 'apply' ? 'forward' : 'back')
  }

  useEffect(() => {
    if (!session) return
    let cancelled = false
    async function read() {
      if (!session) return
      const token = session.token
      const id = session.id
      try {
        const application = await request(`intake/applications/${id}`, { token }) as Application
        if (cancelled) return
        setApp(application)
        rememberPerson({ ...session, name: application.profile?.name ?? 'Unnamed', exam: application.exam })
        setPeople(current => current.some(item => item.id === session.id) ? current : readPeople())
        setStatusError('')
        const path = `candidates/${id}`
        const rev = revision === undefined ? '' : `?revision=${revision}`
        const [activeCard, marks, history, version, claims] = await Promise.allSettled([
          request(`exam/${path}/card`, { token }), request(`results/${path}/results/${application.exam}${rev}`, { token }),
          request(`results/${path}/notifications`, { token }), request(`scan/cycles/${application.exam}/keys/latest`),
          request(`scan/${path}/objections`, { token }),
        ])
        if (cancelled) return
        if (activeCard.status === 'fulfilled') setCard(activeCard.value)
        if (marks.status === 'fulfilled') {
          setResult(marks.value)
          const latest = marks.value.history[0]?.version ?? 0
          if (seen.current?.id === id && latest > seen.current.version) {
            setRevision(undefined)
            transition(() => setTab('result'), 'forward')
            setActivity({ text: `Your ${marks.value.history[0].kind} result is out.` })
          }
          seen.current = { id, version: latest }
        } else if (seen.current?.id !== id) seen.current = { id, version: 0 }
        if (marks.status === 'rejected' && marks.reason instanceof Error && marks.reason.message.includes('No result')) setResult(null)
        if (history.status === 'fulfilled') setNotices(history.value)
        if (version.status === 'fulfilled') setKey(version.value)
        if (claims.status === 'fulfilled') setObjections(claims.value)
      } catch (error) {
        if (!cancelled) setStatusError(error instanceof Error ? error.message : 'Candidate services are unavailable.')
      }
    }
    void read()
    const timer = setInterval(() => void read(), 2200)
    return () => { cancelled = true; clearInterval(timer) }
  }, [session, revision])
  function logout(next: 'sign-in' | 'apply' = 'sign-in') {
    sessionStorage.removeItem('pariksha-candidate')
    transition(() => {
      setSession(null); setApp(null); setCard(null); setResult(null); setKey(null); setActivity({})
      setNotices([]); setObjections([]); setRevision(undefined); setNewCode(''); setStatusError(''); setTab('home'); setMode(next)
      setPeople(readPeople())
    }, 'back')
  }

  const feeSettled = Boolean(app?.reference || app?.waived)
  const journey = [
    { label: 'Applied', done: Boolean(app), tab: 'home' as Tab },
    { label: 'Fee', detail: feeLabel(app), done: feeSettled, tab: 'home' as Tab },
    { label: 'Seat', detail: card?.centre ? centreName(card.centre) : undefined, done: Boolean(card?.centre), tab: 'card' as Tab },
    { label: 'Admit card', done: card?.state === 'ready', tab: 'card' as Tab },
    { label: 'Result', done: Boolean(result), tab: 'result' as Tab },
    { label: 'Final', done: result?.kind === 'final', tab: 'result' as Tab },
  ]
  const nextStep = journey.findIndex(step => !step.done)
  const toast = <Toast activity={activity} onClose={() => setActivity({})}/>
  const manual = app ? isManual(app.exam) : false
  const auto = useAutopilot({ exam: app?.exam, id: session?.id ?? '', preferences: app?.preferences, feeSettled, lapsed: Boolean(app?.lapsed),
    shift: card?.shift, cardReady: card?.state === 'ready', enabled: Boolean(session && app && !manual && app.exam !== 'demo') })
  const handedIn = auto.pilot.stage !== 'exam' && card?.state === 'ready' && ['others', 'reading', 'key1', 'marking', 'snapshot', 'release1',
    'objections', 'decide', 'refunds', 'key2', 'release2', 'done'].includes(auto.pilot.stage) || Boolean(result)

  async function download() {
    if (!session) return
    await act('Downloading your admit card…', 'Admit card downloaded.', async () => {
      const response = await fetch(`/api/exam/candidates/${session.id}/card.pdf`, { headers: { Authorization: `Bearer ${session.token}` } })
      if (!response.ok) throw new Error('The PDF is not ready yet. Wait a moment and try again.')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a'); link.href = url; link.download = 'ParikshaHub-admit-card.pdf'; link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }

  if (!session) return <div className="public-shell">
    <header className="public-header"><Brand/><a className="button ghost" href={validCycle ? `/board?cycle=${validCycle}` : '/board'}>Board workspace <ArrowUpRight size={16}/></a></header>
    <main className="sign-in stage">
      <section className="welcome"><div className="welcome-copy"><p className="kicker">Candidate portal</p><h1>Your exam, from application to result</h1>
        <p>Apply, pay the ₹500 fee, download your admit card and read your published result. Fee waivers are approved by the board.</p>
        <p>To test with several people, choose <b>New application</b> once per person. Each person you create is remembered in this browser, so you can switch between them.</p></div>
        <SheetArt title="Recruitment examination"/></section>
      <section className="auth-panel">
        <div className="tabs" role="tablist">{(['sign-in', 'apply'] as const).map(item => <button key={item} role="tab" aria-selected={mode === item}
          className={mode === item ? 'selected' : ''} onClick={() => switchMode(item)}>
          {mode === item && <span className="tab-ink" aria-hidden="true"/>}{item === 'sign-in' ? 'Sign in' : 'New application'}</button>)}</div>
        <div className="mode" key={mode}>
        {mode === 'sign-in' ? <>{people.length > 0 && <div className="people">
            <h2>People in this browser</h2><p>Open anyone you applied as.</p>
            <ul>{people.map(person => <li key={person.id}><button className="person" disabled={busy} onClick={() => login(person)}>
              <b>{person.name}</b><small>{person.exam} · {person.id.slice(0, 4)}</small></button></li>)}</ul>
            <div className="or"><span>or</span></div></div>}
          <h2>Open your application</h2><p>Enter the access code you were given when you applied.</p>
          <form onSubmit={event => {
            event.preventDefault()
            void act('Checking your code…', '', async () => {
              const token = access.trim()
              const id = token.split('.')[0]
              await request(`intake/applications/${id}`, { token })
              login({ id, token })
            })
          }}><label>Access code<input required value={access} type="password" onChange={event => setAccess(event.target.value)} autoComplete="current-password"/></label>
            <button className="button primary" disabled={busy}>Sign in</button></form>
          <div className="or"><span>or</span></div>
          <button className="button secondary wide" disabled={busy} onClick={() => void act('Opening the demo candidate…', '', async () =>
            login(await request('intake/demo-session')))}>Use demo candidate</button></> :
          <><h2>Start an application</h2><p>You will get an access code. Keep it: it is the only way back into your application.</p>
            <form onSubmit={event => {
              event.preventDefault()
              const value = new FormData(event.currentTarget)
              const preferences = [1, 2, 3].map(rank => String(value.get(`district${rank}`)))
              const chosen = value.get('photo') as File | null
              void act('Submitting application…', 'Application submitted.', async () => {
                if (new Set(preferences).size !== 3) throw new Error('Choose three different districts.')
                const newSession = await request('intake/enrolments', { method: 'POST', body: {
                  exam: value.get('exam'), preferences, needs: Number(value.has('ground')) + 2 * Number(value.has('scribe')),
                  waived: false, profile: { name: value.get('name'), birthDate: value.get('birth') }, requestKey: enrolKey.current,
                } })
                enrolKey.current = crypto.randomUUID()
                const name = String(value.get('name'))
                rememberPerson({ ...newSession, name, exam: String(value.get('exam')) })
                setNewCode(newSession.token)
                login(newSession)
                // The application exists now, so a photo problem must not lose the access code.
                try {
                  const image = await pngBase64(chosen?.size ? await photoPng(chosen) : await initialsPhoto(name))
                  await request(`exam/candidates/${newSession.id}/photo`, { method: 'PUT', body: { image }, token: newSession.token })
                  setPhotoVersion(n => n + 1)
                } catch (error) {
                  throw new Error(`Application submitted, but the photo was not saved (${error instanceof Error ? error.message : 'unknown error'}). Add it on the Admit card tab.`)
                }
              })
            }}>
              <label>Exam cycle<input name="exam" required key={formCycle} defaultValue={formCycle} pattern="[a-z][a-z0-9\-]{1,39}"/>
                <small className="hint">A new exam just for this run. Keep it unless you were given another cycle name.</small></label>
              <label>Full name<input name="name" required minLength={2} maxLength={80} autoComplete="name"/></label>
              <label>Date of birth<input name="birth" type="date" required min="1920-01-01" max="2010-01-01"/></label>
              <fieldset><legend>District preferences, most preferred first</legend><div className="district-inputs">{districtCodes.map((_, rank) =>
                <label key={rank}>Choice {rank + 1}<select name={`district${rank + 1}`} defaultValue={districtCodes[rank]}>
                  {districts.map((name, index) => <option value={districtCodes[index]} key={name}>{name}</option>)}
                </select></label>)}</div></fieldset>
              <label>Photo (optional)<input name="photo" type="file" accept="image/*"/>
                <small className="hint">Leave empty and a portrait with your initials is used.</small></label>
              <fieldset><legend>Accessibility needs</legend><label className="checkbox"><input type="checkbox" name="ground"/> Ground-floor seat</label>
                <label className="checkbox"><input type="checkbox" name="scribe"/> Scribe</label></fieldset>
              <button className="button primary" disabled={busy}>Submit application</button>
            </form></>}
        </div>
      </section>
    </main>
    {toast}
  </div>

  return <div className="public-shell">
    <header className="public-header"><Brand/><div className="inline-actions">
      {people.length > 1 && <label className="switcher"><span>Person</span><select value={session.id} onChange={event => {
        const next = people.find(item => item.id === event.target.value); if (next) login(next) }}>
        {people.map(person => <option key={person.id} value={person.id}>{person.name}, {person.exam}, {person.id.slice(0, 4)}</option>)}</select></label>}
      <a className="button ghost" href={app?.exam ?? validCycle ? `/board?cycle=${app?.exam ?? validCycle}` : '/board'}>Board workspace <ArrowUpRight size={16}/></a>
      <button className="button secondary" onClick={() => { if (confirm('Start over as a new person in a new exam? This person stays listed on the sign-in page.')) { setFormCycle(freshCycle()); logout('apply') } }}>Start over</button>
      <button className="button secondary" onClick={() => logout()}><LogOut size={15}/> Sign out</button></div></header>
    <div className="candidate-head">
      <div className="candidate-title"><div><h1>{app?.profile?.name ?? 'Your application'}</h1>
        <p className="mono">Application {session.id}</p></div>
        {app && <Status tone="good">{app.exam === 'demo' ? 'Demo examination' : app.exam}</Status>}</div>
      <Bubbles steps={journey.map((step, index) => ({ ...step, current: index === nextStep }))} onPick={index => open(journey[index].tab)}/>
      <nav className="tabs page-tabs" aria-label="Candidate portal">{tabs.map(item => <button key={item.id} aria-current={tab === item.id ? 'page' : undefined}
        className={tab === item.id ? 'selected' : ''} onClick={() => open(item.id)}>
        {tab === item.id && <span className="tab-ink" aria-hidden="true"/>}{item.label}
        {item.id === 'notices' && notices.length > 0 && <i className="count">{notices.length}</i>}</button>)}</nav>
    </div>
    <main className="candidate-workspace stage" key={tab}>
      <Message error={statusError}/>
      {newCode.startsWith(session.id + '.') && <section className="keep-code"><ShieldAlert size={22}/><div><h2>Keep your access code</h2>
        <p>You need it to sign in again. Anyone who has it can open your application.</p>
        <div className="inline-actions"><code className="access-code">{newCode}</code>
          <button className="button secondary small" onClick={async () => { await navigator.clipboard.writeText(newCode); setCopied(true) }}>
            <Copy size={14}/> {copied ? 'Copied' : 'Copy code'}</button></div></div></section>}
      {card?.relocated && <section className="relocated" role="alert"><ShieldAlert size={20}/>
        <div><b>Your exam centre changed</b><p>{centreName(card.relocated.centre)} was cancelled: {card.relocated.reason}. You now sit at
          {' '}{card.centre ? centreName(card.centre) : 'a new centre'}, shift {card.shift}, seat {card.seat}. Your old admit card no longer works;
          download the new one from the Admit card tab.</p></div></section>}
      {app && !manual && <section className={`pilot ${auto.pilot.stage}`} role="status" aria-live="polite">
        <span className="pilot-dot" aria-hidden="true"/>
        <div><b>Exam board, running by itself</b>
          <p>{auto.pilot.text}{auto.pilot.seconds ? ` in ${auto.pilot.seconds} s.` : ''}</p>
          {auto.pilot.error && <p className="hint">{auto.pilot.error}</p>}</div>
        <div className="inline-actions">
          {auto.pilot.stage === 'exam' && tab !== 'exam' && <button className="button primary small" onClick={() => open('exam')}>Go to the Exam tab</button>}
          {auto.pilot.stage === 'objections' && <><button className="button secondary small" onClick={() => open('objections')}>Object to an answer</button>
            <button className="button ghost small" onClick={() => { auto.closeWindow(); setFlip(n => n + 1) }}>Close the window now</button></>}
          <button className="button ghost small" title="Stop the automatic board and run each board step yourself"
            onClick={() => { setManual(app.exam, true); setFlip(n => n + 1) }}>Run the board myself</button>
        </div></section>}
      {app && manual && <p className="hint pilot-off">You are running the board yourself for {app.exam}. <button className="link" onClick={() => { setManual(app.exam, false); setFlip(n => n + 1) }}>Let it run by itself again</button></p>}

      {tab === 'home' && <div className="candidate-grid">
        <Section icon={<CreditCard size={20}/>} title="Examination fee" aside={<Status tone={feeSettled ? 'good' : app?.lapsed ? 'bad' : 'warn'}>{feeLabel(app)}</Status>}>
          <p className="big-figure">₹500</p>
          <p>{app?.waived ? 'The board approved a full fee waiver for your application.' : app?.reference ?
            (card?.centre ? 'Payment received.' : 'Payment received. Your seat will be allocated after intake closes.') : app?.lapsed ?
            (app.lateRefund ? 'A payment reached the bank after the board closed intake, so it was refunded in full. This application lapsed and will not be seated.' : 'The fee was not paid before the board closed intake, so this application lapsed and will not be seated.') :
            app?.paymentPending ? 'The bank took the money, but its reply timed out, so the payment is not confirmed yet. You will not be charged again. Ask the bank, or let it send its confirmation.' :
            'Pay before the board closes intake. Unpaid applications lapse at the cutoff.'}</p>
          {app?.reference && <p className="mono subtle">Payment reference {app.reference}</p>}
          {app && !app.reference && !app.waived && !app.lapsed && !app.paymentPending && <div className="inline-actions">
            <button className="button primary" disabled={busy} onClick={() => setCheckout(true)}>Pay ₹500</button></div>}
          {app && !app.waived && !app.lapsed && (app.paymentPending || app.reference) && <div className="inline-actions">
            {app.paymentPending && <button className="button primary" disabled={busy} onClick={() => void act('Asking the bank…',
              'The bank confirmed the payment.', () => signed(`intake/applications/${session.id}/reconcile`, 'POST'))}>Ask the bank</button>}
            <button className="button secondary" disabled={busy} onClick={() => void act('The bank is sending its confirmation twice…',
              'Two confirmations arrived. One payment is recorded.', () => signed(`intake/applications/${session.id}/redeliver`, 'POST'))}>
              Bank sends its confirmation twice</button></div>}
        </Section>
        {manual && app && !app.lapsed && feeSettled && nextStep > 0 && waitingOn(journey[nextStep].label, card?.state) &&
          <WaitingCard wait={waitingOn(journey[nextStep].label, card?.state)!} exam={app.exam}/>}
        <Section icon={<CalendarClock size={20}/>} title="What happens next">
          <ol className="next-list">{journey.map((step, index) => <li key={step.label} className={step.done ? 'done' : index === nextStep ? 'now' : ''}>
            <b>{step.label}</b><span>{step.done ? 'Done' : app?.lapsed ? (index === nextStep ? 'Lapsed at the fee cutoff' : 'Not applicable') :
              index === nextStep ? (step.label === 'Fee' && app?.paymentPending ? 'Waiting for the bank to confirm' : nextHint(step.label)) : 'Later'}</span></li>)}</ol>
        </Section>
      </div>}

      {tab === 'card' && manual && app && card?.state !== 'ready' && feeSettled && waitingOn(card?.state === 'queued' ? 'Admit card' : 'Seat', card?.state) &&
        <WaitingCard wait={waitingOn(card?.state === 'queued' ? 'Admit card' : 'Seat', card?.state)!} exam={app.exam}/>}
      {tab === 'card' && <div className="card-layout">
        <AdmitCard card={card} name={app?.profile?.name} id={session.id} token={session.token} photoVersion={photoVersion}/>
        <div className="card-actions">
          <Section icon={<Ticket size={20}/>} title="Your admit card" aside={<Status tone={card?.state === 'ready' ? 'good' : card?.state === 'queued' ? 'warn' : 'neutral'}>
            {card?.state === 'ready' ? 'Ready' : card?.state === 'queued' ? 'Being prepared' : 'Awaiting allocation'}</Status>}>
            <p>{card?.state === 'ready' ? 'Print this PDF and bring it with photo identification. Invigilators scan the QR code at the gate.' :
              card?.state === 'queued' ? 'Your PDF is in the queue and will be ready in a few seconds.' :
                'Your centre, shift and seat appear here once the board allocates seats.'}</p>
            {card?.state === 'ready' && <div className="inline-actions">
              <button className="button primary" disabled={busy} onClick={() => void download()}><ArrowDownToLine size={16}/> Download PDF</button>
              <a className="button secondary" href={`/verify/${card.token}`}>Check QR code <ArrowUpRight size={15}/></a></div>}
          </Section>
          <Section icon={<ImagePlus size={20}/>} title="Photo">
            <p>The photo printed on your admit card. Replacing it issues a new card, and the old QR code stops working.</p>
            <form className="photo-form" onSubmit={event => {
              event.preventDefault()
              if (!photo) return
              void act('Uploading your photo…', 'Photo saved. A new card appears if your seat is allocated.', async () => {
                const data = await pngBase64(await photoPng(photo))
                await signed(`exam/candidates/${session.id}/photo`, 'PUT', { image: data })
                setPhotoVersion(n => n + 1)
              })
            }}><label className="file-drop">{photo ? photo.name : 'Choose a photo'}
              <input type="file" accept="image/*" onChange={event => setPhoto(event.target.files?.[0])}/></label>
              <button className="button secondary" disabled={busy || !photo}>Upload photo</button></form>
          </Section>
        </div>
      </div>}

      {tab === 'result' && (result ? <div className="result-layout">
        <section className={`result-hero${result.kind === 'final' ? (result.selected ? ' selected' : ' not-selected') : ''}`}>
          <div className="result-head"><Status tone={result.kind === 'final' && result.current ? 'good' : 'warn'}>
            {result.current ? `${result.kind === 'final' ? 'Final' : 'Provisional'} revision ${result.version}` : `Earlier revision ${result.version}`}</Status>
            {result.history.length > 1 && <label className="revision-select"><span className="sr-only">Revision</span><select value={revision ?? ''} onChange={event =>
              setRevision(event.target.value ? Number(event.target.value) : undefined)}>
              <option value="">Latest release</option>{result.history.map(item =>
                <option value={item.version} key={item.version}>Revision {item.version} ({item.kind})</option>)}</select></label>}</div>
          <h2>{result.kind === 'final' ? (result.selected ? 'Selected for a vacancy' : 'Not selected this cycle') : 'Provisional result'}</h2>
          <p className="verdict">{verdict(result)}</p>
          <div className="result-totals">
            <div><span>Your marks</span><strong>{result.raw.toFixed(2)}</strong><small>out of 150</small></div>
            <div><span>Merit rank</span><strong>{result.rank}</strong><small>of {result.candidates} candidates</small></div>
            <div><span>Selected</span><strong>{result.selectedCount}</strong><small>{result.kind === 'final' ? 'top ranks get a vacancy' : 'if this were final'}</small></div></div>
          <dl className="marks-sum">
            <div><dt>Right</dt><dd>{result.correct} × 1 = {result.correct.toFixed(2)}</dd></div>
            <div><dt>Wrong</dt><dd>{result.wrong} × −0.25 = −{(result.wrong * 0.25).toFixed(2)}</dd></div>
            <div><dt>Blank</dt><dd>{result.blank} × 0 = 0</dd></div>
            <div className="total"><dt>Marks</dt><dd>{result.raw.toFixed(2)}</dd></div>
            {result.normalised !== result.raw && <div><dt>Normalised</dt><dd>{result.normalised.toFixed(2)}</dd></div>}</dl>
          <p className="hint">{result.normalised === result.raw ? 'Rank goes by marks. Ties go to fewer wrong answers, then the older candidate.' :
            'Candidates in different shifts sat different papers, so marks are adjusted to a common scale (normalised marks) before ranking. Ties go to fewer wrong answers, then the older candidate.'}</p>
          <div className="inline-actions">
            <button className="button primary" onClick={() => {
              handOverSheet({ id: session.id, token: session.token, name: app?.profile?.name })
              window.open(`/sheet?id=${session.id}&exam=${encodeURIComponent(app?.exam ?? '')}&version=${result.version}`, '_blank')
            }}>Open my answer sheet <ArrowUpRight size={15}/></button>
            {result.kind === 'provisional' && key?.kind === 'provisional' && <button className="button secondary" onClick={() => open('objections')}>Object to an answer</button>}</div>
          <p className="result-time"><CalendarClock size={16}/> Released {dateTime(result.publishedAt)}. {result.reason}</p>
        </section>
        {result.differences.length > 0 && <Section title="What changed in this revision">
          <div className="table-scroll"><table><thead><tr><th>Question</th><th>Previous key</th><th>Revised key</th><th>Your marks</th></tr></thead>
            <tbody>{result.differences.map(item => <tr key={item.question}><td>{item.question}</td><td>{item.before.join(', ') || 'Dropped'}</td>
              <td>{item.after.join(', ') || 'Dropped'}</td><td className={item.delta > 0 ? 'up' : item.delta < 0 ? 'down' : ''}>{item.delta > 0 ? '+' : ''}{item.delta}</td></tr>)}</tbody></table></div>
        </Section>}
        <details className="record"><summary>Scoring record</summary><p>Key version {result.version}, normalised by {result.method}.</p>
          <code className="access-code">Sheet SHA-256 {result.sha}</code></details>
      </div> : <>{manual && app && feeSettled && <WaitingCard wait={waitingOn('Result')!} exam={app.exam}/>}<EmptyState icon={<FileClock size={28}/>} title="No result released yet">Results appear here at the minute the board announces. This page refreshes on its own.</EmptyState></>)}

      {tab === 'exam' && <div className="candidate-grid">
        <Section icon={<FileClock size={20}/>} title="Your answer sheet" aside={handedIn ? <Status tone="good">Handed in</Status> : undefined}>
          {card?.state !== 'ready' ? <p className="empty">The exam takes place after your admit card is issued. Come back when it is ready.</p> :
            handedIn ? <p>Your sheet was handed in, scanned and uploaded. Your marks appear on the Result tab once the board releases them.</p> : <form className="sheet-editor" onSubmit={event => {
              event.preventDefault()
              void act('Handing in your sheet; the scanner uploads it…', 'Sheet handed in. The scanner is reading it.', async () => {
                if (!/^[A-D-]{150}$/.test(sheet)) throw new Error('Mark all 150 questions: A to D, or - to leave one blank.')
                await auto.handIn([...sheet].map(item => item === '-' ? null : item))
              })
            }}>
              <p>Shift {card.shift}, 150 questions. A right answer earns 1 mark, a wrong one loses 0.25, a blank earns nothing.</p>
              <p className="hint">Practice exam: rather than reading 150 questions, choose how many you get right and wrong, then press Fill my sheet. You can also edit the marks yourself.</p>
              <div className="quick-fill">
                <label>Right<input type="number" min={0} max={150} value={right} onChange={event => setRight(Number(event.target.value))}/></label>
                <label>Wrong<input type="number" min={0} max={150} value={wrong} onChange={event => setWrong(Number(event.target.value))}/></label>
                <span className="hint">Blank: {Math.max(0, 150 - right - wrong)}</span>
                <button type="button" className="button secondary small" disabled={right + wrong > 150}
                  onClick={() => setSheet(sampleMarks(card.shift ?? 1, right, wrong).map(item => item ?? '-').join(''))}>Fill my sheet</button></div>
              <label>Your 150 marks, in order (A to D, - for a blank)
                <textarea className="mono marks" rows={3} value={sheet} onChange={event => setSheet(event.target.value.toUpperCase().replace(/[^A-D-]/g, ''))}/>
                <small className="counter">{sheet.length} / 150</small></label>
              <div className="inline-actions"><button className="button primary" disabled={busy || sheet.length !== 150 || manual}>Hand in my answer sheet</button></div>
              {manual && <p className="hint">You are running the board yourself, so the board uploads sheets on its Answer sheets page.</p>}
            </form>}
        </Section>
      </div>}

      {tab === 'objections' && <div className="candidate-grid">
        <Section icon={<MessageSquareWarning size={20}/>} title="Object to an answer">
          <p>If you think the provisional answer key is wrong for a question, you can object before the board publishes the final key.</p>
          <ol className="how-it-works">
            <li><b>File it.</b> Give the question number and why the key is wrong. Check your answer sheet first to see the key for each question.</li>
            <li><b>Pay ₹100.</b> The fee is taken when you file, from the practice payment simulator; no real money moves. One objection per question.</li>
            <li><b>The board decides.</b> Upheld: the question is corrected or dropped for every candidate, and your ₹100 is refunded. Rejected: the key stays and the fee is kept.</li>
            <li><b>Final key.</b> Everyone is marked again, and the Result tab shows what changed for you.</li>
          </ol>
          {!manual && <p className="hint">In this practice run the board upholds every objection automatically.</p>}
          {key?.kind === 'provisional' && app ? <form className="objection-form" onSubmit={event => {
            event.preventDefault()
            void act('Filing your objection…', 'Objection filed. Its payment and review status appear alongside.', async () => {
              await signed(`scan/candidates/${session.id}/objections`, 'POST', { exam: app.exam, id: crypto.randomUUID(), question, reason: claim })
              setClaim('')
            })
          }}>
            <label>Question number<input type="number" min={1} max={150} required value={question} onChange={event => setQuestion(Number(event.target.value))}/></label>
            <label>Why the key is wrong<textarea required minLength={5} maxLength={300} value={claim} onChange={event => setClaim(event.target.value)}/>
              <small className="counter">{claim.length} / 300</small></label>
            <button className="button primary" disabled={busy}>Pay ₹100 and file objection</button>
          </form> : <p className="empty">{key ? 'The objection window has closed.' : 'Objections open when the provisional key is published.'}</p>}
        </Section>
        <Section title="Your objections" aside={objections.length ? <span className="hint">{objections.length} filed</span> : undefined}>
          {objections.length ? objections.map(item => <div className="notice" key={item.id}><span><b>Question {item.question}</b><small>{item.reason}</small></span>
            <Status tone={item.state === 'upheld' ? 'good' : item.state === 'rejected' ? 'bad' : 'neutral'}>{objectionLabel[item.state] ?? cap(item.state)}</Status></div>) :
            <p className="empty">You have not filed any objections.</p>}
        </Section>
      </div>}

      {tab === 'notices' && (notices.length ? <Section icon={<BellRing size={20}/>} title="Delivery of your result notice">
        <p>We send an SMS first. If it is not confirmed, the notice goes out on WhatsApp.</p>
        {notices.map(item => <div className="notice" key={item.channel + item.version}>
          <span><b>{item.channel === 'sms' ? 'SMS' : 'WhatsApp'}</b><small>Revision {item.version}</small></span>
          <Status tone={item.state === 'reached' ? 'good' : 'warn'}>{cap(item.state)}</Status></div>)}
      </Section> : <EmptyState icon={<BellRing size={28}/>} title="No notices yet">Delivery updates appear here once the final result is published.</EmptyState>)}
    </main>
    {checkout && app && <Checkout name={app.profile?.name ?? 'Applicant'} id={session.id} onClose={() => setCheckout(false)}
      onPay={timeout => signed(`intake/applications/${session.id}/pay`, 'POST', timeout ? { timeout: true } : {})}/>}
    {toast}
  </div>
}

/** One plain sentence on where the candidate stands, using the rank against the number selected. */
function verdict(result: Result) {
  const gap = result.cutoff === null ? 0 : result.cutoff - result.normalised
  const marks = (value: number) => `${value.toFixed(2)} mark${value === 1 ? '' : 's'}`
  const short = gap > 0 ? `you are ${marks(gap)} short` : 'you have the same marks as the last selected candidate but lose the tie on fewer wrong answers or age'
  if (result.kind !== 'final') return result.rank <= result.selectedCount
    ? `You rank ${result.rank} of ${result.candidates}. If this key were final, you would be among the ${result.selectedCount} selected. Selection is decided by the final key, after objections.`
    : `You rank ${result.rank} of ${result.candidates}. Only the top ${result.selectedCount} would be selected; ${short}. Selection is decided by the final key, after objections.`
  if (result.selected) return `You rank ${result.rank} of ${result.candidates}, within the ${result.selectedCount} vacancies. The recruiting department will contact you.`
  return `You rank ${result.rank} of ${result.candidates}. Only the top ${result.selectedCount} are selected, and the last selected candidate has ${marks(result.cutoff ?? 0)}; ${short}.`
}
const objectionLabel: Record<string, string> = { pending: 'Taking the ₹100 fee', filed: 'Fee paid, waiting for the board',
  'refund-pending': 'Upheld, refunding ₹100', upheld: 'Upheld, ₹100 refunded', rejected: 'Rejected, fee kept' }
const cap = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
const feeLabel = (app: Application | null) => app?.waived ? 'Waived' : app?.reference ? 'Paid' : app?.lapsed ? (app.lateRefund ? 'Lapsed, ₹500 refunded' : 'Lapsed') :
  app?.paymentPending ? 'Payment pending' : 'Fee due'
function nextHint(label: string) {
  return ({ Applied: 'Submit an application', Fee: 'Pay the fee', Seat: 'Waiting for the board to allocate seats',
    'Admit card': 'Your PDF is being prepared', Result: 'Waiting for publication', Final: 'Waiting for the final key' } as Record<string, string>)[label] ?? ''
}
function Section({ icon, title, aside, children }: { icon?: ReactNode; title: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="panel card-section"><div className="section-head">{icon && <span className="section-icon">{icon}</span>}<h2>{title}</h2>{aside}</div>{children}</section>
}
function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return <section className="empty-state">{icon}<h2>{title}</h2><p>{children}</p></section>
}

export function AdmitCard({ card, name, id, token, photoVersion = 0 }: { card: Card | null; name?: string; id: string; token?: string; photoVersion?: number }) {
  const [qr, setQr] = useState('')
  const [photo, setPhoto] = useState<string | null>()
  useEffect(() => {
    setPhoto(undefined)
    if (!token) return
    let url = ''
    fetch(`/api/exam/candidates/${id}/photo`, { headers: { Authorization: `Bearer ${token}` } })
      .then(response => response.ok ? response.blob() : undefined)
      .then(blob => { if (blob) { url = URL.createObjectURL(blob); setPhoto(url) } else setPhoto(null) }).catch(() => {})
    return () => { if (url) URL.revokeObjectURL(url) }
  }, [id, token, card?.token, photoVersion])
  useEffect(() => {
    if (!card?.token) { setQr(''); return }
    QRCode.toDataURL(`${location.origin}/verify/${card.token}`, { margin: 0, width: 220, color: { dark: '#13203b', light: '#ffffff' } })
      .then(setQr).catch(() => setQr(''))
  }, [card?.token])
  const ready = card?.state === 'ready'
  return <article className={`ticket${ready ? ' ready' : ''}`} aria-label="Admit card preview">
    <header><b>Admit card</b><span>Saptagiri State Recruitment Board</span></header>
    <div className="ticket-body">
      <div className="ticket-photo" aria-hidden="true" title={photo === null ? 'No photo uploaded' : undefined}>{photo ? <img src={photo} alt=""/> : (name ?? '?').split(' ').map(part => part[0]).slice(0, 2).join('')}</div>
      <dl><div><dt>Candidate</dt><dd>{name ?? '—'}</dd></div>
        <div><dt>Centre</dt><dd>{card?.centre ? centreName(card.centre) : 'Not allocated'}</dd></div>
        <div className="pair"><div><dt>Shift</dt><dd>{card?.shift ?? '—'}</dd></div><div><dt>Seat</dt><dd>{card?.seat ?? '—'}</dd></div></div></dl>
    </div>
    <div className="ticket-stub"><div className="qr">{qr ? <img src={qr} alt="QR code for checking this admit card"/> : <ShieldCheck size={30}/>}</div>
      <span className="mono">{id.slice(0, 8)}</span></div>
  </article>
}

export function Verification({ token }: { token: string }) {
  const [card, setCard] = useState<{ valid: boolean; state: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    request(`exam/verify/${encodeURIComponent(token)}`).then(setCard).catch(error => setError(String(error.message)))
  }, [token])
  return <div className="public-shell"><header className="public-header"><Brand/><a className="button ghost" href="/candidate">Candidate portal <ArrowUpRight size={16}/></a></header>
    <main className="verification stage">
      <div className={`verify-seal${card ? (card.valid ? ' valid' : ' invalid') : ''}`} aria-hidden="true">{card && !card.valid ? <ShieldAlert size={38}/> : card ? <BadgeCheck size={38}/> : <ShieldCheck size={38}/>}</div>
      <h1>{card ? (card.valid ? 'Valid admit card' : 'Not a current admit card') : 'Checking admit card'}</h1>
      {card ? <p>{card.valid ? 'The board recognises this QR code as a current admit card. Match the photo on the card with the candidate.' :
        card.state === 'replaced' ? 'This card has been replaced. Ask the candidate for their current PDF.' :
          'Ask the candidate to download their current admit card and scan that QR code.'}</p> :
        <Message pending={error ? undefined : 'Checking the QR code…'} error={error}/>}
      <p className="subtle">No personal details are shown on this page.</p>
    </main>
  </div>
}

type PayResult = { reference?: string | null; status?: string }
/** Simulated checkout. Nothing here moves real money: the QR encodes a plain-text notice, not a payment link. */
function Checkout({ name, id, onPay, onClose }: { name: string; id: string; onPay: (timeout: boolean) => Promise<PayResult>; onClose: () => void }) {
  const [method, setMethod] = useState<'upi' | 'bank'>('upi')
  const [stage, setStage] = useState<'choose' | 'bank-page' | 'paying' | 'done' | 'error'>('choose')
  const [qr, setQr] = useState('')
  const [left, setLeft] = useState(6)
  const [fault, setFault] = useState(false)
  const [bank, setBank] = useState('Demo State Bank')
  const [outcome, setOutcome] = useState<PayResult>({})
  const [error, setError] = useState('')
  const faultRef = useRef(fault)
  faultRef.current = fault
  async function pay() {
    setStage('paying')
    try { setOutcome(await onPay(faultRef.current)); setStage('done') } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The payment could not be completed.'); setStage('error')
    }
  }
  useEffect(() => {
    QRCode.toDataURL(`ParikshaHub practice payment. Not a real payment request. Application ${id}, Rs 500.`,
      { margin: 1, width: 220, color: { dark: '#13203b', light: '#ffffff' } }).then(setQr).catch(() => setQr(''))
  }, [id])
  // UPI: the "app" approves the payment about six seconds after the QR is shown.
  useEffect(() => {
    if (method !== 'upi' || stage !== 'choose') return
    setLeft(6)
    const tick = setInterval(() => setLeft(value => value - 1), 1000)
    const done = setTimeout(() => { clearInterval(tick); void pay() }, 6000)
    return () => { clearInterval(tick); clearTimeout(done) }
  }, [method, stage])
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && stage !== 'paying') onClose() }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [stage, onClose])
  return <div className="checkout-backdrop" onClick={event => { if (event.target === event.currentTarget && stage !== 'paying') onClose() }}>
    <section className="checkout" role="dialog" aria-modal="true" aria-labelledby="checkout-title">
      <header><div><small>Practice payment, no real money</small><h2 id="checkout-title">Pay ₹500 examination fee</h2>
        <p>{name} · application {id.slice(0, 8)}</p></div>
        {stage !== 'paying' && <button className="icon-button" aria-label="Close" onClick={onClose}>×</button>}</header>
      {stage === 'choose' && <>
        <div className="tabs" role="tablist">{(['upi', 'bank'] as const).map(item => <button key={item} role="tab" aria-selected={method === item}
          className={method === item ? 'selected' : ''} onClick={() => setMethod(item)}>{item === 'upi' ? 'UPI QR code' : 'Net banking'}</button>)}</div>
        {method === 'upi' ? <div className="checkout-upi">
          {qr && <img src={qr} alt="Practice payment QR code"/>}
          <div><b>Scan with any UPI app</b><p>This is a practice payment, so no app is needed: it is approved by itself.</p>
            <p className="countdown" aria-live="polite">Waiting for your UPI app… approving in {Math.max(left, 0)} s</p></div>
        </div> : <div className="checkout-bank">
          <label>Your bank<select value={bank} onChange={event => setBank(event.target.value)}>
            {['Demo State Bank', 'Demo Co-operative Bank', 'Demo Gramin Bank'].map(item => <option key={item}>{item}</option>)}</select></label>
          <button className="button primary" onClick={() => setStage('bank-page')}>Continue to {bank}</button>
        </div>}
        <label className="checkbox fault"><input type="checkbox" checked={fault} onChange={event => setFault(event.target.checked)}/>
          Test a fault: the bank takes the money but its reply to us times out</label>
      </>}
      {stage === 'bank-page' && <div className="checkout-bank-page">
        <p className="bank-name">{bank}</p>
        <p>Approve a payment of <b>₹500</b> to <b>Saptagiri State Recruitment Board</b> for {name}?</p>
        <div className="inline-actions"><button className="button primary" onClick={() => void pay()}>Approve payment</button>
          <button className="button secondary" onClick={() => setStage('choose')}>Back</button></div>
      </div>}
      {stage === 'paying' && <div className="checkout-wait"><span className="spinner" aria-hidden="true"/><p>Confirming with the bank…</p></div>}
      {stage === 'done' && <div className="checkout-done">
        {outcome.reference ? <><h3>Payment received</h3><p>Reference <span className="mono">{outcome.reference}</span></p>
          <p>Next, the exam board closes applications and assigns seats.</p></> :
          <><h3>Payment pending</h3><p>The bank took ₹500 but its confirmation did not reach us in time. You will not be charged again. Use <b>Ask the bank</b> on your fee card to finish.</p></>}
        <button className="button primary" onClick={onClose}>Done</button></div>}
      {stage === 'error' && <div className="checkout-done"><h3>Payment failed</h3><p>{error}</p><button className="button secondary" onClick={() => setStage('choose')}>Try again</button></div>}
    </section>
  </div>
}

type Wait = { who: 'board' | 'system'; text: string; section?: string; action?: string }
/** Steps that only the exam board (or a background job) can move forward. */
function waitingOn(label: string, cardState?: string): Wait | undefined {
  if (label === 'Seat') return { who: 'board', section: 'applications', action: 'Close applications, then Freeze roster on Seat allocation',
    text: 'Seats are assigned by the exam board, for everyone at once, after it closes applications. Nothing happens here until it does.' }
  if (label === 'Admit card') return cardState === 'queued' ? { who: 'system', text: 'Your PDF is being generated. This takes a few seconds.' } :
    { who: 'board', section: 'allocation', action: 'Freeze roster and issue cards', text: 'Admit cards are made once the board freezes the seating plan.' }
  if (label === 'Result') return { who: 'board', section: 'scans', action: 'Upload answer sheets, publish the key, then release the result',
    text: 'After the exam the board scans every answer sheet, publishes the answer key and releases results at a set time.' }
  if (label === 'Final') return { who: 'board', section: 'scoring', action: 'Decide objections, publish the revised key, then release it',
    text: 'The final result follows objections and the revised answer key.' }
}
function WaitingCard({ wait, exam }: { wait: Wait; exam: string }) {
  return <section className={`waiting ${wait.who}`} role="note"><Clock3 size={20}/>
    <div><b>{wait.who === 'board' ? 'Waiting for the exam board' : 'Working on it'}</b><p>{wait.text}</p>
      {wait.who === 'board' && <p className="hint">In this demo you are also the board. Open it and do this: {wait.action}.</p>}</div>
    {wait.section && <a className="button secondary small" href={`/board?cycle=${exam}&section=${wait.section}`}>Open the board <ArrowUpRight size={15}/></a>}
  </section>
}
