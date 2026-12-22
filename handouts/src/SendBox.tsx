import { useEffect, useState, type ReactNode } from 'react'
import {
  Button, cn, IconKeyButton, Input, Popover, PopoverContent, PopoverTitle, PopoverTrigger, PrimaryButton, Seg,
} from '@dnd/ui'
import { ArrowLeft, Check } from '@dnd/ui/icons'
import type { Card } from './cards.ts'
import { Tip } from './controls.tsx'
import { choicesFor, handoutId, isChanged, isGmOnly, NAME_MAX, nameShown, sentTo, when, type Choices, type Sees } from './send.ts'
import type { Link } from './table.ts'
import { api, isLive, type Status, type Table } from './useTable.ts'

const Dot = () => <span aria-hidden className="size-1.5 shrink-0 rounded-pill bg-current" />
const Alert = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="leading-[1.45] text-danger">{children}</p> : null)

function StatusLine({ status }: { status: Status }) {
  if (status === 'asking') return <span className="text-text-3">Checking…</span>
  if (status === 'unreached') return <span className="text-text-3">Couldn’t reach the table</span>
  if (status.players === null) return <span className="text-text-3">Not hosted</span>
  return <span className="flex items-center gap-1.5 text-text-2"><Dot />Live now · {status.players} {status.players === 1 ? 'player' : 'players'}</span>
}

/** A campaign's picture, which needs its token, so it is fetched. The dotted ground stands in for one. */
function Cover({ table, link, className }: { table: Table; link: Link; className: string }) {
  const status = table.status(link.campaignId)
  const path = typeof status === 'object' ? status.picture : null
  const token = table.tokenFor(link.campaignId)
  const [shown, setShown] = useState<{ path: string; url: string } | null>(null)
  useEffect(() => {
    if (!path || !token) return
    let url = '', gone = false
    api.picture(path, token).then((blob) => {
      if (gone) return
      url = URL.createObjectURL(blob)
      setShown({ path, url })
    }, () => {})
    return () => { gone = true; if (url) URL.revokeObjectURL(url) }
  }, [path, token])
  return (
    <span aria-hidden className={cn('cover block overflow-hidden', className)}>
      {shown && shown.path === path && <img src={shown.url} alt="" className="size-full object-cover" />}
    </span>
  )
}

function Heading({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      {onBack && <Tip label="Back"><IconKeyButton size={26} icon={ArrowLeft} label="Back" className="-ml-1.5" onClick={onBack} /></Tip>}
      <PopoverTitle>{children}</PopoverTitle>
    </div>
  )
}

/** Not linked: Discord when the server has it, and the admin pass. */
function LinkStep({ table, card, onBack }: { table: Table; card: Card; onBack?: () => void }) {
  const [discord, setDiscord] = useState<boolean | null>(null)
  const [byPass, setByPass] = useState(false)
  const [pass, setPass] = useState('')
  const [trying, setTrying] = useState(false)
  const [wrong, setWrong] = useState('')
  useEffect(() => {
    let gone = false
    api.discordOn().catch(() => false).then((on) => { if (!gone) setDiscord(on) })
    return () => { gone = true }
  }, [])

  if (discord === null) return <><Heading onBack={onBack}>Send to a table</Heading><Alert>{table.error}</Alert><p className="text-text-3">Checking…</p></>
  if (discord && !byPass) return (
    <>
      <Heading onBack={onBack}>Send to a table</Heading>
      <Alert>{table.error}</Alert>
      <p className="leading-[1.45] text-text-2">Sign in once and Handouts knows which campaigns are yours.</p>
      <PrimaryButton className="w-full" onClick={() => table.leaveForDiscord(card)}>Sign in with Discord</PrimaryButton>
      <Button variant="link" className="self-center font-normal text-text-2 underline" onClick={() => setByPass(true)}>Use the admin pass</Button>
    </>
  )
  return (
    <form className="contents" onSubmit={async (e) => {
      e.preventDefault()
      if (!pass.trim() || trying) return
      setTrying(true)
      setWrong(await table.withPass(pass.trim()))
      setTrying(false)
    }}>
      <Heading onBack={discord ? () => setByPass(false) : onBack}>Send to a table</Heading>
      <Alert>{table.error}</Alert>
      <label className="grid gap-1.5 text-text-2">
        Admin pass
        <Input type="password" autoComplete="off" autoFocus className="h-7 text-[12px]" value={pass} onChange={(e) => setPass(e.target.value)} />
      </label>
      <p className="leading-[1.45] text-text-2">The same pass Canvas asks for when you publish a map.</p>
      <Alert>{wrong}</Alert>
      <PrimaryButton type="submit" className="self-end" disabled={!pass.trim() || trying}>{trying ? 'Checking…' : 'Continue'}</PrimaryButton>
    </form>
  )
}

function ChooseStep({ table }: { table: Table }) {
  return (
    <>
      <Heading onBack={table.current ? () => table.toStep(null) : undefined}>Which campaign?</Heading>
      <Alert>{table.error}</Alert>
      <div className="-m-1 grid max-h-[340px] grid-cols-2 gap-2 overflow-y-auto p-1">
        {table.links().map((l) => (
          <button
            key={l.campaignId} type="button" onClick={() => table.pickCampaign(l)}
            className="overflow-hidden rounded-control border border-line text-left transition-colors hover:border-ink"
          >
            <Cover table={table} link={l} className="h-[84px] border-b border-line" />
            <span className="grid gap-1 px-2 py-1.5">
              <span className="truncate text-[13px] font-medium text-text">{l.name}</span>
              <span className="text-[11px]"><StatusLine status={table.status(l.campaignId)} /></span>
            </span>
          </button>
        ))}
      </div>
      <Button variant="link" className="self-center font-normal text-text-2 underline" onClick={() => table.toStep('link')}>Link another table</Button>
    </>
  )
}

