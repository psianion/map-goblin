import { describe, expect, it } from 'vitest'
import Sqlite from 'better-sqlite3'
import { migrate, openDb } from './db'
import { MIGRATIONS } from './migrations'
import { createCampaigns, createSessions, createSittings } from './stores'

describe('openDb', () => {
  it('opens with the pragmas set and the schema applied', () => {
    const db = openDb(':memory:')
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1)
    const versions = db.prepare<[], { version: number }>('SELECT version FROM migrations').all()
    expect(versions).toHaveLength(MIGRATIONS.length)
    db.close()
  })

  it('migrates idempotently', () => {
    const db = openDb(':memory:')
    expect(migrate(db)).toBe(0) // openDb already applied them
    expect(migrate(db)).toBe(0)
    db.close()
  })

  it('brings a database from before voice transcripts up to date, everything in it kept', () => {
    const db = new Sqlite(':memory:')
    db.pragma('foreign_keys = ON')
    db.exec('CREATE TABLE migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
    MIGRATIONS.slice(0, 17).forEach((sql, i) => {
      db.exec(sql)
      db.prepare('INSERT INTO migrations VALUES (?, 1)').run(i + 1)
    })
    db.exec(`
      INSERT INTO campaigns (goblin_campaign_id, name, channel_id, dm_channel_id, dm_discord_id, role_id, game_server_token, ddb_url, created_at)
        VALUES ('camp-1', 'Old Keep', 'c', 'd', 'dm', 'r', 'tok', 'https://www.dndbeyond.com/campaigns/1', 1);
      INSERT INTO sessions (goblin_session_id, campaign_id, invite_code, started_at) VALUES ('sess-1', 'camp-1', 'CODE', 5);
    `)

    expect(migrate(db)).toBe(MIGRATIONS.length - 17)
    expect(createCampaigns(db).byId('camp-1')).toMatchObject({
      name: 'Old Keep',
      serviceToken: 'tok',
      ddbUrl: 'https://www.dndbeyond.com/campaigns/1',
      transcript: false,
    })
    expect(createSessions(db).live()).toHaveLength(1)
    // The session from before can hold a sitting now.
    expect(createSittings(db).start('sess-1', 10)).toMatchObject({ id: 1, status: 'recording', speakers: {}, names: [] })
    db.close()
  })

  // A genuinely empty database, not one whose migrations table was dropped out from under a
  // schema that is still there: an ALTER TABLE migration is only re-runnable when the table
  // it alters has not already been altered.
  it('applies every migration exactly once on a fresh file', () => {
    const db = new Sqlite(':memory:')
    expect(migrate(db)).toBe(MIGRATIONS.length)
    expect(migrate(db)).toBe(0)
    db.close()
  })
})
