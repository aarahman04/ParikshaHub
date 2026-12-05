import { createRoot } from 'react-dom/client'
import { Board } from './board'
import { Candidate, Verification } from './candidate'
import './style.css'

const location = window.location.pathname
createRoot(document.getElementById('root')!).render(
  location.startsWith('/verify/') ? <Verification token={location.split('/').at(-1)!}/> :
    location === '/candidate' ? <Candidate/> : <Board/>
)
