import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  Button, Caption, cn, ColourPicker, DockColumn, FloatBox, IconKeyButton, PanelHeader, ScrollArea, Seg, SettingRow, SliderRow, Swatch, SwitchRow, Tile, scrollToFocused, useSideScroll,
} from '@dnd/ui'
import { GripVertical, X } from '@dnd/ui/icons'
import {
  changeSection, findSection, INK, LETTERING, moveSections, newSection, removeSection, removeSections, SECTION_LABELS, TINTS, TYPES,
  type Card, type Kind, type Lettering, type Section,
} from './cards.ts'
import { FLOAT, MONO, Tip } from './controls.tsx'
import { paperUrl } from './Sheet.tsx'
import { StatBlockPicker } from './StatBlockPicker.tsx'

const STYLE_NAMES: Record<string, string> = { paragraph: 'Text', list: 'List', quote: 'Quote', small: 'Small print' }
const kindName = (s: Section) => (s.kind === 'text' ? STYLE_NAMES[s.text.style] : SECTION_LABELS[s.kind])
/** What's in it, as far as a short line shows. */
const gist = (s: Section) => s.text.title || s.text.text || s.text.body?.split('\n')[0] || s.hints.title || s.hints.body || ''
const outlineName = (s: Section) => [kindName(s), gist(s)].filter(Boolean).join(' · ')

/** A colour row that also shows the hex, in mono, beside its swatch. */
function Colour({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <SettingRow label={label} className="w-full">
      <span className="flex items-center gap-2">
        <span className={cn(MONO, 'text-text')}>{(value || 'none').toUpperCase()}</span>
        <ColourPicker label={label} value={value || null} onValueChange={onChange} />
      </span>
    </SettingRow>
  )
}

const Heading = (props: React.ComponentProps<typeof Caption>) => <Caption role="heading" aria-level={2} className="mb-2" {...props} />

type Props = {
  card: Card
  update: (c: Card) => void
  /** The section the toolbar is on, and every picked section, it included. */
  selected: string
  picked: string[]
  /** The side new sections go to. */
  side: 0 | 1
  onSelect: (id: string) => void
  onPick: (ids: string[], id: string) => void
  onSide: (side: 0 | 1) => void
  onDelete: () => void
}

