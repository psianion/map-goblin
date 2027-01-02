// The dock's one rule: everything in it is inside it, or comes inside it by scrolling, on every
// tool, map and window size. The tools are read from the registry, so a new one is covered here
// as soon as it exists.

import { expect, test, type Locator, type Page } from '@playwright/test'
import { gotoApp, waitFrame } from './helpers'
import { servePlaceholderProps } from './placeholderProps'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

const WIDTHS = [1280, 1366, 1440, 1536, 1920]

interface Sweep {
  /** Each thing out of reach: where, what, and by how much. */
  cut: string[]
  /** Every dock looked at: the tool, what it was set to, and how many controls it held. */
  docks: { at: string; controls: number; height: number }[]
}

/** Five levels with long names, twelve layers on the one shown, six heights on the first of them. */
async function loadMap(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = (window as Any).__store
    const names = ['Bell tower and rookery', 'Upper gallery of the drowned saints', 'Great hall', 'Undercroft, flooded and half collapsed', 'The crypt beneath the crypt']
    store.setState((s: Any) => {
      const first = s.layers.find((l: Any) => l.type === 'dungeon')
      const shown = s.ui.activeLevelId
      const plain = JSON.parse(JSON.stringify(first))
      s.levels = names.map((name, i) => ({ id: i === 2 ? shown : `level-${i}`, name }))
      for (let i = 1; i < 12; i++) s.layers.push({ ...plain, id: `layer-${i}`, name: `Collapsed passage ${i}`, children: [], walls: [] })
      first.children.push({
        id: 'field', name: 'Field', childType: 'shape', visible: true, shapeType: 'rectangle',
        contours: [[[0, 0], [24, 0], [24, 8], [0, 8]]],
        textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
      })
      ;[3, 2, 1, -1, -2].forEach((height, i) => {
        const x = 1 + i * 4
        first.children.push({
          id: `rise-${i}`, name: `Rise ${i}`, childType: 'plateau', visible: true, height, edge: 'cliff',
          contours: [[[x, 2], [x + 3, 2], [x + 3, 6], [x, 6]]],
        })
      })
    })
  })
  await waitFrame(page, 4)
  const dock = page.getByTestId('shell-dock')
  await expect(dock.locator('[data-layer-tile]')).toHaveCount(12)
  await expect(dock.getByTestId('shell-height-card')).toHaveCount(6)
}

