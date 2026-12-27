import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconKeyButton, Separator, Toggle } from '@dnd/ui'
import {
  ALargeSmall, ArrowDown, ArrowRightLeft, ArrowUp, Circle, createLucideIcon, List, MoveHorizontal, Pilcrow, Quote, RectangleHorizontal, Square,
  SquareDashed, TextAlignCenter, TextAlignEnd, TextAlignStart, Trash2, X,
  type LucideIcon,
} from '@dnd/ui/icons'
import {
  challenge, changeSection, modifier, moveSection, moveSections, removeSection, SCORES, SECTION_LABELS, slideFocus, TYPES,
  type Align, type Card, type CardType, type Row, type Section,
} from './cards.ts'
import { Tip } from './controls.tsx'
import { Edit, EditingContext, Md, useEditing, type Editing } from './Edit.tsx'
import { readImage } from './image.ts'

/** Sizes are in inches. A card uses the first layout both its sides fit in. */
type Layout = { w: number; h: number; scale: number; cols?: number }
export type Size = { w: number; h: number; fits: boolean }

const IN = 96
const at = (w: number, h: number, scales: number[], cols = 1): Layout[] => scales.map((scale) => ({ w, h, scale, cols }))
const CARD_4X6 = [...at(4, 6, [1, 0.93, 0.87, 0.8, 0.74]), ...at(5.5, 8.5, [1, 0.93, 0.87, 0.8])]
const PAGE = [...at(5.5, 8.5, [1, 0.92, 0.85, 0.78]), ...at(8.5, 11, [1, 0.92, 0.85, 0.78])]
const LAYOUTS: Record<CardType, Layout[]> = {
  item: [...at(2.5, 3.5, [1, 0.92, 0.85, 0.78]), ...at(3.5, 5, [1, 0.92, 0.85])],
  spell: [...at(3.5, 5, [1, 0.93, 0.87, 0.8]), ...at(4, 6, [1, 0.93, 0.87, 0.8])],
  location: CARD_4X6, person: CARD_4X6, personStat: CARD_4X6, blank: CARD_4X6,
  // ponytail: tarot first; a stat block too long even at 0.66 falls back to 3.5 × 6 rather than overflowing.
  creature: [...at(2.75, 4.75, [1, 0.92, 0.85, 0.78, 0.72, 0.66]), ...at(3.5, 6, [0.8, 0.74, 0.68])],
  monster: [...at(5.5, 8.5, [1, 0.93, 0.87]), ...at(8.5, 11, [1, 0.93, 0.87, 0.8], 2)],
  letter: PAGE, notice: PAGE,
}
/** With a text size set, each paper size of the ladder once, at full scale, so the text is never shrunk back. Ladders run smallest first. */
const atFullSize = (ladder: Layout[]) => ladder.filter((l, i) => ladder.findIndex((m) => m.w === l.w && m.h === l.h) === i).map((l) => ({ ...l, scale: 1 }))

// Real scans in three proportions, so a sheet is never stretched far. See tools/make-papers.py.
const PAPERS = import.meta.glob<string>('./papers/vellum-*.webp', { eager: true, query: '?url', import: 'default' })
export const paperUrl = (ratio = 1) => PAPERS[`./papers/vellum-${ratio < 0.82 ? 'tall' : ratio < 1.25 ? 'square' : 'wide'}.webp`]

/** Shown while editing, left out of prints and images when there's nothing in it. */
const unless = (value: unknown) => (value ? '' : 'unfilled')
/** Optional parts, such as a section's heading, show only while their section is selected. */
const optional = (value: string) => (value ? '' : 'optional')

function isEmpty(s: Section) {
  if (s.kind === 'divider' || s.kind === 'scores') return false
  if (s.kind === 'image') return !s.text.src
  if (s.kind === 'signoff' && s.text.wax !== 'none') return false
  const choices = ['style', 'shape', 'wax']
  return Object.entries(s.text).every(([k, v]) => choices.includes(k) || !v.trim()) && s.rows.every((r) => !r.name && !r.text)
}

/** An editable text field of a section. */
function F({ s, k, label, multi, render, oneLetter }: {
  s: Section; k: string; label: string; multi?: boolean; render?: (v: string) => ReactNode; oneLetter?: boolean
}) {
  const { card, update, adding, doneAdding } = useEditing()
  return (
    <Edit
      label={label} hint={s.hints[k] || label} value={s.text[k]} multi={multi} render={render} oneLetter={oneLetter}
      start={adding === `${s.id}.${k}`} onDone={doneAdding}
      onChange={update && ((v) => update(changeSection(card, s.id, (old) => ({ ...old, text: { ...old.text, [k]: v } }))))}
    />
  )
}

