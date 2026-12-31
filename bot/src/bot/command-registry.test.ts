import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dmOnly, memberOnly, ownerOnly, registry, type AuthContext, type Deps } from './command-registry'
import { commandsToDeploy } from './sync-commands'
import { openDb } from '../db/db'
import {
  createCalendar,
  createCampaigns,
  createCharacters,
  createFeedback,
  createLedger,
  createLfgApplications,
  createLfgPosts,
  createNotes,
  createQuests,
  createRolls,
  createSchedulePolls,
  createSessions,
  type Campaign,
} from '../db/stores'
import type { WireInitiativeEntry } from '../goblin/observer'
import { NOT_ANSWERING } from '../goblin/rest'
import { internal } from '../lib/errors'
import { parse } from '../lib/custom-id'
import type { AttachedFile, ContainerSpec } from '../lib/ui'
import { cardText } from '../lib/card'
import { ButtonStyle, Collection, ComponentType, MessageFlags } from 'discord.js'
import { payloadText } from '../lib/ui'
import { slotSuggestions } from '../features/schedule'

const campaign: Campaign = {
  goblinCampaignId: 'camp-1',
  name: 'The Sunken Keep',
  channelId: 'player-chan',
  dmChannelId: 'dm-chan',
  dmDiscordId: 'dm-1',
  roleId: 'role-1',
  nextSessionAt: null,
  serviceToken: 'dm-token',
  playerToken: 'player-token',
}

const deps = (byChannel: (id: string) => Campaign | undefined): Deps => ({
  ownerId: 'owner-1',
  botData: 'unused-bot-data',
  campaigns: {
    byChannel,
    byId: () => undefined,
    all: () => [],
    upsert: (c) => ({ ...c, nextSessionAt: null, serviceToken: null, playerToken: null }),
    holders: () => [],
    takeOver: (c) => ({ ...c, nextSessionAt: null, serviceToken: null, playerToken: null }),
    setNextSession: () => {
      throw new Error('not used in this test')
    },
    setTranscript: () => {
      throw new Error('not used in this test')
    },
    setTokens: () => {
      throw new Error('not used in this test')
    },
  },
  characters: {
    create: () => {
      throw new Error('not used in this test')
    },
    update: () => {
      throw new Error('not used in this test')
    },
    byId: () => undefined,
    byCampaignAndName: () => undefined,
    byOwner: () => [],
    byCampaign: () => [],
    touchLastPlayed: () => {
      throw new Error('not used in this test')
    },
  },
  quests: {
    add: () => {
      throw new Error('not used in this test')
    },
    complete: () => {
      throw new Error('not used in this test')
    },
    active: () => [],
    byCampaign: () => [],
  },
  notes: {
    add: () => {
      throw new Error('not used in this test')
    },
    search: () => [],
  },
  rolls: {
    record: () => {
      throw new Error('not used in this test')
    },
    byId: () => undefined,
    statsByCampaign: () => [],
  },
  ledger: {
    add: () => {
      throw new Error('not used in this test')
    },
    recent: () => [],
    goldTotal: () => 0,
  },
  calendar: {
    get: () => undefined,
    set: () => {
      throw new Error('not used in this test')
    },
    advance: () => {
      throw new Error('not used in this test')
    },
  },
  schedulePolls: {
    create: () => {
      throw new Error('not used in this test')
    },
    byId: () => undefined,
    setMessageRef: () => {
      throw new Error('not used in this test')
    },
    setVotes: () => {
      throw new Error('not used in this test')
    },
    close: () => {
      throw new Error('not used in this test')
    },
    closeAllFor: () => {},
  },
  lfgPosts: {
    create: () => {
      throw new Error('not used in this test')
    },
    open: () => [],
    openForCampaign: () => undefined,
    close: () => {},
  },
  lfgApplications: {
    add: () => {
      throw new Error('not used in this test')
    },
  },
  feedback: {
    add: () => {
      throw new Error('not used in this test')
    },
  },
  sessions: stubSessions(),
  lfgChannelId: 'lfg-chan',
  publicTableUrl: 'https://table.example',
  commandIds: new Map(),
  goblin: stubGoblin(),
  goblinAdminPass: 'admin-pass',
  sessionRunner: stubRunner(),
  db: {} as Deps['db'],
  announce: async () => undefined,
  edit: async () => {},
})

/** The M5 bridge, inert: these authorize tests never reach an execute body. */
const unused = (): never => {
  throw new Error('not used in this test')
}
const stubSessions = (): Deps['sessions'] => ({
  start: unused,
  byId: () => undefined,
  live: () => [],
  finish: unused,
  setLiveMessageId: unused,
  setLogThreadId: unused,
  saveStats: unused,
  stats: () => ({ played: 0, lastStartedAt: null }),
})
const stubGoblin = (): Deps['goblin'] => ({
  mintServiceToken: unused,
  getScenes: unused,
  openSession: unused,
  endSession: unused,
  getMap: unused,
  getAsset: unused,
  health: unused,
  listCampaigns: unused,
  createCampaign: unused,
  linkDiscord: unused,
  dmLink: unused,
  requestView: unused,
  closingPicture: unused,
  getCover: unused,
  setCover: unused,
  baseUrl: 'http://goblin.test',
})
const stubRunner = (): Deps['sessionRunner'] => ({
  start: unused,
  end: unused,
  mapPicture: async () => 'no-session',
  encounter: () => undefined,
  seatOf: () => undefined,
  // No live table by default — the /roll forward is best-effort, so it must not throw here.
  command: () => false,
  resume: unused,
  stopAll: unused,
  health: () => [],
})

const ctx = (over: Partial<AuthContext> = {}): AuthContext => ({
  userId: 'user-1',
  channelId: 'player-chan',
  roleIds: [],
  ...over,
})

const registered = deps((id) => (id === 'player-chan' || id === 'dm-chan' ? campaign : undefined))

describe('ownerOnly', () => {
  it('passes the operator and refuses everyone else', () => {
    expect(() => ownerOnly(ctx({ userId: 'owner-1' }), registered)).not.toThrow()
    expect(() => ownerOnly(ctx(), registered)).toThrowError(/bot operator/)
  })
})

describe('channel-resolved roles', () => {
  it('refuses outside a campaign channel before looking at the user', () => {
    expect(() => dmOnly(ctx({ channelId: 'random' }), registered)).toThrowError(/campaign channel/)
    expect(() => memberOnly(ctx({ channelId: 'random' }), registered)).toThrowError(/campaign channel/)
  })

  it('treats the DB, not a Discord role, as the authority on who the DM is', () => {
    expect(() => dmOnly(ctx({ userId: 'dm-1' }), registered)).not.toThrow()
    expect(() => dmOnly(ctx({ userId: 'user-1', roleIds: ['role-1'] }), registered)).toThrowError(/DM/)
  })

  it('requires the campaign role for members', () => {
    expect(() => memberOnly(ctx({ roleIds: ['role-1'] }), registered)).not.toThrow()
    expect(() => memberOnly(ctx({ roleIds: ['other'] }), registered)).toThrowError(/not in this campaign/)
  })
})

describe('mixed-subcommand authorize (memberViews)', () => {
  it('/quests log is member-level, add/complete are DM-only', () => {
    const authorize = registry.quests.authorize
    expect(() => authorize(ctx({ subcommand: 'log', roleIds: ['role-1'] }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'log', roleIds: [] }), registered)).toThrowError(/not in this campaign/)
    expect(() => authorize(ctx({ subcommand: 'add', userId: 'dm-1' }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'add', userId: 'user-1' }), registered)).toThrowError(/DM/)
    expect(() => authorize(ctx({ subcommand: 'complete', userId: 'user-1' }), registered)).toThrowError(/DM/)
  })

  it('/calendar show is member-level, set/advance are DM-only', () => {
    const authorize = registry.calendar.authorize
    expect(() => authorize(ctx({ subcommand: 'show', roleIds: ['role-1'] }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'set', userId: 'user-1' }), registered)).toThrowError(/DM/)
    expect(() => authorize(ctx({ subcommand: 'advance', userId: 'dm-1' }), registered)).not.toThrow()
  })
})

describe('/loot per-subcommand ephemeral', () => {
  it('add is public, list is ephemeral', () => {
    const ephemeral = registry.loot.ephemeral
    expect(typeof ephemeral).toBe('function')
    const asFn = ephemeral as (i: { options: { getSubcommand: () => string } }) => boolean
    expect(asFn({ options: { getSubcommand: () => 'add' } })).toBe(false)
    expect(asFn({ options: { getSubcommand: () => 'list' } })).toBe(true)
  })
})

describe('/campaign subcommand authorize split (setup owner, status member)', () => {
  it('setup stays owner-only, status is member-level', () => {
    const authorize = registry.campaign.authorize
    expect(() => authorize(ctx({ subcommand: 'setup', userId: 'owner-1' }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'setup', userId: 'user-1' }), registered)).toThrowError(/bot operator/)
    expect(() => authorize(ctx({ subcommand: 'settings', userId: 'owner-1' }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'settings', userId: 'user-1' }), registered)).toThrowError(/bot operator/)
    expect(() => authorize(ctx({ subcommand: 'status', roleIds: ['role-1'] }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'status', roleIds: [] }), registered)).toThrowError(/not in this campaign/)
  })
})

// ── M4 integration: real (in-memory) stores wired through the actual registry entries, not
// fixtures — vote toggling, DM-writes-the-date and membership checks all live inside the
// component handlers in command-registry.ts, so a pure feature test can't cover them.

interface Sent {
  channelId: string
  spec: ContainerSpec
  files?: AttachedFile[]
}

/** A seat shaped the way the game server signs one: base64url claims, then a signature. The
 * label stands in for the HMAC, which nothing in the bot ever checks. */
const seat = (label: string, expiresInMs = 7 * 24 * 60 * 60 * 1000): string =>
  `${Buffer.from(JSON.stringify({ exp: Date.now() + expiresInMs })).toString('base64url')}.${label}`

const DM_SEAT = seat('dm')
const PLAYER_SEAT = seat('player')
/** What a re-mint hands back, so a test can tell the new seat from the one it replaced. */
const FRESH_DM_SEAT = seat('fresh-dm')
const FRESH_PLAYER_SEAT = seat('fresh-player')

function seededDeps(over: Partial<Deps> = {}): { deps: Deps; sent: Sent[] } {
  const db = openDb(':memory:')
  const campaigns = createCampaigns(db)
  campaigns.upsert({
    goblinCampaignId: 'camp-1',
    name: 'The Sunken Keep',
    channelId: 'player-chan',
    dmChannelId: 'dm-chan',
    dmDiscordId: 'dm-1',
    roleId: 'role-1',
  })
  const sent: Sent[] = []
  const deps: Deps = {
    ownerId: 'owner-1',
    botData: mkdtempSync(join(tmpdir(), 'map-goblin-bot-')),
    campaigns,
    characters: createCharacters(db),
    quests: createQuests(db),
    notes: createNotes(db),
    rolls: createRolls(db),
    ledger: createLedger(db),
    calendar: createCalendar(db),
    schedulePolls: createSchedulePolls(db),
    lfgPosts: createLfgPosts(db),
    lfgApplications: createLfgApplications(db),
    feedback: createFeedback(db),
    sessions: createSessions(db),
    lfgChannelId: 'lfg-chan',
    publicTableUrl: 'https://table.example',
    commandIds: new Map(),
    goblin: stubGoblin(),
    goblinAdminPass: 'admin-pass',
    sessionRunner: stubRunner(),
    db,
    announce: async (channelId, spec, files) => {
      sent.push({ channelId, spec, files })
      return { messageId: `msg-${sent.length}` }
    },
    edit: async () => {},
    ...over,
  }
  return { deps, sent }
}

interface FakeAttachment {
  url: string
  name: string
  contentType: string | null
  /** What Discord says the file weighs, in bytes. */
  size?: number
}

function chatInteraction(over: {
  channelId?: string
  userId?: string
  subcommand?: string
  strings?: Record<string, string | null>
  integers?: Record<string, number | null>
  focused?: string
  attachments?: Record<string, FakeAttachment>
}) {
  const calls: unknown[][] = []
  return {
    calls,
    channelId: over.channelId ?? 'player-chan',
    user: { id: over.userId ?? 'user-1', username: 'goblin', displayAvatarURL: () => 'https://cdn.example/avatar.png' },
    options: {
      getSubcommand: () => over.subcommand ?? '',
      getString: (name: string, required?: boolean) => {
        const value = over.strings?.[name] ?? null
        if (required && value === null) throw new Error(`missing required option ${name}`)
        return value
      },
      getInteger: (name: string, required?: boolean) => {
        const value = over.integers?.[name] ?? null
        if (required && value === null) throw new Error(`missing required option ${name}`)
        return value
      },
      getFocused: () => over.focused ?? '',
      getAttachment: (name: string) => over.attachments?.[name] ?? null,
      // Channel/role/user options carry only an id here — that is all the registry reads.
      getChannel: (name: string) => ({ id: over.strings?.[name] ?? name }),
      getRole: (name: string) => ({ id: over.strings?.[name] ?? name }),
      getUser: (name: string) => ({ id: over.strings?.[name] ?? name }),
    },
    editReply: vi.fn(async (payload: unknown) => void calls.push(['edit', payload])),
    respond: vi.fn(async (choices: unknown) => void calls.push(['respond', choices])),
    showModal: vi.fn(async (built: { toJSON: () => unknown }) => void calls.push(['modal', built.toJSON()])),
    guildId: 'guild-1',
  }
}

/** One picked id, shaped the way a modal's channel/user/role getter answers. */
const picked = (id?: string) => (id ? new Collection<string, { id: string }>([[id, { id }]]) : null)

/** A modal submit as the registry reads one: every field by its id, and whatever the upload
 * field carries. `values` covers text inputs and pickers alike — one is a typed string, the
 * other the id that was chosen. */
