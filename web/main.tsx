import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Board } from './board'
import { Candidate, Verification } from './candidate'
import { Home } from './home'
import { AnswerSheet } from './sheet'
import { canTransition } from './shared'
import './style.css'

// Without the View Transitions API, pages fall back to a CSS entrance animation.
if (!canTransition) document.documentElement.classList.add('no-vt')
const location = window.location.pathname
const root = createRoot(document.getElementById('root')!)
// Render synchronously so a cross-page view transition captures the new page, not an empty root.
flushSync(() => root.render(
  location.startsWith('/verify/') ? <Verification token={location.split('/').at(-1)!}/> :
    location === '/candidate' ? <Candidate/> : location === '/sheet' ? <AnswerSheet/> : location === '/board' ? <Board/> : <Home/>
))