export function Panel({ card, update, selected, picked, side: addSide, onSelect, onPick, onSide, onDelete }: Props) {
  const [dragging, setDragging] = useState<string[]>([])
  // Where the drop line is: `before:id`, `after:id` or `end0`/`end1`.
  const [over, setOver] = useState('')
  const set = (patch: Partial<Card>) => update({ ...card, ...patch })
  const sides: (0 | 1)[] = card.twoSided ? [0, 1] : [0]
  const order = sides.flatMap((n) => card.sides[n].map((s) => s.id))
  const clear = () => onPick([], '')
  const picture = sides.flatMap((n) => card.sides[n]).find((s) => s.id === selected && s.kind === 'image')
  const setPictureSize = (size: string) => update(changeSection(card, selected, (s) => ({ ...s, text: { ...s.text, size } })))
  // A circle can't grow past the text's width.
  const maxPicture = picture?.text.shape === 'round' ? 100 : 150

  /** A plain click picks one row, Shift the run from the selected row, Ctrl or Cmd adds or takes away one. */
  const click = (id: string, e: React.MouseEvent) => {
    if (e.shiftKey && order.includes(selected)) {
      const [a, b] = [order.indexOf(selected), order.indexOf(id)].sort((x, y) => x - y)
      onPick(order.slice(a, b + 1), selected)
    } else if (e.metaKey || e.ctrlKey) {
      const ids = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id]
      onPick(ids, ids.includes(selected) ? selected : (ids.at(-1) ?? ''))
    } else onSelect(id)
  }

  /** Over a row: before it in its upper half, after it in its lower half. Anywhere else in a side's list: its end. */
  const target = (e: React.DragEvent, side: 0 | 1, i?: number) => {
    if (i === undefined) return { at: card.sides[side].length, line: `end${side}` }
    const r = e.currentTarget.getBoundingClientRect()
    const after = e.clientY > r.top + r.height / 2
    return { at: i + (after ? 1 : 0), line: `${after ? 'after' : 'before'}:${card.sides[side][i].id}` }
  }
  const dragOver = (e: React.DragEvent, side: 0 | 1, i?: number) => {
    if (!dragging.length) return
    e.preventDefault(); e.stopPropagation()
    setOver(target(e, side, i).line)
  }
  const drop = (e: React.DragEvent, side: 0 | 1, i?: number) => {
    if (!dragging.length) return
    e.preventDefault(); e.stopPropagation()
    update(moveSections(card, dragging, side, target(e, side, i).at))
    setDragging([]); setOver('')
  }
  const anyFront = picked.some((id) => findSection(card, id)?.side === 0)
  const anyBack = picked.some((id) => findSection(card, id)?.side === 1)

  return (
    <aside className={cn('inspector', FLOAT)} aria-label="Handout settings">
      <PanelHeader path={['Card']} title={TYPES[card.type].label}><span className={MONO}>{card.twoSided ? '2 sides' : '1 side'}</span></PanelHeader>
      <ScrollArea className="panel-body min-h-0 flex-1">
        <div className="panel-sections">
          {picture && (
            <section>
              <Heading>Picture</Heading>
              {/* Like the text size: the frame's own size sits at 100% on the track. */}
              <SliderRow
                label="Size" className="w-full" min={30} max={maxPicture} step={5} value={Math.min(maxPicture, Number(picture.text.size || 100))}
                format={(v) => (picture.text.size ? `${v}%` : 'Auto')} onValueChange={(v) => setPictureSize(String(v))}
              />
              {picture.text.size && (
                <Button variant="link" className="h-auto justify-self-start px-0 py-0.5 text-text-2 underline underline-offset-[3px] hover:text-text" onClick={() => setPictureSize('')}>Reset</Button>
              )}
            </section>
          )}

          <section>
            <Heading>Paper · vellum</Heading>
            <div className="swatches" role="group" aria-label="Tint">
              <Tip label="No tint">
                <Swatch label="No tint" className="swatch none" aria-pressed={!card.tint} onClick={() => set({ tint: '' })} style={{ backgroundImage: `url(${paperUrl()})` }} />
              </Tip>
              {Object.entries(TINTS).map(([name, hex]) => (
                <Tip key={name} label={name}>
                  <Swatch label={name} className="swatch" aria-pressed={card.tint === hex} onClick={() => set({ tint: hex })} style={{ backgroundImage: `url(${paperUrl()})`, '--t': hex } as React.CSSProperties} />
                </Tip>
              ))}
            </div>
            <Colour label="Tint" value={card.tint} onChange={(tint) => set({ tint })} />
            <SliderRow label="Strength" className="w-full" value={card.tintStrength} disabled={!card.tint} format={(v) => `${v}%`} onValueChange={(tintStrength) => set({ tintStrength })} />
          </section>

          <section>
            <Heading>Ink</Heading>
            <Colour label="Headings" value={card.head} onChange={(head) => set({ head })} />
            <Colour label="Body" value={card.body} onChange={(body) => set({ body })} />
            {(card.head !== INK.head || card.body !== INK.body) && (
              <Button variant="link" className="h-auto justify-self-start px-0 py-0.5 text-text-2 underline underline-offset-[3px] hover:text-text" onClick={() => set(INK)}>Back to oxblood and brown</Button>
            )}
          </section>

          <section>
            <Heading id="lettering">Lettering</Heading>
            <Seg
              aria-labelledby="lettering" className="w-full [&>*]:flex-1" value={card.lettering} onValueChange={(v) => set({ lettering: v as Lettering })}
              options={(Object.entries(LETTERING) as [Lettering, string][]).map(([v, label]) => ({ value: v, label: <span className={`face-${v}`}>{label}</span> }))}
            />
            {/* Automatic sits at 100% on the track; moving it sets a size. */}
            <SliderRow
              label="Text size" className="mt-2 w-full" min={70} max={140} step={5} value={card.textSize || 100}
              format={(v) => (card.textSize ? `${v}%` : 'Auto')} onValueChange={(textSize) => set({ textSize })}
            />
            {card.textSize > 0 && (
              <Button variant="link" className="h-auto justify-self-start px-0 py-0.5 text-text-2 underline underline-offset-[3px] hover:text-text" onClick={() => set({ textSize: 0 })}>Back to automatic</Button>
            )}
          </section>

          <section>
            <Heading>Sides</Heading>
            <SwitchRow
              label="Back side" className="w-full" checked={card.twoSided}
              onCheckedChange={(twoSided) => {
                set({ twoSided })
                // Off: back to the front. On with nothing on the back yet: the back is where sections go next.
                if (!twoSided) onSide(0)
                else if (!card.sides[1].length) onSide(1)
              }}
            />
          </section>

          <section onKeyDown={(e) => { if (e.key === 'Escape' && picked.length) clear() }}>
            <Heading>Sections</Heading>
            <p role="status" className="sr-only">{picked.length > 1 ? `${picked.length} sections selected` : ''}</p>
            {picked.length > 1 && (
              <div className="group-bar" role="toolbar" aria-label="Selected sections">
                <span className={cn(MONO, 'pl-2 text-text')} aria-hidden="true">{picked.length} selected</span>
                <Tip label="Clear selection"><IconKeyButton icon={X} size={26} label="Clear selection" onClick={clear} /></Tip>
                <div className="group-actions">
                  {card.twoSided && anyFront && <Button variant="ghost" className="px-2" onClick={() => update(moveSections(card, picked, 1, card.sides[1].length))}>Move to back</Button>}
                  {card.twoSided && anyBack && <Button variant="ghost" className="px-2" onClick={() => update(moveSections(card, picked, 0, card.sides[0].length))}>Move to front</Button>}
                  <Button variant="ghost" className="px-2 hover:text-danger" onClick={() => update(removeSections(card, picked))}>Remove</Button>
                </div>
              </div>
            )}
            {sides.map((side) => (
              <div
                key={side} className="sec-list" onDragOver={(e) => dragOver(e, side)} onDrop={(e) => drop(e, side)}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver('') }}
              >
                {card.twoSided && (
                  <button type="button" className={cn('side-label', MONO)} aria-current={addSide === side || undefined} onClick={() => onSide(side)}>
                    <span>{side ? 'BACK' : 'FRONT'}</span><span>{card.sides[side].length}</span>
                  </button>
                )}
                {card.sides[side].map((s, i) => (
                  <div
                    key={s.id} className={cn('sec', over === `before:${s.id}` && 'drop-before', over === `after:${s.id}` && 'drop-after')}
                    aria-current={picked.includes(s.id) || undefined}
                    draggable onDragStart={(e) => { setDragging(picked.includes(s.id) ? picked : [s.id]); e.dataTransfer.effectAllowed = 'move' }}
                    onDragEnd={() => { setDragging([]); setOver('') }}
                    onDragOver={(e) => dragOver(e, side, i)} onDrop={(e) => drop(e, side, i)}
                  >
                    <span className="grip" aria-hidden="true"><GripVertical strokeWidth={1.75} className="size-3.5" /></span>
                    <button type="button" className="sec-name" onClick={(e) => click(s.id, e)}>
                      {kindName(s)}{gist(s) && <span className="text-text-3"> {gist(s)}</span>}
                    </button>
                    <Tip label="Remove"><IconKeyButton icon={X} size={26} className="sec-x" label={`Remove ${outlineName(s)}`} onClick={() => update(removeSection(card, s.id))} /></Tip>
                  </div>
                ))}
                {over === `end${side}` && <div className="drop-end" />}
                {!card.sides[side].length && <p className="empty-outline">{!card.twoSided || addSide === side ? 'Empty. Add a section from the bar below.' : `Empty. Drag a section here, or click ${side ? 'BACK' : 'FRONT'} to add to this side.`}</p>}
              </div>
            ))}
          </section>
        </div>
      </ScrollArea>
      <footer className="panel-foot"><Button variant="destructive" onClick={onDelete}>Delete handout</Button></footer>
    </aside>
  )
}