function modalInteraction(over: {
  channelId?: string
  userId?: string
  values?: Record<string, string>
  uploads?: FakeAttachment[]
}) {
  const calls: unknown[][] = []
  const value = (id: string): string => over.values?.[id] ?? ''
  return {
    calls,
    channelId: over.channelId ?? 'player-chan',
    guildId: 'guild-1',
    // The server's name is what setup links by; no member is ever found (no nickname sync here).
    guild: { name: 'Good Goblin', members: { fetch: () => Promise.reject(new Error('no member in a test')) } },
    user: { id: over.userId ?? 'user-1', username: 'goblin', displayAvatarURL: () => 'https://cdn.example/avatar.png' },
    fields: {
      getTextInputValue: value,
      getStringSelectValues: (id: string) => (value(id) ? [value(id)] : []),
      getRadioGroup: (id: string) => value(id) || null,
      // A checkbox group answers with the ticked labels; the seam joins them into a comma list.
      getCheckboxGroup: (id: string) => (value(id) ? value(id).split(',') : []),
      getCheckbox: (id: string) => value(id) === 'true',
      getSelectedChannels: (id: string) => picked(over.values?.[id]),
      getSelectedUsers: (id: string) => picked(over.values?.[id]),
      getSelectedRoles: (id: string) => picked(over.values?.[id]),
      getUploadedFiles: () =>
        over.uploads?.length ? new Collection(over.uploads.map((file, i) => [String(i), file] as const)) : null,
    },
    editReply: vi.fn(async (payload: unknown) => void calls.push(['edit', payload])),
  }
}

/** The parsed custom id the router hands a modal handler. */
const modalId = (action: string, ...extra: string[]) => ({
  namespace: 'x',
  action,
  userId: 'user-1',
  extra,
})

/** `picks` is what a string select carried — given, the fake answers isStringSelectMenu. */
function componentInteraction(customId: string, userId: string, roleIds: string[] = [], picks?: string[]) {
  const calls: unknown[][] = []
  return {
    calls,
    customId,
    channelId: 'player-chan',
    user: {
      id: userId,
      username: 'goblin',
      displayName: 'Goblin',
      displayAvatarURL: () => 'https://cdn.example/avatar.png',
    },
    member: { roles: roleIds },
    values: picks ?? [],
    isStringSelectMenu: () => picks !== undefined,
    reply: vi.fn(async (payload: unknown) => void calls.push(['reply', payload])),
    update: vi.fn(async (payload: unknown) => void calls.push(['update', payload])),
    showModal: vi.fn(async (built: { toJSON: () => unknown }) => void calls.push(['modal', built.toJSON()])),
  }
}

// ── M5: /campaign setup — a campaign by name, its two seats, and its Discord link ─────────────

const setupValues = {
  campaign: 'camp-9',
  name: 'New Keep',
  channel: 'chan-9',
  dmChannel: 'dmchan-9',
  dm: 'dmuser-9',
}

const submitCampaign = (action: string, values: Record<string, string>, deps: Deps, channelId?: string) =>
  registry.campaign.modal!(modalInteraction({ values, channelId }) as never, modalId(action) as never, deps)

/** The server's side of setup: what it lists, and what it was asked to create, mint and link. */
function setupGoblin(listed: { id: string; name: string }[] = []) {
  const created: string[] = []
  const minted: string[] = []
  const linked: { token: string; campaignId: string; link: unknown }[] = []
  const goblin: Deps['goblin'] = {
    ...stubGoblin(),
    listCampaigns: async () => listed.map((c, i) => ({ ...c, createdAt: i, updatedAt: listed.length - i })),
    createCampaign: async (_pass, name) => {
      created.push(name)
      return { campaignId: `made-${created.length}` }
    },
    mintServiceToken: async (_pass, campaignId, role) => {
      minted.push(`${campaignId}/${role}`)
      return { token: `${role}-token`, campaignId, role, name: 'Goblin Bot' }
    },
    linkDiscord: async (token, campaignId, link) => {
      linked.push({ token, campaignId, link })
      return { guildName: 'Good Goblin', dmDiscordId: 'dmuser-9', allowGuests: false }
    },
  }
  return { goblin, created, minted, linked }
}

interface ShownForm {
  custom_id: string
  components: { component: { custom_id: string; value?: string; options?: { label: string; value: string; default?: boolean }[] } }[]
}

describe('/campaign setup — the form, the seats and the Discord link', () => {
  it("opens a form offering the table's campaigns by name, and never defers first", async () => {
    const { goblin } = setupGoblin([{ id: 'camp-9', name: 'Emberhold' }])
    const { deps } = seededDeps({ goblin })
    const interaction = chatInteraction({ subcommand: 'setup', channelId: 'elsewhere' })
    expect(registry.campaign.opensModal!(interaction as never)).toBe(true)
    await registry.campaign.execute(interaction as never, deps)
    expect(interaction.showModal).toHaveBeenCalledOnce()
    const form = interaction.calls[0][1] as ShownForm
    expect(parse(String(form.custom_id))).toMatchObject({ namespace: 'campaign', action: 'setup', userId: 'user-1' })
    const pick = form.components.map((c) => c.component).find((c) => c.custom_id === 'campaign')
    expect(pick?.options).toEqual([
      { label: 'New campaign', value: 'new', default: true },
      { label: 'Emberhold', value: 'camp-9', default: false },
    ])
  })

  it("re-run in a campaign's own channel, picks that campaign and fills its name in", async () => {
    const { goblin } = setupGoblin([{ id: 'camp-2', name: 'Other' }, { id: 'camp-1', name: 'Sunken Keep' }])
    const { deps } = seededDeps({ goblin })
    const interaction = chatInteraction({ subcommand: 'setup' }) // player-chan runs camp-1
    await registry.campaign.execute(interaction as never, deps)
    const [name, pick] = (interaction.calls[0][1] as ShownForm).components.map((c) => c.component)
    expect(name.value).toBe('The Sunken Keep')
    expect(pick.options?.filter((o) => o.default).map((o) => o.value)).toEqual(['camp-1'])
  })

  it('with an existing campaign: stores the row, mints both seats, links this server, creates nothing', async () => {
    const { goblin, created, minted, linked } = setupGoblin()
    const { deps } = seededDeps({ goblin })
    const interaction = modalInteraction({ values: setupValues })
    await registry.campaign.modal!(interaction as never, modalId('setup') as never, deps)

    expect(created).toEqual([])
    expect(minted.sort()).toEqual(['camp-9/dm', 'camp-9/player'])
    expect(deps.campaigns.byId('camp-9')).toMatchObject({
      name: 'New Keep',
      channelId: 'chan-9',
      dmChannelId: 'dmchan-9',
      dmDiscordId: 'dmuser-9',
      serviceToken: 'dm-token',
      playerToken: 'player-token',
    })
    // With the campaign's own DM seat: the guild, its name, and who the DM is.
    expect(linked).toEqual([
      { token: 'dm-token', campaignId: 'camp-9', link: { guildId: 'guild-1', guildName: 'Good Goblin', dmDiscordId: 'dmuser-9' } },
    ])
    // Card 5, with no id on it.
    const reply = payloadText(interaction.calls[0][1])
    expect(reply).toContain('New Keep is ready')
    expect(reply).toContain('**Who can join:** @everyone')
    expect(reply).not.toContain('camp-9')
  })

  it('with an existing campaign: the bot campaign carries the table name, not the typed label', async () => {
    const { goblin } = setupGoblin([{ id: 'camp-9', name: 'Emberhold' }])
    const { deps } = seededDeps({ goblin })
    const interaction = modalInteraction({ values: setupValues })
    await registry.campaign.modal!(interaction as never, modalId('setup') as never, deps)
    expect(deps.campaigns.byId('camp-9')?.name).toBe('Emberhold')
    expect(payloadText(interaction.calls[0][1])).toContain('Emberhold is ready')
  })

  it('with "New campaign": creates it on the table under the typed name, then sets it up', async () => {
    const { goblin, created, minted, linked } = setupGoblin()
    const { deps } = seededDeps({ goblin })
    await submitCampaign('setup', { ...setupValues, campaign: 'new' }, deps)

    expect(created).toEqual(['New Keep'])
    expect(minted.sort()).toEqual(['made-1/dm', 'made-1/player'])
    expect(linked.map((l) => l.campaignId)).toEqual(['made-1'])
    expect(deps.campaigns.byId('made-1')).toMatchObject({ name: 'New Keep', channelId: 'chan-9' })
  })

  it('never makes a second campaign when "New campaign" is re-run on channels already set up', async () => {
    const { goblin, created } = setupGoblin()
    const { deps } = seededDeps({ goblin })
    await submitCampaign('setup', { ...setupValues, campaign: 'new' }, deps)
    await submitCampaign('setup', { ...setupValues, campaign: 'new', name: 'Newer Keep' }, deps)
    expect(created).toEqual(['New Keep'])
    expect(deps.campaigns.byId('made-1')).toMatchObject({ name: 'Newer Keep' })
  })

  it('starts a new campaign on @everyone, and keeps the role a re-run already set', async () => {
    const { deps } = seededDeps({ goblin: setupGoblin().goblin })
    await submitCampaign('setup', setupValues, deps)
    // The guild id *is* the @everyone role id — open to the server until settings narrows it.
    expect(deps.campaigns.byId('camp-9')?.roleId).toBe('guild-1')

    await submitCampaign('settings', { role: 'role-9', dndbeyond: '' }, deps, 'chan-9')
    await submitCampaign('setup', { ...setupValues, name: 'Newer Keep' }, deps)
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ name: 'Newer Keep', roleId: 'role-9' })
  })

  it('refuses a pick the form could never have offered, before anything is written', async () => {
    const { deps } = seededDeps()
    await expect(submitCampaign('setup', { ...setupValues, campaign: 'not an id' }, deps)).rejects.toThrowError(
      /Pick a campaign/,
    )
    expect(deps.campaigns.byId('not an id')).toBeUndefined()
  })

  it('keeps the row when the table is down, and says re-running is the retry', async () => {
    const { deps } = seededDeps({
      goblin: {
        ...setupGoblin().goblin,
        mintServiceToken: () => Promise.reject(new Error('ECONNREFUSED')),
      },
    })
    await expect(submitCampaign('setup', setupValues, deps)).rejects.toThrowError(/campaign setup.*again/i)

    // Saved anyway: the mint is the retryable half, and losing the mapping would make the
    // retry harder rather than safer.
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ name: 'New Keep', serviceToken: null })
  })

  it('says re-running is the retry when the Discord link is refused, too', async () => {
    const { deps } = seededDeps({
      goblin: { ...setupGoblin().goblin, linkDiscord: () => Promise.reject(new Error('400')) },
    })
    await expect(submitCampaign('setup', setupValues, deps)).rejects.toThrowError(/campaign setup.*again/i)
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ serviceToken: 'dm-token' })
  })
})

