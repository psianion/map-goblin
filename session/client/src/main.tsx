import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { initTheme } from '@dnd/ui'
import './index.css'
import App from './App.tsx'
import { useSessionStore } from './session/store'
import { initUiScale } from './shell/uiScale'

// One of the two e2e handles onto what a tab actually holds — the map store (`__STORE__`,
// exposed by @dnd/core the same way) is the other. Unguarded, because the §2.6 memory-dump
// row runs against a production build and asks exactly what this player's memory contains:
// a handle that disappears in the build under test cannot answer that. Nothing reachable
// through it is anything a script already running on this page could not read anyway.
const debug = window as Window & { __sessionStore?: typeof useSessionStore }
debug.__sessionStore = useSessionStore
// The scene-graph probe (`__testProbe`) reaches the renderer, so it is installed with the table
// and replay pages (pages/routeChunks.ts), never here on the home page's path.

// Before the first render, so neither theme flashes on load.
initTheme()
initUiScale()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
