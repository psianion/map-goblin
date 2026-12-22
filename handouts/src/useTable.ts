import { get, update } from 'idb-keyval'
import { useEffect, useRef, useState } from 'react'
import { notify } from '@dnd/ui/toast'
import type { Card } from './cards.ts'
import {
  choicesFor, NOTHING, onlyHeld, sendCard, sentTo, whyNot, withChoices, withoutSent, withSent, type Choices, type Memory,
} from './send.ts'
import { checkLinks, isRefused, isStatus, linksIn, refusal, safeStore, tableApi, takeArrival, type Entry, type Home, type Link } from './table.ts'

const links = linksIn(safeStore(() => localStorage))
const tab = safeStore(() => sessionStorage)
export const api = tableApi((...args) => fetch(...args))

const MEMORY = 'table'
/** The card that was open when the page left for Discord. */
const LEFT_OPEN = 'gg.handouts.card'

const toMemory = (raw: unknown): Memory => ({ ...NOTHING, ...(typeof raw === 'object' && raw) })

/** What is known of a campaign's table. */
export type Status = Home | 'asking' | 'unreached'
export const isLive = (s: Status) => typeof s === 'object' && s.players !== null

/** What the box shows, when it isn't the sending of a card. */
export type Step = 'link' | 'choose'
export type Busy = 'add' | 'show' | 'update' | 'remove' | 'several' | null