describe('/campaign setup — channels another campaign already holds', () => {
  const other = {
    goblinCampaignId: 'camp-2',
    name: 'Testing 01',
    channelId: 'other-chan',
    dmChannelId: 'other-dm',
    dmDiscordId: 'dm-2',
    roleId: 'role-2',
  }
  const withTwoCampaigns = () => {
    const made = setupGoblin()
    const { deps } = seededDeps({ goblin: made.goblin })
    deps.campaigns.upsert(other)
    return { deps, ...made }
  }
  /** Every button id inside a sent card, whatever the nesting. */
  const buttonIds = (payload: unknown): string[] => {
    const found: string[] = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object') return
      const obj = node as Record<string, unknown>
      if (typeof obj.custom_id === 'string') found.push(obj.custom_id)
      Object.values(obj).forEach(walk)
    }
    walk((payload as { components: { toJSON: () => unknown }[] }).components.map((c) => c.toJSON()))
    return found
  }
  const asked = async (values: Record<string, string>, deps: Deps) => {
    const interaction = modalInteraction({ values })
    await registry.campaign.modal!(interaction as never, modalId('setup') as never, deps)
    const payload = interaction.calls.find((c) => c[0] === 'edit')![1] as { components: { toJSON: () => unknown }[] }
    return { interaction, payload, ids: buttonIds(payload) }
  }
  const press = async (customId: string, deps: Deps) => {
    const click = {
      customId,
      channelId: 'player-chan',
      guildId: 'guild-1',
      guild: { name: 'Good Goblin' },
      user: { id: 'user-1', username: 'goblin' },
      update: vi.fn(async () => {}),
      deferUpdate: vi.fn(async () => {}),
      editReply: vi.fn(async () => {}),
    }
    await registry.campaign.component!(click as never, parse(customId)!, deps)
    return click
  }
  const text = (payload: unknown): string =>
    JSON.stringify((payload as { components: { toJSON: () => unknown }[] }).components.map((c) => c.toJSON()))

  it('asks before touching a player channel another campaign holds, and writes nothing', async () => {
    const { deps, created, minted } = withTwoCampaigns()
    const { payload, ids } = await asked({ ...setupValues, channel: 'other-chan' }, deps)

    expect(text(payload)).toContain('<#other-chan> belongs to **Testing 01**')
    expect(text(payload)).toContain('Move it to **New Keep**?')
    expect(ids.map((id) => parse(id)?.action)).toEqual(['move', 'keep'])
    expect(deps.campaigns.byId('camp-9')).toBeUndefined()
    expect(deps.campaigns.byId('camp-2')).toMatchObject({ channelId: 'other-chan' })
    expect([created, minted]).toEqual([[], []])
  })

  it('asks the same for the DM channel slot, and Move re-points only that slot', async () => {
    const { deps, minted } = withTwoCampaigns()
    const { payload, ids } = await asked({ ...setupValues, dmChannel: 'other-dm' }, deps)
    expect(text(payload)).toContain('<#other-dm> belongs to **Testing 01**')

    const click = await press(ids[0], deps)
    expect(click.deferUpdate).toHaveBeenCalled()
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ channelId: 'chan-9', dmChannelId: 'other-dm' })
    // The old campaign keeps its other channel and its row; only the moved slot reads as unlinked.
    expect(deps.campaigns.byId('camp-2')).toMatchObject({ channelId: 'other-chan', dmChannelId: 'unlinked:camp-2:dm' })
    expect(deps.campaigns.byChannel('other-dm')?.goblinCampaignId).toBe('camp-9')
    expect(minted).toEqual(['camp-9/dm', 'camp-9/player'])
    expect(click.editReply).toHaveBeenCalled()
  })

  it('Move on a player channel frees it from the old campaign and sets the new one up', async () => {
    const { deps } = withTwoCampaigns()
    const { ids } = await asked({ ...setupValues, channel: 'other-chan' }, deps)
    await press(ids[0], deps)
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ channelId: 'other-chan', dmChannelId: 'dmchan-9' })
    expect(deps.campaigns.byId('camp-2')).toMatchObject({ channelId: 'unlinked:camp-2:channel', dmChannelId: 'other-dm' })
  })

  it('names both campaigns when each channel belongs to a different one, and moves both', async () => {
    const { deps } = withTwoCampaigns()
    const { payload, ids } = await asked({ ...setupValues, channel: 'player-chan', dmChannel: 'other-dm' }, deps)
    expect(text(payload)).toContain('<#player-chan> belongs to **The Sunken Keep**')
    expect(text(payload)).toContain('<#other-dm> belongs to **Testing 01**')
    expect(text(payload)).toContain('Move them to **New Keep**?')

    await press(ids[0], deps)
    expect(deps.campaigns.byId('camp-9')).toMatchObject({ channelId: 'player-chan', dmChannelId: 'other-dm' })
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ channelId: 'unlinked:camp-1:channel', dmChannelId: 'dm-chan' })
    expect(deps.campaigns.byId('camp-2')).toMatchObject({ channelId: 'other-chan', dmChannelId: 'unlinked:camp-2:dm' })
  })

  it('one campaign holding both channels is one sentence, not two', async () => {
    const { deps } = withTwoCampaigns()
    const { payload } = await asked({ ...setupValues, channel: 'other-chan', dmChannel: 'other-dm' }, deps)
    expect(text(payload)).toContain('<#other-chan> and <#other-dm> belong to **Testing 01**')
    expect(text(payload)).toContain('Move them to')
  })

  it('Cancel changes nothing at all', async () => {
    const { deps, minted, created } = withTwoCampaigns()
    const before = deps.campaigns.all()
    const { ids } = await asked({ ...setupValues, campaign: 'new', dmChannel: 'other-dm' }, deps)
    const click = await press(ids[1], deps)

    expect(deps.campaigns.all()).toEqual(before)
    expect([created, minted]).toEqual([[], []])
    expect(JSON.stringify(click.update.mock.calls[0])).toContain('Nothing changed.')
  })

  it('a stale or repeated answer says so plainly, drops its buttons, and does nothing', async () => {
    const { deps } = withTwoCampaigns()
    const { ids } = await asked({ ...setupValues, channel: 'other-chan' }, deps)
    await press(ids[1], deps)
    const click = await press(ids[0], deps)
    const payload = click.update.mock.calls[0] as unknown[]
    expect(JSON.stringify(payload)).toContain('gone stale')
    expect(buttonIds(payload[0])).toEqual([])
    expect(deps.campaigns.byId('camp-9')).toBeUndefined()
  })

  it('will not move channels off a campaign with a table open, and says which one', async () => {
    const { deps } = withTwoCampaigns()
    deps.sessions.start('sess-live', 'camp-2', 'AB2CD3')
    await expect(asked({ ...setupValues, channel: 'other-chan' }, deps)).rejects.toThrowError(
      /<#other-chan> belongs to Testing 01, which has a table open. End its session first, then run setup again./,
    )
    expect(deps.campaigns.byChannel('other-chan')?.goblinCampaignId).toBe('camp-2')
  })

  it('a table that opens while the question waits stops the move too', async () => {
    const { deps } = withTwoCampaigns()
    const { ids } = await asked({ ...setupValues, channel: 'other-chan' }, deps)
    deps.sessions.start('sess-live', 'camp-2', 'AB2CD3')
    const click = await press(ids[0], deps)
    expect(JSON.stringify(click.update.mock.calls[0])).toContain('has a table open')
    expect(click.deferUpdate).not.toHaveBeenCalled()
    expect(deps.campaigns.byId('camp-9')).toBeUndefined()
    expect(deps.campaigns.byChannel('other-chan')?.goblinCampaignId).toBe('camp-2')
  })

  it('Move closes the old campaign polls and recruiting post', async () => {
    const made = setupGoblin()
    const { deps, sent } = seededDeps({ goblin: made.goblin })
    deps.campaigns.upsert(other)
    const poll = deps.schedulePolls.create('camp-2', ['Fri 8pm'])
    deps.lfgPosts.create('camp-2', 'Need a rogue', 'lfg-chan', 'm-1')
    const { ids } = await asked({ ...setupValues, channel: 'other-chan' }, deps)
    await press(ids[0], deps)

    expect(deps.schedulePolls.byId(poll.id)?.status).toBe('closed')
    expect(deps.lfgPosts.openForCampaign('camp-2')).toBeUndefined()
    expect(sent.at(-1)!.channelId).toBe('lfg-chan')
  })

  it('re-running setup on the campaign\'s own channels is never a collision', async () => {
    const { deps } = withTwoCampaigns()
    const interaction = modalInteraction({ values: { ...setupValues, campaign: 'camp-1', channel: 'player-chan', dmChannel: 'dm-chan' } })
    await registry.campaign.modal!(interaction as never, modalId('setup') as never, deps)
    expect(buttonIds(interaction.calls.find((c) => c[0] === 'edit')![1])).toEqual([])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ channelId: 'player-chan' })
  })
})

describe('/campaign settings — the two setup had to leave behind', () => {
  it('sets the role and the D&D Beyond link, and a blank link keeps the stored one', async () => {
    const { deps } = seededDeps()
    await submitCampaign('settings', { role: 'role-2', dndbeyond: 'https://www.dndbeyond.com/campaigns/1' }, deps)
    expect(deps.campaigns.byId('camp-1')).toMatchObject({
      roleId: 'role-2',
      ddbUrl: 'https://www.dndbeyond.com/campaigns/1',
    })

    await submitCampaign('settings', { role: 'role-3', dndbeyond: '' }, deps)
    expect(deps.campaigns.byId('camp-1')).toMatchObject({
      roleId: 'role-3',
      ddbUrl: 'https://www.dndbeyond.com/campaigns/1',
    })
  })

  it('refuses a link that is not a D&D Beyond one, and changes nothing', async () => {
    const { deps } = seededDeps()
    await expect(
      submitCampaign('settings', { role: 'role-2', dndbeyond: 'https://evil.example/campaigns/1' }, deps),
    ).rejects.toThrowError(/dndbeyond\.com/)
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-1' })
  })
})

describe('/campaign settings — the Transcript switch', () => {
  const submit = async (deps: Deps, transcript: string): Promise<string> => {
    const interaction = modalInteraction({ values: { role: 'role-2', dndbeyond: '', transcript } })
    await registry.campaign.modal!(interaction as never, modalId('settings') as never, deps)
    return payloadText(interaction.calls[0][1])
  }

  it('turns on and off, says so, and has the bot look at once whether to join', async () => {
    const check = vi.fn(async () => {})
    const { deps } = seededDeps({ transcripts: { check, dmInVoice: () => true } })
    const on = await submit(deps, 'On')
    expect(on).toContain('**Transcript** is on.')
    expect(on).toContain('<#dm-chan>')
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ transcript: true, roleId: 'role-2' })
    expect(check).toHaveBeenCalledOnce()

    expect(await submit(deps, 'Off')).toContain('**Transcript** is off.')
    expect(deps.campaigns.byId('camp-1')?.transcript).toBe(false)
  })

  it('says transcripts are not set up where they are not, and saves nothing of it', async () => {
    const { deps } = seededDeps()
    expect(await submit(deps, 'On')).toContain('transcripts are not set up on this server')
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ transcript: false, roleId: 'role-2' })
    expect(await submit(deps, 'Off')).not.toMatch(/transcript/i)
  })
})

// ── the campaign cover and /campaign invite ───────────────────────────────────────────────

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

const keepInput = {
  goblinCampaignId: 'camp-1',
  name: 'The Sunken Keep',
  channelId: 'player-chan',
  dmChannelId: 'dm-chan',
  dmDiscordId: 'dm-1',
  roleId: 'role-1',
}

/** A table that mints seats on request and keeps whatever cover it is sent. */
function coverGoblin(stored: { cover: Buffer | null } = { cover: null }, over: Partial<Deps['goblin']> = {}) {
  const saved: { token: string; campaignId: string; bytes: Buffer }[] = []
  const goblin: Deps['goblin'] = {
    ...stubGoblin(),
    mintServiceToken: async (_pass, campaignId, role) => ({
      token: role === 'dm' ? DM_SEAT : PLAYER_SEAT,
      campaignId,
      role,
      name: 'Goblin Bot',
    }),
    getCover: async () => (stored.cover ? { bytes: stored.cover, mime: 'image/png' } : null),
    setCover: async (token, campaignId, bytes) => {
      saved.push({ token, campaignId, bytes })
      stored.cover = bytes
      return 'saved'
    },
    ...over,
  }
  return { goblin, saved }
}

/** The names of the files a reply carries — the builders' own names, as Discord gets them. */
const replyFiles = (payload: unknown): string[] =>
  (payload as { files: { name: string | null }[] }).files.map((file) => String(file.name))

describe('/campaign settings — the cover image', () => {
  afterEach(() => vi.restoreAllMocks())

  const coverUpload = (name = 'keep.png', size = PNG_BYTES.length): FakeAttachment => ({
    url: `https://cdn.example/${name}`,
    name,
    contentType: 'image/png',
    size,
  })
  const submitSettings = async (deps: Deps, uploads: FakeAttachment[] = [], role = 'role-2') => {
    const interaction = modalInteraction({ values: { role, dndbeyond: '' }, uploads })
    await registry.campaign.modal!(interaction as never, modalId('settings') as never, deps)
    return interaction
  }

  it('sends an attached picture to the table with the DM seat, saves the rest, and shows the new cover', async () => {
    const { goblin, saved } = coverGoblin()
    const { deps } = seededDeps({ goblin })
    mockImageFetch(PNG_BYTES)
    const interaction = await submitSettings(deps, [coverUpload()])

    expect(saved).toEqual([{ token: DM_SEAT, campaignId: 'camp-1', bytes: PNG_BYTES }])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-2' })
    const payload = interaction.calls[0][1] as { components: { toJSON: () => unknown }[] }
    expect(payloadText(payload)).toContain('The Sunken Keep is set')
    expect(replyFiles(payload)).toEqual(['campaign-cover.png'])
    expect(JSON.stringify(payload.components.map((c) => c.toJSON()))).toContain('attachment://campaign-cover.png')
  })

  it('refuses an upload Discord says is over 2 MB without fetching it at all', async () => {
    const { goblin, saved } = coverGoblin()
    const { deps } = seededDeps({ goblin })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    await expect(submitSettings(deps, [coverUpload('huge.png', 9 * 1024 * 1024)])).rejects.toThrowError(
      /9\.0 MB — a cover can be 2 MB at most/,
    )
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-1' })
  })

  it('refuses a picture over 2 MB in a plain sentence, and saves nothing', async () => {
    const { goblin, saved } = coverGoblin()
    const { deps } = seededDeps({ goblin })
    mockImageFetch(Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)]))
    await expect(submitSettings(deps, [coverUpload()])).rejects.toThrowError(/2\.1 MB — a cover can be 2 MB at most/)
    expect(saved).toEqual([])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-1' })
  })

  it('refuses anything but a png, jpeg or webp, whatever its name says, and saves nothing', async () => {
    const { goblin, saved } = coverGoblin()
    const { deps } = seededDeps({ goblin })
    mockImageFetch(Buffer.from('GIF89a......'), 'image/png')
    await expect(submitSettings(deps, [coverUpload('cover.png')])).rejects.toThrowError(/PNG, JPG or WEBP picture/)
    expect(saved).toEqual([])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-1' })
  })

  it('left blank, keeps the current cover: nothing is fetched or sent', async () => {
    const { goblin, saved } = coverGoblin({ cover: PNG_BYTES })
    const { deps } = seededDeps({ goblin })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const interaction = await submitSettings(deps)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(saved).toEqual([])
    expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-2' })
    expect(replyFiles(interaction.calls[0][1])).toEqual([])
  })

  describe('says both plainly when the settings saved but the cover did not', () => {
    const settleWith = async (setCover: Deps['goblin']['setCover']) => {
      const { goblin } = coverGoblin({ cover: null }, { setCover })
      const { deps } = seededDeps({ goblin })
      mockImageFetch(PNG_BYTES)
      const interaction = await submitSettings(deps, [coverUpload()])
      expect(deps.campaigns.byId('camp-1')).toMatchObject({ roleId: 'role-2' })
      expect(replyFiles(interaction.calls[0][1])).toEqual([])
      const text = payloadText(interaction.calls[0][1])
      expect(text).not.toMatch(/ECONNREFUSED|seat|token|asset|400|413|500/i)
      return text
    }

    it('refused by the table: not accepted, and what is', async () => {
      const text = await settleWith(async () => 'refused')
      expect(text).toContain("**Your settings are saved, but the table didn't accept the cover picture.**")
      expect(text).toContain('A cover has to be a PNG, JPG or WEBP picture, 2 MB at most.')
      expect(text).not.toContain('try the picture again')
    })

    it('the table did not answer: try again in a moment', async () => {
      const text = await settleWith(() => Promise.reject(internal(NOT_ANSWERING)))
      expect(text).toContain("**Your settings are saved, but the cover picture isn't.** The table didn't answer — try the picture again in a moment.")
    })

    it('any other failure: the cover could not be saved, the rest was', async () => {
      const text = await settleWith(() => Promise.reject(new Error('ECONNREFUSED')))
      expect(text).toContain("**Your settings are saved, but the cover picture couldn't be saved.**")
      expect(text).not.toContain('try the picture again')
    })
  })
})

