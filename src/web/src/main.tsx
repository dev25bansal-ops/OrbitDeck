import { StrictMode, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { loadSpacecraftProfile } from './data/profileLoader'

// G1 boot wiring: the runtime spacecraft profile should be active before the
// console's instrument panels resolve their channel catalogs, but first paint
// must not wait on a network fetch. index.html ships an interim loading
// placeholder; we render App immediately (the bundled catalog resolves until
// the profile lands), kick off the load in parallel, and re-render App once
// it settles so every panel re-resolves against the loaded profile.
// `loadSpacecraftProfile` never throws: failures resolve to the bundled
// catalog with a `[spacecraftProfile]` diagnostic, which is exactly the
// fallback the previous top-level await produced. We still attach a catch so
// a rejected promise can never surface as an unhandled rejection.
let profileSettled = false
const profileListeners = new Set<() => void>()
function subscribeProfile(onChange: () => void): () => void {
  profileListeners.add(onChange)
  return () => {
    profileListeners.delete(onChange)
  }
}
function getProfileSnapshot(): boolean {
  return profileSettled
}
function ProfileGate({ children }: { children: React.ReactNode }) {
  // Re-render once the profile promise settles. The snapshot is a boolean so
  // React only re-renders on the pending -> settled transition, never on
  // unrelated module state. While pending, children read the bundled catalog
  // through channelResolver (activeProfile === null), which is the same
  // resolution the old await produced on any fetch failure.
  useSyncExternalStore(subscribeProfile, getProfileSnapshot, getProfileSnapshot)
  return <>{children}</>
}

void loadSpacecraftProfile()
  .catch(() => {
    // loadSpacecraftProfile documents that it never throws; this guard keeps
    // a future regression from blocking boot or leaking an unhandled rejection.
  })
  .finally(() => {
    profileSettled = true
    profileListeners.forEach((listener) => listener())
  })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ProfileGate>
        <App />
      </ProfileGate>
    </ErrorBoundary>
  </StrictMode>,
)