/** Every tool, each Set up tab and each choice of a dock row at the window's width, in the page so a step costs two frames. */
function sweep(page: Page, width: number): Promise<Sweep> {
  return page.evaluate(async (width) => {
    const load = (path: string) => import(/* @vite-ignore */ path) as Promise<Any>
    const [{ registry, bindingOf }, { pickTool }, { useShell }] = await Promise.all([
      load('/src/editor/registry/index.ts'), load('/src/editor/surfaces/hooks.ts'), load('/src/editor/shell/shellStore.ts'),
    ])
    const store = (window as Any).__store
    const settle = async () => {
      for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
    }
    const out: Sweep = { cut: [], docks: [] }
    const SLACK = 1
    const scrolls = (v: string) => v === 'auto' || v === 'scroll'

    const look = (at: string) => {
      const dock = document.querySelector<HTMLElement>('[data-testid="shell-dock"]')!
      const box = dock.getBoundingClientRect()
      const clipsOf = (el: HTMLElement) => {
        const list: { el: HTMLElement; x: string; y: string }[] = []
        for (let p = el.parentElement!; p !== dock.parentElement; p = p.parentElement!) {
          const s = getComputedStyle(p)
          if (s.overflowX !== 'visible' || s.overflowY !== 'visible') list.push({ el: p, x: s.overflowX, y: s.overflowY })
        }
        return list
      }
      const things = [...dock.querySelectorAll<HTMLElement>('button, input, [role="slider"], [role="switch"], [role="radio"], [data-composite="dock-column"] > :first-child')]
        // The 1 px inputs behind a slider's thumb and a switch are for a screen reader only.
        .filter((el) => el.offsetWidth > 1 && el.offsetHeight > 1 && !el.closest('[aria-hidden="true"]'))
      for (const el of things) {
        const clips = clipsOf(el)
        const was = clips.map((c) => [c.el.scrollLeft, c.el.scrollTop])
        // Only what a hand can scroll, the inner row first, and only as far as it takes.
        for (const c of clips) {
          const r = el.getBoundingClientRect()
          const b = c.el.getBoundingClientRect()
          if (scrolls(c.x)) c.el.scrollLeft += Math.min(0, r.left - b.left) + Math.max(0, r.right - b.right)
          if (scrolls(c.y)) c.el.scrollTop += Math.min(0, r.top - b.top) + Math.max(0, r.bottom - b.bottom)
        }
        const r = el.getBoundingClientRect()
        const column = el.closest('[data-composite="dock-column"]')!.getBoundingClientRect()
        // Inside the dock, inside everything in it that clips, and not lying over the next column.
        const over = Math.max(
          0,
          ...[...clips.map((c) => c.el.getBoundingClientRect()), box].flatMap((b) => [b.left - r.left, r.right - b.right, b.top - r.top, r.bottom - b.bottom]),
          column.left - r.left,
          r.right - column.right,
        )
        if (over > SLACK) out.cut.push(`${width} ${at}: ${el.getAttribute('aria-label') ?? el.textContent} by ${Math.round(over)}`)
        clips.forEach((c, i) => c.el.scrollTo(was[i][0], was[i][1]))
      }
      if (box.left < 0 || box.right > window.innerWidth) out.cut.push(`${width} ${at}: the dock itself leaves the window`)
      out.docks.push({ at, controls: things.length, height: box.height })
    }

    for (const tool of registry.tools) {
      pickTool(tool)
      await settle()
      look(tool.label)
      for (const tab of tool.tabs ?? []) {
        useShell.getState().setDockTab(tab.id)
        await settle()
        look(`${tool.label}, ${tab.label}`)
      }
      useShell.getState().setDockTab(null)
      // Each choice of a row brings its own controls: a polygon's sides, a slope's direction.
      for (const def of registry.settingsByHome(tool.id, 'dock').filter((d: Any) => d.control === 'seg')) {
        const binding = bindingOf(def)
        const before = binding.read(store.getState())
        for (const o of def.options.filter((o: Any) => !o.disabled && !Object.is(o.value, before))) {
          binding.write(store, o.value)
          await settle()
          look(`${tool.label}, ${def.label} ${o.label}`)
        }
      }
      if (tool.id === 'floor') {
        store.setState((s: Any) => { s.tools.settings.floorClearWater = true })
        await settle()
        look('Floor, Clear water')
        store.setState((s: Any) => { s.tools.settings.floorClearWater = false })
      }
    }
    return out
  }, width)
}

for (const [map, load] of [['a new map', null], ['a map with many levels, layers and heights', loadMap]] as const) {
  test(`nothing in the dock is out of reach, whatever the tool and the window: ${map}`, { tag: '@layers' }, async ({ page }, info) => {
    await page.setViewportSize({ width: WIDTHS[0], height: 800 })
    await servePlaceholderProps(page)
    await gotoApp(page)
    await load?.(page)
    const cut: string[] = []
    let docks = 0
    let controls = 0
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 })
      await waitFrame(page, 2)
      const found = await sweep(page, width)
      cut.push(...found.cut)
      docks += found.docks.length
      controls += found.docks.reduce((n, d) => n + d.controls, 0)
      for (const d of found.docks) {
        expect(d.height, `${width} ${d.at}`).toBe(112)
        // The level and its menu, the layers' two buttons and a layer, at the very least.
        expect(d.controls, `${width} ${d.at}`).toBeGreaterThan(load ? 50 : 10)
      }
      // The family tools and the rail's: a registry that failed to load would leave none.
      expect(found.docks.length).toBeGreaterThan(20)
    }
    info.annotations.push({ type: 'swept', description: `${docks} docks, ${controls} controls` })
    expect(cut).toEqual([])
  })
}