describe('/campaign invite — the DM invites the players', () => {
  const invite = async (deps: Deps, values: Record<string, string> = {}, over: { channelId?: string; userId?: string } = {}) => {
    const interaction = modalInteraction({ channelId: over.channelId ?? 'dm-chan', userId: over.userId ?? 'dm-1', values })
    await registry.campaign.modal!(interaction as never, modalId('invitation') as never, deps)
    return interaction
  }
  const openTable = (campaignId: string) => ({
    ...stubRunner(),
    health: () => [
      {
        campaignId,
        joinUrl: 'https://table.example/join/AB2CD3',
        campaignName: 'The Sunken Keep',
        sceneName: null,
        players: 0,
        seats: 0,
        dmConnected: true,
        connected: true,
        attempts: 0,
        startedAt: 0,
      },
    ],
  })

  it('is deployed as a subcommand of /campaign', () => {
    const deployed = commandsToDeploy(registry, new Set()).find((c) => c.name === 'campaign') as { options?: { name: string }[] }
    expect(deployed.options?.map((o) => o.name)).toContain('invite')
  })

  it("is the campaign DM's alone, from either of its channels", () => {
    const authorize = registry.campaign.authorize
    expect(() => authorize(ctx({ subcommand: 'invite', userId: 'dm-1' }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'invite', userId: 'dm-1', channelId: 'dm-chan' }), registered)).not.toThrow()
    expect(() => authorize(ctx({ subcommand: 'invite', userId: 'owner-1' }), registered)).toThrowError(/DM/)
    expect(() => authorize(ctx({ subcommand: 'invite', userId: 'user-1', roleIds: ['role-1'] }), registered)).toThrowError(/DM/)
    expect(() => authorize(ctx({ subcommand: 'invite', userId: 'dm-1', channelId: 'random' }), registered)).toThrowError(
      /campaign channel/,
    )
  })

  it('opens a form with the stored link filled in, inside the five, and never defers first', async () => {
    const { deps } = seededDeps()
    deps.campaigns.upsert({ ...keepInput, ddbUrl: 'https://www.dndbeyond.com/campaigns/1' })
    const interaction = chatInteraction({ subcommand: 'invite', userId: 'dm-1', channelId: 'dm-chan' })
    expect(registry.campaign.opensModal!(interaction as never)).toBe(true)
    await registry.campaign.execute(interaction as never, deps)

    const form = interaction.calls[0][1] as ShownForm
    expect(parse(String(form.custom_id))).toMatchObject({ namespace: 'campaign', action: 'invitation', userId: 'dm-1' })
    expect(form.components.length).toBeLessThanOrEqual(5)
    const link = form.components.map((c) => c.component).find((c) => c.custom_id === 'dndbeyond')
    expect(link?.value).toBe('https://www.dndbeyond.com/campaigns/1')
  })

  it("posts one card to the players' channel, even run from the DM channel, and tells the DM where", async () => {
    const { deps, sent } = seededDeps({ goblin: coverGoblin().goblin })
    const interaction = await invite(deps, { message: 'Session zero on Friday.' })

    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('player-chan')
    expect(sent[0].spec).toMatchObject({ eyebrow: 'Invitation', header: 'The Sunken Keep', subhead: 'Run by <@dm-1>', noPing: true })
    expect(cardText(sent[0].spec)).toContain('> Session zero on Friday.')
    expect(cardText(sent[0].spec)).not.toMatch(/camp-1|token|seat|asset|goblin\.test/i)
    expect(payloadText(interaction.calls[0][1])).toContain('Invitation posted in <#player-chan>.')
  })

  it('carries the parchment tile without a cover, the cover across the top with one, and posts afresh each run', async () => {
    const stored: { cover: Buffer | null } = { cover: null }
    const { deps, sent } = seededDeps({ goblin: coverGoblin(stored).goblin })
    await invite(deps)
    expect(sent[0].spec.thumb).toBe('attachment://thumb-campaign.png')
    expect(sent[0].spec.cover).toBeUndefined()
    expect(sent[0].files?.map((f) => f.name)).toEqual(['thumb-campaign.png'])

    stored.cover = PNG_BYTES
    await invite(deps)
    expect(sent).toHaveLength(2)
    expect(sent[1].spec.cover).toEqual({ url: 'attachment://campaign-cover.png', alt: 'The Sunken Keep cover' })
    expect(sent[1].spec.media).toBeUndefined()
    expect(sent[1].spec.thumb).toBeUndefined()
    expect(sent[1].files?.map((f) => f.name)).toEqual(['campaign-cover.png'])
  })

  it('still posts with the tile when the cover cannot be read', async () => {
    const { deps, sent } = seededDeps({
      goblin: coverGoblin({ cover: null }, { getCover: () => Promise.reject(new Error('ECONNREFUSED')) }).goblin,
    })
    await invite(deps)
    expect(sent[0].files?.map((f) => f.name)).toEqual(['thumb-campaign.png'])
  })

  it('takes a D&D Beyond join link, stores it, links it on the card, and a blank keeps it', async () => {
    const { deps, sent } = seededDeps({ goblin: coverGoblin().goblin })
    const join = 'https://www.dndbeyond.com/campaigns/join/1234567890'
    await invite(deps, { dndbeyond: join })
    expect(deps.campaigns.byId('camp-1')?.ddbUrl).toBe(join)
    expect(sent[0].spec.blocks).toContainEqual(expect.objectContaining({ link: { label: 'D&D Beyond', url: join } }))

    await invite(deps, { dndbeyond: '' })
    expect(deps.campaigns.byId('camp-1')?.ddbUrl).toBe(join)
    expect(sent[1].spec.blocks).toContainEqual(expect.objectContaining({ link: { label: 'D&D Beyond', url: join } }))
  })

  it('leaves D&D Beyond out with no link stored, and refuses a link that is not one, posting nothing', async () => {
    const { deps, sent } = seededDeps({ goblin: coverGoblin().goblin })
    await invite(deps)
    expect(cardText(sent[0].spec)).not.toContain('D&D Beyond')

    await expect(invite(deps, { dndbeyond: 'https://evil.example/campaigns/join/1' })).rejects.toThrowError(/dndbeyond\.com/)
    expect(sent).toHaveLength(1)
    expect(deps.campaigns.byId('camp-1')?.ddbUrl).toBeNull()
  })

  it("links this campaign's open table, and with none open carries no join link at all", async () => {
    const open = seededDeps({ goblin: coverGoblin().goblin, sessionRunner: openTable('camp-1') })
    await invite(open.deps)
    expect(open.sent[0].spec.blocks).toContainEqual({
      text: '**The table is open.** Come in whenever you are ready.',
      link: { label: 'Join the table', url: 'https://table.example/join/AB2CD3' },
    })

    // Another campaign's table being open says nothing about this one.
    const closed = seededDeps({ goblin: coverGoblin().goblin, sessionRunner: openTable('camp-2') })
    await invite(closed.deps)
    expect(cardText(closed.sent[0].spec)).toContain('opens when the DM starts a session')
    expect(cardText(closed.sent[0].spec)).not.toContain('/join/')
  })

  it('calls the member role only — never @everyone, never nobody-in-particular, never the DM it names', async () => {
    const { deps, sent } = seededDeps({ goblin: coverGoblin().goblin })
    await invite(deps)
    expect(sent[0].spec).toMatchObject({ noPing: true, pingRole: 'role-1' })
    expect(cardText(sent[0].spec)).toContain('<@&role-1>')

    // Still open to the whole server: the role is the guild's own id, which is @everyone.
    deps.campaigns.upsert({ ...keepInput, roleId: 'guild-1' })
    await invite(deps)
    expect(sent[1].spec).toMatchObject({ noPing: true })
    expect(sent[1].spec.pingRole).toBeUndefined()
    expect(cardText(sent[1].spec)).not.toMatch(/<@&|@everyone/)

    // No role at all.
    deps.campaigns.upsert({ ...keepInput, roleId: '' })
    await invite(deps)
    expect(sent[2].spec.pingRole).toBeUndefined()
    expect(cardText(sent[2].spec)).not.toContain('<@&')
  })

  it('turns the form away from someone who is not the DM when it comes back, posting nothing', async () => {
    const { deps, sent } = seededDeps({ goblin: coverGoblin().goblin })
    await expect(invite(deps, {}, { userId: 'user-1' })).rejects.toThrowError(/DM/)
    expect(sent).toHaveLength(0)
  })
})

describe('/session — scene autocomplete', () => {
  it('offers the game server\'s scenes by name and answers with their ids', async () => {
    const { deps } = seededDeps({
      goblin: {
        ...stubGoblin(),
        getScenes: async () => [
          { id: 's1', name: 'Cragmaw Hideout', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: 0 },
          { id: 's2', name: 'The Vault', sortIndex: 1, visibleToPlayers: true, mapId: 'm2', updatedAt: 0 },
        ],
      },
    })
    deps.campaigns.setTokens('camp-1', DM_SEAT, PLAYER_SEAT)
    const interaction = chatInteraction({ focused: 'vault' })
    await registry.session.autocomplete!(interaction as never, deps)
    expect(interaction.calls).toEqual([['respond', [{ name: 'The Vault', value: 's2' }]]])
  })

  it('offers nothing at all outside a registered campaign', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ focused: '', channelId: 'random-chan' })
    await registry.session.autocomplete!(interaction as never, deps)
    expect(interaction.calls).toEqual([['respond', []]])
  })

  it('mints a seat on the spot when the campaign has none, rather than going quiet', async () => {
    const minted: string[] = []
    const asked: string[] = []
    const { deps } = seededDeps({
      goblin: {
        ...mintingGoblin(minted),
        getScenes: async (token) => {
          asked.push(token)
          return [{ id: 's1', name: 'The Vault', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: 0 }]
        },
      },
    })
    const interaction = chatInteraction({ focused: '' })
    await registry.session.autocomplete!(interaction as never, deps)

    expect(minted.sort()).toEqual(['dm', 'player'])
    expect(asked).toEqual([FRESH_DM_SEAT])
    expect(interaction.calls).toEqual([['respond', [{ name: 'The Vault', value: 's1' }]]])
  })
})

describe('/map — the table as the players see it', () => {
  const picture = { bytes: Buffer.from('img'), mime: 'image/webp', sceneId: 's1', at: 1, name: 'map-1.webp' }
  const run = async (found: Awaited<ReturnType<Deps['sessionRunner']['mapPicture']>>, channelId = 'player-chan') => {
    const { deps, sent } = seededDeps({ sessionRunner: { ...stubRunner(), mapPicture: async () => found } })
    deps.campaigns.setTokens('camp-1', DM_SEAT, PLAYER_SEAT)
    const interaction = { ...chatInteraction({ channelId }), deleteReply: vi.fn(async () => {}) }
    await registry.map.execute(interaction as never, deps)
    return { interaction, sent }
  }

  it('is a deployed command', () => {
    expect(commandsToDeploy(registry, new Set()).map((c) => c.name)).toContain('map')
  })

  it('is for members and the DM, in either channel of a campaign, and nowhere else', () => {
    const { deps } = seededDeps()
    const authorize = (over: Partial<AuthContext>) => registry.map.authorize(ctx(over), deps)
    expect(() => authorize({ roleIds: ['role-1'] })).not.toThrow()
    expect(() => authorize({ userId: 'dm-1', channelId: 'dm-chan' })).not.toThrow()
    expect(() => authorize({ roleIds: [] })).toThrowError(/not in this campaign/)
    expect(() => authorize({ channelId: 'random', roleIds: ['role-1'] })).toThrowError(/campaign channel/)
  })

  it('posts the picture publicly in the channel it was run in and leaves nothing private behind', async () => {
    const { interaction, sent } = await run({ picture, sceneName: 'The Vault' }, 'dm-chan')
    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('dm-chan')
    expect(sent[0].spec.header).toBe('The Vault')
    expect(sent[0].spec.media).toEqual([{ url: 'attachment://map-1.webp', alt: 'The map as the players see it' }])
    expect(sent[0].files?.map((f) => f.name)).toEqual(['map-1.webp'])
    expect(interaction.deleteReply).toHaveBeenCalled()
    expect(interaction.calls).toEqual([])
  })

  it('says privately that it is not available, and posts nothing', async () => {
    const { interaction, sent } = await run('not-available')
    expect(sent).toEqual([])
    expect(payloadText((interaction.calls[0] as unknown[])[1])).toBe(
      "The map isn't available right now — the DM's table needs to be open and the game started.",
    )
  })

  it('says privately that no table is open, and posts nothing', async () => {
    const { interaction, sent } = await run('no-session')
    expect(sent).toEqual([])
    expect(payloadText((interaction.calls[0] as unknown[])[1])).toBe('No table is open for this campaign.')
  })
})