type Tile = { kind: Kind; label: string; field: string; init?: Parameters<typeof newSection>[1]; d: string }
const DOCK: [string, Tile[]][] = [
  ['Text', [
    { kind: 'title', label: 'Title', field: 'text', init: { align: 'center', hints: { text: 'Name' } }, d: 'M5 9h24M9 15h16' },
    { kind: 'text', label: 'Heading', field: 'title', d: 'M5 8h18M5 15h24M5 19h16' },
    { kind: 'text', label: 'Paragraph', field: 'body', d: 'M5 6h24M5 10h24M5 14h24M5 18h14' },
    { kind: 'text', label: 'List', field: 'body', init: { text: { style: 'list' }, hints: { body: 'One thing per line' } }, d: 'M5 7h.01M5 12h.01M5 17h.01M10 7h18M10 12h15M10 17h17' },
    { kind: 'text', label: 'Quote', field: 'body', init: { text: { style: 'quote' }, align: 'center', hints: { body: 'Something they say' } }, d: 'M6 7c-2 2-2 5 0 6M11 7c-2 2-2 5 0 6M14 10h15M14 15h11' },
  ]],
  ['Facts', [
    { kind: 'details', label: 'Details', field: 'title', init: { rows: [{ name: '', text: '' }] }, d: 'M5 8h8M15 8h14M5 15h6M13 15h16' },
    { kind: 'entries', label: 'Entries', field: 'title', init: { rows: [{ name: '', text: '' }] }, d: 'M5 7h10M17 7h12M5 12h24M5 17h20' },
    { kind: 'vitals', label: 'Vitals', field: 'ac', d: 'M5 9h6M14 9h6M23 9h6M5 15h4M14 15h4M23 15h4' },
    { kind: 'scores', label: 'Scores', field: 'str', d: 'M4 6h26v12H4zM8.5 6v12M13 6v12M17 6v12M21.5 6v12M26 6v12' },
  ]],
  ['Picture', [
    { kind: 'image', label: 'Image', field: '', init: { text: { shape: 'wide' } }, d: 'M5 5h24v14H5zM8 17l6-6 4 4 3-3 5 5' },
    { kind: 'divider', label: 'Divider', field: '', d: 'M3 12 17 10l14 2-14 2z' },
    { kind: 'signoff', label: 'Sign-off', field: 'closing', d: 'M12 12a5 5 0 1 1-.01 0M20 9h9M20 14h7' },
  ]],
]

