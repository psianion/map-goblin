// Table lobby pass §3.3 to 3.5 — a seat's own character (claim, make, edit, let go), its ring,
// and the DM's party start area.

import { describe, expect, it, vi } from 'vitest'
import type { Viewer } from '../contract'
import { countSave, tokensModule as buildTokens } from './module'
import { levelSpotOf } from './party'
import { speedOf } from './speed'
import {
  NO_OWN_PC,
  NO_PC_SPOT,
  PC_ALREADY_OWNED,
  PC_OTHER_SHEET,
  PC_TAKEN,
  PLAYER_PCS_OFF,
  SHEET_NOT_LINKED,
  SOLID_GROUND,
} from './types'
import type { SceneVision, TableFlags, Token, TokenDef, TokensState } from './types'

const DM: Viewer = { role: 'dm', identityId: 'dm-1' }
const P1: Viewer = { role: 'player', identityId: 'p-1' }
const P2: Viewer = { role: 'player', identityId: 'p-2' }
const SCENE = 'scene-a'
const ROSTER = [
  { identityId: 'dm-1', name: 'Ayla', role: 'dm' as const, connected: true },
  { identityId: 'p-1', name: 'Borin', role: 'player' as const, connected: true },
  { identityId: 'p-2', name: 'Cass', role: 'player' as const, connected: true },
]

const pc = (id: string, over: Partial<TokenDef> = {}): TokenDef => ({
  id,
  name: id,
  imageAssetId: null,
  size: 'medium',
  disposition: 'friendly',
  sight: null,
  light: null,
  kind: 'pc',
  ...over,
})

const placed = (def: TokenDef, id: string): Token => ({ ...def, id, defId: def.id, x: 1.5, y: 1.5, elevation: 0, z: 0, hidden: false, ownerId: null })

function harness(playersMakePcs = true) {
  const table: TableFlags = { paused: false, movementLocked: false, started: false, playersMakePcs, lobbyShowsScene: false, speedLimit: false }
  const module = buildTokens(undefined, undefined, undefined, () => table)
  const run = (state: TokensState, sender: Viewer, action: string, payload: unknown = {}) => {
    const roles = module.commands[action]
    if (!roles?.includes(sender.role)) return { error: { code: 'unauthorized', message: '' }, next: state }
    let next = state
    const error = module.handler(action, payload, {
      campaignId: 'c-1',
      sessionId: 's-1',
      activeSceneId: SCENE,
      sender,
      players: ROSTER,
      state,
      setState: (s) => {
        next = s
      },
      broadcast: () => {},
    })
    return { error, next }
  }
  return { module, run }
}

const free = pc('bram')
const start: TokensState = { library: { bram: free, saved: pc('saved', { ownerName: 'Dana' }) }, byScene: { [SCENE]: { t1: placed(free, 't1') } } }