/** Everything between this browser and the tables it is linked to. Not linked, it asks the server nothing. */
export function useTable() {
  const [current, setCurrent] = useState<Link | null>(links.current)
  const [homes, setHomes] = useState<Record<string, Home>>({})
  const [reach, setReach] = useState<'asking' | 'known' | 'failed'>('asking')
  const [memory, setMemory] = useState(NOTHING)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [box, setBox] = useState(false)
  const [step, setStep] = useState<Step | null>(null)
  /** Campaigns the admin pass opened, held here until one is picked. */
  const [offered, setOffered] = useState<Entry[] | null>(null)
  const [error, setError] = useState('')
  /** Discord knew the person, but that account runs nothing here: the next sign-in asks which one. */
  const [otherAccount, setOtherAccount] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  /** A card to open once the library is there, and what to do then. */
  const [wanted, setWanted] = useState<{ id: string; found: () => void; missing: () => void } | null>(null)
  const boxOpen = useRef(box)
  boxOpen.current = box

  const remember = (change: (m: Memory) => Memory) => {
    setMemory(change)
    // Sending goes on without it: a browser that keeps nothing only forgets what it sent.
    update(MEMORY, (old) => change(toMemory(old))).catch(() => {})
  }

  const settle = () => setCurrent(links.current())
  const drop = (campaignId: string) => { links.drop(campaignId); settle() }

  const askHome = async (entries = links.entries()) => {
    if (!entries.length) return
    // What is known stays up while it is asked again; after a failure there is nothing to keep.
    setReach((r) => (r === 'failed' ? 'asking' : r))
    try {
      const answer = await api.home(entries)
      for (const [id, home] of Object.entries(answer)) if (!home) links.drop(id)
      setHomes((old) => ({ ...old, ...Object.fromEntries(Object.entries(answer).filter((e): e is [string, Home] => e[1] !== null)) }))
      setReach('known')
    } catch {
      setReach('failed')
    }
    settle()
  }
  const linkTo = (campaignId: string | undefined) => links.entries().find((l) => l.campaignId === campaignId)
  const askHeld = async () => {
    const link = linkTo(links.current()?.campaignId)
    if (!link) return
    const asked = Date.now()
    try {
      const held = await api.held(link)
      remember((m) => onlyHeld(m, link.campaignId, held, asked))
    } catch (err) {
      if (isRefused(err)) drop(link.campaignId)
    }
  }

  const makeCurrent = (l: Link) => { links.choose(l.campaignId); settle() }
  const choose = (l: Link) => {
    makeCurrent(l)
    setStep(null)
    setOffered(null)
    setError('')
    void askHeld()
  }
  /** Opens the box, at `at` when it isn't to send the card. */
  const openBox = (at: Step | null = null, why = '') => {
    setStep(at)
    setOffered(null)
    setError(why)
    setBox(true)
    void askHome()
    void askHeld()
  }

  const arrive = async () => {
    const arrival = takeArrival(window.location, window.history)
    const wasOpen = tab.getItem(LEFT_OPEN)
    if (arrival && arrival.kind !== 'link') tab.removeItem(LEFT_OPEN)
    if (arrival?.kind === 'refused') {
      const why = refusal(arrival.reason, arrival.who)
      const missing = () => notify.error(why)
      setOtherAccount(['not-the-dm', 'not-member', 'banned'].includes(arrival.reason))
      if (wasOpen) setWanted({ id: wasOpen, found: () => openBox('link', why), missing })
      else missing()
    }
    if (arrival?.kind === 'link') {
      try {
        const link = await api.redeemLink(arrival.code)
        links.keep(link)
        makeCurrent(link)
        notify.success(`Linked to ${link.name}`)
      } catch (err) {
        notify.error(isStatus(err, 0) ? 'Couldn’t reach the table. Open Handouts from it again.' : 'That link has run out. Open Handouts from the table again.')
      }
      if (arrival.card) setWanted({ id: arrival.card, found: () => {}, missing: () => notify.warning('That card isn’t in this browser’s library.') })
    }
    if (arrival?.kind === 'signin') {
      try {
        const signed = await api.redeemSignIn(arrival.code)
        // The last kept is listed first, so they go in backwards.
        for (const link of signed.toReversed()) links.keep(link)
        const first = () => { if (signed[0]) { makeCurrent(signed[0]); notify.success(`Linked to ${signed[0].name}`) } }
        if (signed.length === 1) first()
        if (wasOpen) setWanted({ id: wasOpen, found: () => openBox(signed.length > 1 ? 'choose' : null), missing: signed.length > 1 ? first : () => {} })
        else if (signed.length > 1) first()
      } catch (err) {
        const why = isStatus(err, 0) ? 'Couldn’t reach the table. Try again in a moment.' : refusal('expired', null)
        if (wasOpen) setWanted({ id: wasOpen, found: () => openBox('link', why), missing: () => notify.error(why) })
        else notify.error(why)
      }
    }
  }

  useEffect(() => {
    get(MEMORY).then((raw) => setMemory((m) => (m === NOTHING ? toMemory(raw) : m)), () => {})
    void (async () => {
      await arrive()
      if (!links.list().length) return
      await checkLinks(links, api)
      settle()
      await Promise.all([askHome(), askHeld()])
    })()
    const again = () => void askHome()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
    // Once a page load: these work from the kept links, not from what is on screen.
  }, [])

  const campaign = current?.campaignId
  const draftKey = (card: Card) => `${campaign} ${card.id}`

  /** A sentence where it will be seen: in the box, or as a toast when it was closed meanwhile. */
  const fail = (why: string) => (boxOpen.current ? setError(why) : notify.error(why))
  /** A token the server refused is of no more use. */
  const refused = (campaignId: string) => {
    drop(campaignId)
    setStep('link')
    fail('This link to the table has ended. Link it again.')
  }

  const send = async (card: Card, draw: () => Promise<Blob[]>) => {
    const link = linkTo(campaign)
    if (!link) throw new Error('not linked')
    const key = draftKey(card)
    const sent = await sendCard({ api, link, card, sent: sentTo(memory, campaign, card.id), sees: choicesFor(memory, card.id), draft: drafts[key], draw })
    remember((m) => withSent(m, link.campaignId, card.id, sent))
    setDrafts(({ [key]: _, ...rest }) => rest)
    return link
  }

  /** Runs one thing at a time, and says in the box what went wrong. */
  const run = async (what: Busy, work: () => Promise<void>, why: (err: unknown) => string) => {
    if (busy || !campaign) return
    setBusy(what)
    setError('')
    try { await work() } catch (err) {
      console.error(err)
      if (isRefused(err) || !linkTo(campaign)) refused(campaign)
      else fail(why(err))
    } finally { setBusy(null) }
  }

  return {
    current, box, step, offered, error, busy, memory,
    closeBox: () => setBox(false),
    openBox, choose, wanted,
    doneWanting: () => setWanted(null),
    /** Every campaign to pick from. */
    links: (): Link[] => offered ?? links.list(),
    tokenFor: (campaignId: string) => offered?.find((l) => l.campaignId === campaignId)?.token ?? links.token(campaignId),
    status: (campaignId: string): Status => (reach === 'failed' ? 'unreached' : reach === 'asking' ? 'asking' : homes[campaignId] ?? 'asking'),
    toStep: (at: Step | null) => { setStep(at); setOffered(null); setError('') },
    draft: (card: Card) => drafts[draftKey(card)],
    setDraft: (card: Card, name: string) => setDrafts((d) => ({ ...d, [draftKey(card)]: name })),
    setChoices: (card: Card, sees: Choices) => remember((m) => withChoices(m, card.id, sees)),

    leaveForDiscord: (card: Card) => {
      tab.setItem(LEFT_OPEN, card.id)
      window.location.assign(`/api/auth/discord/start?as=dm&from=handouts${otherAccount ? '&switch=1' : ''}`)
    },
    /** Links with the admin pass: straight away for one campaign, a choice for several. */
    withPass: async (pass: string): Promise<string> => {
      try {
        const found = await api.withPass(pass)
        if (!found.length) return 'There is no campaign on this server yet. Make one on the table first.'
        if (found.length === 1) { links.keep(found[0]); choose(found[0]) } else { setOffered(found); setStep('choose') }
        void askHome(found)
        return ''
      } catch (err) {
        if (isRefused(err)) return 'That pass wasn’t accepted.'
        return isStatus(err, 429) ? 'Too many tries. Wait a few minutes, then try again.' : 'Couldn’t reach the table. Try again in a moment.'
      }
    },
    pickCampaign: (l: Link) => {
      const token = offered?.find((o) => o.campaignId === l.campaignId)?.token
      if (token) links.keep({ ...l, token })
      choose(l)
    },

    /** Puts a card in the Story, and with `show` in front of every player. */
    sendOne: (card: Card, draw: () => Promise<Blob[]>, id: string | null, what: 'add' | 'show' | 'update') => run(what, async () => {
      const link = await send(card, draw)
      if (id === null) return
      try { await api.story(link, 'show', { handoutId: id, audience: 'all', mode: 'card' }) } catch (err) {
        if (isRefused(err)) throw err
        void askHome()
        fail(isStatus(err, 409) ? 'The table is no longer hosted. The card was added to Story.' : 'The card was added to Story but couldn’t be shown. Show it from the table.')
      }
    }, whyNot),
    /** Adds several, one at a time, never showing them. */
    sendSeveral: async (cards: Card[], draw: (card: Card) => Promise<Blob[]>, onStep: (n: number) => void) => {
      if (busy || !campaign) return
      setBusy('several')
      const lost: string[] = []
      for (const [i, card] of cards.entries()) {
        onStep(i + 1)
        try { await send(card, () => draw(card)) } catch (err) {
          console.error(err)
          lost.push(card.id)
          if (isRefused(err)) drop(campaign)
        }
      }
      setBusy(null)
      return lost
    },
    remove: (card: Card, id: string) => run('remove', async () => {
      const link = linkTo(campaign)
      if (!link) throw new Error('not linked')
      // 400 is a table that no longer holds it: it is forgotten all the same.
      await api.story(link, 'handout-delete', { id }).catch((err) => { if (!isStatus(err, 400)) throw err })
      remember((m) => withoutSent(m, link.campaignId, card.id))
    }, () => 'Couldn’t remove the card. Try again in a moment.'),
    /** Opens the table in a tab opened by the press itself, so the browser doesn't take it for a popup. */
    openTable: async () => {
      const link = linkTo(campaign)
      if (!link) { if (campaign) refused(campaign); return }
      const opened = window.open('', '_blank')
      try {
        const url = await api.tableUrl(link)
        if (opened) { opened.opener = null; opened.location.href = url } else window.open(url, '_blank', 'noopener')
      } catch (err) {
        opened?.close()
        if (isRefused(err)) refused(link.campaignId)
        else fail(isStatus(err, 503) ? 'The table’s address is not set up on this server.' : 'Couldn’t open the table. Try again.')
      }
    },
  }
}
export type Table = ReturnType<typeof useTable>
