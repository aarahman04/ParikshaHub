import { CircleAlert, CircleCheck, LoaderCircle, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'

export const demoToken = 'local-demo-operator'
export const districts = ['Nandipur', 'Velagiri', 'Kaveri']
export const districtCodes = districts.map(name => name.toUpperCase())
export const pools = districtCodes.flatMap((district, index) => [0, 1, 2, 3].map(capabilities => ({
  id: `${district}-${capabilities}`, center: `${district}-CENTRE`, district, shift: index + 1,
  capabilities, capacity: capabilities ? 12 : 36,
})))

type Options = { token?: string; method?: string; body?: object }
export async function request(path: string, { token, method = 'GET', body }: Options = {}) {
  const response = await fetch(`/api/${path}`, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(12000) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`)
  return result
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
export const canTransition = typeof document !== 'undefined' && 'startViewTransition' in document
/** Runs a state change inside a view transition. `dir` picks the slide direction of the page content. */
export function transition(update: () => void, dir: 'forward' | 'back' | 'swap' = 'forward') {
  if (!canTransition || reduced() || document.hidden) { update(); return }
  document.documentElement.dataset.dir = dir
  const view = document.startViewTransition(() => flushSync(update))
  // An overlapping navigation skips the animation; the update itself still runs.
  view.ready.catch(() => {}); view.finished.catch(() => {})
  // A background tab may never paint the old frame; skip the animation so the update still runs.
  const stall = setTimeout(() => view.skipTransition(), 400)
  view.updateCallbackDone.finally(() => clearTimeout(stall)).catch(() => {})
}

export function Brand({ href = '/' }: { href?: string }) {
  return <a className="brand" href={href}>
    <svg className="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
      <rect x="1" y="1" width="38" height="38" rx="9"/>
      {[0, 1, 2].map(row => [0, 1, 2].map(col => <circle key={`${row}${col}`} cx={11 + col * 9} cy={11 + row * 9} r="3.2"
        className={(row === 0 && col === 1) || (row === 1 && col === 2) || (row === 2 && col === 0) ? 'on' : ''}/>))}
    </svg>
    <span><strong>ParikshaHub</strong><small>Saptagiri State Recruitment Board</small></span></a>
}

export type Step = { label: string; detail?: string; done: boolean; current?: boolean }
/** The exam journey drawn as a row of answer-sheet bubbles, filled as each stage completes. */
export function Bubbles({ steps, onPick }: { steps: Step[]; onPick?: (index: number) => void }) {
  return <ol className="bubbles">{steps.map((step, index) => {
    const body = <><span className={`bubble${step.done ? ' filled' : ''}${step.current ? ' current' : ''}`} aria-hidden="true">
      <span>{index + 1}</span></span><span className="bubble-text"><b>{step.label}</b>{step.detail && <small>{step.detail}</small>}</span>
      <span className="sr-only">{step.done ? ', complete' : step.current ? ', in progress' : ', not started'}</span></>
    return <li key={step.label}>{onPick ? <button type="button" onClick={() => onPick(index)}>{body}</button> : <div>{body}</div>}</li>
  })}</ol>
}

export function Status({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'good' | 'warn' | 'neutral' | 'bad' }) {
  return <span className={`status ${tone}`}><i/>{children}</span>
}
export function Message({ text, error, pending }: { text?: string; error?: string; pending?: string }) {
  if (pending) return <div className="message pending" role="status" key={pending}><LoaderCircle className="spin" size={17}/>{pending}</div>
  if (error) return <div className="message error" role="alert" key={error}><CircleAlert size={17}/>{error}</div>
  return text ? <div className="message success" role="status" key={text}><CircleCheck size={17}/>{text}</div> : null
}

export type Activity = { error?: string; pending?: string; text?: string }
/** Floating feedback for actions; success notes clear themselves, errors stay until dismissed. */
export function Toast({ activity, onClose }: { activity: Activity; onClose: () => void }) {
  const [leaving, setLeaving] = useState(false)
  const message = activity.pending ?? activity.error ?? activity.text
  useEffect(() => {
    setLeaving(false)
    if (!activity.text || activity.pending || activity.error) return
    const timer = setTimeout(() => setLeaving(true), 4200)
    return () => clearTimeout(timer)
  }, [activity])
  if (!message) return null
  const tone = activity.pending ? 'pending' : activity.error ? 'error' : 'success'
  return <div className="toast-region" aria-live="polite">
    <div className={`toast ${tone}${leaving ? ' leaving' : ''}`} key={message} role={activity.error ? 'alert' : 'status'}
      onAnimationEnd={event => { if (leaving && event.animationName === 'toast-out') onClose() }}>
      {activity.pending ? <LoaderCircle className="spin" size={18}/> : activity.error ? <CircleAlert size={18}/> : <CircleCheck size={18}/>}
      <span>{message}</span>
      {!activity.pending && <button className="toast-close" onClick={onClose} aria-label="Dismiss"><X size={15}/></button>}
    </div></div>
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div className="skeleton" aria-hidden="true">{Array.from({ length: rows }, (_, i) => <i key={i}/>)}</div>
}

export const number = (n: number) => n.toLocaleString('en-IN')
export const dateTime = (value: string) => new Date(value).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}) + ' IST'
export const centreName = (value?: string | null) => value ? value.toLowerCase().replaceAll('-', ' ').replace(/\b\w/g, char => char.toUpperCase()) : '—'

/** The decorative answer sheet on the sign-in screens; its bubbles fill once on load. */
export function SheetArt({ title }: { title: string }) {
  const answers = [1, 3, 0, 2, 2, 1, 3, 0]
  return <div className="sheet-art" aria-hidden="true">
    <div className="sheet-head"><span>{title}</span><span className="sheet-roll">{'4071'.split('').map((d, i) => <i key={i}>{d}</i>)}</span></div>
    <div className="sheet-rows">{answers.map((answer, row) => <div className="sheet-row" key={row}><em>{row + 1}</em>
      {'ABCD'.split('').map((letter, col) => <span key={letter} className={col === answer ? 'mark' : ''}
        style={col === answer ? { animationDelay: `${300 + row * 110}ms` } : undefined}>{letter}</span>)}</div>)}</div>
    <div className="timing">{Array.from({ length: 14 }, (_, i) => <i key={i}/>)}</div>
  </div>
}
