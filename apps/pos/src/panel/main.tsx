import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Bundled font, the same as in the register.
import '@fontsource-variable/inter'
import '../styles.css'
import { applyTheme } from '../ui/theme'
import { ToastProvider } from '../ui/toasts'
import { PanelApp } from './PanelApp'
import { rememberRestaurant, slugFromPath } from './restaurant'

// The owner's panel in the cloud (task 1.11c-1): a second entry of the app, `panel.html`.

// panel.html (boot.js) already did this before painting; this covers the case where it did not run.
applyTheme()

// `/r/<slug>` leaves the restaurant written in on this phone and goes on to the panel.
const slug = slugFromPath(location.pathname)
if (slug) {
  rememberRestaurant(slug)
  history.replaceState(null, '', '/')
}

const root = document.getElementById('root')
if (!root) throw new Error('No se encontró el elemento #root')

createRoot(root).render(
  <StrictMode>
    <ToastProvider>
      <PanelApp />
    </ToastProvider>
  </StrictMode>,
)