const asList = (v: string) => <Md>{v.split('\n').filter((l) => l.trim()).map((l) => `- ${l.replace(/^\s*(?:[-•]|\*(?=\s))\s*/, '')}`).join('\n')}</Md>
const asQuote = (v: string) => `“${v.trim().replace(/^["“]|["”]$/g, '')}”`
const withChallenge = (v: string) => {
  const c = challenge(v)
  return c ? `${v} (${c.xp} XP), proficiency bonus ${c.bonus}` : v
}

function Rows({ s, kind }: { s: Section; kind: 'details' | 'entries' }) {
  const { card, update } = useEditing()
  const save = (rows: Row[]) => update!(changeSection(card, s.id, (old) => ({ ...old, rows })))
  return s.rows.map((r, i) => {
    const set = (patch: Partial<Row>) => save(s.rows.map((old, j) => (j === i ? { ...old, ...patch } : old)))
    const name = <Edit label="Name" value={r.name} onChange={update && ((v) => set({ name: v }))} />
    const text = <Edit label="Text" multi={kind === 'entries'} value={r.text} render={kind === 'details' && /^challenge$/i.test(r.name) ? withChallenge : undefined} onChange={update && ((v) => set({ text: v }))} />
    return (
      <div key={i} className={`row ${kind === 'details' ? unless(r.text) : unless(r.name || r.text)} ${r.name ? '' : 'unnamed'} ${r.text ? 'has-text' : ''}`}>
        {kind === 'details'
          ? <><dt>{name}</dt> <dd>{text}</dd></>
          : <><strong className="entry-name">{name}{r.name && !/[.!?]$/.test(r.name) && '.'}{' '}</strong>{text}</>}
        {update && (
          <div className="row-tools">
            <Tip label="Remove line"><IconKeyButton icon={X} size={26} label="Remove line" onClick={() => save(s.rows.toSpliced(i, 1))} /></Tip>
            {i > 0 && <Tip label="Move line up"><IconKeyButton icon={ArrowUp} size={26} label="Move line up" onClick={() => save(s.rows.with(i - 1, r).with(i, s.rows[i - 1]))} /></Tip>}
          </div>
        )}
      </div>
    )
  })
}

/**
 * A picture printed into the paper: toned, multiplied onto the paper's grain and, in the burnt frames, with a ragged,
 * scorched edge.
 * The filter lives inside the sheet so PNG export, which copies only the sheet, still has it.
 */
function Printed({ src, burnt, focus }: { src: string; burnt: boolean; focus?: string }) {
  const id = useId()
  return (
    <div className="printed" style={burnt ? { filter: `url(#${CSS.escape(id)})` } : undefined}>
      {burnt && <svg className="defs" aria-hidden="true"><filter id={id} x="-15%" y="-15%" width="130%" height="130%">
        <feTurbulence type="fractalNoise" baseFrequency=".045" numOctaves="4" seed="9" />
        <feDisplacementMap in="SourceAlpha" scale="22" xChannelSelector="R" yChannelSelector="G" result="edge" />
        {/* Singe on the paper just outside the edge. */}
        <feMorphology in="edge" operator="dilate" radius="3" />
        <feGaussianBlur stdDeviation="5" result="around" />
        <feFlood floodColor="#6b3812" floodOpacity=".55" />
        <feComposite in2="around" operator="in" result="singe" />
        {/* Char that is darkest at the edge and fades inward. */}
        <feMorphology in="edge" operator="erode" radius="4" />
        <feGaussianBlur stdDeviation="7" result="inner" />
        <feComposite in="edge" in2="inner" operator="out" result="band" />
        <feFlood floodColor="#2b1206" />
        <feComposite in2="band" operator="in" result="char" />
        <feComposite in="SourceGraphic" in2="edge" operator="in" result="picture" />
        <feMerge><feMergeNode in="singe" /><feMergeNode in="picture" /><feMergeNode in="char" /></feMerge>
      </filter></svg>}
      <img src={src} alt="" draggable={false} style={{ objectPosition: focus }} />
    </div>
  )
}