describe('a seat’s character', () => {
  it('claims a free PC: the def and every token placed from it are the seat’s', () => {
    const { run } = harness()
    const { error, next } = run(start, P1, 'pc-claim', { defId: 'bram' })
    expect(error).toBeUndefined()
    expect(next.library.bram).toMatchObject({ ownerIdentityId: 'p-1', ownerName: 'Borin' })
    expect(next.byScene[SCENE]!.t1).toMatchObject({ ownerId: 'p-1', ownerIdentityId: 'p-1', ownerName: 'Borin' })
  })

  it('refuses a PC someone holds, one saved for a name, and a second PC for one seat', () => {
    const { run } = harness()
    const held = run(start, P1, 'pc-claim', { defId: 'bram' }).next
    expect(run(held, P2, 'pc-claim', { defId: 'bram' }).error?.message.startsWith(PC_TAKEN)).toBe(true)
    expect(run(start, P1, 'pc-claim', { defId: 'saved' }).error?.message.startsWith(PC_TAKEN)).toBe(true)
    const withSecond = { ...held, library: { ...held.library, cora: pc('cora') } }
    expect(run(withSecond, P1, 'pc-claim', { defId: 'cora' }).error?.message.startsWith(PC_ALREADY_OWNED)).toBe(true)
    expect(run(withSecond, P1, 'pc-create', { name: 'Again' }).error?.message.startsWith(PC_ALREADY_OWNED)).toBe(true)
    // A def that is not a PC is not a character.
    const npc = { ...start, library: { ...start.library, gob: pc('gob', { kind: 'npc' }) } }
    expect(run(npc, P1, 'pc-claim', { defId: 'gob' }).error).toMatchObject({ code: 'invalid-command' })
  })

  it('makes a medium PC of the seat’s own, with its art and ring, unless the DM turned it off', () => {
    const { run } = harness()
    const { error, next } = run(start, P2, 'pc-create', { name: 'Cass the Bold', imageAssetId: 'art-1', ring: '#aa33cc' })
    expect(error).toBeUndefined()
    const made = Object.values(next.library).find((d) => d.ownerIdentityId === 'p-2')
    expect(made).toMatchObject({ name: 'Cass the Bold', kind: 'pc', size: 'medium', imageAssetId: 'art-1', ring: '#aa33cc', ownerName: 'Cass' })
    expect(made!.sight).not.toBeNull()

    const off = harness(false).run(start, P2, 'pc-create', { name: 'Cass' })
    expect(off.error?.message.startsWith(PLAYER_PCS_OFF)).toBe(true)
  })

  it('updates the seat’s own PC and every token placed from it; with none, refuses', () => {
    const { run } = harness()
    const held = run(start, P1, 'pc-claim', { defId: 'bram' }).next
    const { error, next } = run(held, P1, 'pc-update', { name: 'Bram Ironside', imageAssetId: 'art-2', ring: 'none' })
    expect(error).toBeUndefined()
    expect(next.library.bram).toMatchObject({ name: 'Bram Ironside', imageAssetId: 'art-2', ring: 'none' })
    expect(next.byScene[SCENE]!.t1).toMatchObject({ name: 'Bram Ironside', imageAssetId: 'art-2', ring: 'none' })
    const cleared = run(next, P1, 'pc-update', { ring: null }).next
    expect(cleared.library.bram!.ring).toBeUndefined()
    expect(cleared.byScene[SCENE]!.t1!.ring).toBeUndefined()

    expect(run(start, P2, 'pc-update', { name: 'X' }).error?.message.startsWith(NO_OWN_PC)).toBe(true)
    expect(run(start, P2, 'pc-release').error?.message.startsWith(NO_OWN_PC)).toBe(true)
  })

  it('releases: the def stays in the library and on the map, held by nobody', () => {
    const { run } = harness()
    const held = run(start, P1, 'pc-claim', { defId: 'bram' }).next
    const { error, next } = run(held, P1, 'pc-release')
    expect(error).toBeUndefined()
    expect(next.library.bram).toBeDefined()
    expect(next.library.bram!.ownerIdentityId).toBeUndefined()
    expect(next.library.bram!.ownerName).toBeUndefined()
    expect(next.byScene[SCENE]!.t1).toMatchObject({ ownerId: null })
    expect(next.byScene[SCENE]!.t1!.ownerName).toBeUndefined()
    // Free again for anyone.
    expect(run(next, P2, 'pc-claim', { defId: 'bram' }).error).toBeUndefined()
  })

  it('taken back by the DM’s roster, takes back the tokens its old seat held', () => {
    const { run } = harness()
    const held = run(start, P1, 'pc-claim', { defId: 'bram' }).next
    const { error, next } = run(held, DM, 'library-upsert', { id: 'bram', ownerIdentityId: null, ownerName: null })
    expect(error).toBeUndefined()
    expect(next.library.bram!.ownerIdentityId).toBeUndefined()
    expect(next.library.bram!.ownerName).toBeUndefined()
    expect(next.byScene[SCENE]!.t1).toMatchObject({ ownerId: null })
    expect(run(next, P1, 'move', { id: 't1', x: 2.5, y: 1.5 }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('handed over on its token by the DM, is the seat’s character; unhanded, is free again', () => {
    const { run } = harness()
    const { error, next } = run(start, DM, 'assign', { id: 't1', identityId: 'p-1' })
    expect(error).toBeUndefined()
    expect(next.library.bram).toMatchObject({ ownerIdentityId: 'p-1', ownerName: 'Borin' })
    expect(next.byScene[SCENE]!.t1).toMatchObject({ ownerId: 'p-1' })
    const withSecond = { ...next, library: { ...next.library, cora: pc('cora') } }
    expect(run(withSecond, P1, 'pc-claim', { defId: 'cora' }).error?.message.startsWith(PC_ALREADY_OWNED)).toBe(true)

    const back = run(next, DM, 'assign', { id: 't1', identityId: null }).next
    expect(back.library.bram!.ownerIdentityId).toBeUndefined()
    expect(back.library.bram!.ownerName).toBeUndefined()
    expect(back.byScene[SCENE]!.t1).toMatchObject({ ownerId: null })
    expect(run(back, P2, 'pc-claim', { defId: 'bram' }).error).toBeUndefined()
  })

  it('leaves a non-PC token’s def alone when the DM hands the token over', () => {
    const { run } = harness()
    const gob = pc('gob', { kind: 'npc' })
    const npc = { ...start, library: { ...start.library, gob }, byScene: { [SCENE]: { t2: placed(gob, 't2') } } }
    const { error, next } = run(npc, DM, 'assign', { id: 't2', identityId: 'p-1' })
    expect(error).toBeUndefined()
    expect(next.library.gob!.ownerIdentityId).toBeUndefined()
    expect(next.byScene[SCENE]!.t2).toMatchObject({ ownerId: 'p-1' })
    expect(run(next, DM, 'assign', { id: 't2', identityId: null }).next.library.gob!.ownerIdentityId).toBeUndefined()
  })

  it('are player commands; the DM keeps assign and the library', () => {
    const { run } = harness()
    for (const action of ['pc-claim', 'pc-create', 'pc-update', 'pc-release']) {
      expect(run(start, DM, action, {}).error).toMatchObject({ code: 'unauthorized' })
    }
  })
})

describe('the ring', () => {
  it('takes #rrggbb or none, from the DM’s library and a player’s own token, and nothing else', () => {
    const { run } = harness()
    expect(run(start, DM, 'library-upsert', { id: 'bram', ring: '#00FF7f' }).next.library.bram!.ring).toBe('#00FF7f')
    for (const ring of ['red', '#abc', '#12345g', 7, '']) {
      expect(run(start, DM, 'library-upsert', { id: 'bram', ring }).error).toMatchObject({ code: 'invalid-command' })
    }
    const held = run(start, P1, 'pc-claim', { defId: 'bram' }).next
    const moved = run(held, P1, 'update', { id: 't1', ring: '#123456' })
    expect(moved.error).toBeUndefined()
    expect(moved.next.byScene[SCENE]!.t1!.ring).toBe('#123456')
    expect(run(held, P1, 'update', { id: 't1', ring: 'blue' }).error).toMatchObject({ code: 'invalid-command' })
  })

  it('reaches the placed tokens when the DM edits the def', () => {
    const { run } = harness()
    const next = run(start, DM, 'library-upsert', { id: 'bram', ring: '#ff0000' }).next
    expect(next.byScene[SCENE]!.t1!.ring).toBe('#ff0000')
  })
})

describe('the party start area', () => {
  it('is the DM’s rectangle of cells, corners in any order, cleared by null, and never sent to a player', () => {
    const { run, module } = harness()
    const set = run(start, DM, 'set-party-start', { rect: { x0: 6, y0: 4, x1: 4, y1: 2 }, levelId: 'lvl-2' })
    expect(set.error).toBeUndefined()
    expect(set.next.partyStart).toEqual({ [SCENE]: { x0: 4, y0: 2, x1: 6, y1: 4, levelId: 'lvl-2' } })
    expect(module.redact!(set.next, P1).partyStart).toBeUndefined()
    expect(module.redact!(set.next, DM).partyStart).toEqual(set.next.partyStart)
    expect(run(set.next, DM, 'set-party-start', { rect: null }).next.partyStart).toEqual({})
    expect(run(start, DM, 'set-party-start', { rect: { x0: 0.5, y0: 0, x1: 1, y1: 1 } }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, DM, 'set-party-start', { rect: { x0: 0, y0: 0, x1: 40, y1: 1 } }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, P1, 'set-party-start', { rect: null }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('goes with its scene', () => {
    const { run, module } = harness()
    const set = run(start, DM, 'set-party-start', { rect: { x0: 0, y0: 0, x1: 2, y1: 2 } }).next
    expect(module.forgetScene!(set, SCENE).partyStart).toEqual({})
  })
})

describe('a level’s spot', () => {
  const low = { x0: 0, y0: 0, x1: 2, y1: 2 }
  const high = { x0: 5, y0: 5, x1: 7, y1: 6 }

  it('is set, replaced and cleared per level, under the party start’s own rules, and never sent to a player', () => {
    const { run, module } = harness()
    const set = run(start, DM, 'set-level-spot', { levelId: 'L2', rect: { x0: 7, y0: 6, x1: 5, y1: 5 } })
    expect(set.error).toBeUndefined()
    expect(set.next.levelSpots).toEqual({ [SCENE]: { L2: { ...high, levelId: 'L2' } } })
    expect(levelSpotOf(set.next, SCENE, 'L2')).toEqual({ ...high, levelId: 'L2' })
    expect(levelSpotOf(set.next, SCENE, 'L1')).toBeUndefined()
    const moved = run(set.next, DM, 'set-level-spot', { levelId: 'L2', rect: low }).next
    expect(moved.levelSpots).toEqual({ [SCENE]: { L2: { ...low, levelId: 'L2' } } })
    expect(run(moved, DM, 'set-level-spot', { levelId: 'L2', rect: null }).next.levelSpots).toEqual({ [SCENE]: {} })

    expect(module.redact!(set.next, P1).levelSpots).toBeUndefined()
    expect(module.redact!(set.next, DM).levelSpots).toEqual(set.next.levelSpots)
    expect(run(start, DM, 'set-level-spot', { levelId: 'L2', rect: { x0: 0, y0: 0, x1: 40, y1: 1 } }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, DM, 'set-level-spot', { levelId: 'L2', rect: { x0: 0.5, y0: 0, x1: 1, y1: 1 } }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, DM, 'set-level-spot', { rect: low }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, P1, 'set-level-spot', { levelId: 'L2', rect: low }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('on the party start’s level is the party start: it moves with it, and cannot be cleared', () => {
    const { run } = harness()
    const begun = run(start, DM, 'set-party-start', { rect: low, levelId: 'L1' }).next
    const moved = run(begun, DM, 'set-level-spot', { levelId: 'L1', rect: high }).next
    expect(moved.partyStart).toEqual({ [SCENE]: { ...high, levelId: 'L1' } })
    expect(moved.levelSpots).toBeUndefined()
    const cleared = run(moved, DM, 'set-level-spot', { levelId: 'L1', rect: null })
    expect(cleared.error).toMatchObject({ code: 'invalid-command' })
    expect(cleared.next).toBe(moved)
  })

  it('goes when the party start moves onto its level; the other levels keep theirs', () => {
    const { run } = harness()
    const two = ['L2', 'L3'].reduce((s, levelId) => run(s, DM, 'set-level-spot', { levelId, rect: high }).next, start)
    const next = run(two, DM, 'set-party-start', { rect: low, levelId: 'L2' }).next
    expect(next.levelSpots).toEqual({ [SCENE]: { L3: { ...high, levelId: 'L3' } } })
    expect(levelSpotOf(next, SCENE, 'L2')).toEqual({ ...low, levelId: 'L2' })
  })

  it('goes with its scene, and stays through a scene reset', () => {
    const { run, module } = harness()
    const set = run({ library: {}, byScene: {} }, DM, 'set-level-spot', { levelId: 'L2', rect: low }).next
    expect(module.forgetScene!(set, SCENE).levelSpots).toEqual({})
    expect(module.resetScene!({ ...set, byScene: { [SCENE]: {} } }, SCENE).levelSpots).toEqual(set.levelSpots)
  })
})

describe('the D&D Beyond sheet link (pc-link-sheet, pc-sync-sheet, pc-unlink-sheet)', () => {
  const SHEET = { name: 'Thalia Brightwood', id: '12345', url: 'https://www.dndbeyond.com/characters/12345' }
  const held = () => harness().run(start, P1, 'pc-claim', { defId: 'bram' }).next
  const linked = () =>
    harness().run(held(), P1, 'pc-link-sheet', { sheet: SHEET, hp: { current: 20, max: 22, temp: 5 } }).next

  it('links the seat’s character and every token placed from it, with the sheet’s numbers', () => {
    const { run } = harness()
    const { error, next } = run(held(), P1, 'pc-link-sheet', {
      sheet: { ...SHEET, classes: [{ name: 'Rogue', level: 3 }], level: 3, race: 'Elf', exhaustion: 1 },
      hp: { current: 20, max: 22, temp: 5 },
      ac: 15,
      speed: 30,
      conditions: ['Poisoned', 'PRONE', 'Hexed', 'poisoned'],
      name: 'Thalia',
    })
    expect(error).toBeUndefined()
    const want = {
      name: 'Thalia',
      sheet: { ...SHEET, classes: [{ name: 'Rogue', level: 3 }], level: 3, race: 'Elf', exhaustion: 1 },
      hp: { current: 20, max: 22, temp: 5 },
      ac: 15,
      speed: 30,
      conditions: ['poisoned', 'prone'],
    }
    expect(next.library.bram).toMatchObject(want)
    expect(next.byScene[SCENE]!.t1).toMatchObject(want)
  })

  it('with no character, makes one from the sheet, unless the DM turned that off', () => {
    const { error, next } = harness().run(start, P2, 'pc-link-sheet', { sheet: SHEET, hp: { max: 22 } })
    expect(error).toBeUndefined()
    const made = Object.values(next.library).find((d) => d.ownerIdentityId === 'p-2')
    expect(made).toMatchObject({ name: 'Thalia Brightwood', kind: 'pc', sheet: SHEET, hp: { current: 22, max: 22 }, ownerName: 'Cass' })
    const off = harness(false).run(start, P2, 'pc-link-sheet', { sheet: SHEET })
    expect(off.error?.message.startsWith(PLAYER_PCS_OFF)).toBe(true)
    expect(off.next).toBe(start)
    // With the setting off, a character the DM gave still links.
    expect(harness(false).run(held(), P1, 'pc-link-sheet', { sheet: SHEET }).error).toBeUndefined()
  })

  it('refuses another sheet unless replace is set, a sheet with no id, and the DM', () => {
    const { run } = harness()
    const other = { name: 'Grum', id: '999' }
    const refused = run(linked(), P1, 'pc-link-sheet', { sheet: other })
    expect(refused.error?.message.startsWith(PC_OTHER_SHEET)).toBe(true)
    const moved = run(linked(), P1, 'pc-link-sheet', { sheet: other, replace: true })
    expect(moved.error).toBeUndefined()
    expect(moved.next.library.bram!.sheet).toEqual({ ...other, syncedAt: expect.any(Number) })
    expect(run(held(), P1, 'pc-link-sheet', { sheet: { name: 'No id' } }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(held(), P1, 'pc-link-sheet', { sheet: SHEET, hp: { max: 0 } }).error).toMatchObject({ code: 'invalid-command' })
    for (const action of ['pc-link-sheet', 'pc-sync-sheet', 'pc-unlink-sheet']) {
      expect(run(start, DM, action, { sheet: SHEET, sheetId: SHEET.id }).error).toMatchObject({ code: 'unauthorized' })
    }
  })

  it('a sync moves the speed and leaves the DM’s table speed alone, and only the DM sets or clears that', () => {
    const { run } = harness()
    const slowed = run(linked(), DM, 'update', { id: 't1', speedOverride: 15 }).next
    const { error, next } = run(slowed, P1, 'pc-sync-sheet', { sheetId: SHEET.id, speed: 35 })
    expect(error).toBeUndefined()
    expect(next.library.bram).toMatchObject({ speed: 35 })
    expect(next.library.bram).not.toHaveProperty('speedOverride')
    expect(next.byScene[SCENE]!.t1).toMatchObject({ speed: 35, speedOverride: 15 })
    expect(speedOf(next.byScene[SCENE]!.t1!)).toBe(15)
    // An edit of the type does not reach it either.
    expect(run(next, DM, 'library-upsert', { id: 'bram', speed: 40 }).next.byScene[SCENE]!.t1).toMatchObject({ speed: 40, speedOverride: 15 })

    const mine: TokensState = { ...next, byScene: { [SCENE]: { t1: { ...next.byScene[SCENE]!.t1!, ownerId: 'p-1' } } } }
    expect(run(mine, P1, 'update', { id: 't1', speedOverride: 90 }).error).toMatchObject({ code: 'unauthorized' })
    expect(run(mine, DM, 'update', { id: 't1', speedOverride: -5 }).error).toBeDefined()
    const cleared = run(mine, DM, 'update', { id: 't1', speedOverride: null }).next.byScene[SCENE]!.t1!
    expect(cleared).not.toHaveProperty('speedOverride')
    expect(speedOf(cleared)).toBe(35)
    expect(speedOf({})).toBe(30)
  })

  it('syncs only the sheet the character follows, and only the seat’s own character', () => {
    const { run } = harness()
    const { error, next } = run(linked(), P1, 'pc-sync-sheet', {
      sheetId: SHEET.id,
      hp: { current: 14, max: 22 },
      exhaustion: 2,
      classes: [{ name: 'Rogue', level: 4 }],
      level: 4,
      conditions: ['Blinded'],
      concentration: 'Hex',
    })
    expect(error).toBeUndefined()
    for (const subject of [next.library.bram!, next.byScene[SCENE]!.t1!]) {
      expect(subject).toMatchObject({ hp: { current: 14, max: 22 }, conditions: ['blinded'], concentration: 'Hex' })
      expect(subject.hp!.temp).toBeUndefined()
      expect(subject.sheet).toEqual({
        ...SHEET,
        exhaustion: 2,
        classes: [{ name: 'Rogue', level: 4 }],
        level: 4,
        conditions: ['blinded'],
        syncedAt: expect.any(Number),
      })
    }
    expect(run(linked(), P1, 'pc-sync-sheet', { sheetId: '999', hp: { max: 5 } }).error?.message.startsWith(SHEET_NOT_LINKED)).toBe(true)
    expect(run(held(), P1, 'pc-sync-sheet', { sheetId: SHEET.id }).error?.message.startsWith(SHEET_NOT_LINKED)).toBe(true)
    // Another seat has no character, so nothing of Borin's is within its reach.
    expect(run(linked(), P2, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { max: 5 } }).error?.message.startsWith(NO_OWN_PC)).toBe(true)
    for (const bad of [{ exhaustion: 11 }, { level: 0 }, { classes: 'Rogue' }, { concentration: 'x'.repeat(61) }, { deathSaves: { passed: 4, failed: 0 } }]) {
      expect(run(linked(), P1, 'pc-sync-sheet', { sheetId: SHEET.id, ...bad }).error, JSON.stringify(bad)).toMatchObject({ code: 'invalid-command' })
    }
  })

  it('writes nothing when the sync changes nothing', () => {
    const { run } = harness()
    const state = linked()
    const { error, next } = run(state, P1, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { current: 20, max: 22, temp: 5 } })
    expect(error).toBeUndefined()
    expect(next).toBe(state)
    // A token the DM hurt at the table is brought back to the sheet's word, so that is a write.
    const hurt = { ...state, byScene: { [SCENE]: { t1: { ...state.byScene[SCENE]!.t1!, hp: { current: 3, max: 22, temp: 5 } } } } }
    expect(run(hurt, P1, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { current: 20, max: 22, temp: 5 } }).next.byScene[SCENE]!.t1!.hp).toEqual({ current: 20, max: 22, temp: 5 })
  })

  it('clears death saves above 0 hit points and concentration at 0', () => {
    const { run } = harness()
    const down = run(linked(), P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: 'Bless' }).next
    const at0 = run(down, P1, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { current: 0, max: 22 }, deathSaves: { passed: 1, failed: 2 } }).next
    expect(at0.library.bram!.concentration).toBeUndefined()
    expect(at0.byScene[SCENE]!.t1!.deathSaves).toEqual({ passed: 1, failed: 2 })
    const up = run(at0, P1, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { current: 4, max: 22 } }).next
    expect(up.library.bram!.deathSaves).toBeUndefined()
    expect(up.byScene[SCENE]!.t1!.deathSaves).toBeUndefined()
    // `null` ends either one by hand.
    const casting = run(up, P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: 'Hex' }).next
    expect(run(casting, P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: null }).next.library.bram!.concentration).toBeUndefined()
  })

  it('unlinks the character and its tokens; with nothing linked, writes nothing', () => {
    const { run } = harness()
    const { error, next } = run(linked(), P1, 'pc-unlink-sheet')
    expect(error).toBeUndefined()
    expect(next.library.bram!.sheet).toBeUndefined()
    expect(next.byScene[SCENE]!.t1!.sheet).toBeUndefined()
    expect(run(next, P1, 'pc-unlink-sheet').next).toBe(next)
    expect(run(start, P2, 'pc-unlink-sheet').error?.message.startsWith(NO_OWN_PC)).toBe(true)
  })

  it('a token placed from a linked character follows the same sheet; a DM edit keeps the link', () => {
    const { run } = harness()
    const state = linked()
    // On another scene: a character stands on a scene once.
    const placedNow = run(state, DM, 'place', { sceneId: 'scene-b', defId: 'bram', x: 4.5, y: 4.5 }).next
    const fresh = Object.values(placedNow.byScene['scene-b']!)[0]!
    expect(fresh).toMatchObject({ sheet: SHEET, hp: { current: 20, max: 22, temp: 5 } })
    const edited = run(state, DM, 'library-upsert', { id: 'bram', ring: '#ff0000', sheet: { name: 'Forged', id: '1' } }).next
    expect(edited.library.bram!.sheet).toEqual(state.library.bram!.sheet)
    expect(edited.library.bram!.sheet).toMatchObject(SHEET)
    // A DM's pool edit that does not name temporary hit points leaves them.
    expect(run(state, DM, 'update', { id: 't1', hp: { current: 9, max: 22 } }).next.byScene[SCENE]!.t1!.hp).toEqual({ current: 9, max: 22, temp: 5 })
  })

  it('hides temporary hit points and death saves with hp; concentration, conditions and class stay seen', () => {
    const { run, module } = harness()
    const saves = run(linked(), P1, 'pc-sync-sheet', {
      sheetId: SHEET.id,
      hp: { current: 0, max: 22, temp: 5 },
      deathSaves: { passed: 1, failed: 0 },
      level: 3,
      conditions: ['prone'],
    }).next
    const state = run(saves, P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: 'Hex' }).next
    const seen = module.redact!(state, P2)
    for (const subject of [seen.library.bram!, seen.byScene[SCENE]!.t1!]) {
      expect(subject.hp).toBeUndefined()
      expect(subject.deathSaves).toBeUndefined()
      expect(subject).toMatchObject({ concentration: 'Hex', conditions: ['prone'], sheet: { level: 3 } })
    }
    const own = module.redact!(state, P1)
    expect(own.byScene[SCENE]!.t1).toMatchObject({ hp: { current: 0, max: 22, temp: 5 }, deathSaves: { passed: 1, failed: 0 } })
  })

  it('the DM clears a character’s concentration everywhere it shows; a player cannot', () => {
    const { run } = harness()
    const casting = run(linked(), P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: 'Hex' }).next
    const { error, next } = run(casting, DM, 'clear-concentration', { defId: 'bram' })
    expect(error).toBeUndefined()
    expect(next.library.bram!.concentration).toBeUndefined()
    expect(next.byScene[SCENE]!.t1!.concentration).toBeUndefined()
    expect(run(next, DM, 'clear-concentration', { defId: 'bram' }).next).toBe(next)
    expect(run(casting, DM, 'clear-concentration', { defId: 'nobody' }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(casting, P1, 'clear-concentration', { defId: 'bram' }).error).toMatchObject({ code: 'unauthorized' })
  })

  it('reads state saved before the move: no sheet on the character, an old sheet on a token', () => {
    const { run, module } = harness()
    const old: TokensState = {
      library: { bram: { ...free, ownerIdentityId: 'p-1', ownerName: 'Borin' } },
      byScene: { [SCENE]: { t1: { ...placed(free, 't1'), ownerId: 'p-1', sheet: { name: 'Thalia' }, hp: { current: 5, max: 10 } } } },
    }
    expect(module.redact!(old, P1).byScene[SCENE]!.t1!.sheet).toEqual({ name: 'Thalia' })
    expect(run(old, P1, 'update', { id: 't1', name: 'Bram' }).next.byScene[SCENE]!.t1!.sheet).toEqual({ name: 'Thalia' })
    // The character has no sheet of its own, so a link goes straight on, and reaches the token.
    const relinked = run(old, P1, 'pc-link-sheet', { sheet: SHEET }).next
    expect(relinked.byScene[SCENE]!.t1!.sheet).toEqual({ ...SHEET, syncedAt: expect.any(Number) })
    expect(run(old, P1, 'pc-sync-sheet', { sheetId: '12345' }).error?.message.startsWith(SHEET_NOT_LINKED)).toBe(true)
  })

  /** Linked, at 0 hit points with 5 temporary, death saves 1/1 and concentrating on Hex. */
  const downAndCasting = () => {
    const { run } = harness()
    const down = run(linked(), P1, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { current: 0, max: 22, temp: 5 }, deathSaves: { passed: 1, failed: 1 } }).next
    return run(down, P1, 'pc-sync-sheet', { sheetId: SHEET.id, concentration: 'Hex' }).next
  }

  it('unlinking ends death saves and concentration with the link, and keeps temporary hit points', () => {
    const { run } = harness()
    const state = downAndCasting()
    expect(state.byScene[SCENE]!.t1).toMatchObject({ deathSaves: { passed: 1, failed: 1 }, concentration: 'Hex' })
    const { error, next } = run(state, P1, 'pc-unlink-sheet')
    expect(error).toBeUndefined()
    for (const subject of [next.library.bram!, next.byScene[SCENE]!.t1!]) {
      expect(subject.sheet).toBeUndefined()
      expect(subject.deathSaves).toBeUndefined()
      expect(subject.concentration).toBeUndefined()
      expect(subject.hp).toEqual({ current: 0, max: 22, temp: 5 })
    }
  })

  it('a move to another sheet leaves the old sheet’s death saves and concentration behind', () => {
    const { run } = harness()
    const state = downAndCasting()
    const moved = run(state, P1, 'pc-link-sheet', { sheet: { name: 'Grum', id: '999' }, replace: true }).next
    for (const subject of [moved.library.bram!, moved.byScene[SCENE]!.t1!]) {
      expect(subject.deathSaves).toBeUndefined()
      expect(subject.concentration).toBeUndefined()
    }
    // Linking the same sheet again is no move: they stay.
    const again = run(state, P1, 'pc-link-sheet', { sheet: SHEET }).next
    expect(again.byScene[SCENE]!.t1).toMatchObject({ deathSaves: { passed: 1, failed: 1 }, concentration: 'Hex' })
  })

  it('healing, a DM pool edit and a DM library edit above 0 hit points end the death saves', () => {
    const { run } = harness()
    const state = downAndCasting()
    const saves = { passed: 1, failed: 1 }
    expect(run(state, DM, 'heal', { targets: ['t1'], amount: 3 }).next.byScene[SCENE]!.t1!.deathSaves).toBeUndefined()
    expect(run(state, DM, 'update', { id: 't1', hp: { current: 5, max: 22 } }).next.byScene[SCENE]!.t1!.deathSaves).toBeUndefined()
    expect(run(state, DM, 'update', { id: 't1', hp: { current: 0, max: 22 } }).next.byScene[SCENE]!.t1!.deathSaves).toEqual(saves)
    const upsert = run(state, DM, 'library-upsert', { id: 'bram', hp: { current: 6, max: 30 } }).next
    expect(upsert.library.bram!.deathSaves).toBeUndefined()
    // The bigger pool lifts the placed token to 8 of 30, so its saves end too.
    expect(upsert.byScene[SCENE]!.t1!.hp).toEqual({ current: 8, max: 30, temp: 5 })
    expect(upsert.byScene[SCENE]!.t1!.deathSaves).toBeUndefined()
    expect(run(state, DM, 'library-upsert', { id: 'bram', ring: '#ff0000' }).next.library.bram!.deathSaves).toEqual(saves)
    expect(run(state, DM, 'library-upsert', { id: 'bram', hp: { current: 0, max: 22 } }).next.library.bram!.deathSaves).toEqual(saves)
  })

  it('a DM library pool edit that does not name temporary hit points leaves them', () => {
    const { run } = harness()
    const state = linked()
    expect(run(state, DM, 'library-upsert', { id: 'bram', hp: { current: 9, max: 22 } }).next.library.bram!.hp).toEqual({ current: 9, max: 22, temp: 5 })
    expect(run(state, DM, 'library-upsert', { id: 'bram', hp: { current: 9, max: 22, temp: 0 } }).next.library.bram!.hp).toEqual({ current: 9, max: 22 })
    expect(run(state, DM, 'library-upsert', { id: 'bram', hp: { current: 9, max: 22, temp: 2 } }).next.library.bram!.hp).toEqual({ current: 9, max: 22, temp: 2 })
  })

  it('stamps the time of the link and of each sync that writes, never a time the client sends', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      const { run } = harness()
      const state = run(held(), P1, 'pc-link-sheet', { sheet: { ...SHEET, syncedAt: 5 } }).next
      expect(state.library.bram!.sheet!.syncedAt).toBe(1_000)
      expect(state.byScene[SCENE]!.t1!.sheet!.syncedAt).toBe(1_000)
      now.mockReturnValue(2_000)
      const synced = run(state, P1, 'pc-sync-sheet', { sheetId: SHEET.id, ac: 14 }).next
      expect(synced.library.bram!.sheet!.syncedAt).toBe(2_000)
      expect(synced.byScene[SCENE]!.t1!.sheet!.syncedAt).toBe(2_000)
      now.mockReturnValue(3_000)
      // Nothing changed: nothing written, not even the time.
      expect(run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, ac: 14 }).next).toBe(synced)
      expect(run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, syncedAt: 9 }).next).toBe(synced)
      // A link saved before the stamp existed syncs as before and gains one when it writes.
      const strip = <T extends TokenDef>(s: T): T => ({ ...s, sheet: { ...s.sheet! } })
      const old: TokensState = {
        ...synced,
        library: { bram: strip(synced.library.bram!) },
        byScene: { [SCENE]: { t1: strip(synced.byScene[SCENE]!.t1!) } },
      }
      delete old.library.bram!.sheet!.syncedAt
      delete old.byScene[SCENE]!.t1!.sheet!.syncedAt
      expect(run(old, P1, 'pc-sync-sheet', { sheetId: SHEET.id, ac: 14 }).next).toBe(old)
      expect(run(old, P1, 'pc-sync-sheet', { sheetId: SHEET.id, ac: 13 }).next.library.bram!.sheet!.syncedAt).toBe(3_000)
    } finally {
      now.mockRestore()
    }
  })

  it('keeps the sheet’s own condition set beside the token’s live one', () => {
    const { run } = harness()
    const state = run(held(), P1, 'pc-link-sheet', { sheet: SHEET, conditions: ['Poisoned', 'Hexed'] }).next
    expect(state.library.bram!.sheet!.conditions).toEqual(['poisoned'])
    expect(state.byScene[SCENE]!.t1!.conditions).toEqual(['poisoned'])
    // The DM's own condition goes on the token only; the sheet's record says what the sheet said.
    const dmSet = run(state, DM, 'set-condition', { targets: ['t1'], name: 'prone', on: true }).next
    expect(dmSet.byScene[SCENE]!.t1!.conditions).toEqual(['poisoned', 'prone'])
    expect(dmSet.byScene[SCENE]!.t1!.sheet!.conditions).toEqual(['poisoned'])
    const synced = run(dmSet, P1, 'pc-sync-sheet', { sheetId: SHEET.id, conditions: ['BLINDED'] }).next
    expect(synced.library.bram!.sheet!.conditions).toEqual(['blinded'])
    expect(synced.byScene[SCENE]!.t1!.conditions).toEqual(['blinded'])
    // A sync or a relink of the same sheet that does not speak of conditions keeps the record.
    expect(run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, ac: 12 }).next.library.bram!.sheet!.conditions).toEqual(['blinded'])
    expect(run(synced, P1, 'pc-link-sheet', { sheet: SHEET }).next.library.bram!.sheet!.conditions).toEqual(['blinded'])
    expect(run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, conditions: [] }).next.library.bram!.sheet!.conditions).toEqual([])
    // Another sheet starts with its own record, and unlinking drops it with the link.
    expect(run(synced, P1, 'pc-link-sheet', { sheet: { name: 'Grum', id: '999' }, replace: true }).next.library.bram!.sheet!.conditions).toBeUndefined()
    expect(run(synced, P1, 'pc-unlink-sheet').next.library.bram!.sheet).toBeUndefined()
  })

  it('hides temporary hit points and death saves under each showHp setting', () => {
    const { run, module } = harness()
    const state = downAndCasting()
    const hp = { current: 0, max: 22, temp: 5 }
    const deathSaves = { passed: 1, failed: 1 }
    for (const showHp of [undefined, 'dm', 'owner', 'all'] as const) {
      const shown = showHp ? run(state, DM, 'library-upsert', { id: 'bram', showHp }).next : state
      const other = module.redact!(shown, P2)
      const own = module.redact!(shown, P1)
      for (const [seen, mine] of [
        [other.library.bram!, own.library.bram!],
        [other.byScene[SCENE]!.t1!, own.byScene[SCENE]!.t1!],
      ] as const) {
        if (showHp === 'all') expect(seen, String(showHp)).toMatchObject({ hp, deathSaves })
        else {
          expect(seen.hp, String(showHp)).toBeUndefined()
          expect(seen.deathSaves, String(showHp)).toBeUndefined()
        }
        expect(mine, String(showHp)).toMatchObject({ hp, deathSaves })
        expect(seen.concentration).toBe('Hex')
      }
      expect(module.redact!(shown, DM).byScene[SCENE]!.t1).toMatchObject({ hp, deathSaves })
    }
  })

  it('a second seat with its own character cannot reach the first seat’s', () => {
    const { run } = harness()
    const GRUM = { name: 'Grum', id: '999' }
    const both = run(linked(), P2, 'pc-link-sheet', { sheet: GRUM }).next
    const grum = () => Object.values(both.library).find((d) => d.ownerIdentityId === 'p-2')!
    expect(grum().sheet).toMatchObject(GRUM)
    const syncing = run(both, P2, 'pc-sync-sheet', { sheetId: SHEET.id, hp: { max: 5 } })
    expect(syncing.error?.message.startsWith(SHEET_NOT_LINKED)).toBe(true)
    expect(syncing.next).toBe(both)
    const taking = run(both, P2, 'pc-link-sheet', { sheet: SHEET, hp: { max: 5 } })
    expect(taking.error?.message.startsWith(PC_OTHER_SHEET)).toBe(true)
    expect(taking.next).toBe(both)
    // With replace, the second seat's own character moves; the first seat's is untouched.
    const replaced = run(both, P2, 'pc-link-sheet', { sheet: SHEET, hp: { max: 5 }, replace: true }).next
    expect(replaced.library[grum().id]).toMatchObject({ sheet: SHEET, hp: { current: 5, max: 5 } })
    expect(replaced.library.bram).toBe(both.library.bram)
    expect(replaced.byScene[SCENE]!.t1).toBe(both.byScene[SCENE]!.t1)
    const unlinked = run(both, P2, 'pc-unlink-sheet').next
    expect(unlinked.library[grum().id]!.sheet).toBeUndefined()
    expect(unlinked.library.bram).toBe(both.library.bram)
    expect(run(both, P2, 'pc-update', { name: 'Not Thalia' }).next.library.bram).toBe(both.library.bram)
  })

  describe('death saves', () => {
    const HP = { current: 0, max: 22 }
    /** The seat's character at 0 on the table, by the DM's hand: the token alone, as Damage leaves it. */
    const fallen = () => harness().run(held(), DM, 'update', { id: 't1', hp: HP }).next
    /** The server's own word after a roll, which no seat can send. */
    const count = (s: TokensState, total: number, nat?: 20 | 1) => {
      const { module, run } = harness()
      expect(run(s, P1, 'count-death-save', { identityId: P1.identityId, total, nat }).error).toMatchObject({ code: 'unauthorized' })
      let next = s
      const ctx = { campaignId: 'c-1', sessionId: 's-1', activeSceneId: SCENE, sender: P1, players: ROSTER, state: s, setState: (n: TokensState) => void (next = n), broadcast: () => {} }
      expect(module.handler('count-death-save', { identityId: P1.identityId, total, nat }, ctx)).toBeUndefined()
      return next
    }
    const saves = (s: TokensState) => s.byScene[SCENE]!.t1!.deathSaves

    it('counts 10 as a pass, 9 as a fail, a natural 1 as two fails, three at most', () => {
      expect(countSave(undefined, 10, undefined)).toEqual({ passed: 1, failed: 0 })
      expect(countSave({ passed: 1, failed: 0 }, 9, undefined)).toEqual({ passed: 1, failed: 1 })
      expect(countSave({ passed: 1, failed: 0 }, 1, 1)).toEqual({ passed: 1, failed: 2 })
      expect(countSave({ passed: 0, failed: 2 }, 13, 1)).toEqual({ passed: 0, failed: 3 })
      expect(countSave({ passed: 2, failed: 2 }, 20, 20)).toBeNull()
    })

    it('goes on the token that is at 0, and stops once stable or dead', () => {
      let s = count(fallen(), 12)
      expect(saves(s)).toEqual({ passed: 1, failed: 0 })
      s = count(count(s, 1, 1), 4)
      expect(saves(s)).toEqual({ passed: 1, failed: 3 })
      expect(count(s, 15)).toBe(s)
      const up = held()
      expect(count(up, 12)).toBe(up)
    })

    it('a natural 20 is back up at 1, but a linked sheet owns its hit points', () => {
      const up = count(count(fallen(), 4), 20, 20)
      expect(up.byScene[SCENE]!.t1!.hp).toEqual({ current: 1, max: 22 })
      expect(saves(up)).toBeUndefined()
      const linked = harness().run(harness().run(held(), P1, 'pc-link-sheet', { sheet: SHEET, hp: HP }).next, P1, 'pc-sync-sheet', { sheetId: SHEET.id, deathSaves: { passed: 1, failed: 2 } }).next
      const told = count(linked, 20, 20)
      expect(told.byScene[SCENE]!.t1).toMatchObject({ hp: HP, deathSaves: { passed: 0, failed: 0 } })
      expect(told.library.bram).toMatchObject({ hp: HP, deathSaves: { passed: 0, failed: 0 } })
    })

    it('are set by the DM or the character’s own player, at 0 hit points only, and cleared by healing', () => {
      const { run } = harness()
      const s = fallen()
      const dots = { id: 't1', passed: 2, failed: 1 }
      for (const who of [DM, P1]) expect(saves(run(s, who, 'set-death-saves', dots).next)).toEqual({ passed: 2, failed: 1 })
      expect(run(s, P2, 'set-death-saves', dots).error).toMatchObject({ code: 'unauthorized' })
      expect(run(s, DM, 'set-death-saves', { ...dots, passed: 4 }).error).toBeDefined()
      expect(run(held(), DM, 'set-death-saves', dots).error).toBeDefined()
      const healed = run(run(s, P1, 'set-death-saves', dots).next, DM, 'heal', { targets: ['t1'], amount: 3 }).next
      expect(saves(healed)).toBeUndefined()
    })

    it('two monsters of one row are counted apart', () => {
      const { run } = harness()
      const goblin = { ...fallen().byScene[SCENE]!.t1!, kind: 'monster' as const, ownerId: null, defId: 'gob' }
      const row = { ...goblin, id: 'gob', ownerIdentityId: undefined } as unknown as TokenDef
      const s: TokensState = { library: { gob: row }, byScene: { [SCENE]: { g1: { ...goblin, id: 'g1' }, g2: { ...goblin, id: 'g2' } } } }
      const next = run(s, DM, 'set-death-saves', { id: 'g1', passed: 0, failed: 2 }).next
      expect(next.byScene[SCENE]!.g1!.deathSaves).toEqual({ passed: 0, failed: 2 })
      expect(next.byScene[SCENE]!.g2!.deathSaves).toBeUndefined()
      expect(next.library.gob!.deathSaves).toBeUndefined()
    })
  })

  describe('the sheet’s numbers (stats) and the bonuses seen in rolls', () => {
    const STATS = {
      abilities: { str: { score: 10, mod: 0 }, dex: { score: 18, mod: 4 } },
      proficiency: 3,
      spellcasting: [{ name: 'Wizard', dc: 15, attack: 7 }],
    }
    const withStats = () => harness().run(held(), P1, 'pc-link-sheet', { sheet: { ...SHEET, stats: STATS } }).next

    it('links abilities, proficiency and spell numbers, each bad part dropped on its own', () => {
      const { run } = harness()
      expect(withStats().library.bram!.sheet!.stats).toEqual(STATS)
      expect(withStats().byScene[SCENE]!.t1!.sheet!.stats).toEqual(STATS)
      const half = run(held(), P1, 'pc-link-sheet', {
        sheet: { ...SHEET, stats: { abilities: { str: { score: 40, mod: 0 } }, proficiency: 3, spellcasting: 'x' } },
      })
      expect(half.error).toBeUndefined()
      expect(half.next.library.bram!.sheet!.stats).toEqual({ proficiency: 3 })
      const none = run(held(), P1, 'pc-link-sheet', { sheet: { ...SHEET, stats: { proficiency: 9, seen: { initiative: 3 } } } })
      expect(none.next.library.bram!.sheet!.stats).toBeUndefined()
    })

    it('syncs a part given and leaves the others; a bad part changes nothing and writes nothing', () => {
      const { run } = harness()
      const synced = run(withStats(), P1, 'pc-sync-sheet', { sheetId: SHEET.id, stats: { proficiency: 4 } }).next
      expect(synced.library.bram!.sheet!.stats).toEqual({ ...STATS, proficiency: 4 })
      const bad = run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, stats: { proficiency: 'x', spellcasting: [{ name: '' }] } })
      expect(bad.error).toBeUndefined()
      expect(bad.next).toBe(synced)
      expect(run(synced, P1, 'pc-sync-sheet', { sheetId: SHEET.id, stats: { proficiency: 4 } }).next).toBe(synced)
    })

    it('merges seen bonuses one roll at a time, keeps them on a relink of the same sheet, drops them on another', () => {
      const { run } = harness()
      let s = withStats()
      s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { skill: { name: ' Stealth ', bonus: 7 } } }).next
      s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { save: { ability: 'dex', bonus: 7 } } }).next
      s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { initiative: 4 } }).next
      const seen = { skills: { stealth: 7 }, saves: { dex: 7 }, initiative: 4 }
      expect(s.library.bram!.sheet!.stats).toEqual({ ...STATS, seen })
      expect(s.byScene[SCENE]!.t1!.sheet!.stats!.seen).toEqual(seen)
      expect(run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { save: { ability: 'luck', bonus: 1 } } }).next).toBe(s)
      expect(run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { initiative: 99 } }).next).toBe(s)
      const relinked = run(s, P1, 'pc-link-sheet', { sheet: { ...SHEET, stats: { proficiency: 4 } } }).next
      expect(relinked.library.bram!.sheet!.stats).toEqual({ proficiency: 4, seen })
      const other = run(s, P1, 'pc-link-sheet', { sheet: { name: 'Grum', id: '999' }, replace: true }).next
      expect(other.library.bram!.sheet!.stats).toBeUndefined()
    })

    it('keeps at most 30 seen skills', () => {
      const { run } = harness()
      let s = withStats()
      for (let i = 0; i < 31; i++) s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { skill: { name: `skill ${i}`, bonus: 1 } } }).next
      expect(Object.keys(s.library.bram!.sheet!.stats!.seen!.skills!)).toHaveLength(30)
    })

    it('remembers an ability check and a skill’s proficiency word, a bad word dropped on its own', () => {
      const { run } = harness()
      const sync = (s: TokensState, seen: unknown) => run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen }).next
      let s = sync(withStats(), { check: { ability: 'dex', bonus: 5 } })
      s = sync(s, { skill: { name: 'Stealth', bonus: 10, proficiency: 'Expertise' } })
      s = sync(s, { skill: { name: 'Arcana', bonus: 2, proficiency: 7 } })
      expect(s.library.bram!.sheet!.stats!.seen).toEqual({ checks: { dex: 5 }, skills: { stealth: 10, arcana: 2 }, proficiencies: { stealth: 'Expertise' } })
      expect(sync(s, { check: { ability: 'luck', bonus: 1 } })).toBe(s)
    })

    describe('a bonus the player typed (pc-set-bonus)', () => {
      it('is kept on the character, sheet or none, until a roll from the sheet shows the same one', () => {
        const { run } = harness()
        const bare = run(held(), P1, 'pc-set-bonus', { key: 'skill:sleightofhand', bonus: 4 }).next
        expect(bare.library.bram!.bonuses).toEqual({ 'skill:sleightofhand': 4 })
        expect(bare.byScene[SCENE]!.t1!.bonuses).toEqual({ 'skill:sleightofhand': 4 })

        let s = run(withStats(), P1, 'pc-set-bonus', { key: 'skill:sleightofhand', bonus: 4 }).next
        s = run(s, P1, 'pc-set-bonus', { key: 'save:dex', bonus: -1 }).next
        expect(run(s, P1, 'pc-set-bonus', { key: 'save:dex', bonus: -1 }).next).toBe(s)
        s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { skill: { name: 'Stealth', bonus: 7 } } }).next
        expect(Object.keys(s.library.bram!.bonuses!)).toHaveLength(2)
        s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { skill: { name: 'Sleight of Hand', bonus: 7 } } }).next
        expect(s.library.bram!.bonuses).toEqual({ 'save:dex': -1 })
        // Typed again after the roll, it is the newer one; the same roll again takes it back.
        s = run(s, P1, 'pc-set-bonus', { key: 'skill:sleightofhand', bonus: 9 }).next
        s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { skill: { name: 'Sleight of Hand', bonus: 7 } } }).next
        s = run(s, P1, 'pc-sync-sheet', { sheetId: SHEET.id, seen: { save: { ability: 'dex', bonus: 6 } } }).next
        expect(s.library.bram!.bonuses).toBeUndefined()
      })

      it('is a check, a skill, a save or initiative in -40..40, and the seat’s own character’s', () => {
        const { run } = harness()
        const s = held()
        for (const bad of [{ key: 'luck', bonus: 1 }, { key: 'save:luck', bonus: 1 }, { key: 'skill:', bonus: 1 }, { key: 'skill:__proto__', bonus: 1 }, { key: 'initiative', bonus: 41 }, { key: 'initiative' }]) {
          expect(run(s, P1, 'pc-set-bonus', bad).error, JSON.stringify(bad)).toBeDefined()
        }
        expect(run(s, P1, 'pc-set-bonus', { key: 'initiative', bonus: 3 }).error).toBeUndefined()
        expect(run(s, P2, 'pc-set-bonus', { key: 'initiative', bonus: 3 }).error).toBeDefined()
      })

      it('goes to the DM and the character’s own seat only, and survives a DM’s library edit', () => {
        const { run, module } = harness()
        let s = run(held(), P1, 'pc-set-bonus', { key: 'check:str', bonus: 2 }).next
        s = run(s, DM, 'library-upsert', { id: 'bram', ring: '#ff0000' }).next
        for (const viewer of [DM, P1]) {
          expect(module.redact!(s, viewer).library.bram!.bonuses).toEqual({ 'check:str': 2 })
          expect(module.redact!(s, viewer).byScene[SCENE]!.t1!.bonuses).toEqual({ 'check:str': 2 })
        }
        expect(module.redact!(s, P2).library.bram!.bonuses).toBeUndefined()
        expect(module.redact!(s, P2).byScene[SCENE]!.t1!.bonuses).toBeUndefined()
      })
    })

    it('sends the numbers to the DM and the character’s own seat only', () => {
      const { module } = harness()
      const s = withStats()
      expect(module.redact!(s, DM).library.bram!.sheet!.stats).toEqual(STATS)
      expect(module.redact!(s, P1).library.bram!.sheet!.stats).toEqual(STATS)
      expect(module.redact!(s, P1).byScene[SCENE]!.t1!.sheet!.stats).toEqual(STATS)
      const third = module.redact!(s, P2)
      expect(third.library.bram!.sheet).toMatchObject({ name: SHEET.name, id: SHEET.id })
      expect(third.library.bram!.sheet!.stats).toBeUndefined()
      expect(third.byScene[SCENE]!.t1!.sheet!.stats).toBeUndefined()
      expect(s.library.bram!.sheet!.stats).toEqual(STATS)
    })
  })
})

