// What happened to the table's connections, one JSON line each, for reading after a game: was a slow
// seat's link slow, its page stalled, or its tab hidden. SessionManager decides what a line says.

import { appendFile, rename, stat } from 'node:fs/promises'

const MAX_BYTES = 5 * 1024 * 1024

export class NetLog {
  /** Lines that could not be written. Only the first is said out loud. */
  errors = 0
  /** Writes run one after another behind this; nobody at the table waits for it. */
  private tail: Promise<void> = Promise.resolve()
  private size: number | null = null
  private readonly fullPath: string

  constructor(
    private readonly path: string,
    private readonly maxBytes = MAX_BYTES,
  ) {
    this.fullPath = path.replace(/\.jsonl$/, '.1.jsonl')
  }

  /** Returns at once and never throws. */
  write(line: Record<string, unknown>): void {
    const text = JSON.stringify(line) + '\n'
    this.tail = this.tail
      .then(() => this.append(text))
      .catch((error: unknown) => {
        this.errors += 1
        if (this.errors === 1) console.warn(`[net-log] not written: ${String(error)}`)
      })
  }

  /** Settles once every line handed over so far is written or given up. */
  flush(): Promise<void> {
    return this.tail
  }

  private async append(text: string): Promise<void> {
    this.size ??= await stat(this.path).then((s) => s.size, () => 0)
    const bytes = Buffer.byteLength(text)
    if (this.size > 0 && this.size + bytes > this.maxBytes) {
      // Replaces the one set aside before, so the two together never pass twice the limit.
      await rename(this.path, this.fullPath)
      this.size = 0
    }
    await appendFile(this.path, text)
    this.size += bytes
  }
}