const BURNT = ['arch', 'wide', 'round']
/** Which way each arrow key slides the picture. */
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

function Picture({ s }: { s: Section }) {
  const { card, update, selected } = useEditing()
  const { src, shape, size, focusX, focusY } = s.text
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; clientX: number; clientY: number; zoom: number; from: { x: number; y: number }; spare: { x: number; y: number } } | null>(null)
  const [error, setError] = useState(false)
  const choose = async (file?: File) => {
    if (!file) return
    try {
      const src = await readImage(file)
      setError(false)
      update!(changeSection(card, s.id, (old) => ({ ...old, text: { ...old.text, src } })))
    } catch { setError(true) }
  }
  // Without a frame the whole picture shows, so there is nothing to slide.
  const slides = update && src && shape !== 'none'
  const focus = { x: Number(focusX || 50), y: Number(focusY || 30) }
  /** How much of the picture the frame cuts off each way, in the sheet's own pixels. */
  const spare = () => {
    const img = frame.current!.querySelector('img')!
    const k = Math.max(img.offsetWidth / img.naturalWidth, img.offsetHeight / img.naturalHeight)
    return { x: img.naturalWidth * k - img.offsetWidth, y: img.naturalHeight * k - img.offsetHeight }
  }
  const setFocus = (x: number, y: number) => {
    if (x === focus.x && y === focus.y) return
    update!(changeSection(card, s.id, (old) => ({ ...old, text: { ...old.text, focusX: String(x), focusY: String(y) } })))
  }
  const sliding = slides && {
    tabIndex: 0, role: 'group', 'aria-label': 'Picture. Drag it or use the arrow keys to choose the part that shows.',
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      // The first press only selects, so a touch can still scroll the page.
      if (selected !== s.id || e.button || !e.isPrimary || (e.target as Element).closest('.picture-pick')) return
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = {
        pointer: e.pointerId, clientX: e.clientX, clientY: e.clientY, from: focus, spare: spare(),
        zoom: e.currentTarget.getBoundingClientRect().width / e.currentTarget.offsetWidth,
      }
    },
    onPointerMove: (e: React.PointerEvent) => {
      const d = drag.current
      if (d?.pointer !== e.pointerId) return
      setFocus(slideFocus(d.from.x, (e.clientX - d.clientX) / d.zoom, d.spare.x), slideFocus(d.from.y, (e.clientY - d.clientY) / d.zoom, d.spare.y))
    },
    onLostPointerCapture: () => { drag.current = null },
    onKeyDown: (e: React.KeyboardEvent) => {
      const arrow = ARROWS[e.key]
      if (!arrow || e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return
      e.preventDefault()
      const cut = spare(), step = e.shiftKey ? 10 : 2
      // A step is in percent of what is cut off, so the picture goes the way the arrow points, as a drag does.
      setFocus(slideFocus(focus.x, arrow[0] * step * cut.x / 100, cut.x), slideFocus(focus.y, arrow[1] * step * cut.y / 100, cut.y))
    },
  }
  return (
    <div
      ref={frame} className={`picture ${shape} ${size && 'sized'}`} style={size ? { '--size': size } as React.CSSProperties : undefined} {...sliding}
      onDragOver={update && ((e) => e.preventDefault())} onDrop={update && ((e) => { e.preventDefault(); choose(e.dataTransfer.files[0]) })}
    >
      {src ? <Printed src={src} burnt={BURNT.includes(shape)} focus={shape === 'none' ? undefined : `${focus.x}% ${focus.y}%`} /> : <div className="no-picture" />}
      {update && (
        <label className="picture-pick">
          {error ? 'Not an image. Try a PNG or JPEG.' : src ? 'Change picture' : 'Add a picture'}
          <input type="file" accept="image/*" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      )}
    </div>
  )
}

export const WAX: Record<string, [string, string, string]> = {
  red: ['#c23a3f', '#8e1c24', '#560c13'],
  green: ['#4f7d58', '#2a5236', '#14301d'],
  blue: ['#4a6b9a', '#274570', '#122644'],
  black: ['#55504e', '#2b2726', '#100e0d'],
}
const BLOB = 'M61 5c15-3 24 6 34 14 9 7 18 15 17 28-1 10 5 17 1 29-4 13-15 17-24 26-9 8-19 13-32 10-11-2-21 0-31-8C15 96 14 85 9 74 4 62 5 50 11 39c5-10 9-20 20-26 10-6 19-6 30-8z'