const SEES = [{ value: 'players', label: 'Players' }, { value: 'gm', label: 'GM only' }]

function SendStep({ table, card, link, thumb, draw }: { table: Table; card: Card; link: Link; thumb: (side: 0 | 1) => ReactNode; draw: () => Promise<Blob[]> }) {
  const { busy, memory } = table
  const status = table.status(link.campaignId)
  const sees = choicesFor(memory, card.id)
  const sent = sentTo(memory, link.campaignId, card.id)
  const changed = !!sent && isChanged(card, sent, sees, table.draft(card))
  const live = isLive(status)
  const showable = live && !isGmOnly(card, sees)
  const id = handoutId(card.id)
  const add = <>{busy === 'add' ? 'Adding…' : 'Add to Story'}</>
  return (
    <>
      <Tip label="Change campaign">
        <button type="button" onClick={() => table.toStep('choose')} className="-m-1.5 flex items-center gap-2.5 rounded-control p-1.5 text-left transition-colors hover:bg-panel-2">
          <Cover table={table} link={link} className="h-[34px] w-12 flex-none rounded-key border border-line" />
          <span className="grid min-w-0 gap-1">
            <span className="truncate text-[13px] font-medium text-text">{link.name}</span>
            <span className="text-[11px]"><StatusLine status={status} /></span>
          </span>
        </button>
      </Tip>
      <div className="border-t border-line" />
      {sent && <p className="text-[13px] font-medium">{changed ? 'Changed since' : 'On the table since'} {when(sent.at)}</p>}
      {changed && <p className="leading-[1.45] text-text-2">Players who already have it in their Journal get the new picture.</p>}
      {([0, 1] as const).filter((side) => side === 0 || card.twoSided).map((side) => (
        <div key={side} className="flex items-center gap-3">
          <span className="side-thumb" inert>{thumb(side)}</span>
          <span id={`side-${side}`} className="flex-1 text-[13px] font-medium">{side ? 'Back' : 'Front'}</span>
          <Seg
            aria-labelledby={`side-${side}`} options={SEES} value={sees[side]} disabled={!!busy}
            onValueChange={(v) => table.setChoices(card, sees.with(side, v as Sees) as Choices)}
          />
        </div>
      ))}
      <label className="grid gap-1.5 text-text-2">
        Name on the table
        <Input
          className="h-7 text-[12px]" maxLength={NAME_MAX} value={nameShown(card, sent, table.draft(card))} disabled={!!busy}
          onChange={(e) => table.setDraft(card, e.target.value)}
        />
      </label>
      {!sent && typeof status === 'object' && !live && <p className="leading-[1.45] text-text-2">It will be waiting in the Story tab when you host.</p>}
      <Alert>{table.error}</Alert>
      {sent ? (
        <div className="flex items-center justify-between gap-2">
          <Button variant="destructive" className="border-transparent px-2" disabled={!!busy} onClick={() => table.remove(card, id)}>{busy === 'remove' ? 'Removing…' : 'Remove from table'}</Button>
          {changed
            ? <PrimaryButton disabled={!!busy} onClick={() => table.sendOne(card, draw, null, 'update')}>{busy === 'update' ? 'Updating…' : 'Update'}</PrimaryButton>
            : <Button variant="outline" disabled={!!busy} onClick={() => table.openTable()}>Open the table</Button>}
        </div>
      ) : (
        <div className="flex items-center justify-end gap-1.5">
          {showable
            ? <>
                <Button variant="outline" disabled={!!busy} onClick={() => table.sendOne(card, draw, null, 'add')}>{add}</Button>
                <PrimaryButton disabled={!!busy} onClick={() => table.sendOne(card, draw, id, 'show')}>{busy === 'show' ? 'Sending…' : 'Show to everyone now'}</PrimaryButton>
              </>
            : <PrimaryButton disabled={!!busy} onClick={() => table.sendOne(card, draw, null, 'add')}>{add}</PrimaryButton>}
        </div>
      )}
    </>
  )
}

/** Send to table, and the one box under it. The box changes in place from linking to sending to sent. */
export function SendButton({ table, card, thumb, draw }: { table: Table; card: Card; thumb: (side: 0 | 1) => ReactNode; draw: () => Promise<Blob[]> }) {
  const { current, step } = table
  const sent = sentTo(table.memory, current?.campaignId, card.id)
  const changed = !!sent && isChanged(card, sent, choicesFor(table.memory, card.id), table.draft(card))
  const at = step ?? (current ? 'send' : table.links().length ? 'choose' : 'link')
  return (
    <Popover open={table.box} onOpenChange={(open) => (open ? table.openBox() : table.closeBox())}>
      <PopoverTrigger render={<Button variant={sent && !changed ? 'outline' : 'default'} className={sent && !changed ? 'text-text' : 'border-0'} />}>
        {!sent ? 'Send to table' : changed ? <><Dot />Update on table</> : <><Check aria-hidden strokeWidth={1.75} />On the table</>}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={16} className="send-box max-h-[var(--available-height)] w-80 gap-3 overflow-y-auto p-3">
        {at === 'link' && <LinkStep table={table} card={card} onBack={table.links().length ? () => table.toStep('choose') : undefined} />}
        {at === 'choose' && <ChooseStep table={table} />}
        {at === 'send' && current && <SendStep table={table} card={card} link={current} thumb={thumb} draw={draw} />}
      </PopoverContent>
    </Popover>
  )
}
