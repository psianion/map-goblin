import { describe, expect, it } from 'vitest'
import { commandsToDeploy, deployedCommandIds, syncDiff } from './sync-commands'
import { registry, type Command, type Registry } from './command-registry'
import type { Env } from '../env'

const stub = (name: string, devOnly?: boolean): Command => ({
  data: { toJSON: () => ({ name }) },
  devOnly,
  authorize: () => {},
  execute: async () => {},
})

describe('commandsToDeploy', () => {
  const reg: Registry = { ping: stub('ping'), wip: stub('wip', true) }

  it('excludes dev-only commands by default', () => {
    expect(commandsToDeploy(reg, new Set()).map((c) => c.name)).toEqual(['ping'])
  })

  it('includes a dev-only command listed in DEV_FEATURES', () => {
    expect(commandsToDeploy(reg, new Set(['wip'])).map((c) => c.name)).toEqual(['ping', 'wip'])
  })

  it('deploys every real command declared in the registry', () => {
    expect(commandsToDeploy(registry, new Set()).map((c) => c.name)).toEqual(Object.keys(registry))
  })
})

describe('deployedCommandIds', () => {
  it("maps each deployed command's name to its id, from one read of the guild's commands", async () => {
    const asked: string[] = []
    const rest = {
      get: async (route: string) => {
        asked.push(route)
        return [
          { id: '111', name: 'session' },
          { id: '222', name: 'campaign' },
        ]
      },
    }
    const env = { DISCORD_APP_ID: '10000000000000001', DISCORD_GUILD_ID: '20000000000000002' } as Env
    const ids = await deployedCommandIds(env, rest as never)
    expect(ids).toEqual(new Map([['session', '111'], ['campaign', '222']]))
    expect(asked).toEqual(['/applications/10000000000000001/guilds/20000000000000002/commands'])
  })
})

describe('syncDiff', () => {
  it('reports added, removed and unchanged', () => {
    expect(syncDiff(['ping', 'map'], ['map', 'stale'])).toEqual({
      added: ['ping'],
      removed: ['stale'],
      unchanged: ['map'],
    })
  })
})
