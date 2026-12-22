import { getFontEmbedCSS } from 'html-to-image'
import { pictureFor } from './send.ts'
// The card's own styles and nothing else: no studio rule, no theme, no Tailwind base.
import sheetCss from './sheet.css?inline'

async function toDataUrl(src: string): Promise<string> {
  if (src.startsWith('data:')) return src
  const blob = await (await fetch(src)).blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/**
 * Draws a sheet through an SVG that carries sheet.css and the card's fonts. html-to-image's toBlob
 * isn't used because it rounds font sizes down, which wraps text differently from the preview.
 */
async function draw(sheet: HTMLElement, pixelRatio: number): Promise<HTMLCanvasElement> {
  const w = sheet.offsetWidth, h = sheet.offsetHeight
  const style = document.createElement('style')
  style.textContent = (await getFontEmbedCSS(sheet)) + sheetCss

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(w * pixelRatio))
  svg.setAttribute('height', String(h * pixelRatio))
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
  const holder = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject')
  holder.setAttribute('width', '100%')
  holder.setAttribute('height', '100%')
  const copy = sheet.cloneNode(true) as HTMLElement
  // Editing controls live inside the sheet; they aren't part of the picture.
  copy.querySelectorAll('.tools, .row-tools, .picture-pick, .empty-side').forEach((el) => el.remove())
  // An SVG used as an image can't load other files, so pictures travel inside it.
  await Promise.all([...copy.querySelectorAll('img')].map(async (img) => { img.src = await toDataUrl(img.src) }))
  holder.append(style, copy)
  svg.append(holder)

  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = w * pixelRatio
  canvas.height = h * pixelRatio
  canvas.getContext('2d')!.drawImage(image, 0, 0)
  return canvas
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No image was produced'))), type, quality))

export const sheetToPng = async (sheet: HTMLElement) => toBlob(await draw(sheet, 3), 'image/png')

/** JPEG has no see-through, so the paper's torn edge goes on white. */
function onWhite(drawing: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = drawing.width
  canvas.height = drawing.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(drawing, 0, 0)
  return canvas
}

/** The same drawing as Export PNG's, small enough to send to a table. */
export function sheetForTable(sheet: HTMLElement): Promise<Blob> {
  const drawings = new Map<number, Promise<HTMLCanvasElement>>()
  return pictureFor(async (type, scale, quality) => {
    if (!drawings.has(scale)) drawings.set(scale, draw(sheet, scale))
    const drawing = await drawings.get(scale)!
    return toBlob(type === 'image/jpeg' ? onWhite(drawing) : drawing, type, quality)
  })
}