describe('/schedule — poll create, vote toggle/switch, close', () => {
  it('creates a poll, stamps its message ref, and posts to the player channel', async () => {
    const { deps, sent } = seededDeps()
    const interaction = chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z', option2: '2026-08-22T14:00:00Z' } })
    await registry.schedule.execute(interaction as never, deps)
    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('player-chan')
    expect(cardText(sent[0].spec)).toContain('<@&role-1>')
    const poll = deps.schedulePolls.byId(1)
    expect(poll).toMatchObject({ channelId: 'player-chan', messageId: 'msg-1', status: 'open' })
  })

  it('with one slot posts the session time to the player channel, saves it, and opens no poll', async () => {
    const { deps, sent } = seededDeps()
    const interaction = chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z' } })
    await registry.schedule.execute(interaction as never, deps)
    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('player-chan')
    const text = cardText(sent[0].spec)
    expect(text).toContain('<@&role-1>')
    expect(text).toContain(`<t:${Math.floor(Date.parse('2026-08-21T20:00:00Z') / 1000)}:F>`)
    expect(sent[0].spec.rows).toBeUndefined() // nothing to vote on
    expect(deps.campaigns.byId('camp-1')!.nextSessionAt).toBe(Date.parse('2026-08-21T20:00:00Z'))
    expect(deps.schedulePolls.byId(1)).toBeUndefined()
  })

  it("takes a slot typed the way the list shows it, and saves that slot's time", async () => {
    const { deps, sent } = seededDeps()
    const slot = slotSuggestions('9pm', Date.now())[1]!
    await registry.schedule.execute(chatInteraction({ strings: { option1: slot.name } }) as never, deps)
    expect(cardText(sent[0].spec)).toContain(`<t:${Date.parse(slot.value) / 1000}:F>`)
    expect(deps.campaigns.byId('camp-1')!.nextSessionAt).toBe(Date.parse(slot.value))
  })

  it('rejects an unparseable candidate date before creating anything', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ strings: { option1: 'whenever', option2: '2026-08-22T14:00:00Z' } })
    await expect(registry.schedule.execute(interaction as never, deps)).rejects.toThrowError(/couldn't read/i)
    expect(deps.schedulePolls.byId(1)).toBeUndefined()
  })

  it('a member voting toggles their vote, and switching options moves it', async () => {
    const { deps } = seededDeps()
    await registry.schedule.execute(
      chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z', option2: '2026-08-22T14:00:00Z' } }) as never,
      deps,
    )
    const voteId = (i: number) => parse(`schedule:vote:*:1:${i}`)!

    await registry.schedule.component!(componentInteraction('x', 'user-1', ['role-1']) as never, voteId(0), deps)
    expect(deps.schedulePolls.byId(1)!.votes).toEqual({ 'user-1': 0 })

    await registry.schedule.component!(componentInteraction('x', 'user-1', ['role-1']) as never, voteId(0), deps)
    expect(deps.schedulePolls.byId(1)!.votes).toEqual({}) // same option again = removed

    await registry.schedule.component!(componentInteraction('x', 'user-1', ['role-1']) as never, voteId(1), deps)
    expect(deps.schedulePolls.byId(1)!.votes).toEqual({ 'user-1': 1 }) // different option = switched
  })

  it('rejects a vote from someone with no campaign role', async () => {
    const { deps } = seededDeps()
    await registry.schedule.execute(
      chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z', option2: '2026-08-22T14:00:00Z' } }) as never,
      deps,
    )
    const voteId = parse('schedule:vote:*:1:0')!
    await expect(
      registry.schedule.component!(componentInteraction('x', 'outsider', []) as never, voteId, deps),
    ).rejects.toThrowError(/not in this campaign/)
  })

  it('close picks the winner, writes it to the campaign row, and announces the result', async () => {
    const { deps, sent } = seededDeps()
    await registry.schedule.execute(
      chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z', option2: '2026-08-22T14:00:00Z' } }) as never,
      deps,
    )
    const vote0 = parse('schedule:vote:*:1:0')!
    await registry.schedule.component!(componentInteraction('x', 'user-1', ['role-1']) as never, vote0, deps)
    await registry.schedule.component!(componentInteraction('x', 'user-2', ['role-1']) as never, vote0, deps)

    const closeId = parse('schedule:close:dm-1:1')!
    await registry.schedule.component!(componentInteraction('x', 'dm-1', []) as never, closeId, deps)

    const poll = deps.schedulePolls.byId(1)!
    expect(poll.status).toBe('closed')
    expect(deps.campaigns.byId('camp-1')!.nextSessionAt).toBe(Date.parse('2026-08-21T20:00:00Z'))
    // Rendered as Discord's own stamp, so each voter reads the winning slot in their zone.
    expect(cardText(sent.at(-1)!.spec)).toContain(`<t:${Math.floor(Date.parse('2026-08-21T20:00:00Z') / 1000)}:F>`)
  })

  it('rejects closing from anyone but the DM, even with a forged owner-stamp bypass', async () => {
    const { deps } = seededDeps()
    await registry.schedule.execute(
      chatInteraction({ strings: { option1: '2026-08-21T20:00:00Z', option2: '2026-08-22T14:00:00Z' } }) as never,
      deps,
    )
    const closeId = parse('schedule:close:dm-1:1')!
    await expect(
      registry.schedule.component!(componentInteraction('x', 'user-1', []) as never, closeId, deps),
    ).rejects.toThrowError(/DM/)
    expect(deps.schedulePolls.byId(1)!.status).toBe('open')
  })
})

const OPEN_VALUES = { blurb: 'Need a rogue', seats: '3', tags: 'Voice,Weekly' }
const APPLY_VALUES = { pitch: 'Pick me', experience: 'Veteran', availability: 'Weeknights after 8' }

const openRecruiting = (deps: Deps, values: Record<string, string> = OPEN_VALUES) =>
  registry.recruit.modal!(modalInteraction({ userId: 'dm-1', values }) as never, modalId('open') as never, deps)

const submitApply = (deps: Deps, campaignId: string, userId: string, values = APPLY_VALUES) =>
  registry.apply.modal!(modalInteraction({ userId, values }) as never, modalId('submit', campaignId) as never, deps)

describe('/recruit + /apply — open, close, apply flow, autocomplete', () => {
  it('open posts to the recruiting board and records the seats and tags with the post', async () => {
    const { deps, sent } = seededDeps()
    await openRecruiting(deps)
    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('lfg-chan')
    expect(cardText(sent[0].spec)).toContain('**Seats open** · 3')
    expect(cardText(sent[0].spec)).toContain('-# Voice · Weekly')
    expect(deps.lfgPosts.openForCampaign('camp-1')).toMatchObject({
      blurb: 'Need a rogue',
      seats: 3,
      tags: ['Voice', 'Weekly'],
    })
  })

  it('refuses a seat count that was never on the form, and posts nothing', async () => {
    const { deps, sent } = seededDeps()
    await expect(openRecruiting(deps, { ...OPEN_VALUES, seats: '9' })).rejects.toThrowError(/1 to 6/)
    expect(sent).toHaveLength(0)
    expect(deps.lfgPosts.openForCampaign('camp-1')).toBeUndefined()
  })

  it('/recruit open opens a form rather than taking a blurb option', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ subcommand: 'open', userId: 'dm-1', channelId: 'dm-chan' })
    expect(registry.recruit.opensModal!(interaction as never)).toBe(true)
    expect(registry.recruit.opensModal!(chatInteraction({ subcommand: 'close' }) as never)).toBe(false)
    await registry.recruit.execute(interaction as never, deps)
    expect(parse(String((interaction.calls[0][1] as { custom_id: string }).custom_id))).toMatchObject({
      namespace: 'recruit',
      action: 'open',
      userId: 'dm-1',
    })
  })

  it('autocomplete only offers campaigns with an open post', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ focused: '' })
    await registry.apply.autocomplete!(interaction as never, deps)
    expect(interaction.respond).toHaveBeenCalledWith([])

    await openRecruiting(deps)
    await registry.apply.autocomplete!(interaction as never, deps)
    expect(interaction.respond).toHaveBeenLastCalledWith([{ name: 'The Sunken Keep', value: 'camp-1' }])
  })

  it('/apply and the board button open the same form, carrying the campaign in the custom id', async () => {
    const { deps } = seededDeps()
    const slash = chatInteraction({ userId: 'applicant-1', strings: { campaign: 'camp-1' } })
    await registry.apply.execute(slash as never, deps)
    expect(parse(String((slash.calls[0][1] as { custom_id: string }).custom_id))).toMatchObject({
      namespace: 'apply',
      action: 'submit',
      userId: 'applicant-1',
      extra: ['camp-1'],
    })

    const button = componentInteraction('x', 'applicant-2')
    await registry.apply.component!(button as never, parse('apply:apply:*:camp-1')!, deps)
    // The form is stamped to whoever pressed, not to the shared button it came from.
    expect(parse(String((button.calls[0][1] as { custom_id: string }).custom_id))).toMatchObject({
      userId: 'applicant-2',
      extra: ['camp-1'],
    })
  })

  it('the submit delivers to the DM channel with all three answers, and confirms the applicant', async () => {
    const { deps, sent } = seededDeps()
    await openRecruiting(deps)

    const submit = modalInteraction({ userId: 'applicant-1', values: APPLY_VALUES })
    await registry.apply.modal!(submit as never, modalId('submit', 'camp-1') as never, deps)

    expect(sent.at(-1)!.channelId).toBe('dm-chan')
    const text = cardText(sent.at(-1)!.spec)
    expect(text).toContain('**Experience** · Veteran')
    expect(text).toContain('**Availability** · Weeknights after 8')
    expect(text).toContain('Pick me')
    expect(payloadText(submit.calls[0][1])).toContain("Application sent to **The Sunken Keep**'s DM.")
    expect(deps.db.prepare('SELECT experience, availability FROM lfg_applications').all()).toEqual([
      { experience: 'Veteran', availability: 'Weeknights after 8' },
    ])
  })

  it('an application to a campaign whose DM channel was moved away is saved, not posted, and says so', async () => {
    const { deps, sent } = seededDeps()
    await openRecruiting(deps)
    deps.campaigns.upsert({ ...campaign, dmChannelId: 'unlinked:camp-1:dm' })
    sent.length = 0

    const submit = modalInteraction({ userId: 'applicant-1', values: APPLY_VALUES })
    await registry.apply.modal!(submit as never, modalId('submit', 'camp-1') as never, deps)

    expect(sent).toHaveLength(0)
    expect(payloadText(submit.calls[0][1])).toContain(
      'Your application is saved, but this campaign has no DM channel right now, so the DM has not been told. Let them know you applied.',
    )
    expect(deps.db.prepare('SELECT * FROM lfg_applications').all()).toHaveLength(1)
  })

  it('will not open recruiting for a campaign with no DM channel', async () => {
    const { deps, sent } = seededDeps()
    deps.campaigns.upsert({ ...campaign, dmChannelId: 'unlinked:camp-1:dm' })
    await expect(openRecruiting(deps)).rejects.toThrowError(/no DM channel right now/)
    expect(sent).toHaveLength(0)
  })

  it('refuses an application with no availability, writing nothing', async () => {
    const { deps } = seededDeps()
    await openRecruiting(deps)
    await expect(submitApply(deps, 'camp-1', 'applicant-1', { ...APPLY_VALUES, availability: '' })).rejects.toThrowError(
      /when you can play/,
    )
    expect(deps.db.prepare('SELECT * FROM lfg_applications').all()).toEqual([])
  })

  it('closing takes the campaign off the board and further applications are refused', async () => {
    const { deps, sent } = seededDeps()
    await openRecruiting(deps)
    await registry.recruit.execute(chatInteraction({ subcommand: 'close', userId: 'dm-1' }) as never, deps)
    expect(deps.lfgPosts.openForCampaign('camp-1')).toBeUndefined()
    expect(sent.at(-1)!.channelId).toBe('lfg-chan')

    await expect(submitApply(deps, 'camp-1', 'applicant-1')).rejects.toThrowError(/recruiting/)
  })
})

describe('/feedback — anonymous by schema, not just by display', () => {
  it('stores no author at all, keeps the category, and thanks the sender', async () => {
    const { deps, sent } = seededDeps()
    const submit = modalInteraction({ values: { category: 'Praise', text: 'Loved the ambush, dragged in act 2' } })
    await registry.feedback.modal!(submit as never, modalId('send') as never, deps)

    const columns = (deps.db.prepare('PRAGMA table_info(feedback)').all() as { name: string }[]).map((c) => c.name)
    expect(columns).not.toContain('discord_id')
    const rows = deps.db.prepare('SELECT * FROM feedback').all() as { text: string; category: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ text: 'Loved the ambush, dragged in act 2', category: 'Praise' })

    expect(sent.at(-1)!.channelId).toBe('dm-chan')
    expect(sent.at(-1)!.spec.eyebrow).toBe('Anonymous feedback · The Sunken Keep · Praise')
    expect(payloadText(submit.calls[0][1])).toContain('Thanks — sent anonymously to the DM.')
  })

  it('refuses a category the form never offered, storing nothing', async () => {
    const { deps, sent } = seededDeps()
    await expect(
      registry.feedback.modal!(
        modalInteraction({ values: { category: 'Rant', text: 'grr' } }) as never,
        modalId('send') as never,
        deps,
      ),
    ).rejects.toThrowError(/Bug, Idea, Praise/)
    expect(deps.db.prepare('SELECT * FROM feedback').all()).toEqual([])
    expect(sent).toHaveLength(0)
  })
})

/** A game server that will mint on demand — what a seat refresh needs to get anywhere. */
const mintingGoblin = (minted: string[]): Deps['goblin'] => ({
  ...stubGoblin(),
  mintServiceToken: async (_pass, campaignId, role) => {
    minted.push(role)
    return {
      token: role === 'dm' ? FRESH_DM_SEAT : FRESH_PLAYER_SEAT,
      campaignId,
      role,
      name: 'Goblin Bot',
    }
  },
})