/** The dock's sizes, widest first: full, narrower tiles, then one group at a time, which scrolls sideways where even that is too wide. */
const FITS = ['full', 'compact', 'tabs'] as const
type Fit = (typeof FITS)[number]

/** Adds a section after the selected one, else at the end of the side being added to (`to`, given on two-sided cards). */
export function Dock({ to, onAdd, onStatBlock }: { to?: 0 | 1; onAdd: (s: Section, field: string) => void; onStatBlock: (sections: Section[]) => void }) {
  const area = useRef<HTMLDivElement>(null)
  const dock = useRef<HTMLDivElement>(null)
  const row = useSideScroll<HTMLDivElement>()
  const [room, setRoom] = useState(0)
  const [fit, setFit] = useState<Fit>('full')
  const [group, setGroup] = useState(DOCK[0][0])
  const fittedTo = useRef(0)

  // Synchronous, so the new size is in place before the frame is painted.
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => flushSync(() => setRoom(area.current!.clientWidth)))
    watch.observe(area.current!)
    return () => watch.disconnect()
  }, [])

  // The first size that fits: each new width starts again from full and steps down while the dock is wider.
  useLayoutEffect(() => {
    if (!room) return
    if (fittedTo.current !== room) {
      fittedTo.current = room
      if (fit !== 'full') { setFit('full'); return }
    }
    if (fit !== 'tabs' && dock.current!.offsetWidth > room) setFit(FITS[FITS.indexOf(fit) + 1])
  }, [room, fit])

  const tabs = fit === 'tabs'
  return (
    <div className="dock-area" ref={area}>
      <FloatBox ref={dock} className="dock p-0" data-fit={fit} role="toolbar" aria-label={to === undefined ? 'Add a section' : `Add a section to the ${to ? 'back' : 'front'}`}>
        <div ref={row} className="dock-scroll flex scroll-px-8" onFocus={scrollToFocused}>
          {DOCK.filter(([g]) => !tabs || g === group).map(([g, tiles]) => (
            <DockColumn
              key={tabs ? 'tabs' : g} title={tabs ? '' : g}
              control={tabs && <Seg aria-label="Section group" className="w-full [&>*]:flex-1" value={group} onValueChange={setGroup} options={DOCK.map(([v]) => ({ value: v, label: v }))} />}
            >
              {tiles.map((t) => (
                <Tile key={t.label} name={t.label} onClick={() => onAdd(newSection(t.kind, t.init), t.field)}>
                  <svg viewBox="0 0 34 24" aria-hidden="true"><path d={t.d} /></svg>
                </Tile>
              ))}
              {g === 'Facts' && <StatBlockPicker onPick={onStatBlock} d="M5 5h13M5 8.5h24M6 12h2M11 12h2M16 12h2M21 12h2M26 12h2M5 15.5h24M5 19h17" />}
            </DockColumn>
          ))}
        </div>
      </FloatBox>
    </div>
  )
}
