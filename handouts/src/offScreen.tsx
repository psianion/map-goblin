import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Card } from './cards.ts'
import { sheetForTable } from './png.ts'
import { CardSheets } from './Sheet.tsx'

/** One picture a side, front first, small enough for a table. */
export async function drawSheets(sheets: HTMLElement[]): Promise<Blob[]> {
  const pictures: Blob[] = []
  for (const sheet of sheets) pictures.push(await sheetForTable(sheet))
  return pictures
}

/** Draws a card that isn't open: laid out at full size where nobody sees it, then taken away. */
export async function drawCard(card: Card): Promise<Blob[]> {
  const host = document.createElement('div')
  host.className = 'off-screen'
  host.inert = true
  document.body.append(host)
  const root = createRoot(host)
  try {
    flushSync(() => root.render(<CardSheets card={card} />))
    await document.fonts.ready
    // The sheet fits itself again just after its fonts arrive. A timer, because a tab in the background paints no frames.
    await new Promise((done) => setTimeout(done, 60))
    // A picture that can't be decoded is left out here as it is on the canvas.
    await Promise.all([...host.querySelectorAll('img')].map((img) => img.decode().catch(() => {})))
    return await drawSheets([...host.querySelectorAll<HTMLElement>('.sheet')])
  } finally {
    root.unmount()
    host.remove()
  }
}