describe('/handout â€” the DM pushes to the player channel', () => {
  const submitHandout = (deps: Deps, values: Record<string, string>, uploads: FakeAttachment[] = []) =>
    registry.handout.modal!(
      modalInteraction({ channelId: 'dm-chan', userId: 'dm-1', values, uploads }) as never,
      modalId('send') as never,
      deps,
    )

  it('needs something to send', async () => {
    const { deps, sent } = seededDeps()
    await expect(submitHandout(deps, {})).rejects.toThrowError(/something to hand out/i)
    expect(sent).toHaveLength(0)
  })

  it('reposts a game-server asset as a real attachment, fetched with the DM seat', async () => {
    const asked: string[] = []
    const { deps, sent } = seededDeps({
      goblin: {
        ...stubGoblin(),
        getAsset: async (token, assetId) => {
          asked.push(`${token}/${assetId}`)
          return { bytes: Buffer.from('fake-png-bytes'), mime: 'image/png' }
        },
      },
    })
    deps.campaigns.setTokens('camp-1', DM_SEAT, PLAYER_SEAT)
    const submit = modalInteraction({
      channelId: 'dm-chan',
      userId: 'dm-1',
      values: { asset: 'asset-7', body: 'The map you found.', title: 'The tomb' },
    })
    await registry.handout.modal!(submit as never, modalId('send') as never, deps)

    expect(asked).toEqual([`${DM_SEAT}/asset-7`])
    // Always the player channel, never the channel it was typed in (plan Â§6).
    expect(sent[0].channelId).toBe('player-chan')
    // The seal the header's thumbnail points at rides along with the asset.
    expect(sent[0].files?.[0]).toEqual({ name: 'asset-7.png', data: Buffer.from('fake-png-bytes') })
    expect(sent[0].files?.map((file) => file.name)).toEqual(['asset-7.png', 'thumb-handout.png'])
    expect(sent[0].spec.thumb).toBe('attachment://thumb-handout.png')
    expect(sent[0].spec.header).toBe('The tomb')
    expect(sent[0].spec.media).toEqual([{ url: 'attachment://asset-7.png', alt: 'Handout image 1 of 1' }])
    expect(cardText(sent[0].spec)).toContain('The map you found.')
    expect(payloadText(submit.calls[0][1])).toContain('**Handout posted** to <#player-chan>.')
  })

  it('sends a note on its own with nothing attached', async () => {
    const { deps, sent } = seededDeps()
    await submitHandout(deps, { body: 'Rest up.' })
    expect(sent[0].files?.map((file) => file.name)).toEqual(['thumb-handout.png'])
    expect(sent[0].spec.media).toBeUndefined()
    expect(sent[0].spec.header).toBe('From the DM')
  })

  it('opens a form and never defers first', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ channelId: 'dm-chan', userId: 'dm-1' })
    expect(registry.handout.opensModal!(interaction as never)).toBe(true)
    await registry.handout.execute(interaction as never, deps)
    expect(parse(String((interaction.calls[0][1] as { custom_id: string }).custom_id))).toMatchObject({
      namespace: 'handout',
      action: 'send',
    })
  })

  it('takes several uploads at once, splitting images from everything else', async () => {
    const { deps, sent } = seededDeps()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(4),
    } as Response)
    await submitHandout(deps, { spoiler: 'true' }, [
      { url: 'https://cdn.example/a.png', name: 'a.png', contentType: 'image/png' },
      { url: 'https://cdn.example/b.png', name: 'b.png', contentType: 'image/png' },
      { url: 'https://cdn.example/n.pdf', name: 'notes.pdf', contentType: 'application/pdf' },
    ])
    expect(sent[0].spec.media?.map((item) => (typeof item === 'string' ? item : item.url))).toEqual([
      'attachment://a.png',
      'attachment://b.png',
    ])
    expect(sent[0].spec.blocks).toContainEqual({ file: 'attachment://notes.pdf' })
    // The tick blurs the card and each picture on it.
    expect(sent[0].spec.spoiler).toBe(true)
    expect(sent[0].spec.media?.every((item) => typeof item !== 'string' && item.spoiler)).toBe(true)
  })

  it('steps the seal aside rather than let an upload named like it take its place', async () => {
    const { deps, sent } = seededDeps()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(4),
    } as Response)
    await submitHandout(deps, {}, [
      { url: 'https://cdn.example/x.png', name: 'thumb-handout.png', contentType: 'image/png' },
    ])
    expect(sent[0].files?.map((file) => file.name)).toEqual(['thumb-handout.png', '_thumb-handout.png'])
    expect(sent[0].spec.thumb).toBe('attachment://_thumb-handout.png')
    expect(sent[0].spec.media).toEqual([{ url: 'attachment://thumb-handout.png', alt: 'Handout image 1 of 1' }])
  })

  it('renames an upload that scrubs to a name already taken, rather than showing one twice', async () => {
    const { deps, sent } = seededDeps()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(4),
    } as Response)
    await submitHandout(deps, {}, [
      { url: 'https://cdn.example/1.png', name: 'the map.png', contentType: 'image/png' },
      { url: 'https://cdn.example/2.png', name: 'the/map.png', contentType: 'image/png' },
    ])
    expect(sent[0].spec.media?.map((item) => (typeof item === 'string' ? item : item.url))).toEqual([
      'attachment://the_map.png',
      'attachment://_the_map.png',
    ])
  })
})

// ── portrait persistence (create/update download+save, legacy fallback, replacement cleanup) ──

function mockImageFetch(bytes: Buffer, contentType = 'image/png'): void {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
    ok: true,
    headers: new Headers({ 'content-type': contentType }),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as Response)
}

const portraitAttachment = (url: string, contentType: string) => ({
  portrait: { url, name: url.split('/').pop()!, contentType },
})

/** The character form, submitted. `create` has no id; `update` carries the row's in the
 * custom id, since the name field is the new name and cannot also be the lookup. */
const submitCharacter = (
  deps: Deps,
  values: Record<string, string>,
  over: { characterId?: number; portrait?: string; contentType?: string; userId?: string } = {},
) =>
  registry.character.modal!(
    modalInteraction({
      userId: over.userId,
      values,
      uploads: over.portrait ? [portraitAttachment(over.portrait, over.contentType ?? 'image/png').portrait] : [],
    }) as never,
    modalId(over.characterId ? 'update' : 'create', ...(over.characterId ? [String(over.characterId)] : [])) as never,
    deps,
  )

const THALOR = { name: 'Thalor', class: 'Ranger', level: '1' }

// 1x1 transparent PNG — real bytes, since a rendered card's satori pass actually decodes them.
const FIXTURE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('/character create|update — portrait persistence', () => {
  afterEach(() => vi.restoreAllMocks())

  it('downloads and saves the attachment under BOT_DATA, storing the relative path', async () => {
    const { deps } = seededDeps()
    mockImageFetch(Buffer.from([1, 2, 3]))
    await submitCharacter(deps, THALOR, { portrait: 'https://cdn.discordapp.com/att/1.png' })

    const saved = deps.characters.byCampaignAndName('camp-1', 'Thalor')!
    expect(saved.portraitUrl).toBe(`portraits/${saved.id}.png`)
    expect(readFileSync(join(deps.botData, saved.portraitUrl!))).toEqual(Buffer.from([1, 2, 3]))
  })

  it('rejects a non-image attachment before the character row is created', async () => {
    const { deps } = seededDeps()
    mockImageFetch(Buffer.from([1, 2, 3, 4]), 'application/pdf')
    await expect(
      submitCharacter(deps, THALOR, {
        portrait: 'https://cdn.discordapp.com/att/1.pdf',
        contentType: 'application/pdf',
      }),
    ).rejects.toThrow(/image file/)
    expect(deps.characters.byCampaignAndName('camp-1', 'Thalor')).toBeUndefined()
  })

  it('leaves the row unchanged when an update portrait download fails', async () => {
    const { deps } = seededDeps()
    await submitCharacter(deps, THALOR)
    const before = deps.characters.byCampaignAndName('camp-1', 'Thalor')!

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false } as Response)
    await expect(
      submitCharacter(deps, THALOR, { characterId: before.id, portrait: 'https://cdn.discordapp.com/att/bad.png' }),
    ).rejects.toThrow(/download/)
    expect(deps.characters.byCampaignAndName('camp-1', 'Thalor')).toEqual(before)
  })

  it('deletes the old file on a replacement with a different extension', async () => {
    const { deps } = seededDeps()
    mockImageFetch(Buffer.from([1]), 'image/png')
    await submitCharacter(deps, THALOR, { portrait: 'https://cdn.discordapp.com/1.png' })
    const created = deps.characters.byCampaignAndName('camp-1', 'Thalor')!
    const oldPath = join(deps.botData, created.portraitUrl!)
    expect(existsSync(oldPath)).toBe(true)

    mockImageFetch(Buffer.from([2]), 'image/jpeg')
    await submitCharacter(deps, THALOR, {
      characterId: created.id,
      portrait: 'https://cdn.discordapp.com/2.jpg',
      contentType: 'image/jpeg',
    })

    const updated = deps.characters.byCampaignAndName('camp-1', 'Thalor')!
    expect(updated.portraitUrl).toBe(`portraits/${created.id}.jpg`)
    expect(existsSync(oldPath)).toBe(false)
    expect(existsSync(join(deps.botData, updated.portraitUrl!))).toBe(true)
  })

  it('overwrites in place (no delete) on a same-extension replacement', async () => {
    const { deps } = seededDeps()
    mockImageFetch(Buffer.from([1]), 'image/png')
    await submitCharacter(deps, THALOR, { portrait: 'https://cdn.discordapp.com/1.png' })
    const created = deps.characters.byCampaignAndName('camp-1', 'Thalor')!

    mockImageFetch(Buffer.from([2]), 'image/png')
    await submitCharacter(deps, THALOR, { characterId: created.id, portrait: 'https://cdn.discordapp.com/2.png' })

    const updated = deps.characters.byCampaignAndName('camp-1', 'Thalor')!
    expect(updated.portraitUrl).toBe(created.portraitUrl)
    expect(readFileSync(join(deps.botData, updated.portraitUrl!))).toEqual(Buffer.from([2]))
  })

  it('/character show still fetches a legacy http(s) portrait_url', async () => {
    const { deps } = seededDeps()
    deps.characters.create({
      discordId: 'user-1',
      campaignId: 'camp-1',
      name: 'Legacy',
      className: 'Bard',
      level: 1,
      portraitUrl: 'https://cdn.discordapp.com/legacy.png',
    })
    const pngBytes = Buffer.from(FIXTURE_PNG_BASE64, 'base64')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      arrayBuffer: async () => pngBytes.buffer.slice(pngBytes.byteOffset, pngBytes.byteOffset + pngBytes.byteLength),
    } as Response)

    await registry.character.execute(chatInteraction({ subcommand: 'show', strings: { name: 'Legacy' } }) as never, deps)
    expect(fetchSpy).toHaveBeenCalledWith('https://cdn.discordapp.com/legacy.png', expect.anything())
  })
})

describe('/character — the form', () => {
  it('opens prefilled for update, carrying the row id rather than the name', async () => {
    const { deps } = seededDeps()
    await submitCharacter(deps, THALOR)
    const existing = deps.characters.byCampaignAndName('camp-1', 'Thalor')!

    const interaction = chatInteraction({ subcommand: 'update', strings: { name: 'Thalor' } })
    await registry.character.execute(interaction as never, deps)
    const shown = interaction.calls[0][1] as { custom_id: string; components: { component: { value?: string } }[] }
    expect(parse(shown.custom_id)).toMatchObject({ action: 'update', extra: [String(existing.id)] })
    expect(shown.components.map((label) => label.component.value)).toEqual(['Thalor', undefined, '1', undefined])
  })

  it('renames, re-levels and announces the level up from the one form', async () => {
    const { deps, sent } = seededDeps()
    await submitCharacter(deps, THALOR)
    const existing = deps.characters.byCampaignAndName('camp-1', 'Thalor')!

    await submitCharacter(deps, { name: 'Thalor Redgrave', class: 'Druid', level: '4' }, { characterId: existing.id })
    expect(deps.characters.byId(existing.id)).toMatchObject({
      name: 'Thalor Redgrave',
      className: 'Druid',
      level: 4,
    })
    expect(cardText(sent[0].spec)).toContain('Thalor Redgrave reaches level 4')
  })

  it('refuses a level or a class the form could never have produced, and reads back what was typed', async () => {
    const { deps } = seededDeps()
    await expect(submitCharacter(deps, { ...THALOR, level: '99' })).rejects.toThrow(/1 to 20/)
    await expect(submitCharacter(deps, { ...THALOR, class: 'Goblin' })).rejects.toThrow(/class called "Goblin"/)
    await expect(submitCharacter(deps, { ...THALOR, class: 'Goblin' })).rejects.toThrow(/You put · Thalor · Goblin · 1/)
    expect(deps.characters.byCampaign('camp-1')).toEqual([])
  })

  it("refuses a form aimed at someone else's character, and at another campaign's", async () => {
    const { deps } = seededDeps()
    await submitCharacter(deps, THALOR)
    const mine = deps.characters.byCampaignAndName('camp-1', 'Thalor')!
    await expect(
      submitCharacter(deps, THALOR, { characterId: mine.id, userId: 'someone-else' }),
    ).rejects.toThrow(/not your character/)
    await expect(submitCharacter(deps, THALOR, { characterId: mine.id + 999 })).rejects.toThrow(/gone/)
  })
})

// ── last_played stamping ────────────────────────────────────────────────────────────────────

describe('/roll — stamps last_played on the attributed character', () => {
  it("stamps the roller's own single character", async () => {
    const { deps } = seededDeps()
    const zed = deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    expect(zed.lastPlayed).toBeNull()

    await registry.roll.execute(chatInteraction({ strings: { expr: '1d20' } }) as never, deps)

    expect(deps.characters.byId(zed.id)?.lastPlayed).not.toBeNull()
  })

  it('stamps nothing when no character can be resolved for the roller', async () => {
    const { deps } = seededDeps()
    const zed = deps.characters.create({ discordId: 'user-2', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    await registry.roll.execute(chatInteraction({ strings: { expr: '1d20' } }) as never, deps) // user-1 owns none here
    expect(deps.characters.byId(zed.id)?.lastPlayed).toBeNull()
  })
})

// ── the table bridge: /roll forwarding and /initiative ──────────────────────────────────────

interface TableCall {
  campaignId: string
  module: string
  action: string
  payload: unknown
}

/** Deps whose runner is watching a table: `sent` is what the bot ran on it. */
function tableDeps(over: { entries?: WireInitiativeEntry[]; reachable?: boolean } = {}) {
  const sentToTable: TableCall[] = []
  const { deps } = seededDeps({
    sessionRunner: {
      ...stubRunner(),
      encounter: () => (over.entries ? { status: 'gathering', entries: over.entries } : undefined),
      command: (campaignId, module, action, payload) => {
        sentToTable.push({ campaignId, module, action, payload })
        return over.reachable ?? true
      },
    },
  })
  return { deps, sentToTable }
}

const entry = (key: string, name: string): WireInitiativeEntry => ({ key, name, initiative: null })

describe('/roll — mirrored onto the table', () => {
  it("forwards the roll as the character, tagged as Discord's", async () => {
    const { deps, sentToTable } = tableDeps()
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })

    await registry.roll.execute(chatInteraction({ strings: { expr: '2d6+3' } }) as never, deps)

    expect(sentToTable).toHaveLength(1)
    expect(sentToTable[0]).toMatchObject({ campaignId: 'camp-1', module: 'rolls', action: 'post' })
    expect(sentToTable[0].payload).toMatchObject({
      source: 'discord',
      characterName: 'Zed',
      title: 'rolled 2d6+3 in Discord:',
      visibility: 'public',
    })
  })

  it('credits the member by server nickname, falling back to display name, and heads the card with it', async () => {
    const { deps, sentToTable } = tableDeps()
    const nicked = chatInteraction({ strings: { expr: '1d20+2' } }) as unknown as { member: object; user: { globalName?: string } }
    nicked.member = { roles: [], displayName: 'Mikko | Barbarian' }
    await registry.roll.execute(nicked as never, deps)
    expect(sentToTable[0].payload).toMatchObject({ playerName: 'Mikko | Barbarian', title: 'rolled 1d20+2 in Discord:' })
    expect(JSON.stringify(sentToTable[0].payload)).not.toContain('Goblin Bot')

    const plain = chatInteraction({ strings: { expr: '1d20' } }) as unknown as { member: object; user: { globalName?: string }; calls: unknown[][] }
    plain.member = { roles: [] }
    plain.user.globalName = 'Mikko S'
    await registry.roll.execute(plain as never, deps)
    expect(sentToTable[1].payload).toMatchObject({ playerName: 'Mikko S' })
    expect(payloadText(plain.calls[0][1]).toLowerCase()).toContain('mikko s rolls 1d20')
  })

  it('still rolls dice when no table is listening', async () => {
    const { deps } = seededDeps() // stubRunner's command answers false
    const interaction = chatInteraction({ strings: { expr: '1d20' } })
    await expect(registry.roll.execute(interaction as never, deps)).resolves.toBeUndefined()
    expect(interaction.calls).toHaveLength(1)
  })
})

