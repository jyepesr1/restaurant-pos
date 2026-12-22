import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Bundled fonts (the app works without internet): Inter, the one family of
// the whole app (ADR-024).
import '@fontsource-variable/inter'
import { App } from './App'
import './styles.css'
import { applyTheme } from './ui/theme'
import { ToastProvider } from './ui/toasts'

// index.html already did this before painting; this covers the case where the script did not run.
applyTheme()

const root = document.getElementById('root')
if (!root) throw new Error('No se encontró el elemento #root')

createRoot(root).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