describe('putting a character on the map (finishing pass 12.1)', () => {
  /** A started table whose map is rock everywhere but `ground`; state is read back as written, as the registry does. */
  function live(ground: (x: number, y: number) => boolean = () => true, started = true) {
    const table: TableFlags = { paused: false, movementLocked: false, started, playersMakePcs: true, lobbyShowsScene: false, speedLimit: false }
    const scene: SceneVision = {
      roomAt: () => null,
      known: () => true,
      walkRefusal: (_t, to) => (ground(to.x, to.y) ? null : `${SOLID_GROUND}: that space cannot be occupied`),
    }
    const module = buildTokens(() => scene, undefined, undefined, () => table)
    return (state: TokensState, sender: Viewer, action: string, payload: unknown = {}) => {
      let next = state
      const error = module.handler(action, payload, {
        campaignId: 'c-1',
        sessionId: 's-1',
        activeSceneId: SCENE,
        sender,
        players: ROSTER,
        get state() {
          return next
        },
        setState: (s) => {
          next = s
        },
        broadcast: () => {},
      })
      return { error, next }
    }
  }
  const cora = pc('cora', { ownerIdentityId: 'p-2', ownerName: 'Cass' })
  const tokensOf = (s: TokensState, defId: string) => Object.values(s.byScene[SCENE] ?? {}).filter((t) => t.defId === defId)

  it('puts it beside the party, on free ground', () => {
    const run = live()
    const party = { ...start, library: { ...start.library, cora } }
    const { error, next } = run(party, DM, 'place-pc', { defId: 'cora' })
    expect(error).toBeUndefined()
    const [token] = tokensOf(next, 'cora')
    expect(token).toMatchObject({ ownerId: 'p-2' })
    expect(Math.max(Math.abs(token!.x - 1.5), Math.abs(token!.y - 1.5))).toBe(1)
  })

  it('with nobody on the map, puts it in the party start area, skipping rock', () => {
    const run = live((x) => x > 6)
    const empty: TokensState = { library: { cora }, byScene: {}, partyStart: { [SCENE]: { x0: 4, y0: 4, x1: 6, y1: 6 } } }
    const [token] = tokensOf(run(empty, DM, 'place-pc', { defId: 'cora' }).next, 'cora')
    expect(token).toMatchObject({ x: 6.5 })
    expect(token!.y).toBeGreaterThanOrEqual(4.5)
    expect(token!.y).toBeLessThanOrEqual(6.5)
  })

  it('refuses, saying why, when there is no ground to stand on, when it is already on the map, and to a player', () => {
    const empty: TokensState = { library: { cora }, byScene: {}, partyStart: { [SCENE]: { x0: 0, y0: 0, x1: 2, y1: 2 } } }
    const nowhere = live(() => false)(empty, DM, 'place-pc', { defId: 'cora' })
    expect(nowhere.error?.message).toBe(`${NO_PC_SPOT} cora: There is no free ground near the party or its start for cora.`)
    expect(nowhere.next).toBe(empty)
    const run = live()
    const placed = run(empty, DM, 'place-pc', { defId: 'cora' }).next
    expect(run(placed, DM, 'place-pc', { defId: 'cora' }).error).toMatchObject({ code: 'invalid-command' })
    expect(run(start, DM, 'place-pc', { defId: 'nobody' }).error).toMatchObject({ code: 'invalid-command' })
    expect(harness().module.commands['place-pc']).toEqual(['dm'])
  })

  it('handed to a seat on a started table, joins the party; before Start, waits for it', () => {
    const party = { ...start, library: { ...start.library, cora: pc('cora') } }
    const handed = live()(party, DM, 'library-upsert', { id: 'cora', ownerIdentityId: 'p-2', ownerName: 'Cass' })
    expect(handed.error).toBeUndefined()
    expect(tokensOf(handed.next, 'cora')).toHaveLength(1)
    expect(tokensOf(handed.next, 'cora')[0]).toMatchObject({ ownerId: 'p-2' })
    // Editing it again does not put a second one down.
    const edited = live()(handed.next, DM, 'library-upsert', { id: 'cora', ring: '#ff0000' }).next
    expect(tokensOf(edited, 'cora')).toHaveLength(1)
    const waiting = live(() => true, false)(party, DM, 'library-upsert', { id: 'cora', ownerIdentityId: 'p-2', ownerName: 'Cass' })
    expect(tokensOf(waiting.next, 'cora')).toHaveLength(0)
  })
})