describe('/initiative — a Discord roll into the live encounter', () => {
  it("matches the roller's one character by name and sets its key", async () => {
    const { deps, sentToTable } = tableDeps({ entries: [entry('e1', 'Goblin'), entry('e2', 'Zed')] })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })

    const interaction = chatInteraction({ integers: { value: 17 } })
    await registry.initiative.execute(interaction as never, deps)

    expect(sentToTable).toEqual([
      { campaignId: 'camp-1', module: 'initiative', action: 'set', payload: { key: 'e2', value: 17 } },
    ])
    expect(payloadText(interaction.calls[0][1])).toContain('Zed')
  })

  it('takes the character option when the member owns several', async () => {
    const { deps, sentToTable } = tableDeps({ entries: [entry('e1', 'Marra')] })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Marra', className: 'Cleric', level: 1 })

    await registry.initiative.execute(
      chatInteraction({ integers: { value: 8 }, strings: { character: 'Marra' } }) as never,
      deps,
    )
    expect(sentToTable[0].payload).toEqual({ key: 'e1', value: 8 })
  })

  it('names the actual problem rather than failing generically', async () => {
    const noFight = tableDeps()
    noFight.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, noFight.deps),
    ).rejects.toThrowError(/no encounter running/i)

    const ambiguous = tableDeps({ entries: [entry('e1', 'Zed')] })
    ambiguous.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    ambiguous.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Marra', className: 'Cleric', level: 1 })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, ambiguous.deps),
    ).rejects.toThrowError(/character:/)

    const bystander = tableDeps({ entries: [entry('e1', 'Goblin')] })
    bystander.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, bystander.deps),
    ).rejects.toThrowError(/isn't in this encounter/)

    const noCharacter = tableDeps({ entries: [entry('e1', 'Goblin')] })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, noCharacter.deps),
    ).rejects.toThrowError(/character create/)
  })

  it('refuses to guess between two combatants of the same name', async () => {
    const { deps, sentToTable } = tableDeps({ entries: [entry('e1', 'Zed'), entry('e2', 'Zed')] })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })

    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, deps),
    ).rejects.toThrowError(/2 combatants are named Zed/)
    expect(sentToTable).toEqual([])
  })

  it('sets the entry whose key was picked, without matching any name', async () => {
    const { deps, sentToTable } = tableDeps({ entries: [entry('e1', 'Zed'), entry('e2', 'Zed')] })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })

    await registry.initiative.execute(
      chatInteraction({ integers: { value: 12 }, strings: { character: 'e2' } }) as never,
      deps,
    )
    expect(sentToTable[0].payload).toEqual({ key: 'e2', value: 12 })
  })

  it('offers the running encounter first, and only characters when none runs', async () => {
    const fight = tableDeps({ entries: [entry('e1', 'Zed'), entry('e2', 'Zed'), entry('e3', 'Goblin')] })
    fight.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Marra', className: 'Cleric', level: 1 })

    const running = chatInteraction({ focused: '' })
    await registry.initiative.autocomplete!(running as never, fight.deps)
    expect(running.calls).toEqual([
      [
        'respond',
        [
          { name: 'Zed (e1)', value: 'e1' },
          { name: 'Zed (e2)', value: 'e2' },
          { name: 'Goblin', value: 'e3' },
          { name: 'Marra', value: 'Marra' },
        ],
      ],
    ])

    const quiet = tableDeps()
    quiet.deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Marra', className: 'Cleric', level: 1 })
    const idle = chatInteraction({ focused: '' })
    await registry.initiative.autocomplete!(idle as never, quiet.deps)
    expect(idle.calls).toEqual([['respond', [{ name: 'Marra', value: 'Marra' }]]])
  })

  it('admits the number never landed when the seat is gone', async () => {
    const { deps } = tableDeps({ entries: [entry('e1', 'Zed')], reachable: false })
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 17 } }) as never, deps),
    ).rejects.toThrowError(/couldn't reach the table/)
  })

  it("sets the signed-in member's own combatant by seat, whatever the names say", async () => {
    const { deps, sentToTable } = tableDeps({
      entries: [entry('e1', 'Zed'), { ...entry('e2', 'Nettle'), identityId: 'seat-aino' }],
    })
    deps.sessionRunner.seatOf = (campaignId, discordId) =>
      campaignId === 'camp-1' && discordId === 'user-1' ? 'seat-aino' : undefined
    // Their bot record says Zed — the seat is the fact, the name only a guess.
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })

    await registry.initiative.execute(chatInteraction({ integers: { value: 15 } }) as never, deps)
    expect(sentToTable[0].payload).toEqual({ key: 'e2', value: 15 })
  })

  it('never guesses by name for a signed-in member whose seat is not in the fight', async () => {
    const { deps, sentToTable } = tableDeps({ entries: [entry('e1', 'Zed')] })
    deps.sessionRunner.seatOf = () => 'seat-aino'
    deps.characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    await expect(
      registry.initiative.execute(chatInteraction({ integers: { value: 15 } }) as never, deps),
    ).rejects.toThrowError(/not in this fight/)
    expect(sentToTable).toEqual([])
  })
})

describe('/session start — card 4', () => {
  function started(dmLink: Deps['goblin']['dmLink']) {
    const asked: unknown[][] = []
    const { deps } = seededDeps({
      goblin: {
        ...stubGoblin(),
        mintServiceToken: async (_pass, campaignId, role) => ({ token: `${role}-token`, campaignId, role, name: 'Goblin Bot' }),
        dmLink: async (...args) => {
          asked.push(args)
          return dmLink(...args)
        },
      },
      sessionRunner: {
        ...stubRunner(),
        start: async () => ({ session: {} as never, joinLink: 'https://table.example/join/AB2CD3' }),
      },
    })
    return { deps, asked }
  }

  it("opens the table for the DM with a link that signs them in, asked for the member who ran it", async () => {
    const { deps, asked } = started(async () => 'https://table.example/host?signin=abc')
    // The member as that server knows them: their nickname there and their picture there.
    const member = {
      displayName: 'Mikko the DM',
      displayAvatarURL: (options?: unknown) =>
        JSON.stringify(options) === JSON.stringify({ extension: 'png', size: 128 })
          ? 'https://cdn.discordapp.com/guilds/guild-1/users/dm-1/avatars/abc.png?size=128'
          : 'wrong-options',
    }
    const interaction = {
      ...chatInteraction({ subcommand: 'start', userId: 'dm-1' }),
      guild: { members: { fetch: async (id: string) => (id === 'dm-1' ? member : Promise.reject(new Error('unknown'))) } },
    }
    await registry.session.execute(interaction as never, deps)

    expect(asked).toEqual([
      [
        'dm-token',
        'camp-1',
        'dm-1',
        { name: 'Mikko the DM', avatar: 'https://cdn.discordapp.com/guilds/guild-1/users/dm-1/avatars/abc.png?size=128' },
      ],
    ])
    const reply = payloadText(interaction.calls[0][1])
    expect(reply).toContain('-# SESSION · THE SUNKEN KEEP\n## The table is open')
    expect(reply).toContain('Players join from the board in <#player-chan> and sign in with Discord.')
    expect(reply).toContain('written to a thread in <#dm-chan>')
    const json = JSON.stringify((interaction.calls[0][1] as { components: { toJSON: () => unknown }[] }).components[0].toJSON())
    expect(json).toContain('"label":"Open the table"')
    expect(json).toContain('https://table.example/host?signin=abc')
  })

  it('says the transcript waits, only when it is on and the DM is not in a voice channel', async () => {
    const reply = async (switchOn: boolean, transcripts: Deps['transcripts']): Promise<string> => {
      const { deps } = started(async () => 'https://table.example/host?signin=abc')
      deps.campaigns.setTranscript('camp-1', switchOn)
      const interaction = chatInteraction({ subcommand: 'start', userId: 'dm-1' })
      await registry.session.execute(interaction as never, { ...deps, transcripts })
      return payloadText(interaction.calls[0][1])
    }
    const voice = (dmInVoice: boolean): Deps['transcripts'] => ({ check: async () => {}, dmInVoice: () => dmInVoice })
    const line = 'The transcript starts when you join a voice channel.'
    expect(await reply(true, voice(false))).toContain(line)
    expect(await reply(true, voice(true))).not.toContain(line)
    expect(await reply(false, voice(false))).not.toContain(line)
    expect(await reply(true, undefined)).not.toContain(line)
  })

  it('names the DM by their Discord account when the server member cannot be fetched', async () => {
    const { deps, asked } = started(async () => 'https://table.example/host?signin=abc')
    const base = chatInteraction({ subcommand: 'start', userId: 'dm-1' })
    const interaction = { ...base, user: { ...base.user, displayName: 'Mikko' } }
    await registry.session.execute(interaction as never, deps)
    expect(asked).toEqual([['dm-token', 'camp-1', 'dm-1', { name: 'Mikko', avatar: 'https://cdn.example/avatar.png' }]])
  })

  it('falls back to the plain table address when the table cannot sign the DM in', async () => {
    const { deps } = started(() => Promise.reject(new Error('not-linked')))
    const interaction = chatInteraction({ subcommand: 'start', userId: 'dm-1' })
    await registry.session.execute(interaction as never, deps)
    const json = JSON.stringify((interaction.calls[0][1] as { components: { toJSON: () => unknown }[] }).components[0].toJSON())
    expect(json).toContain('"url":"https://table.example"')
  })
})

describe('/ping — card 6', () => {
  const pinged = (deps: Deps, channelId = 'player-chan') => {
    const interaction = {
      ...chatInteraction({ channelId }),
      client: { user: { tag: 'Eye#6885' }, ws: { ping: 42 } },
      guild: { name: 'Good Goblin' },
    }
    return registry.ping.execute(interaction as never, deps).then(() => payloadText(interaction.calls[0][1]))
  }

  it('reads healthy in plain words, naming the table by its public address', async () => {
    const { deps } = seededDeps({ goblin: { ...stubGoblin(), health: async () => 4 } })
    const text = await pinged(deps)
    expect(text).toContain('## Ready to play')
    expect(text).toContain('**The table** · table.example is up')
    expect(text).toContain('**Campaign** · The Sunken Keep')
    expect(text).not.toMatch(/goblin\.test|MB|node|build|seat/i)
  })

  it("says the table can't be reached, since the first time it found it down", async () => {
    let up = false
    const { deps } = seededDeps({ goblin: { ...stubGoblin(), health: async () => (up ? 4 : null) } })
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    try {
      const first = await pinged(deps)
      expect(first).toContain("## The table can't be reached")
      expect(first).toContain('not answering since <t:1700000000:t>')
      vi.setSystemTime(1_700_000_120_000)
      expect(await pinged(deps)).toContain('not answering since <t:1700000000:t>')
      up = true
      expect(await pinged(deps)).toContain('## Ready to play')
      up = false
      expect(await pinged(deps)).toContain('not answering since <t:1700000120:t>')
    } finally {
      vi.useRealTimers()
    }
  })
})

// ── private cards can be shared to the channel by the person who asked for them ───────────

