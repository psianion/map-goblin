// The voice transcript, put together: follow the DM into the call, then write it up. Undefined
// when no speech service is configured, and then nothing here runs at all.

import { createFollow, type Follow, type FollowDeps } from './follow'
import { createTranscriptJob, type TranscriptJobDeps } from './job'
import { createSpeech } from './speech'

export interface Transcripts extends Follow {
  /** Boot: the transcripts still owed from before the restart. */
  resume: () => Promise<void>
}

export interface TranscriptsDeps
  extends Omit<FollowDeps, 'onSittingOver' | 'door'>, Omit<TranscriptJobDeps, 'speech' | 'announce'> {
  announce: TranscriptJobDeps['announce']
  /** Called only when a service is configured: it is what loads the voice library. */
  openDoor: () => Promise<FollowDeps['door']>
}

export async function createTranscripts(url: string | undefined, deps: TranscriptsDeps): Promise<Transcripts | undefined> {
  if (!url) return undefined
  const job = createTranscriptJob({ ...deps, speech: createSpeech(url) })
  const follow = createFollow({ ...deps, door: await deps.openDoor(), onSittingOver: (id) => void job.run(id) })
  return { ...follow, resume: job.resume }
}
