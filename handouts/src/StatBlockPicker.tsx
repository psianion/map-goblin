import { useEffect, useId, useRef, useState } from 'react'
import { cn, Input, Popover, PopoverContent, PopoverTrigger, ScrollArea, Seg, Tile } from '@dnd/ui'
import { Search } from '@dnd/ui/icons'
import { notify } from '@dnd/ui/toast'
import type { Section } from './cards.ts'
import { MONO } from './controls.tsx'
import { statBlockSections, VERSIONS, type Monster, type Version } from './srd/srd.ts'

const KEY = 'handouts-srd-version'
const savedVersion = (): Version => {
  try { return localStorage.getItem(KEY) === '5.2' ? '5.2' : '5.1' } catch { return '5.1' }
}

/** The dock's Stat block tile: a searchable list of SRD monsters, one of which goes onto the card. */
export function StatBlockPicker({ onPick, d }: { onPick: (sections: Section[]) => void; d: string }) {
  const [open, setOpen] = useState(false)
  const [version, setVersion] = useState(savedVersion)
  const [lists, setLists] = useState<Partial<Record<Version, Monster[]>>>({})
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()

  // Each version's list loads the first time it's shown.
  const list = lists[version]
  useEffect(() => {
    if (!open || list) return
    VERSIONS[version].load().then(
      (monsters) => setLists((l) => ({ ...l, [version]: monsters })),
      (err) => {
        console.error(err)
        notify.error('The monster list couldn’t be loaded. Check the connection and try again.')
        setOpen(false)
      },
    )
  }, [open, version, list])

  const q = query.trim().toLowerCase()
  const shown = list?.filter((m) => m.name.toLowerCase().includes(q)) ?? []
  const option = (i: number) => `${id}-${i}`

  useEffect(() => {
    if (open) document.getElementById(option(active))?.scrollIntoView({ block: 'nearest' })
  })

  const close = () => { setOpen(false); setQuery(''); setActive(0) }
  const pick = (m: Monster) => { onPick(statBlockSections(m, version)); close() }
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter' && shown[active]) {
      e.preventDefault()
      pick(shown[active])
    }
  }

  return (
    <Popover open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <PopoverTrigger render={<Tile name="Stat block"><svg viewBox="0 0 34 24" aria-hidden="true"><path d={d} /></svg></Tile>} />
      <PopoverContent side="top" className="w-72" aria-label="Add a stat block from the SRD" initialFocus={input}>
        <label className="relative block">
          <Search aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-text-3" />
          <Input
            ref={input} placeholder="Find a monster" className="h-7 pl-7 text-[12px]" value={query} autoComplete="off" spellCheck={false}
            role="combobox" aria-label="Find a monster" aria-expanded aria-controls={`${id}-list`} aria-autocomplete="list"
            aria-activedescendant={shown[active] ? option(active) : undefined}
            onChange={(e) => { setQuery(e.target.value); setActive(0) }} onKeyDown={keys}
          />
        </label>
        <Seg
          aria-label="Rules" className="w-full [&>*]:flex-1" value={version}
          onValueChange={(v) => {
            setVersion(v as Version); setActive(0)
            try { localStorage.setItem(KEY, v) } catch { /* the choice just isn't remembered */ }
          }}
          options={(Object.keys(VERSIONS) as Version[]).map((v) => ({ value: v, label: VERSIONS[v].label }))}
        />
        <ScrollArea className="h-64">
          <div role="listbox" id={`${id}-list`} aria-label={`Monsters, SRD ${version}`} className="grid gap-px">
            {shown.map((m, i) => (
              <div
                key={m.name} id={option(i)} role="option" aria-selected={i === active}
                className={cn('cursor-pointer rounded-control px-2 py-1 leading-[1.3]', i === active && 'bg-panel-2')}
                onPointerMove={() => i !== active && setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(m)}
              >
                <span className="block truncate text-text">{m.name}</span>
                <span className={cn(MONO, 'block truncate')}>CR {m.cr} · {m.type}</span>
              </div>
            ))}
          </div>
          {!list && <p className="empty-outline" role="status">Loading monsters…</p>}
          {list && !shown.length && <p className="empty-outline" role="status">No monster is called that.</p>}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  )
}
