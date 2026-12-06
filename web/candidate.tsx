import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import QRCode from 'qrcode'
import { ArrowDownToLine, ArrowUpRight, BadgeCheck, BellRing, CalendarClock, Copy, CreditCard, FileClock, ImagePlus,
  LogOut, MessageSquareWarning, ShieldAlert, ShieldCheck, Ticket } from 'lucide-react'
import { Brand, Bubbles, Message, SheetArt, Status, Toast, centreName, dateTime, districtCodes, districts, request, transition } from './shared'
import type { Activity } from './shared'

type Session = { id: string; token: string }
type Application = { exam: string; profile: { name: string }; reference: string | null; waived: boolean; lapsed: boolean }
export type Card = { state: string; token?: string; centre?: string; shift?: number; seat?: number }
type Result = { version: number; kind: string; current: boolean; reason: string; publishedAt: string; raw: number;
  normalised: number; rank: number; selected: boolean; method: string; sha: string;
  differences: { question: number; before: string[]; after: string[]; delta: number }[];
  history: { version: number; kind: string; publishedAt: string }[] }
type Notice = { channel: string; state: string; version: number }
type Key = { version: number; kind: string }
type Objection = { id: string; question: number; reason: string; state: string }
const saved = sessionStorage.getItem('pariksha-candidate')
const initialSession: Session | null = saved ? JSON.parse(saved) : null
const queryCycle = new URLSearchParams(location.search).get('cycle')
const validCycle = queryCycle && /^[a-z][a-z0-9-]{1,39}$/.test(queryCycle) ? queryCycle : 'recruitment-01'
const tabs = [
  { id: 'home', label: 'Overview' }, { id: 'card', label: 'Admit card' }, { id: 'result', label: 'Result' },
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
  const [mode, setMode] = useState<'sign-in' | 'apply'>('sign-in')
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
  const busy = Boolean(activity.pending)

  function login(value: Session) {
    sessionStorage.setItem('pariksha-candidate', JSON.stringify(value))
    transition(() => setSession(value), 'forward')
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
        if (marks.status === 'fulfilled') setResult(marks.value)
        else if (marks.reason instanceof Error && marks.reason.message.includes('No result')) setResult(null)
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
  function logout() {
    sessionStorage.removeItem('pariksha-candidate')
    transition(() => {
      setSession(null); setApp(null); setCard(null); setResult(null); setKey(null); setActivity({})
      setNotices([]); setObjections([]); setRevision(undefined); setNewCode(''); setStatusError(''); setTab('home'); setMode('sign-in')
    }, 'back')
  }

  const feeSettled = Boolean(app?.reference || app?.waived)
  const journey = [
    { label: 'Applied', done: Boolean(app), tab: 'home' as Tab },
    { label: 'Fee', detail: app?.waived ? 'Waived' : app?.reference ? 'Paid' : app?.lapsed ? 'Lapsed' : 'Due', done: feeSettled, tab: 'home' as Tab },
    { label: 'Seat', detail: card?.centre ? centreName(card.centre) : undefined, done: Boolean(card?.centre), tab: 'card' as Tab },
    { label: 'Admit card', done: card?.state === 'ready', tab: 'card' as Tab },
    { label: 'Result', done: Boolean(result), tab: 'result' as Tab },
    { label: 'Final', done: result?.kind === 'final', tab: 'result' as Tab },
  ]
  const nextStep = journey.findIndex(step => !step.done)
  const toast = <Toast activity={activity} onClose={() => setActivity({})}/>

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
    <header className="public-header"><Brand/><a className="button ghost" href="/board">Board workspace <ArrowUpRight size={16}/></a></header>
    <main className="sign-in stage">
      <section className="welcome"><div className="welcome-copy"><p className="kicker">Candidate portal</p><h1>Your exam, from application to result</h1>
        <p>Apply, pay the ₹500 fee, download your admit card and read your published result. Fee waivers are approved by the board.</p>
        <p>First time? Choose <b>New application</b> to apply, or <b>Use demo candidate</b> to look around a finished one. <a href="/tour">The guided run</a> walks through the whole exam.</p></div>
        <SheetArt title="Recruitment examination"/></section>
      <section className="auth-panel">
        <div className="tabs" role="tablist">{(['sign-in', 'apply'] as const).map(item => <button key={item} role="tab" aria-selected={mode === item}
          className={mode === item ? 'selected' : ''} onClick={() => switchMode(item)}>
          {mode === item && <span className="tab-ink" aria-hidden="true"/>}{item === 'sign-in' ? 'Sign in' : 'New application'}</button>)}</div>
        <div className="mode" key={mode}>
        {mode === 'sign-in' ? <><h2>Open your application</h2><p>Enter the access code you were given when you applied.</p>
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
              void act('Submitting application…', 'Application submitted.', async () => {
                if (new Set(preferences).size !== 3) throw new Error('Choose three different districts.')
                const newSession = await request('intake/enrolments', { method: 'POST', body: {
                  exam: value.get('exam'), preferences, needs: Number(value.has('ground')) + 2 * Number(value.has('scribe')),
                  waived: false, profile: { name: value.get('name'), birthDate: value.get('birth') }, requestKey: enrolKey.current,
                } })
                enrolKey.current = crypto.randomUUID()
                setNewCode(newSession.token)
                login(newSession)
              })
            }}>
              <label>Exam cycle<input name="exam" required defaultValue={validCycle} pattern="[a-z][a-z0-9\-]{1,39}"/></label>
              <label>Full name<input name="name" required minLength={2} maxLength={80} autoComplete="name"/></label>
              <label>Date of birth<input name="birth" type="date" required min="1920-01-01" max="2010-01-01"/></label>
              <fieldset><legend>District preferences, most preferred first</legend><div className="district-inputs">{districtCodes.map((_, rank) =>
                <label key={rank}>Choice {rank + 1}<select name={`district${rank + 1}`} defaultValue={districtCodes[rank]}>
                  {districts.map((name, index) => <option value={districtCodes[index]} key={name}>{name}</option>)}
                </select></label>)}</div></fieldset>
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
      <a className="button ghost" href="/board">Board workspace <ArrowUpRight size={16}/></a>
      <button className="button secondary" onClick={logout}><LogOut size={15}/> Sign out</button></div></header>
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
      {newCode && <section className="keep-code"><ShieldAlert size={22}/><div><h2>Keep your access code</h2>
        <p>You need it to sign in again. Anyone who has it can open your application.</p>
        <div className="inline-actions"><code className="access-code">{newCode}</code>
          <button className="button secondary small" onClick={async () => { await navigator.clipboard.writeText(newCode); setCopied(true) }}>
            <Copy size={14}/> {copied ? 'Copied' : 'Copy code'}</button></div></div></section>}

      {tab === 'home' && <div className="candidate-grid">
        <Section icon={<CreditCard size={20}/>} title="Examination fee" aside={<Status tone={feeSettled ? 'good' : app?.lapsed ? 'bad' : 'warn'}>{app?.waived ? 'Waived' : app?.reference ? 'Paid' : app?.lapsed ? 'Lapsed' : 'Due'}</Status>}>
          <p className="big-figure">₹500</p>
          <p>{app?.waived ? 'The board approved a full fee waiver for your application.' : app?.reference ?
            (card?.centre ? 'Payment received.' : 'Payment received. Your seat will be allocated after intake closes.') : app?.lapsed ?
            'The fee was not paid before the board closed intake, so this application lapsed and will not be seated.' :
            'Pay before the board closes intake. Unpaid applications lapse at the cutoff. A timed-out payment is never charged twice.'}</p>
          {app?.reference && <p className="mono subtle">Payment reference {app.reference}</p>}
          {app && !app.reference && !app.waived && !app.lapsed && <div className="inline-actions">
            <button className="button primary" disabled={busy} onClick={() => void act('Contacting the payment simulator…',
              'Payment sent. Your status updates shortly.', () => signed(`intake/applications/${session.id}/pay`, 'POST'))}>Pay ₹500 (demo)</button>
            <button className="button secondary" disabled={busy} onClick={() => void act('Checking payment…',
              'Payment status checked.', () => signed(`intake/applications/${session.id}/reconcile`, 'POST'))}>Check payment</button></div>}
        </Section>
        <Section icon={<CalendarClock size={20}/>} title="What happens next">
          <ol className="next-list">{journey.map((step, index) => <li key={step.label} className={step.done ? 'done' : index === nextStep ? 'now' : ''}>
            <b>{step.label}</b><span>{step.done ? 'Done' : app?.lapsed ? (index === nextStep ? 'Lapsed at the fee cutoff' : 'Not applicable') :
              index === nextStep ? nextHint(step.label) : 'Later'}</span></li>)}</ol>
        </Section>
      </div>}

      {tab === 'card' && <div className="card-layout">
        <AdmitCard card={card} name={app?.profile?.name} id={session.id}/>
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
            <p>Replacing your photo issues a new card. The old QR code stops working.</p>
            <form className="photo-form" onSubmit={event => {
              event.preventDefault()
              if (!photo) return
              void act('Uploading your photo…', 'Photo saved. A new card appears if your seat is allocated.', async () => {
                const file = photo
                if (file.size > 450000) throw new Error('Use a PNG photo under 450 KB.')
                const bytes = new Uint8Array(await file.arrayBuffer())
                const data = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
                return signed(`exam/candidates/${session.id}/photo`, 'PUT', { image: data })
              })
            }}><label className="file-drop">{photo ? photo.name : 'Choose a PNG, up to 700 × 700'}
              <input type="file" accept="image/png" onChange={event => setPhoto(event.target.files?.[0])}/></label>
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
          <p>{result.kind === 'final' ? (result.selected ? 'Your rank falls within the available vacancies. The recruiting department will contact you.' :
            'Your rank falls outside the available vacancies.') : 'Selection is decided with the final key. You can still object to the provisional key.'}</p>
          <div className="result-totals">
            <div><span>Normalised marks</span><strong>{result.normalised.toFixed(2)}</strong></div>
            <div><span>Merit rank</span><strong>{result.rank}</strong></div>
            <div><span>Raw marks</span><strong>{result.raw.toFixed(2)}</strong></div></div>
          <p className="result-time"><CalendarClock size={16}/> Released {dateTime(result.publishedAt)}. {result.reason}</p>
        </section>
        {result.differences.length > 0 && <Section title="What changed in this revision">
          <div className="table-scroll"><table><thead><tr><th>Question</th><th>Previous key</th><th>Revised key</th><th>Your marks</th></tr></thead>
            <tbody>{result.differences.map(item => <tr key={item.question}><td>{item.question}</td><td>{item.before.join(', ') || 'Dropped'}</td>
              <td>{item.after.join(', ') || 'Dropped'}</td><td className={item.delta > 0 ? 'up' : item.delta < 0 ? 'down' : ''}>{item.delta > 0 ? '+' : ''}{item.delta}</td></tr>)}</tbody></table></div>
        </Section>}
        <details className="record"><summary>Scoring record</summary><p>Key version {result.version}, normalised by {result.method}.</p>
          <code className="access-code">Sheet SHA-256 {result.sha}</code></details>
      </div> : <EmptyState icon={<FileClock size={28}/>} title="No result released yet">Results appear here at the minute the board announces. This page refreshes on its own.</EmptyState>)}

      {tab === 'objections' && <div className="candidate-grid">
        <Section icon={<MessageSquareWarning size={20}/>} title="Object to an answer">
          <p>One objection per question, ₹100 each. The fee is refunded if the board upholds it.</p>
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
            <button className="button primary" disabled={busy}>File objection</button>
          </form> : <p className="empty">{key ? 'The objection window has closed.' : 'Objections open when the provisional key is published.'}</p>}
        </Section>
        <Section title="Your objections" aside={objections.length ? <span className="hint">{objections.length} filed</span> : undefined}>
          {objections.length ? objections.map(item => <div className="notice" key={item.id}><span><b>Question {item.question}</b><small>{item.reason}</small></span>
            <Status tone={item.state === 'upheld' ? 'good' : item.state === 'rejected' ? 'bad' : 'neutral'}>{cap(item.state)}</Status></div>) :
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
    {toast}
  </div>
}

const cap = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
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

export function AdmitCard({ card, name, id }: { card: Card | null; name?: string; id: string }) {
  const [qr, setQr] = useState('')
  useEffect(() => {
    if (!card?.token) { setQr(''); return }
    QRCode.toDataURL(`${location.origin}/verify/${card.token}`, { margin: 0, width: 220, color: { dark: '#13203b', light: '#ffffff' } })
      .then(setQr).catch(() => setQr(''))
  }, [card?.token])
  const ready = card?.state === 'ready'
  return <article className={`ticket${ready ? ' ready' : ''}`} aria-label="Admit card preview">
    <header><b>Admit card</b><span>Saptagiri State Recruitment Board</span></header>
    <div className="ticket-body">
      <div className="ticket-photo" aria-hidden="true">{(name ?? '?').split(' ').map(part => part[0]).slice(0, 2).join('')}</div>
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
