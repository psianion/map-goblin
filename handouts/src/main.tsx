import '@fontsource/ibm-plex-sans/latin-400-italic.css'
import '@fontsource/alegreya/400.css'
import '@fontsource/alegreya/400-italic.css'
import '@fontsource/alegreya/700.css'
import '@fontsource/alegreya/700-italic.css'
import '@fontsource/cinzel-decorative/latin-700.css'
import '@fontsource/special-elite/latin-400.css'
import { initTheme, TooltipProvider } from '@dnd/ui'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { App } from './App.tsx'
import './styles.css'
// After the studio styles, so the card's own pins win over Tailwind's base.
import './sheet.css'

initTheme()
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
    <Toaster position="bottom-center" offset={44} />
  </TooltipProvider>,
)
