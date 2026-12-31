import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../db/db'
import { createCampaigns, createSessions, createSittings } from '../db/stores'
import { fakeDoor } from './__fixtures__/fake-voice'
import { createTranscripts } from './transcripts'

const deps = () => {
  const db = openDb(':memory:')
  return {
    botData: 'unused',
    sittings: createSittings(db),
    sessions: createSessions(db),
    campaignById: createCampaigns(db).byId,
    announce: vi.fn(async () => undefined),
    openDoor: vi.fn(async () => fakeDoor().door),
    logger: { warn: vi.fn(), info: vi.fn() },
  }
}

describe('createTranscripts', () => {
  it('is nothing at all without a speech service: the voice library is never even loaded', async () => {
    const d = deps()
    expect(await createTranscripts(undefined, d)).toBeUndefined()
    expect(d.openDoor).not.toHaveBeenCalled()
  })

  it('opens the voice side when there is one', async () => {
    const d = deps()
    const transcripts = await createTranscripts('http://speech.test', d)
    expect(d.openDoor).toHaveBeenCalledOnce()
    await transcripts!.resume()
    expect(d.announce).not.toHaveBeenCalled()
  })
})
