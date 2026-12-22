import { get, set } from 'idb-keyval'
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button, buttonVariants, cn, FloatBox, IconKeyButton, Input, KeyHint, PanelHeader, PrimaryButton, ScrollArea, Seg, Separator, StatusChip, Tooltip, TooltipContent, TooltipTrigger,
} from '@dnd/ui'
import { BookOpen, ChevronLeft, House, Plus, Redo2, Search, Undo2 } from '@dnd/ui/icons'
import { notify } from '@dnd/ui/toast'
import { cardTitle, findSection, insertSection, newCard, placeStatBlock, toCard, TYPES, type Card, type CardType, type Section } from './cards.ts'
import { FLOAT, MONO, ThemeToggle, Tip } from './controls.tsx'
import examples from './examples.json'
import { Home } from './Home.tsx'
import { drawCard, drawSheets } from './offScreen.tsx'
import { Dock, Panel } from './Panel.tsx'
import { sheetToPng } from './png.ts'
import { SendButton } from './SendBox.tsx'
import { sentTo, time } from './send.ts'
import { CardSheets, type Size } from './Sheet.tsx'
import { isLive, useTable } from './useTable.ts'

const toCards = (raw: unknown) => (Array.isArray(raw) ? raw : [raw]).map(toCard).filter((c) => c !== null)
const fileName = (c: Card) => cardTitle(c).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
const sheetsOnCanvas = () => [...document.querySelectorAll<HTMLElement>('.canvas .sheet')]
/** Ends any edit in progress, so its text is shown formatted. */
const finishEditing = () => (document.activeElement as HTMLElement | null)?.blur()
const typing = () => !!document.activeElement?.closest('input, textarea, [contenteditable]')
const inches = (n: number) => Number(n.toFixed(2))

function download(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}
const saveAll = (cards: Card[]) => download(new Blob([JSON.stringify(cards, null, 2)], { type: 'application/json' }), 'handouts.json')

const CANVAS_MARGIN = 88 // the canvas's top and bottom padding

/** Scales its content to the room it's given, up to `max` times its real size. `whole` also fits the height. */
function Scaled({ max, whole, children }: { max: number; whole?: boolean; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ k: 1, w: 0, h: 0 })
  useEffect(() => {
    const area = whole ? outer.current!.closest<HTMLElement>('.canvas') : null
    const measure = () => {
      const w = inner.current!.offsetWidth, h = inner.current!.offsetHeight
      // On small screens the page itself scrolls, so there is no height to fit into.
      const room = area && getComputedStyle(area).overflowY !== 'visible' ? area.clientHeight - CANVAS_MARGIN : Infinity
      if (w) setView({ k: Math.min(max, outer.current!.clientWidth / w, room / h), w, h })
    }
    const watch = new ResizeObserver(measure)
    watch.observe(outer.current!)
    watch.observe(inner.current!)
    if (area) watch.observe(area)
    return () => watch.disconnect()
  }, [max, whole])
  return (
    <div className="scaled" ref={outer}>
      <div className="scaled-box" style={{ width: view.w * view.k, height: view.h * view.k }}>
        <div className="scaled-content" ref={inner} style={{ transform: `scale(${view.k})`, '--zoom': view.k } as React.CSSProperties}>{children}</div>
      </div>
    </div>
  )
}

const Thumb = memo(({ card }: { card: Card }) => <Scaled max={1}><CardSheets card={card} frontOnly /></Scaled>)
/** One side of a card as it is sent: both are laid out, so it has its real size, and the other is left out. */
const SideThumb = memo(({ card, side }: { card: Card; side: 0 | 1 }) => <div className={side ? 'only-back' : 'only-front'}><Scaled max={1}><CardSheets card={card} /></Scaled></div>)

/** Everything about the cards except the words in them. */
const shape = (cards: Card[]) => JSON.stringify(cards.map((c) => ({
  ...c, sides: c.sides.map((side) => side.map((s) => [s.id, s.align, s.text.style, s.text.shape, s.text.wax, !!s.text.src, s.rows.length])),
})))

