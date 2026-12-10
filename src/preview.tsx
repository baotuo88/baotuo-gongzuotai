import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { StandaloneGate } from './client/app/StandaloneGate'
import './client/styles.css'
import './preview.css'

const root = document.getElementById('root')

if (!root) {
  throw new Error('Preview root element is missing')
}

createRoot(root).render(
  <StrictMode>
    <StandaloneGate />
  </StrictMode>,
)
