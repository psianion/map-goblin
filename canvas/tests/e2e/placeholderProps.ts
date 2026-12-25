// The flat-colour placeholder props (tests/fixtures/packs/test-props) for a spec that stamps a
// prop or opens a test map that holds some: the shipped packs have none. The page's own request
// for the pack index is answered with the shipped index plus this pack, and the pack's files
// from disk, so the app installs it like any other. Call it before the page loads the app.

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'

const DIR = fileURLToPath(new URL('../fixtures/packs/test-props/', import.meta.url))
const INDEX = fileURLToPath(new URL('../../public/packs/index.json', import.meta.url))
const MANIFEST_FILE = readdirSync(DIR).find((f) => /^pack-[0-9a-f]+\.json$/.test(f))!
const MANIFEST = JSON.parse(readFileSync(DIR + MANIFEST_FILE, 'utf8')) as {
  version: string
  bundleSize: number
  theme: string[]
  entries: Record<string, { frame: { w: number; h: number } }>
}

export async function servePlaceholderProps(page: Page): Promise<void> {
  await page.route(/^http:\/\/localhost:\d+\/packs\/index\.json/, async (route) => {
    const index = JSON.parse(readFileSync(INDEX, 'utf8'))
    index.packs['test-props'] = {
      version: MANIFEST.version,
      bundleSize: MANIFEST.bundleSize,
      entryCount: Object.keys(MANIFEST.entries).length,
      themes: MANIFEST.theme,
      preview: '',
      manifest: `test-props/${MANIFEST_FILE}`,
    }
    await route.fulfill({ json: index })
  })
  await page.route(/\/packs\/test-props\/[^/?]+/, (route) =>
    route.fulfill({ path: DIR + new URL(route.request().url()).pathname.split('/').pop()! }),
  )
}

/** A placeholder's picture size in squares (200 px a square), read from its manifest. */
export function placeholderCells(assetId: string): { w: number; h: number } {
  const { frame } = MANIFEST.entries[assetId.replace(/^test-props:/, '')]
  return { w: frame.w / 200, h: frame.h / 200 }
}