describe('Share to channel — /mycharacters and /campaign status', () => {
  const sharer = (userId = 'user-1') => {
    const calls: unknown[][] = []
    const state = { deferred: false }
    return {
      calls,
      channelId: 'player-chan',
      user: { id: userId, username: 'goblin', displayName: 'Goblin' },
      get deferred() {
        return state.deferred
      },
      deferUpdate: vi.fn(async () => {
        state.deferred = true
        calls.push(['defer'])
      }),
      update: vi.fn(async (payload: unknown) => void calls.push(['update', payload])),
      editReply: vi.fn(async (payload: unknown) => void calls.push(['edit', payload])),
    }
  }

  it('puts an owner-stamped Share button under the private card', async () => {
    const { deps } = seededDeps()
    const interaction = chatInteraction({ subcommand: 'status' })
    await registry.campaign.execute(interaction as never, deps)
    const row = (interaction.calls[0][1] as { components: { toJSON: () => { components: { type: number; components?: { custom_id?: string; label?: string }[] }[] } }[] })
      .components[0].toJSON()
      .components.at(-1)!
    expect(row.components?.[0]).toMatchObject({ custom_id: 'campaign:share:user-1', label: 'Share to channel' })
  })

  it('posts a fresh copy publicly, names the sharer, pings nobody, and retires the button', async () => {
    const { deps, sent } = seededDeps()
    const click = sharer()
    await registry.campaign.component!(click as never, parse('campaign:share:user-1')!, deps)

    expect(sent).toHaveLength(1)
    expect(sent[0].channelId).toBe('player-chan')
    expect(sent[0].spec.header).toBe('The Sunken Keep')
    expect(sent[0].spec.footer).toContain('Shared by <@user-1>')
    expect(sent[0].spec.noPing).toBe(true)
    expect(sent[0].spec.rows).toBeUndefined()

    // Acknowledged before the card is built — the banner can outlast Discord's three seconds —
    // so the receipt is an edit, never a second response.
    expect(click.calls[0]).toEqual(['defer'])
    const [kind, payload] = click.calls[1] as [string, { attachments: unknown[] }]
    expect(kind).toBe('edit')
    expect(payloadText(payload)).toContain('Shared to the channel.')
    expect(payload.attachments).toEqual([])
    expect(click.update).not.toHaveBeenCalled()
  })

  it('still answers a share that needs no slow picture with a plain update', async () => {
    const { deps } = seededDeps()
    const click = sharer()
    await registry.mycharacters.component!(click as never, parse('mycharacters:share:user-1')!, deps)
    expect(click.deferUpdate).not.toHaveBeenCalled()
    expect(click.calls[0][0]).toBe('update')
  })

  it('retitles a shared character list, since "your" means nothing to everyone else', async () => {
    const { deps, sent } = seededDeps()
    await registry.mycharacters.component!(sharer() as never, parse('mycharacters:share:user-1')!, deps)
    expect(sent[0].spec.header).toBe("Goblin's characters")
  })

  it('shares the quest log too, thumbnail attached to the public copy', async () => {
    const { deps, sent } = seededDeps()
    deps.quests.add('camp-1', 'Find the key', 'dm-1')

    const interaction = chatInteraction({ subcommand: 'log' })
    await registry.quests.execute(interaction as never, deps)
    const row = (interaction.calls[0][1] as { components: { toJSON: () => { components: { components?: { custom_id?: string }[] }[] } }[] })
      .components[0].toJSON()
      .components.at(-1)!
    expect(row.components?.[0]).toMatchObject({ custom_id: 'quests:share:user-1' })

    await registry.quests.component!(sharer() as never, parse('quests:share:user-1')!, deps)
    expect(sent[0].spec.header).toBe('Quest log')
    expect(sent[0].files?.map((f) => f.name)).toEqual(['thumb-quest.png'])
  })

  it('shares a character card by re-rendering it from the id in the button', async () => {
    const { deps, sent } = seededDeps()
    const thalor = deps.characters.create({
      discordId: 'user-1',
      campaignId: 'camp-1',
      name: 'Thalor',
      className: 'Ranger',
      level: 3,
    })

    const interaction = chatInteraction({ subcommand: 'show', strings: { name: 'Thalor' } })
    await registry.character.execute(interaction as never, deps)
    const payload = interaction.calls[0][1] as {
      components: { toJSON: () => { components: { components?: { custom_id?: string; label?: string }[] }[] } }[]
    }
    expect(payload.components[0].toJSON().components.at(-1)!.components?.[0]).toMatchObject({
      custom_id: `character:share:user-1:${thalor.id}`,
      label: 'Share to channel',
    })

    await registry.character.component!(sharer() as never, parse(`character:share:user-1:${thalor.id}`)!, deps)
    expect(sent[0].spec.header).toBe('Thalor')
    expect(sent[0].spec.subhead).toBe('**Ranger** · Level 3 · <@user-1>')
    expect(sent[0].spec.noPing).toBe(true)
    expect(cardText(sent[0].spec)).toContain('Yet to sit at the table')
    // The picture on the public copy is that message's own attachment, not the private one's.
    expect(sent[0].files?.map((f) => f.name)).toEqual(['character.png'])
    expect(sent[0].spec.media).toEqual([
      { url: 'attachment://character.png', alt: 'Thalor, Ranger level 3' },
    ])
  })

  it('refuses a character button pointing outside this channel\'s campaign', async () => {
    const { deps, sent } = seededDeps()
    await expect(
      registry.character.component!(sharer() as never, parse('character:share:user-1:99')!, deps),
    ).rejects.toThrowError(/gone/)
    expect(sent).toHaveLength(0)
  })

  it('carries the /recall query in the share id, and drops the button when it cannot fit', async () => {
    const { deps, sent } = seededDeps()
    deps.notes.add('camp-1', 'user-1', 'The key is under the flagstone')
    const lastComponent = (interaction: { calls: unknown[][] }) =>
      (interaction.calls[0][1] as { components: { toJSON: () => { components: { components?: { custom_id?: string }[] }[] } }[] })
        .components[0].toJSON()
        .components.at(-1)!

    const found = chatInteraction({ strings: { query: 'key' } })
    await registry.recall.execute(found as never, deps)
    expect(lastComponent(found).components?.[0]).toMatchObject({ custom_id: 'recall:share:user-1:key' })

    // Only the 100-char cap can still cost a query its button.
    const long = chatInteraction({ strings: { query: 'key '.repeat(30) } })
    await registry.recall.execute(long as never, deps)
    expect(lastComponent(long).components).toBeUndefined()

    // The share searches again rather than copying the private card.
    await registry.recall.component!(sharer() as never, parse('recall:share:user-1:key')!, deps)
    expect(cardText(sent[0].spec)).toContain('> The key is under the flagstone')
    expect(sent[0].files?.map((f) => f.name)).toEqual(['thumb-journal.png'])
  })

  it('keeps the button for a query holding the id separator', async () => {
    const { deps, sent } = seededDeps()
    deps.notes.add('camp-1', 'user-1', 'The riddle answer is water')
    const asked = chatInteraction({ strings: { query: 'riddle: water' } })
    await registry.recall.execute(asked as never, deps)

    // encodeURIComponent escapes `:` as %3A, so the separator never reaches the id's splitter.
    const row = (asked.calls[0][1] as { components: { toJSON: () => { components: { components?: { custom_id?: string }[] }[] } }[] })
      .components[0].toJSON()
      .components.at(-1)!
    const id = row.components?.[0]?.custom_id
    expect(id).toBe('recall:share:user-1:riddle%3A%20water')

    await registry.recall.component!(sharer() as never, parse(id!)!, deps)
    expect(sent[0].spec.header).toBe('“riddle: water”')
    expect(cardText(sent[0].spec)).toContain('> The riddle answer is water')
  })
})

// ── the controls on a card: row accessories and selects ──────────────────────────────────

interface Built {
  type: number
  custom_id?: string
  placeholder?: string
  label?: string
  default?: boolean
  accessory?: { custom_id?: string; label?: string }
  options?: { label: string; value: string; description?: string; default?: boolean }[]
  components?: Built[]
}

/** The container a reply carried, and the action rows at the foot of it. */
const built = (interaction: { calls: unknown[][] }): Built =>
  (interaction.calls[0][1] as { components: { toJSON: () => Built }[] }).components[0].toJSON()
const rowsOf = (interaction: { calls: unknown[][] }): Built[] =>
  (built(interaction).components ?? []).filter((c) => c.type === ComponentType.ActionRow)

const seedCharacter = (deps: Deps, name: string, className = 'Fighter', level = 1, discordId = 'user-1') =>
  deps.characters.create({ discordId, campaignId: 'camp-1', name, className, level })

describe('/mycharacters — a Show card button on every row', () => {
  it('spends each row accessory on a button, so the card carries no portrait attachments', async () => {
    const { deps } = seededDeps()
    const zed = seedCharacter(deps, 'Zed')
    const marra = seedCharacter(deps, 'Marra', 'Cleric', 2)

    const interaction = chatInteraction({})
    await registry.mycharacters.execute(interaction as never, deps)
    const payload = interaction.calls[0][1] as { components: { toJSON: () => Built }[]; files: unknown[] }
    const accessories = (payload.components[0].toJSON().components ?? []).filter((c) => c.accessory)
    // One row each, in the order the store lists them — by name, so Marra leads.
    expect(accessories.map((c) => c.accessory)).toEqual([
      { custom_id: `mycharacters:show:user-1:${marra.id}`, label: 'Show card', style: ButtonStyle.Secondary, type: ComponentType.Button, emoji: undefined },
      { custom_id: `mycharacters:show:user-1:${zed.id}`, label: 'Show card', style: ButtonStyle.Secondary, type: ComponentType.Button, emoji: undefined },
    ])
    expect(payload.files).toEqual([])
  })

  it("answers one with that character's full card, still only they can see it", async () => {
    const { deps } = seededDeps()
    const zed = seedCharacter(deps, 'Zed')
    const click = componentInteraction(`mycharacters:show:user-1:${zed.id}`, 'user-1')
    await registry.mycharacters.component!(click as never, parse(click.customId)!, deps)

    const [kind, payload] = click.calls[0] as [string, { flags: number[]; files: { name: string }[] }]
    expect(kind).toBe('reply')
    expect(payload.flags).toContain(MessageFlags.Ephemeral)
    expect(payloadText(payload)).toContain('Zed')
    expect(payload.files.map((file) => file.name)).toEqual(['character.png'])
  })

  it("refuses a row button pointing outside this channel's campaign", async () => {
    const { deps } = seededDeps()
    const click = componentInteraction('mycharacters:show:user-1:99', 'user-1')
    await expect(registry.mycharacters.component!(click as never, parse(click.customId)!, deps)).rejects.toThrowError(/gone/)
  })

  it('keeps the pictures on the copy shared to the channel, where nobody may press', async () => {
    const { deps, sent } = seededDeps()
    seedCharacter(deps, 'Zed')
    await registry.mycharacters.component!(componentInteraction('mycharacters:share:user-1', 'user-1') as never, parse('mycharacters:share:user-1')!, deps)
    expect(sent[0].spec.blocks?.[0]).toMatchObject({ thumb: 'attachment://thumb-character.png' })
  })
})

describe('/quests log — the DM closes a quest from the card', () => {
  it('offers the DM a Mark complete select and a player none', async () => {
    const { deps } = seededDeps()
    const quest = deps.quests.add('camp-1', 'Find the key', 'dm-1')

    const dm = chatInteraction({ subcommand: 'log', userId: 'dm-1' })
    await registry.quests.execute(dm as never, deps)
    const [select, share] = rowsOf(dm)
    expect(select.components?.[0]).toMatchObject({
      type: ComponentType.StringSelect,
      custom_id: 'quests:complete:dm-1',
      placeholder: 'Mark complete',
      options: [{ label: 'Find the key', value: String(quest.id) }],
    })
    expect(share.components?.[0]).toMatchObject({ custom_id: 'quests:share:dm-1' })

    const player = chatInteraction({ subcommand: 'log' })
    await registry.quests.execute(player as never, deps)
    expect(rowsOf(player)).toHaveLength(1)
  })

  it('completes what was picked and redraws the same private card', async () => {
    const { deps } = seededDeps()
    const quest = deps.quests.add('camp-1', 'Find the key', 'dm-1')
    const click = componentInteraction('quests:complete:dm-1', 'dm-1', [], [String(quest.id)])
    await registry.quests.component!(click as never, parse(click.customId)!, deps)

    expect(deps.quests.active('camp-1')).toEqual([])
    const [kind, payload] = click.calls[0] as [string, { attachments: unknown[] }]
    expect(kind).toBe('update')
    expect(payloadText(payload)).toContain('Closed · 1')
    expect(payload.attachments).toEqual([])
  })

  it('turns away anyone but the DM, and a quest already closed', async () => {
    const { deps } = seededDeps()
    const quest = deps.quests.add('camp-1', 'Find the key', 'dm-1')
    await expect(
      registry.quests.component!(
        componentInteraction('quests:complete:dm-1', 'user-1', [], [String(quest.id)]) as never,
        parse('quests:complete:dm-1')!,
        deps,
      ),
    ).rejects.toThrowError(/DM can do that/)

    deps.quests.complete('camp-1', 'Find the key')
    await expect(
      registry.quests.component!(
        componentInteraction('quests:complete:dm-1', 'dm-1', [], [String(quest.id)]) as never,
        parse('quests:complete:dm-1')!,
        deps,
      ),
    ).rejects.toThrowError(/already closed/)
  })
})

describe('/character show — switching between your own', () => {
  it('adds the select only once the asker keeps more than one here', async () => {
    const { deps } = seededDeps()
    const zed = seedCharacter(deps, 'Zed')
    const solo = chatInteraction({ subcommand: 'show', strings: { name: 'Zed' } })
    await registry.character.execute(solo as never, deps)
    expect(rowsOf(solo)).toHaveLength(1)

    const marra = seedCharacter(deps, 'Marra', 'Cleric', 2)
    // Somebody else's character is not theirs to switch to.
    seedCharacter(deps, 'Vex', 'Rogue', 4, 'user-2')
    const both = chatInteraction({ subcommand: 'show', strings: { name: 'Zed' } })
    await registry.character.execute(both as never, deps)
    const [select] = rowsOf(both)
    expect(select.components?.[0]).toMatchObject({
      custom_id: 'character:switch:user-1',
      options: [
        { label: 'Marra', description: 'Cleric · Level 2', value: String(marra.id), default: false },
        { label: 'Zed', description: 'Fighter · Level 1', value: String(zed.id), default: true },
      ],
    })
  })

  it('swaps the same private message to the picked character, picture and all', async () => {
    const { deps } = seededDeps()
    seedCharacter(deps, 'Zed')
    const marra = seedCharacter(deps, 'Marra', 'Cleric', 2)

    const click = componentInteraction('character:switch:user-1', 'user-1', [], [String(marra.id)])
    await registry.character.component!(click as never, parse(click.customId)!, deps)

    const [kind, payload] = click.calls[0] as [string, { attachments: unknown[]; files: { name: string }[] }]
    expect(kind).toBe('update')
    expect(payloadText(payload)).toContain('Marra')
    expect(payload.attachments).toEqual([])
    expect(payload.files.map((file) => file.name)).toEqual(['character.png'])
  })
})
