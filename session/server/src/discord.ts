// The three questions sign-in asks Discord, behind one interface so tests answer them instead.
// Discord developer docs: OAuth2 (authorization code grant, token URL), User resource
// (`GET /users/@me`, `GET /users/@me/guilds/{guild.id}/member`, which needs the
// `guilds.members.read` scope), and Image Formatting (`avatars/{user_id}/{user_avatar}.png`).
// The access token is used for these calls and dropped: nothing of it is stored.

import type { DiscordConfig } from './config'

export interface DiscordUser {
  id: string
  /** The display name, else the username. */
  name: string
  /** A full image address; absent for an account with no picture. */
  avatar?: string
}

export interface DiscordApi {
  /** The authorization code Discord sent back, traded for an access token. Throws when Discord does not answer. */
  exchangeCode(code: string): Promise<string>
  user(accessToken: string): Promise<DiscordUser>
  /** The person's membership of that server; null when they are not a member. */
  member(accessToken: string, guildId: string): Promise<{ nick?: string } | null>
}

export const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize'
const TOKEN_URL = 'https://discord.com/api/oauth2/token'
const API = 'https://discord.com/api/v10'
const CDN = 'https://cdn.discordapp.com'
/** `identify` reads `/users/@me`; `guilds.members.read` reads the member route. */
export const DISCORD_SCOPES = 'identify guilds.members.read'
/** Long enough for a slow answer, short enough that a person waiting at the redirect is told. */
const TIMEOUT_MS = 10_000

/** The live Discord. `redirectUri` is read at the exchange, as the start route read it. */
export function createDiscordApi(config: DiscordConfig, redirectUri: () => string): DiscordApi {
  const get = async (accessToken: string, path: string): Promise<Response> =>
    fetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  return {
    async exchangeCode(code) {
      const response = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
        },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!response.ok) throw new Error(`Discord token exchange answered ${response.status}`)
      const body = (await response.json()) as { access_token?: unknown }
      if (typeof body.access_token !== 'string') throw new Error('Discord token exchange gave no access token')
      return body.access_token
    },
    async user(accessToken) {
      const response = await get(accessToken, '/users/@me')
      if (!response.ok) throw new Error(`Discord /users/@me answered ${response.status}`)
      const body = (await response.json()) as { id?: unknown; username?: unknown; global_name?: unknown; avatar?: unknown }
      if (typeof body.id !== 'string' || typeof body.username !== 'string') throw new Error('Discord /users/@me gave no user')
      const name = typeof body.global_name === 'string' && body.global_name ? body.global_name : body.username
      return {
        id: body.id,
        name,
        ...(typeof body.avatar === 'string' && body.avatar ? { avatar: `${CDN}/avatars/${body.id}/${body.avatar}.png?size=128` } : {}),
      }
    },
    async member(accessToken, guildId) {
      const response = await get(accessToken, `/users/@me/guilds/${encodeURIComponent(guildId)}/member`)
      // Unknown Member (10007) comes back as a 404: not in that server.
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`Discord guild member answered ${response.status}`)
      const body = (await response.json()) as { nick?: unknown }
      return typeof body.nick === 'string' && body.nick ? { nick: body.nick } : {}
    },
  }
}
