import { test, expect, type Locator, type Page } from '@playwright/test'
import { firePointer, waitFrame } from './helpers'
import { openEditor, pickFromFlyout } from './shell'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

type Pt = { x: number; y: number }

// Wooden and plaster walls. The grouped picker and the two-faced sets come with a pack that tags
// its wall sets `group-*` and `faced`; a run on packs without them skips what it cannot see.

/** Open floor in the warren, clear of its edges and of every drawn wall. */
const OPEN_FLOOR: Pt = { x: 34, y: 10 }

async function screenOf(page: Page, p: Pt): Promise<Pt> {
  return page.evaluate(([x, y]) => {
    const w = window as Any
    const r = w.__pixiApp.canvas.getBoundingClientRect()
    const wd = w.__pixiApp.stage.children[0]
    return { x: r.left + x * wd.scale.x + wd.position.x, y: r.top + y * wd.scale.x + wd.position.y }
  }, [p.x, p.y])
}

async function click(page: Page, p: Pt): Promise<void> {
  const at = await screenOf(page, p)
  await firePointer(page, 'pointermove', at.x, at.y)
  await firePointer(page, 'pointerdown', at.x, at.y, 0.5, 1)
  await firePointer(page, 'pointerup', at.x, at.y)
  await waitFrame(page, 3)
}

/** A screenshot of the world box `reach` cells round `c`, as base64, for before and after. */
async function region(page: Page, c: Pt, reach: number): Promise<string> {
  const a = await screenOf(page, { x: c.x - reach, y: c.y - reach })
  const b = await screenOf(page, { x: c.x + reach, y: c.y + reach })
  const png = await page.screenshot({ clip: { x: Math.round(a.x), y: Math.round(a.y), width: Math.round(b.x - a.x), height: Math.round(b.y - a.y) } })
  return png.toString('base64')
}

const activeWalls = (page: Page) =>
  page.evaluate(() => {
    const s = (window as Any).__store.getState()
    return s.layers.find((l: Any) => l.id === s.ui.activeLayerId).standaloneWalls.map((w: Any) => ({ id: w.id, points: w.points, textureSetId: w.textureSetId }))
  })

const select = (page: Page, id: string | null) => page.evaluate((x) => (window as Any).__store.getState().setSelectedIds(x ? [x] : []), id)

async function openWalls(page: Page): Promise<void> {
  await openEditor(page)
  await page.evaluate(() => {
    const st = (window as Any).__store.getState()
    st.setActiveLayerId(st.layers.find((x: Any) => x.type === 'dungeon').id)
  })
  await pickFromFlyout(page, 'Design', 'Wall')
}

/** Draws a straight wall along x from OPEN_FLOOR and picks it: the wall card shows. */
async function drawPickedWall(page: Page): Promise<string> {
  await click(page, OPEN_FLOOR)
  await click(page, { x: OPEN_FLOOR.x + 4, y: OPEN_FLOOR.y })
  await page.keyboard.press('Enter')
  await waitFrame(page, 4)
  const id = (await activeWalls(page)).at(-1)!.id as string
  await select(page, id)
  await expect(page.getByTestId('shell-card')).toBeVisible()
  return id
}

/** The group headings over a picker's runs of tiles, in order, the bare runs left out. */
const headings = (picker: Locator) =>
  picker.locator('[data-swatch-group]').evaluateAll((runs) => runs.map((r) => (r as HTMLElement).dataset.swatchGroup).filter(Boolean))

/**
 * The first wall set in the card's Wood or Plaster and wood runs that brings Flip faces: a faced
 * set. Picks it on the wall. Null when the packs have none.
 */
async function pickFacedSet(page: Page): Promise<string | null> {
  const card = page.getByTestId('shell-card')
  const picker = card.locator('[data-setting="card.wall.set"]')
  const candidates = await picker
    .locator('[data-swatch-group="Wood"] [data-swatch], [data-swatch-group="Plaster and wood"] [data-swatch]')
    .evaluateAll((tiles) => tiles.map((t) => t.getAttribute('data-swatch')!))
  for (const set of candidates) {
    await picker.locator(`[data-swatch="${set}"]`).click()
    if (await card.locator('[data-setting="card.wall.flipFaces"]').isVisible()) return set
  }
  return null
}

