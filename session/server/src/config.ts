// Config surface for @dnd/game-server.
// This file owns where things live; auth.ts owns what they mean. The admin pass is not
// here: it never touches disk in plaintext — auth.ts mints it on first run, prints it once
// and stores only its hash (see `ensureAdminPass`).

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type * as Protocol from '@dnd/core/src/shared/protocol'

/**
 * D3 forbids value imports from @dnd/core, so the server keeps its own copy of the
 * wire version. The annotation pins it to core's literal type: bump `PROTOCOL_VERSION`
 * in core and this line stops compiling, so the two cannot silently drift.
 */
export const PROTOCOL_VERSION: typeof Protocol.PROTOCOL_VERSION = 7

/** The close code of a superseded socket, pinned to core's the same way. */
export const SEAT_TAKEN_CLOSE_CODE: typeof Protocol.SEAT_TAKEN_CLOSE_CODE = 4001

/** The Discord bot's seat at a campaign. Named, so a second mint reuses it rather than
 * leaving a new permanent credential behind on every call. The roster marks it by this name. */
export const SERVICE_IDENTITY_NAME = 'Goblin Bot'

export interface Secrets {
  /** Signs session tokens (D6). Rotating it invalidates every token ever issued. */
  hmacSecret: string
}

export interface Config {
  port: number
  /**
   * A second listener that believes `X-Real-IP` (http.ts's `clientAddress`). Null = none,
   * which is the dev runner's case: its lanes are adjacent ports, and nothing trusted sits
   * in front of them. docker-compose.yml sets it, and only its own nginx can reach it.
   */
  trustedPort: number | null
  /** Interface to bind. Empty = all interfaces (what the container needs); the dev runner
   * and the E2E harness set HOST=127.0.0.1 so local lanes are not LAN-visible. */
  host: string
  dbPath: string
  secretsPath: string
  secrets: Secrets
  /**
   * The Discord application players sign in through. Null = Discord sign-in is off, and the
   * table behaves as it did before it. It is also off while PUBLIC_TABLE_URL is unset, which
   * http.ts reads per request.
   */
  discord: DiscordConfig | null
}

export interface DiscordConfig {
  clientId: string
  clientSecret: string
}

export function loadConfig(): Config {
  const dataDir = resolve(process.env.GAME_SERVER_DATA ?? './data')
  const secretsPath = resolve(dataDir, 'secrets.json')
  return {
    port: Number(process.env.PORT ?? 8787),
    trustedPort: process.env.TRUSTED_PORT ? Number(process.env.TRUSTED_PORT) : null,
    host: process.env.HOST ?? '',
    dbPath: resolve(dataDir, 'game.db'),
    secretsPath,
    secrets: loadSecrets(secretsPath),
    discord: loadDiscord(),
  }
}

/** Both or neither: one without the other is a setup mistake, said at startup rather than at the first sign-in. */
function loadDiscord(): DiscordConfig | null {
  const clientId = process.env.DISCORD_CLIENT_ID?.trim() ?? ''
  const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim() ?? ''
  if (!clientId && !clientSecret) return null
  if (!clientSecret) throw new Error('DISCORD_CLIENT_ID is set but DISCORD_CLIENT_SECRET is missing; set both or neither')
  if (!clientId) throw new Error('DISCORD_CLIENT_SECRET is set but DISCORD_CLIENT_ID is missing; set both or neither')
  return { clientId, clientSecret }
}

/** Reads the persisted secrets, generating them on first run. */
function loadSecrets(path: string): Secrets {
  // A corrupt/unreadable file must throw rather than silently mint a new secret —
  // regenerating would invalidate every token this server has ever issued.
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as Secrets

  const secrets: Secrets = { hmacSecret: randomBytes(32).toString('hex') }
  mkdirSync(resolve(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(secrets, null, 2), { mode: 0o600 })
  return secrets
}