/** Undo keeps whole snapshots. Typing within a second of more typing joins it, so one undo takes back a word or more. */
function useHistory(cards: Card[] | null, setCards: (c: Card[]) => void) {
  const past = useRef<Card[][]>([])
  const future = useRef<Card[][]>([])
  const last = useRef(0)
  const [, bump] = useState(0)
  const commit = (next: Card[]) => {
    const now = Date.now()
    const typed = !!cards && shape(cards) === shape(next)
    if (cards && (!typed || now - last.current > 1000)) past.current = [...past.current.slice(-99), cards]
    last.current = typed ? now : 0
    future.current = []
    setCards(next)
    bump((n) => n + 1)
  }
  const step = (from: React.RefObject<Card[][]>, to: React.RefObject<Card[][]>) => {
    const prev = from.current.at(-1)
    if (!prev || !cards) return
    from.current = from.current.slice(0, -1)
    to.current = [...to.current, cards]
    last.current = 0
    setCards(prev)
    bump((n) => n + 1)
  }
  return {
    commit,
    undo: () => step(past, future), redo: () => step(future, past),
    canUndo: past.current.length > 0, canRedo: future.current.length > 0,
  }
}

export function App() {
  const [cards, setCards] = useState<Card[] | null>(null)
  const [view, setView] = useState<'home' | 'edit'>('edit')
  const [openId, setOpenId] = useState('')
  const [selected, setSelected] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [side, setSide] = useState<0 | 1>(0)
  const [size, setSize] = useState<Size | null>(null)
  const [adding, setAdding] = useState('')
  const [fit, setFit] = useState(true)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [saved, setSaved] = useState<Date | null>(null)
  const canSave = useRef(false)
  const history = useHistory(cards, setCards)
  // A toast's Undo runs after later renders, so it reaches the current history through this.
  const undo = useRef(history.undo)
  undo.current = history.undo
  const doneAdding = useCallback(() => setAdding(''), [])
  const table = useTable()
  /** Rows picked in the list, to send together, and the row last pressed. */
  const [rows, setRows] = useState<string[]>([])
  const lastRow = useRef('')
  /** Which of the picked cards is being sent. */
  const [sending, setSending] = useState(0)
  const onCanvas = useRef('')

  useEffect(() => {
    get('cards').then(
      (stored) => {
        canSave.current = true
        const found = toCards(stored ?? examples)
        setCards(found)
        if (!found.length) setView('home')
      },
      () => {
        // Leave storage alone if it couldn't be read, so nothing there is overwritten.
        setCards(toCards(examples))
        notify.error('Your saved handouts couldn’t be opened, so changes won’t be kept. Use Save file before you leave.', { persistent: true })
      },
    )
  }, [])

  useEffect(() => {
    if (!cards || !canSave.current) return
    const t = setTimeout(() => {
      set('cards', cards).then(() => setSaved(new Date()), () => notify.error('This browser couldn’t store your last change. Use Save file to keep it.'))
    }, 300)
    return () => clearTimeout(t)
  }, [cards])

  // Cmd+P should work as well as the button, so the page size is set whenever printing starts.
  useEffect(() => {
    const style = document.head.appendChild(document.createElement('style'))
    const setPage = () => {
      finishEditing()
      const sheets = sheetsOnCanvas()
      const max = (f: (el: HTMLElement) => number) => Math.max(...sheets.map(f))
      if (sheets.length) style.textContent = `@page { size: ${max((s) => s.offsetWidth)}px ${max((s) => s.offsetHeight)}px; margin: 0 }`
    }
    window.addEventListener('beforeprint', setPage)
    return () => { window.removeEventListener('beforeprint', setPage); style.remove() }
  }, [])

  // Undo while typing belongs to the text being typed; elsewhere it's the app's.
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || typing()) return
      e.preventDefault()
      if (e.shiftKey) history.redo()
      else history.undo()
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })

  useEffect(() => {
    if (!rows.length) return
    // On the way down, while a box that Esc is about to close is still there: that press is the box's.
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape' && !typing() && !document.querySelector('[role="dialog"]')) setRows([]) }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [rows])

  const open = (c: Card) => { setOpenId(c.id); setPicked([]); setSelected(''); setSide(0); setAdding(''); setView('edit') }

  // A card asked for by a link or a sign-in waits for the library.
  const { wanted } = table
  useEffect(() => {
    if (!cards || !wanted) return
    table.doneWanting()
    const found = cards.find((c) => c.id === wanted.id)
    if (found) { open(found); wanted.found() } else wanted.missing()
  }, [cards, wanted])

  if (!cards) return null
  const card = cards.find((c) => c.id === openId) ?? cards[0]
  onCanvas.current = view === 'edit' ? card?.id : ''

  // Picked sections that are still on the card and shown: undo and remove can take them away.
  const onCard = (id: string) => {
    const at = card && findSection(card, id)
    return at && (at.side === 0 || card.twoSided) ? at : null
  }
  const at = selected ? onCard(selected) : null
  const primary = at ? selected : ''
  const pickedNow = picked.filter(onCard)
  /** The side new sections go to: the selected section's, else the one last picked. */
  const addSide = at ? at.side : card?.twoSided ? side : 0

  /** Picks sections; `id` is the one the toolbar goes on, and its side becomes the side added to. */
  const pick = (ids: string[], id: string, c = card) => {
    setPicked(ids)
    setSelected(id)
    const found = id ? findSection(c, id) : null
    if (found) setSide(found.side)
  }
  const select = (id: string, c = card) => pick(id ? [id] : [], id, c)
  /** Clears the selection and adds to `n` from now on. */
  const toSide = (n: 0 | 1) => { pick([], ''); setSide(n) }

  const update = (next: Card) => history.commit(cards.map((c) => (c.id === next.id ? next : c)))
  const add = (added: Card[]) => {
    history.commit([...added, ...cards])
    open(added[0])
  }
  const create = (type: CardType) => {
    const c = newCard(type)
    add([c])
    const first = c.sides[0].find((s) => s.kind === 'title') ?? c.sides[0].find((s) => s.kind === 'text')
    if (first) { select(first.id, c); setAdding(`${first.id}.${first.kind === 'title' ? 'text' : 'body'}`) }
  }
  const remove = (gone: Card) => {
    const index = cards.indexOf(gone)
    history.commit(cards.toSpliced(index, 1))
    setOpenId(cards[index + 1]?.id ?? cards[index - 1]?.id ?? '')
    if (cards.length === 1) setView('home')
    notify.action(`Deleted ${cardTitle(gone)}.`, { label: 'Undo', onClick: () => undo.current(), icon: 'trash' })
  }
  const addSection = (s: Section, field: string) => {
    const next = insertSection(card, s, primary || undefined, addSide)
    update(next)
    select(s.id, next)
    if (field) setAdding(`${s.id}.${field}`)
  }
  /** A whole stat block from the SRD, as one undo step. */
  const addStatBlock = (sections: Section[]) => {
    const next = placeStatBlock(card, sections, primary || undefined, addSide)
    update(next)
    select(sections[0].id, next)
  }

  const savePng = async () => {
    finishEditing()
    setBusy(true)
    try {
      for (const el of sheetsOnCanvas()) {
        download(await sheetToPng(el), `${fileName(card)}${el.dataset.side ? `-${el.dataset.side}` : ''}.png`)
      }
    } catch (err) {
      console.error(err)
      notify.error('The image couldn’t be made. Print or save PDF still works.')
    } finally { setBusy(false) }
  }

  /** The open card is drawn from the canvas, exactly as Export PNG draws it; any other out of sight. */
  const draw = async (c: Card) => {
    if (onCanvas.current !== c.id) return drawCard(c)
    if (document.activeElement?.closest('.canvas')) finishEditing()
    await new Promise((done) => setTimeout(done))
    return drawSheets(sheetsOnCanvas())
  }

  const shown = cards.filter((c) => cardTitle(c).toLowerCase().includes(query.trim().toLowerCase()))
  const chosen = cards.filter((c) => rows.includes(c.id))
  const pressRow = (c: Card, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const ids = shown.map((s) => s.id)
    const from = ids.indexOf(lastRow.current), to = ids.indexOf(c.id)
    // Shift keeps the row it runs from, so a second Shift click changes where the run ends.
    if (e.shiftKey && from >= 0) return setRows(ids.slice(Math.min(from, to), Math.max(from, to) + 1))
    lastRow.current = c.id
    if (e.ctrlKey || e.metaKey) return setRows(rows.includes(c.id) ? rows.filter((id) => id !== c.id) : [...rows, c.id])
    setRows([])
    open(c)
  }
  const sendChosen = async () => {
    if (!table.current) return table.openBox()
    const lost = await table.sendSeveral(chosen, draw, setSending)
    setSending(0)
    if (!lost) return
    setRows([])
    if (!lost.length) return notify.success(`Added ${chosen.length} handouts to Story.`)
    const names = chosen.filter((c) => lost.includes(c.id)).map(cardTitle).join(', ')
    notify.warning(`Added ${chosen.length - lost.length} of ${chosen.length} to Story. Couldn’t send ${names}.`)
  }

  const openFile = async (file?: File) => {
    if (!file) return
    let found: Card[] = []
    try { found = toCards(JSON.parse(await file.text())) } catch { /* reported below */ }
    if (!found.length) return notify.warning(`${file.name} has no handouts in it. Open a file made with Save file.`)
    // New ids, so opening a file never replaces a handout you already have.
    add(found.map((c) => ({ ...c, id: crypto.randomUUID() })))
    notify.success(`Added ${found.length} ${found.length === 1 ? 'handout' : 'handouts'} from ${file.name}.`)
  }
  // A file input over a button: the shared outline button's look on a label.
  const openButton = (
    <label className={cn(buttonVariants({ variant: 'outline' }), 'relative cursor-pointer bg-panel focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-focus')}>
      Open file
      <input type="file" accept=".json,application/json" className="absolute inset-0 cursor-pointer text-[0px] opacity-0" onChange={(e) => { openFile(e.target.files?.[0]); e.target.value = '' }} />
    </label>
  )

  if (view === 'home' || !card) return (
    <div className="studio">
      {card && (
        <Button variant="outline" size="lg" className="back-to bg-panel text-text shadow-e" onClick={() => setView('edit')}>
          <ChevronLeft aria-hidden strokeWidth={1.75} className="size-4" />Back to {cardTitle(card)}
        </Button>
      )}
      <Home cards={cards} thumb={(c) => <Thumb card={c} />} onCreate={create} onOpen={open} onSaveAll={() => saveAll(cards)} />
      <div className="home-files"><ThemeToggle className="border border-line bg-panel" />{openButton}</div>
    </div>
  )

  const status = table.current ? table.status(table.current.campaignId) : 'asking'

  return (
    <div className="studio editor">
      <header className={cn('where', FLOAT)}>
        <Tip label="All handouts"><IconKeyButton icon={House} label="All handouts" onClick={() => setView('home')} /></Tip>
        <h1>{cardTitle(card)}</h1>
        <span className="type-chip">{TYPES[card.type].label}</span>
        {table.current && (
          <Tip label="Open the table">
            <Button variant="outline" size="sm" className="min-w-0 shrink text-text" onClick={() => table.openTable()}>
              {isLive(status) && <span aria-hidden className="size-1.5 shrink-0 rounded-pill bg-current" />}
              <span className="truncate leading-[1.4]">{table.current.name}{typeof status === 'object' && (isLive(status) ? ' · live' : ' · not hosted')}</span>
            </Button>
          </Tip>
        )}
        {saved && <span className={cn(MONO, 'whitespace-nowrap')}>saved {time(saved)}</span>}
      </header>

      <FloatBox className="out" role="group" aria-label="Output">
        <Tip label="Undo"><IconKeyButton icon={Undo2} label="Undo" disabled={!history.canUndo} onClick={history.undo} /></Tip>
        <Tip label="Redo"><IconKeyButton icon={Redo2} label="Redo" disabled={!history.canRedo} onClick={history.redo} /></Tip>
        <ThemeToggle />
        <Separator orientation="vertical" className="sep" />
        <Button variant="outline" onClick={() => window.print()}>Print or PDF</Button>
        <Button variant="outline" onClick={savePng} disabled={busy}>{busy ? 'Saving…' : 'Export PNG'}</Button>
        <SendButton table={table} card={card} thumb={(n) => <SideThumb card={card} side={n} />} draw={() => draw(card)} />
      </FloatBox>

      <nav className={cn('library', FLOAT)} aria-label="Your handouts">
        <PanelHeader title="Handouts"><span className={MONO}>{cards.length}</span></PanelHeader>
        <label className="relative mx-2.5 mt-2.5 mb-1.5 block">
          <Search aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-3" />
          <Input type="search" placeholder="Find a handout" className="h-7 pl-7 text-[12px]" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a handout" />
        </label>
        {chosen.length > 1 && (
          <div className="pick-bar" role="status">
            <span>{sending ? `Sending ${sending} of ${chosen.length}` : `${chosen.length} picked`}</span>
            <PrimaryButton disabled={!!table.busy} onClick={sendChosen}>Send to table</PrimaryButton>
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1">
          <div className={cn('items', chosen.length > 0 && 'picking')}>
            {shown.map((c) => {
              const onTable = sentTo(table.memory, table.current?.campaignId, c.id) ? `On the table in ${table.current!.name}` : ''
              return (
                <Tooltip key={c.id} disabled={!onTable}>
                  <TooltipTrigger render={
                    <button
                      type="button" className="item" aria-current={c === card || undefined}
                      aria-pressed={chosen.length ? rows.includes(c.id) : undefined} onClick={(e) => pressRow(c, e)}
                    />
                  }>
                    <span className="thumb" inert><Thumb card={c} /></span>
                    <span className="name">{cardTitle(c)}<small className={MONO}>{TYPES[c.type].label.toLowerCase()}{c.twoSided ? ' · 2 sides' : ''}</small></span>
                    {onTable && <><BookOpen aria-hidden strokeWidth={1.75} className="size-3.5 flex-none text-text-2" /><span className="sr-only">{onTable}</span></>}
                  </TooltipTrigger>
                  <TooltipContent>{onTable}</TooltipContent>
                </Tooltip>
              )
            })}
            {!shown.length && <p className="empty-outline">No handout is called that.</p>}
          </div>
        </ScrollArea>
        <footer>
          <PrimaryButton onClick={() => setView('home')}><Plus aria-hidden strokeWidth={1.75} />New handout</PrimaryButton>
          <div className="row2">{openButton}<Button variant="outline" className="bg-panel" onClick={() => saveAll(cards)}>Save file</Button></div>
        </footer>
      </nav>

      {/* A click on a sheet outside its sections makes that sheet the side added to. */}
      <main className="canvas" onPointerDown={(e) => {
        const el = e.target as Element
        if (el.closest('.section')) return
        const sheet = el.closest<HTMLElement>('.sheet')
        toSide(sheet ? (sheet.dataset.side === 'back' ? 1 : 0) : addSide)
      }}>
        <Scaled max={fit ? 1.3 : 1} whole={fit}>
          <CardSheets
            key={card.id} card={card} update={update} adding={adding} doneAdding={doneAdding}
            selected={primary} picked={pickedNow} side={addSide} onSelect={select} onSize={setSize}
          />
        </Scaled>
      </main>

      <Panel
        card={card} update={update} selected={primary} picked={pickedNow} side={addSide}
        onSelect={select} onPick={pick} onSide={toSide} onDelete={() => remove(card)}
      />
      <Dock to={card.twoSided ? addSide : undefined} onAdd={addSection} onStatBlock={addStatBlock} />

      <footer className="status">
        <StatusChip>{size && `${inches(size.w)} × ${inches(size.h)} in`}{card.twoSided ? ' · two sides' : ''}</StatusChip>
        {size && !size.fits && <span className="warning" role="status">Too long for one page, so the sheet was made taller. Trim text or remove a section to print it on a normal page.</span>}
        <StatusChip className="hints">
          Click text to edit · <KeyHint keys="⌘B">bold</KeyHint> · <KeyHint keys="⌘I">italic</KeyHint> · drag in Sections to reorder
        </StatusChip>
        <Seg
          className="zoom" aria-label="Zoom" value={fit ? 'fit' : 'actual'} onValueChange={(v) => setFit(v === 'fit')}
          options={[{ value: 'fit', label: 'Fit' }, { value: 'actual', label: 'Actual size' }]}
        />
      </footer>
    </div>
  )
}