test('wall pickers: sets under Stone, Wood, then Plaster and wood, as pictures, scrolling', { tag: '@design' }, async ({ page }) => {
  await openWalls(page)
  await drawPickedWall(page)
  const picker = page.getByTestId('shell-card').locator('[data-setting="card.wall.set"]')
  await expect(picker).toBeVisible()
  const found = await headings(picker)
  test.skip(found.length === 0, 'no pack tags its wall sets with a group')
  // The order is fixed, whichever of the three the packs bring.
  const order = ['Stone', 'Wood', 'Plaster and wood']
  expect(found).toEqual(order.filter((h) => found.includes(h)))
  // Pictures, never a name dropdown.
  expect(await picker.locator('select, [role="combobox"]').count()).toBe(0)
  expect(await picker.locator('[data-swatch] canvas').count()).toBeGreaterThan(0)
  const scroller = picker.locator('[data-composite="swatches"]')
  expect(await scroller.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
  expect(await scroller.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(236)
})

test('Flip faces: shown for a faced set only, moves the face across the wall in one undo step', { tag: '@design' }, async ({ page }) => {
  await openWalls(page)
  const id = await drawPickedWall(page)
  const card = page.getByTestId('shell-card')
  // The layer's own set is a stone one: no faces to flip.
  await expect(card.locator('[data-setting="card.wall.flipFaces"]')).toHaveCount(0)
  const faced = await pickFacedSet(page)
  test.skip(!faced, 'no faced wall set in the packs')

  const mid = { x: OPEN_FLOOR.x + 2, y: OPEN_FLOOR.y }
  const read = async () => {
    await select(page, null)
    await page.mouse.move(2, 500)
    await waitFrame(page, 6)
    const shot = await region(page, mid, 0.6)
    await select(page, id)
    return shot
  }
  await expect.poll(async () => (await read()).length, { message: 'the faced set draws' }).toBeGreaterThan(0)
  const before = await read()
  const pointsBefore = (await activeWalls(page)).find((w) => w.id === id)!.points

  await card.locator('[data-setting="card.wall.flipFaces"]').getByRole('button', { name: 'Flip faces' }).click()
  const pointsAfter = (await activeWalls(page)).find((w) => w.id === id)!.points
  expect(pointsAfter).toEqual([...pointsBefore].reverse())
  await expect.poll(read, { message: 'the decorated side moves across the wall' }).not.toBe(before)

  await page.getByTestId('shell-top-actions').getByRole('button', { name: 'Undo' }).click()
  expect((await activeWalls(page)).find((w) => w.id === id)!.points).toEqual(pointsBefore)
  expect((await activeWalls(page)).find((w) => w.id === id)!.textureSetId).toBe(faced)
  await expect.poll(read, { message: 'undo puts the face back' }).toBe(before)
})

test('a faced room lays the same faces clicked either way round', { tag: '@design' }, async ({ page }) => {
  await openWalls(page)
  await drawPickedWall(page)
  const faced = await pickFacedSet(page)
  test.skip(!faced, 'no faced wall set in the packs')

  const corner = { x: OPEN_FLOOR.x, y: OPEN_FLOOR.y + 3 }
  const ring = (order: 'cw' | 'acw'): [number, number][] => {
    const [x, y] = [corner.x, corner.y]
    const cw: [number, number][] = [[x, y], [x + 6, y], [x + 6, y + 4], [x, y + 4]]
    // The same corners the other way round.
    return order === 'cw' ? cw : [...cw].reverse()
  }
  const lay = (order: 'cw' | 'acw') =>
    page.evaluate(
      ({ contour, set, n }) => {
        const st = (window as Any).__store.getState()
        const layer = st.layers.find((l: Any) => l.id === st.ui.activeLayerId)
        ;(window as Any).__store.setState((d: Any) => {
          d.layers.find((l: Any) => l.id === layer.id).style.wallTextureSetId = set
        })
        st.addChild(layer.id, {
          id: `wood-room-${n}`, name: 'Wood room', childType: 'shape', visible: true, shapeType: 'polygon',
          contours: [contour], textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
        })
      },
      { contour: ring(order), set: faced, n: order },
    )
  const shotOf = async () => {
    await select(page, null)
    await page.mouse.move(2, 500)
    await waitFrame(page, 8)
    return region(page, { x: corner.x + 3, y: corner.y }, 0.8)
  }

  await lay('cw')
  const clockwise = await shotOf()
  await page.evaluate(() => {
    const st = (window as Any).__store.getState()
    st.removeChild(st.ui.activeLayerId, 'wood-room-cw')
  })
  await lay('acw')
  await expect.poll(shotOf, { message: 'the top wall reads the same clicked the other way round' }).toBe(clockwise)
})
