import { test, expect, type Page } from '@playwright/test'
import { firePointer, waitFrame } from './helpers'
import { openEditor } from './shell'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

/** A world point as a client point on the canvas. */
const toScreen = (page: Page, x: number, y: number) =>
  page.evaluate(([wx, wy]) => {
    const app = (window as Any).__pixiApp
    const r = app.canvas.getBoundingClientRect()
    const world = app.stage.children[0]
    return { x: r.left + wx * world.scale.x + world.position.x, y: r.top + wy * world.scale.y + world.position.y }
  }, [x, y])

/** The active layer's floors, as stored. */
const floors = (page: Page) =>
  page.evaluate(() => {
    const st = (window as Any).__store.getState()
    const layer = st.layers.find((l: Any) => l.id === st.ui.activeLayerId)
    return layer.children.filter((c: Any) => c.childType === 'shape') as Any[]
  })

// A big cave crossed by a stone room and a tunnel, as on Cave01: select the cave, N, drag one
// of its nodes. The cave keeps its rock and curves and only its own outline moves; the room and
// the tunnel are still there, each with the look it had.
test('node mode on a joined floor moves that floor alone', { tag: '@design' }, async ({ page }) => {
  await openEditor(page)
  const cave = await page.evaluate(() => {
    const st = (window as Any).__store.getState()
    const app = (window as Any).__pixiApp
    const world = app.stage.children[0]
    const r = app.canvas.getBoundingClientRect()
    // Round the middle of the view, so every node is on screen.
    const cx = Math.round((r.width / 2 - world.position.x) / world.scale.x)
    const cy = Math.round((r.height / 2 - world.position.y) / world.scale.y)
    const at = (pts: [number, number][]) => pts.map(([x, y]) => [cx + x, cy + y])
    const base = { childType: 'shape', visible: true, shapeType: 'polygon', textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff' }
    const l = structuredClone(st.layers.find((x: Any) => x.type === 'dungeon'))
    l.id = crypto.randomUUID(); l.name = 'Joins'; l.standaloneWalls = []; l.mergedFloor = null
    delete l.rooms; delete l.areas; delete l.thresholds; delete l.floorWallEdits; delete l.groups; delete l.caveOpenings; delete l.rockLines
    l.children = [
      { ...base, id: 'joins-cave', name: 'Cave', contours: [at([[-6, -4], [2, -5], [3, 3], [-5, 4]])], tangents: [[null, null, { tin: [cx + 4, cy + 1], tout: [cx + 2, cy + 5] }, null]], edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } },
      { ...base, id: 'joins-room', name: 'Room', contours: [at([[1, -2], [8, -2], [8, 4], [1, 4]])], textureTint: '#c08040', styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } },
      { ...base, id: 'joins-tunnel', name: 'Tunnel', contours: [at([[-9, -1], [-4, -1], [-4, 1], [-9, 1]])], edgeMaterial: 'GG_Cave_Ink', styleOverrides: { wallTextureSetId: '' } },
    ]
    st.addLayer(l)
    st.setActiveLayerId(l.id)
    st.setActiveTool('select')
    st.setSelectedIds(['joins-cave'])
    return { cx, cy }
  })
  await waitFrame(page, 4)
  const before = await floors(page)

  await page.keyboard.press('n')
  await expect.poll(() => page.evaluate(() => (window as Any).__store.getState().tools.shapeNodeEditId)).toBe('joins-cave')
  await expect(page.getByTestId('shell-card').locator('[data-setting="card.floor.nodes"]')).toContainText('4')

  const from = await toScreen(page, cave.cx - 6, cave.cy - 4)
  const to = await toScreen(page, cave.cx - 8, cave.cy - 6)
  await firePointer(page, 'pointerdown', from.x, from.y, 0.5, 1)
  await firePointer(page, 'pointermove', to.x, to.y, 0.5, 1)
  await firePointer(page, 'pointerup', to.x, to.y, 0, 0)
  await waitFrame(page, 4)

  const after = await floors(page)
  expect(after.map((f) => f.id)).toEqual(['joins-cave', 'joins-room', 'joins-tunnel'])
  expect(after[0].contours[0][0]).not.toEqual(before[0].contours[0][0])
  expect(after[0].contours[0].slice(1)).toEqual(before[0].contours[0].slice(1))
  expect(after[0].tangents).toEqual(before[0].tangents)
  expect(after[0].edgeMaterial).toBe('GG_Cave_Ink')
  expect(after[1]).toEqual(before[1])
  expect(after[2]).toEqual(before[2])
  await expect.poll(() => page.evaluate(() => (window as Any).__store.getState().tools.shapeNodeEditId)).toBe('joins-cave')

  await page.getByTestId('shell-top-actions').getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await floors(page)).map((f) => f.contours)).toEqual(before.map((f) => f.contours))
})
