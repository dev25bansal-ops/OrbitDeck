import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { loadSpacecraftProfile } from './data/profileLoader'

// G1 boot wiring: the runtime spacecraft profile must be ACTIVE before the
// first render, or ConsoleLayout/panelSampling would resolve the bundled
// catalog and then swap mid-session when the fetch lands. `loadSpacecraftProfile`
// handles ?profile= (validated names only), the nginx SPA-fallback guard
// (deploy/nginx.conf:159-161 answers a missing profile with index.html), the
// default fallback, and the bundled-catalog fallback with a visible
// `[spacecraftProfile]` diagnostic. It never throws; a failure boots the console
// on the bundled catalog rather than on an empty one.
// It is deliberately top-level-awaited: Vite supports it, and rendering first
// would make the profile a race rather than a boot fact.
await loadSpacecraftProfile()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
