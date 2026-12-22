import { Button, cn } from '@dnd/ui'
import { cardTitle, newCard, TYPES, type Card, type CardType, type Section } from './cards.ts'
import { MONO } from './controls.tsx'

const SOURCE_URL = 'https://github.com/psianion/map-goblin'

/** A drawing of a template: each section as the mark it makes on the page. */
function Skeleton({ sections }: { sections: Section[] }) {
  return sections.map((s) => {
    const center = s.align === 'center' ? ' c' : s.align === 'right' ? ' r' : ''
    switch (s.kind) {
      case 'title': return <i key={s.id} className={`sk-title${center}`}>{s.text.text || 'Name'}</i>
      case 'image': return <b key={s.id} className={`sk-pic ${s.text.shape}`} />
      case 'divider': return <b key={s.id} className={`sk-rule${center}`} />
      case 'scores': case 'vitals': return <b key={s.id} className="sk-grid" />
      case 'signoff': return <b key={s.id} className="sk-seal" />
      case 'details': case 'entries': return <b key={s.id} className="sk-lines" style={{ '--n': Math.max(2, s.rows.length) } as React.CSSProperties} />
      default: return <b key={s.id} className={`sk-lines${center} ${s.text.style}`} style={{ '--n': s.text.title ? 3 : 2 } as React.CSSProperties} />
    }
  })
}

const SHAPE: Record<CardType, [number, number]> = {
  item: [52, 73], spell: [62, 88], location: [66, 99], person: [66, 99], personStat: [60, 90], creature: [52, 90], blank: [66, 99],
  monster: [80, 124], letter: [80, 124], notice: [80, 124],
}

const TEMPLATES = Object.fromEntries((Object.keys(TYPES) as CardType[]).map((t) => [t, newCard(t)])) as Record<CardType, Card>

export function Home({ cards, thumb, onCreate, onOpen, onSaveAll }: {
  cards: Card[]; thumb: (c: Card) => React.ReactNode; onCreate: (t: CardType) => void; onOpen: (c: Card) => void; onSaveAll: () => void
}) {
  return (
    <main className="home">
      <h1>Handouts <em>for the table</em></h1>
      <p className="lede">Pick up a handout you were working on, or start a new one.</p>

      <div className="home-bar"><h2>Start a handout</h2><span className={MONO}>every section can be added, removed or moved</span></div>
      <div className="types">
        {(Object.keys(TYPES) as CardType[]).map((t) => {
          const card = TEMPLATES[t]
          const [w, h] = SHAPE[t]
          return (
            <button key={t} type="button" className={`type ${t === 'blank' ? 'dashed' : ''}`} onClick={() => onCreate(t)}>
              <span className="stagebox" aria-hidden="true">
                {(card.twoSided ? [0, 1] as const : [0] as const).map((side) => (
                  <span key={side} className={`mini ${side ? 'back' : ''} ${t}`} style={{ width: w, height: h }}><Skeleton sections={card.sides[side]} /></span>
                ))}
              </span>
              <span className="name">{TYPES[t].label}</span>
              <span className={cn('meta', MONO)}><span>{TYPES[t].size}</span><span>{t === 'blank' ? 'build your own' : card.twoSided ? '2 sides' : '1 side'}</span></span>
            </button>
          )
        })}
      </div>

      {cards.length > 0 && <>
        <div className="home-bar"><h2>Recent handouts</h2><span className={MONO}>{cards.length} {cards.length === 1 ? 'handout' : 'handouts'}</span></div>
        <div className="home-note"><span>Handouts live in this browser. Save them to a file to keep them safe.</span><Button variant="outline" onClick={onSaveAll}>Save all</Button></div>
        <div className="recent">
          {cards.map((c) => (
            <button key={c.id} type="button" className="card" onClick={() => onOpen(c)}>
              <span className="stagebox" inert>{thumb(c)}</span>
              <span className="t"><span className="name">{cardTitle(c)}</span><span className={cn('meta', MONO)}><span>{TYPES[c.type].label.toLowerCase()}</span><span>{c.twoSided ? '2 sides' : '1 side'}</span></span></span>
            </button>
          ))}
        </div>
      </>}

      <footer className="home-foot"><span>Free and open source under the AGPL-3.0.</span><a href={SOURCE_URL} target="_blank" rel="noreferrer">Source code</a></footer>
    </main>
  )
}
