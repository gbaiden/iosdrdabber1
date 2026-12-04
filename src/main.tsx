import { StrictMode } from 'react'
import { Capacitor } from '@capacitor/core'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { installKeyboardLock } from './keyboardLock'

installKeyboardLock()

// Inside the phone apps the page runs edge to edge under the status bar and
// home indicator / gesture bar. App.css pads for them under html.ios and
// html.android, so the web keeps its current layout.
//
// Android: Capacitor 8's SystemBars stops padding the WebView itself once the
// page has viewport-fit=cover (index.html, for iOS) and the WebView is 140+,
// and leaves the safe areas to the page instead. Without html.android the
// header sat under the clock and the bottom bar under the gesture bar.
const platform = Capacitor.getPlatform()
if (platform === 'ios' || platform === 'android') {
  document.documentElement.classList.add(platform)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
