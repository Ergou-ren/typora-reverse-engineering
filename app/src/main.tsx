import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './tokens.css'
import './styles.css'

// The preferences window loads the same bundle with `#preferences` and
// renders the preferences UI instead of the workbench. Lazy-loaded so the
// main window never pays for it.
export const PreferencesApp = lazy(() => import('./preferences/PreferencesApp'))

const isPreferences = window.location.hash === '#preferences'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isPreferences ? (
      <Suspense fallback={null}>
        <PreferencesApp />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
)
