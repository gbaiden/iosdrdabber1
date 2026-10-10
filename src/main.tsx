import { StrictMode } from 'react'
import { Capacitor } from '@capacitor/core'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { installKeyboardLock } from './keyboardLock'

installKeyboardLock()

// Inside the iPhone app the page runs edge to edge under the status bar and
// home indicator. App.css pads for them under html.ios only, so Android and
// the web keep their current layout.
if (Capacitor.getPlatform() === 'ios') {
  document.documentElement.classList.add('ios')
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