test('a full dock: the wheel, Tab and a dragged layer all reach what is hidden, and the map stays put', { tag: '@layers' }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await servePlaceholderProps(page)
  await gotoApp(page)
  await loadMap(page)
  await page.keyboard.press('w')
  const dock = page.getByTestId('shell-dock')
  await expect(dock.locator('[data-column="Corner style"]')).toBeAttached()
  const row = page.getByTestId('shell-dock-row')
  const layers = dock.getByRole('group', { name: 'Layers' })
  const levels = dock.locator('[data-column="level"] [data-composite="level-list"]')
  const left = (l: Locator) => l.evaluate((el) => Math.round(el.scrollLeft))
  const most = (l: Locator) => l.evaluate((el) => el.scrollWidth - el.clientWidth)
  const zoom = () => page.evaluate(() => (window as Any).__pixiApp.stage.children[0].scale.x)
  const before = await zoom()
  expect(await most(row)).toBeGreaterThan(0)

  // The level list takes the wheel until its last row, then the dock does.
  await levels.evaluate((el) => { el.scrollTop = 0 })
  await levels.hover()
  await page.mouse.wheel(0, 20)
  await expect.poll(() => levels.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect(await left(row)).toBe(0)
  await levels.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.mouse.wheel(0, 30)
  await expect.poll(() => left(row)).toBe(30)
  await row.evaluate((el) => { el.scrollLeft = 0 })

  // So does a picture strip, until its last tile.
  const start = await left(layers)
  await layers.hover()
  await page.mouse.wheel(0, 60)
  await expect.poll(() => left(layers)).toBe(start + 60)
  expect(await left(row)).toBe(0)
  await layers.evaluate((el) => { el.scrollLeft = el.scrollWidth })
  await page.mouse.wheel(0, 40)
  await expect.poll(() => left(row)).toBe(40)
  expect(await zoom()).toBe(before)

  // Tab to the last control: it lands in the dock, clear of the fade.
  await row.evaluate((el) => { el.scrollLeft = 0 })
  const last = dock.getByRole('button', { name: 'From library' })
  await dock.locator('[data-column="Corner style"] button').last().focus()
  for (let i = 0; i < 20 && !(await last.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(last).toBeFocused()
  const at = (await last.boundingBox())!
  const box = (await dock.boundingBox())!
  expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width)
  expect(await left(row)).toBe(await most(row))

  // Another tool starts from the left again.
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as Any).__store.getState().setActiveTool('door'))
  await expect.poll(() => left(row)).toBe(0)

  // A layer held at the strip's end scrolls it on, and lands on the last place.
  const order = () => page.evaluate(() => (window as Any).__store.getState().layers.filter((l: Any) => l.type === 'dungeon').map((l: Any) => l.name))
  const moved = (await order())[8]
  const end = await most(layers)
  const strip = (await layers.boundingBox())!
  const held = dock.locator('[data-layer-tile]').nth(8)
  await held.evaluate((el) => { el.parentElement!.scrollLeft += el.getBoundingClientRect().left - el.parentElement!.getBoundingClientRect().left })
  const from = (await held.boundingBox())!
  expect(await left(layers)).toBeLessThan(end - 50)
  await page.mouse.move(from.x + 20, from.y + 30)
  await page.mouse.down()
  await page.mouse.move(strip.x + strip.width - 20, from.y + 30, { steps: 5 })
  await page.mouse.move(strip.x + strip.width - 8, from.y + 30, { steps: 3 })
  await expect.poll(() => left(layers), { timeout: 15_000 }).toBeGreaterThan(end - 5)
  await page.mouse.up()
  await expect.poll(async () => (await order()).at(-1)).toBe(moved)
})
