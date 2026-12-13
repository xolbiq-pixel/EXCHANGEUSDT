import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './reference-overrides.css'
import './zenvex-pixel-match.css'
import './zenvex-four-screen.css'
import './zenvex-visual-lock.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