function Seal({ s }: { s: Section }) {
  const id = useId()
  const [light, mid, dark] = WAX[s.text.wax]
  return (
    <div className="seal" style={{ color: dark, textShadow: `.02em .026em ${light}` }}><svg viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <radialGradient id={`${id}a`} cx="36%" cy="30%" r="80%"><stop offset="0" stopColor={light} /><stop offset=".55" stopColor={mid} /><stop offset="1" stopColor={dark} /></radialGradient>
        <linearGradient id={`${id}b`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={dark} /><stop offset="1" stopColor={light} /></linearGradient>
      </defs>
      <path d={BLOB} fill="#2a1408" opacity=".3" transform="translate(2 4)" />
      <path d={BLOB} fill={`url(#${id}a)`} />
      <circle cx="60" cy="59" r="37" fill={mid} stroke={`url(#${id}b)`} strokeWidth="4" />
    </svg><span className="sigil"><F s={s} k="sigil" label="Letter on the seal" oneLetter /></span></div>
  )
}

const speeds = (v: string) => v.split(/,\s*/).map((p, i) => <span key={i} className={i ? 'note' : 'first'}>{p}</span>)

function Body({ s }: { s: Section }) {
  const t = s.text
  switch (s.kind) {
    case 'title': return (
      <>
        <h2><F s={s} k="text" label="Name" /></h2>
        <p className={`sub ${s.hints.sub ? unless(t.sub) : optional(t.sub)}`}><F s={s} k="sub" label="Subtitle" /></p>
      </>
    )
    case 'text': return (
      <>
        <h3 className={optional(t.title)}><F s={s} k="title" label="Heading" /></h3>
        <div className={`body ${t.style} ${unless(t.body)}`}>
          <F s={s} k="body" label="Text" multi render={t.style === 'list' ? asList : t.style === 'quote' ? asQuote : undefined} />
        </div>
      </>
    )
    case 'details': case 'entries': return (
      <>
        <h3 className={optional(t.title)}><F s={s} k="title" label="Heading" /></h3>
        {s.kind === 'details' ? <dl className="details"><Rows s={s} kind="details" /></dl> : <Rows s={s} kind="entries" />}
      </>
    )
    case 'vitals': return (
      <dl className="vitals">
        <div><dt>Armor class</dt><dd><F s={s} k="ac" label="AC" /></dd><dd className="note"><F s={s} k="acNote" label="Armor" /></dd></div>
        <div><dt>Hit points</dt><dd><F s={s} k="hp" label="HP" /></dd><dd className="note"><F s={s} k="hpNote" label="Hit dice" /></dd></div>
        <div className="speed"><dt>Speed</dt><dd><F s={s} k="speed" label="Speed" render={speeds} /></dd></div>
      </dl>
    )
    case 'scores': return (
      <dl className="scores">
        {SCORES.map((k) => {
          const name = k[0].toUpperCase() + k.slice(1)
          return <div key={k}><dt>{name}</dt><dd>{modifier(t[k])}</dd><dd className="note"><F s={s} k={k} label={name} /></dd></div>
        })}
      </dl>
    )
    case 'image': return <Picture s={s} />
    case 'divider': return <div className="rule" />
    case 'signoff': return (
      <div className="signoff">
        {t.wax !== 'none' && <Seal s={s} />}
        <div>
          <p className={unless(t.closing)}><F s={s} k="closing" label="Closing" /></p>
          <p className={`signature ${unless(t.signature)}`}><F s={s} k="signature" label="Signature" /></p>
        </div>
      </div>
    )
  }
}

const ALIGNS: [Align, string, LucideIcon][] = [
  ['left', 'Align left', TextAlignStart],
  ['center', 'Centre', TextAlignCenter],
  ['right', 'Align right', TextAlignEnd],
]
const STYLES: [string, string, LucideIcon][] = [
  ['paragraph', 'Paragraph', Pilcrow],
  ['list', 'List', List],
  ['quote', 'Quote', Quote],
  ['small', 'Small print', ALargeSmall],
]

/** Drawn on lucide's grid, which has no arch. */
const Arch = createLucideIcon('arch', [['path', { d: 'M5 21V10a7 7 0 0 1 14 0v11z', key: 'arch' }]])
const FRAMES: [string, string, LucideIcon][] = [
  ['arch', 'Arch', Arch],
  ['wide', 'Wide', RectangleHorizontal],
  ['round', 'Round', Circle],
  ['plain', 'Plain', Square],
  ['none', 'No frame', SquareDashed],
  ['full', 'Full width', MoveHorizontal],
]

/** One icon-only tool, named on hover and on focus. */
function ToolButton({ label, ...props }: Omit<React.ComponentProps<typeof IconKeyButton>, 'size'>) {
  return <Tip label={label}><IconKeyButton label={label} {...props} /></Tip>
}
const Sep = () => <Separator orientation="vertical" className="tools-sep" />

/** Moves, styles and removes the selected section. Studio controls, so they're left out of prints and images. */
function Tools({ s, side, i }: { s: Section; side: 0 | 1; i: number }) {
  const { card, update } = useEditing()
  const set = (f: (s: Section) => Section) => update!(changeSection(card, s.id, f))
  const setText = (k: string, v: string) => set((old) => ({ ...old, text: { ...old.text, [k]: v } }))
  const last = card.sides[side].length - 1
  const other = side ? 0 : 1
  return (
    <div className="tools" role="toolbar" aria-label={`${SECTION_LABELS[s.kind]} section`} onPointerDown={(e) => e.stopPropagation()}>
      <span className="tools-name">{SECTION_LABELS[s.kind]}</span>
      <Sep />
      <ToolButton label="Move up" icon={ArrowUp} disabled={i === 0} onClick={() => update!(moveSection(card, s.id, side, i - 1))} />
      <ToolButton label="Move down" icon={ArrowDown} disabled={i === last} onClick={() => update!(moveSection(card, s.id, side, i + 1))} />
      {card.twoSided && (
        <ToolButton
          label={side ? 'Move to the front' : 'Move to the back'} icon={ArrowRightLeft}
          onClick={() => update!(moveSections(card, [s.id], other, card.sides[other].length))}
        />
      )}
      {s.kind === 'text' && <>
        <Sep />
        {STYLES.map(([v, label, icon]) => <ToolButton key={v} label={label} icon={icon} active={s.text.style === v} onClick={() => setText('style', v)} />)}
      </>}
      {['title', 'text', 'divider'].includes(s.kind) && <>
        <Sep />
        {ALIGNS.map(([v, label, icon]) => <ToolButton key={v} label={label} icon={icon} active={(s.align ?? 'left') === v} onClick={() => set((old) => ({ ...old, align: v }))} />)}
      </>}
      {s.kind === 'image' && <>
        <Sep />
        {FRAMES.map(([v, label, icon]) => <ToolButton key={v} label={label} icon={icon} active={s.text.shape === v} onClick={() => setText('shape', v)} />)}
        {s.text.src && <Button variant="ghost" className="px-2" onClick={() => setText('src', '')}>Clear</Button>}
      </>}
      {s.kind === 'signoff' && <>
        <Sep />
        {[...Object.keys(WAX), 'none'].map((w) => (
          <Tip key={w} label={w === 'none' ? 'No seal' : `${w[0].toUpperCase()}${w.slice(1)} wax`}>
            <Toggle className="wax" aria-label={w === 'none' ? 'No seal' : `${w} wax`} pressed={s.text.wax === w} onPressedChange={() => setText('wax', w)}>
              <span style={{ background: WAX[w]?.[1] }} />
            </Toggle>
          </Tip>
        ))}
      </>}
      {(s.kind === 'details' || s.kind === 'entries') && <>
        <Sep />
        <Button variant="ghost" className="px-2" onClick={() => set((old) => ({ ...old, rows: [...old.rows, { name: '', text: '' }] }))}>Add line</Button>
      </>}
      <Sep />
      <ToolButton label="Remove section" icon={Trash2} danger onClick={() => update!(removeSection(card, s.id))} />
    </div>
  )
}

function SectionView({ s, side, i }: { s: Section; side: 0 | 1; i: number }) {
  const { update, selected, picked, onSelect } = useEditing()
  const on = update && selected === s.id
  const also = update && !on && picked?.includes(s.id)
  return (
    <div
      className={`section s-${s.kind} ${s.align ?? ''} ${isEmpty(s) ? 'unfilled' : ''} ${on ? 'selected' : also ? 'picked' : ''}`} data-id={s.id}
      onPointerDown={update && (() => onSelect?.(s.id))} onFocus={update && (() => onSelect?.(s.id))}
    >
      {on && <Tools s={s} side={side} i={i} />}
      <Body s={s} />
    </div>
  )
}

/** The card's sheets: the front, and the back when it has one. Both get the same size. */
export function CardSheets({ onSize, frontOnly, ...editing }: Editing & { onSize?: (size: Size) => void; frontOnly?: boolean }) {
  const { card } = editing
  const front = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLDivElement>(null)
  const [ratio, setRatio] = useState(0)
  const [refits, setRefits] = useState(0)
  const reported = useRef('')
  const tintId = useId()
  const sides: (0 | 1)[] = card.twoSided && !frontOnly ? [0, 1] : [0]
  const snug = card.type === 'monster'

  useEffect(() => {
    const refit = () => setRefits((n) => n + 1)
    document.fonts.addEventListener('loadingdone', refit)
    return () => document.fonts.removeEventListener('loadingdone', refit)
  }, [])

  useLayoutEffect(() => {
    const els = sides.map((i) => (i ? back : front).current!)
    let fits = false
    for (const l of card.textSize ? atFullSize(LAYOUTS[card.type]) : LAYOUTS[card.type]) {
      for (const el of els) {
        el.style.width = `${l.w * IN}px`
        el.style.minHeight = snug ? '0' : `${l.h * IN}px`
        el.style.setProperty('--scale', String(l.scale))
        el.style.setProperty('--cols', String(l.cols ?? 1))
      }
      fits = els.every((el) => el.offsetHeight <= l.h * IN)
      if (fits) break
    }
    // Both sides the same size, in whole pixels, or the last fraction spills onto a second printed page.
    const h = Math.max(...els.map((el) => el.offsetHeight)) + (snug || !fits ? 1 : 0)
    const w = els[0].offsetWidth
    for (const el of els) {
      el.style.minHeight = `${h}px`
      el.dataset.size = `${+(w / IN).toFixed(2)} × ${+(h / IN).toFixed(2)} in${el === back.current ? ' · mirrored for print' : ''}`
    }
    setRatio(w / h)
    // Only when it changes: this runs on every keystroke, and React drops updates that pile up.
    if (reported.current !== `${w} ${h} ${fits}`) {
      reported.current = `${w} ${h} ${fits}`
      onSize?.({ w: w / IN, h: h / IN, fits })
    }
  }, [card, refits, onSize, sides.length])

  const paper = ratio ? paperUrl(ratio) : undefined
  const ink = { '--head': card.head, '--body': card.body, ...(card.textSize && { '--text-size': card.textSize / 100 }) } as React.CSSProperties
  const adding = editing.update ? (editing.side ?? 0) : null
  return (
    <EditingContext value={editing}>
      {sides.map((side) => {
        const id = `${tintId}${side}`
        return (
          <div
            key={side} ref={side ? back : front} style={ink} data-side={card.twoSided && !frontOnly ? (side ? 'back' : 'front') : undefined}
            data-label={card.twoSided ? (side ? 'Back · GM only' : 'Front · players') : TYPES[card.type].label}
            data-active={(card.twoSided && !frontOnly && adding === side) || undefined}
            className={`sheet ${card.type} lettering-${card.lettering} ${side ? 'back' : 'front'}`}
            onFocus={() => setRefits((n) => n + 1)} onBlur={() => setRefits((n) => n + 1)}
          >
            {card.tint && (
              <svg className="defs" aria-hidden="true"><filter id={id}>
                <feFlood floodColor={card.tint} floodOpacity={card.tintStrength / 100} />
                <feBlend in2="SourceGraphic" mode="multiply" />
                <feComposite in2="SourceAlpha" operator="in" />
              </filter></svg>
            )}
            {paper && <img className="paper" src={paper} alt="" decoding="sync" style={card.tint ? { filter: `url(#${CSS.escape(id)})` } : undefined} />}
            <div className="flow">
              {card.sides[side].map((s, i) => <SectionView key={s.id} s={s} side={side} i={i} />)}
              {adding !== null && !card.sides[side].length && (
                <p className="empty-side">
                  {adding === side ? 'New sections go here. Pick one from the bar below.' : 'Nothing on this side yet. Click here, then pick a section from the bar below.'}
                </p>
              )}
            </div>
          </div>
        )
      })}
    </EditingContext>
  )
}
