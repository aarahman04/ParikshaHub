import { BookOpenCheck, CircleAlert, CircleCheck, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'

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

export function Brand() {
  return <a className="brand" href="/"><span className="brand-icon"><BookOpenCheck size={25}/></span>
    <span><strong>ParikshaHub</strong><small>Saptagiri Recruitment Board</small></span></a>
}

export function Status({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'good' | 'warn' | 'neutral' }) {
  return <span className={`status ${tone}`}><i/>{children}</span>
}
export function Message({ text, error, pending }: { text?: string; error?: string; pending?: string }) {
  if (pending) return <div className="message pending" role="status"><LoaderCircle className="spin" size={17}/>{pending}</div>
  if (error) return <div className="message error" role="alert"><CircleAlert size={17}/>{error}</div>
  return text ? <div className="message success" role="status"><CircleCheck size={17}/>{text}</div> : null
}
export const number = (n: number) => n.toLocaleString('en-IN')
export const dateTime = (value: string) => new Date(value).toLocaleString('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
}) + ' IST'
export const centreName = (value?: string | null) => value ? value.toLowerCase().replaceAll('-', ' ').replace(/\b\w/g, char => char.toUpperCase()) : '—'
