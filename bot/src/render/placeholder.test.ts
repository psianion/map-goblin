import { describe, expect, it } from 'vitest'
import { placeholderSvg, placeholderThumb, type PlaceholderKind } from './placeholder'

const KINDS: PlaceholderKind[] = ['dice', 'campaign', 'character', 'quest', 'purse', 'journal', 'handout', 'schedule', 'calendar']

describe('placeholder thumbnails', () => {
  it('draws every kind as dark ink on the parchment tile, with no currentColor left over', () => {
    for (const kind of KINDS) {
      const svg = placeholderSvg(kind)
      expect(svg).toContain('#e8dcc0')
      expect(svg).toContain('stroke="#3b2f23"')
      expect(svg).not.toContain('currentColor')
    }
  })

  it('scales the icon so its stroke is not a hairline at 80 px', () => {
    // Lucide strokes are 2 units on a 24 grid; at scale 3 on a 128 tile that is 6 px, 3.75 px at 80.
    expect(placeholderSvg('dice')).toContain('scale(3)')
  })

  it('rasters each kind to a distinct PNG and names the attachment', () => {
    const seen = new Set<string>()
    for (const kind of KINDS) {
      const { file, url } = placeholderThumb(kind)
      expect(file.data.subarray(1, 4).toString()).toBe('PNG')
      expect(url).toBe(`attachment://${file.name}`)
      seen.add(file.data.toString('base64'))
    }
    expect(seen.size).toBe(KINDS.length)
  })
})
