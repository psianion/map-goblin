// The speech service, as the transcript job calls it: one sound file in, timed text out.

import type { Segment } from './transcript'

export interface Speech {
  /** True once the service answers and has its model. */
  ready: () => Promise<boolean>
  /** Rejects when the service cannot do it now; 'unreadable' when that file never will be. */
  transcribe: (ogg: Buffer) => Promise<Segment[] | 'unreadable'>
}

export function createSpeech(baseUrl: string): Speech {
  const url = (path: string): string => `${baseUrl.replace(/\/+$/, '')}${path}`
  return {
    ready: async () => {
      try {
        const response = await fetch(url('/health'), { signal: AbortSignal.timeout(5_000) })
        return response.ok && ((await response.json()) as { ready?: unknown }).ready === true
      } catch {
        return false
      }
    },
    transcribe: async (ogg) => {
      const response = await fetch(url('/transcribe'), {
        method: 'POST',
        headers: { 'content-type': 'audio/ogg' },
        body: new Uint8Array(ogg),
      })
      if (response.status >= 400 && response.status < 500) return 'unreadable'
      if (!response.ok) throw new Error(`speech service answered ${response.status}`)
      return ((await response.json()) as { segments: Segment[] }).segments
    },
  }
}
