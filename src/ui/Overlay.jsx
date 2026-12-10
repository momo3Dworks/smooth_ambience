import { useSyncExternalStore } from 'react'
import { ui } from './store.js'
import { audio } from '../audio.js'
import './overlay.css'

const I = {
  x: <svg viewBox="0 0 24 24"><path fill="currentColor" d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.67l7.73-8.84L1.25 2.25h6.83l4.71 6.23 5.45-6.23Zm-1.16 17.52h1.83L7.08 4.13H5.12l11.96 15.64Z" /></svg>,
  linkedin: <svg viewBox="0 0 24 24"><path fill="currentColor" d="M20.45 20.45h-3.55v-5.57c0-1.33-.03-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12ZM7.12 20.45H3.56V9h3.56v11.45Z" /></svg>,
  portfolio: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.6 2.8 2.6 15.2 0 18M12 3c-2.6 2.8-2.6 15.2 0 18" /></svg>,
  orbit: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><ellipse cx="12" cy="12" rx="9.5" ry="4" /><path d="M12 2.5v19" opacity=".35" /><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" /></svg>,
  film: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="7" width="13" height="10" rx="1.5" /><path d="m16 10.5 5-2.5v8l-5-2.5" /></svg>,
  soundOn: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" /><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11" /></svg>,
  soundOff: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4Z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></svg>,
}
const LINKS = [
  ['X', 'https://x.com/MoMo3DWorks', I.x],
  ['LinkedIn', 'https://www.linkedin.com/in/yeberson-orta-tovar-43799015a/', I.linkedin],
  ['Portfolio', 'http://yebersonortaportfolio.vercel.app/', I.portfolio],
]

export function Overlay() {
  const s = useSyncExternalStore(ui.subscribe, ui.get)
  const toggleSound = () => { const on = !s.sound; ui.set({ sound: on }); audio.setEnabled(on) }
  return (
    <div className="ui">
      <div className="ui-id">
        <div className="ui-name">Yeberson Orta</div>
        <div className="ui-role">Creative Developer</div>
        <nav className="ui-links">
          {LINKS.map(([label, href, icon]) => (
            <a key={label} href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>{icon}</a>
          ))}
        </nav>
      </div>
      <div className="ui-controls">
        <button onClick={toggleSound} aria-pressed={s.sound} title={s.sound ? 'Mute' : 'Sound on'}>
          {s.sound ? I.soundOn : I.soundOff}<span>{s.sound ? 'Sound on' : 'Sound off'}</span>
        </button>
        <button onClick={() => ui.set({ freeCam: !s.freeCam })} aria-pressed={s.freeCam} title={s.freeCam ? 'Back to the cinematic camera' : 'Orbit freely around the crystals'}>
          {s.freeCam ? I.film : I.orbit}<span>{s.freeCam ? 'Cinematic' : 'Free camera'}</span>
        </button>
      </div>
      {s.freeCam && <div className="ui-hint">Drag to orbit · Scroll to zoom</div>}
    </div>
  )
}
