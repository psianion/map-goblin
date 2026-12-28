// Schema is spec §2.4. Append-only: index N is version N+1, and a migration that has
// shipped is never edited — edit it and every existing database silently disagrees with
// every fresh one. Applied versions live in the `migrations` table (see db.ts).

export const MIGRATIONS: readonly string[] = [
  // 001 — initial schema.
  `
  CREATE TABLE campaigns (
    id         TEXT    PRIMARY KEY,
    name       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE maps (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT    NOT NULL REFERENCES campaigns(id),
    name        TEXT    NOT NULL,
    data        TEXT    NOT NULL,   -- JSON
    size_bytes  INTEGER NOT NULL,
    imported_at INTEGER NOT NULL
  );
  CREATE INDEX idx_maps_campaign ON maps(campaign_id);

  CREATE TABLE sessions (
    id              TEXT    PRIMARY KEY,
    campaign_id     TEXT    NOT NULL,
    invite_code     TEXT    NOT NULL UNIQUE,
    active_scene_id TEXT,
    active          INTEGER NOT NULL DEFAULT 1,
    created_at      INTEGER NOT NULL
  );
  -- Doubles as the campaign lookup index and as the one-active-session-per-campaign
  -- rule: a second active row for a campaign cannot be inserted at all, so the rule
  -- holds even if a future caller forgets to end the old session first.
  CREATE UNIQUE INDEX idx_sessions_active ON sessions(campaign_id) WHERE active = 1;

  CREATE TABLE identities (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    role        TEXT    NOT NULL,
    banned      INTEGER NOT NULL DEFAULT 0,
    last_seen   INTEGER
  );
  CREATE INDEX idx_identities_campaign ON identities(campaign_id);

  CREATE TABLE passes (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT,                -- null = server admin (D6)
    token_hash  TEXT    NOT NULL,
    expires_at  INTEGER              -- null = never expires
  );

  CREATE TABLE module_state (
    campaign_id TEXT NOT NULL,
    module      TEXT NOT NULL,
    state       TEXT NOT NULL,       -- JSON
    PRIMARY KEY (campaign_id, module)
  );
  `,

  // 002 — S2 §2.3.1 / D11: token portraits and anything else a module points an id at.
  // Blobs in SQLite for the same reason maps are: one file to back up, no orphaned
  // directory to keep in sync with the rows that reference it.
  `
  CREATE TABLE assets (
    id          TEXT    PRIMARY KEY,
    campaign_id TEXT    NOT NULL REFERENCES campaigns(id),
    mime        TEXT    NOT NULL,
    bytes       BLOB    NOT NULL,
    size        INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX idx_assets_campaign ON assets(campaign_id);
  `,

  // 003 — issue #47: Scene becomes a first-class entity instead of "a scene id is a map
  // id". A scene points at the map row it currently renders (`map_id`); re-publishing
  // repoints that column without touching `scenes.id`, which is the id fog/tokens/doors
  // module state and `sessions.active_scene_id` are keyed by — the fix for the orphaning
  // bug where a re-upload used to mint a fresh scene id and strand the old one's state.
  `
  CREATE TABLE scenes (
    id                 TEXT    PRIMARY KEY,
    campaign_id        TEXT    NOT NULL REFERENCES campaigns(id),
    map_id             TEXT    NOT NULL REFERENCES maps(id),
    name               TEXT    NOT NULL,
    sort_index         INTEGER NOT NULL,
    visible_to_players INTEGER NOT NULL DEFAULT 0,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  );
  CREATE INDEX idx_scenes_campaign ON scenes(campaign_id);
  -- A map row backs at most one scene — re-publishing moves a scene onto a fresh map
  -- row, it never shares one with another scene.
  CREATE UNIQUE INDEX idx_scenes_map ON scenes(map_id);

  -- Every map row that predates this table becomes a scene with the *same* id, so
  -- active_scene_id and every byScene key already on disk keep resolving to the
  -- same map without moving. Hidden by default (D5's visibility flag) — an existing
  -- table's maps were never "published to players" as a distinct step, so the safe
  -- default is the same one a brand new scene gets.
  INSERT INTO scenes (id, campaign_id, map_id, name, sort_index, visible_to_players, created_at, updated_at)
  SELECT id, campaign_id, id, name,
         ROW_NUMBER() OVER (PARTITION BY campaign_id ORDER BY imported_at) - 1,
         0, imported_at, imported_at
  FROM maps;
  `,

  // 004 — M3: DM-authored scene prep (triggers), extracted from the published
  // `.mapbuilder` and stored alongside the scene it belongs to. Null until a DM
  // publishes a file that carries one.
  `
  ALTER TABLE scenes ADD COLUMN prep TEXT;
  `,

  // 005 — landing page waitlist (P5a): one row per email, nothing else. The unique
  // index is what makes a duplicate signup detectable without a read-then-write race.
  `
  CREATE TABLE waitlist (
    id         TEXT    PRIMARY KEY,
    email      TEXT    NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX idx_waitlist_email ON waitlist(email);
  `,

  // 006 — table v2: the DM can pause the table and lock player movement, per session. A
  // player's token move is refused while either is on (the `table` module reads these).
  `
  ALTER TABLE sessions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN movement_locked INTEGER NOT NULL DEFAULT 0;
  `,

  // 007 — a small picture of each map row, sent by the canvas right after it publishes. Its
  // own table, not a column, so reading a map never drags the picture along; it goes with
  // its map row (a republish deletes the old row, so the old picture with it).
  `
  CREATE TABLE map_thumbnails (
    map_id     TEXT    PRIMARY KEY REFERENCES maps(id) ON DELETE CASCADE,
    mime       TEXT    NOT NULL,
    bytes      BLOB    NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,

  // 008 — the fog rework: one model of a switch and cleared cells per level replaces the room
  // statuses and the two modes. Nothing is converted; every campaign's fog starts over, which
  // is every scene with fog off.
  `
  DELETE FROM module_state WHERE module = 'fog';
  `,

  // 009 — the table lobby: a session is "not started" while the DM sets up, and the DM's two
  // lobby switches. A session that exists already is a live table and keeps running; a new one
  // is inserted not started (SessionStore.createSession).
  `
  ALTER TABLE sessions ADD COLUMN started INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE sessions ADD COLUMN players_make_pcs INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE sessions ADD COLUMN lobby_shows_scene INTEGER NOT NULL DEFAULT 0;
  `,

  // 010 — the session record: one timeline per session (every write, seat, scene and mark), and
  // the map rows it names, which a republish or the startup sweep then leaves alone.
  `
  CREATE TABLE session_journal (
    session_id TEXT    NOT NULL,
    seq        INTEGER NOT NULL,
    at         INTEGER NOT NULL,
    kind       TEXT    NOT NULL,
    seat       TEXT,
    scene_id   TEXT,
    body       TEXT    NOT NULL,   -- JSON
    PRIMARY KEY (session_id, seq)
  ) WITHOUT ROWID;

  CREATE TABLE session_maps (
    session_id TEXT NOT NULL,
    map_id     TEXT NOT NULL,
    PRIMARY KEY (session_id, map_id)
  ) WITHOUT ROWID;
  `,

  // 011 — Discord sign-in: who a seat is on Discord, and which Discord server a campaign plays
  // in. A guest seat keeps all three columns null. The avatar is a full image address.
  `
  ALTER TABLE identities ADD COLUMN discord_id TEXT;
  ALTER TABLE identities ADD COLUMN discord_name TEXT;
  ALTER TABLE identities ADD COLUMN discord_avatar TEXT;
  CREATE UNIQUE INDEX idx_identities_discord ON identities(campaign_id, role, discord_id)
    WHERE discord_id IS NOT NULL;

  CREATE TABLE campaign_discord (
    campaign_id   TEXT    PRIMARY KEY,
    guild_id      TEXT    NOT NULL,
    guild_name    TEXT    NOT NULL,
    dm_discord_id TEXT    NOT NULL,
    allow_guests  INTEGER NOT NULL DEFAULT 0,
    updated_at    INTEGER NOT NULL
  );
  `,

  // 012 — the bot's own seats are marked, not told apart by name: a person may be called
  // "Goblin Bot" too. A seat that already carries the bot's name and no Discord account is
  // adopted, the oldest one per campaign and role (the bot's seats are minted when it is set
  // up), so the bot's long-lived passes keep working.
  `
  ALTER TABLE identities ADD COLUMN service INTEGER NOT NULL DEFAULT 0;
  UPDATE identities SET service = 1 WHERE rowid IN (
    SELECT MIN(rowid) FROM identities
    WHERE name = 'Goblin Bot' AND discord_id IS NULL AND banned = 0
    GROUP BY campaign_id, role
  );
  `,

  // 013 — the players' lobby backdrop: a tiny grey picture of a map row that the DM's browser
  // makes from the thumbnail. Its own table beside the thumbnail, because the thumbnail is the
  // unfogged map and stays the DM's; it goes with its map row the same way.
  `
  CREATE TABLE map_backdrops (
    map_id     TEXT    PRIMARY KEY REFERENCES maps(id) ON DELETE CASCADE,
    mime       TEXT    NOT NULL,
    bytes      BLOB    NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,

  // 014 — table reset: every module's state as the table stood at a session's first Start, with
  // the scene it started on, so Reset session can put the campaign back to it. One row per
  // session, written once; `body` is JSON.
  `
  CREATE TABLE session_start_state (
    session_id TEXT    PRIMARY KEY,
    at         INTEGER NOT NULL,
    body       TEXT    NOT NULL
  );
  `,

  // 015 — the campaign's cover: one wide picture, stored as a row in `assets` like any other
  // picture, and named here. Null while the campaign has none.
  `
  ALTER TABLE campaigns ADD COLUMN cover_asset_id TEXT;
  `,

  // 016 — speed limit: the DM's switch that holds players, in a fight, to their own turn and
  // their speed. Beside the pause and the movement lock (006), and off for every session.
  `
  ALTER TABLE sessions ADD COLUMN speed_limit INTEGER NOT NULL DEFAULT 0;
  `,

  // 017 — replay editor: the DM's edits of one sitting of a session's record, laid over it when
  // it is replayed. Beside the record, which never changes; `body` is JSON (@dnd/mechanics/record/edits).
  `
  CREATE TABLE session_edits (
    session_id        TEXT    NOT NULL,
    sitting_first_seq INTEGER NOT NULL,
    body              TEXT    NOT NULL,
    updated_at        INTEGER NOT NULL,
    PRIMARY KEY (session_id, sitting_first_seq)
  ) WITHOUT ROWID;
  `,

  // 018 — the players' link: a frozen players' cut of one sitting under a random key that opens
  // it with no sign-in. The key is kept readable, so the DM can copy the link again. `body` is the
  // cut (JSON), emptied when the DM stops sharing; `edits` are the ones it was made with.
  `
  CREATE TABLE session_shares (
    id                TEXT    PRIMARY KEY,
    session_id        TEXT    NOT NULL,
    sitting_first_seq INTEGER NOT NULL,
    key               TEXT    NOT NULL UNIQUE,
    edits             TEXT    NOT NULL,
    unmatched         INTEGER NOT NULL,
    last_seq          INTEGER NOT NULL,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL,
    revoked_at        INTEGER,
    -- Last: it runs to megabytes, and a column after it is only found by reading past it.
    body              TEXT    NOT NULL
  );
  -- One live link per sitting; the stopped ones stay as a trace of their keys.
  CREATE UNIQUE INDEX idx_session_shares_live ON session_shares(session_id, sitting_first_seq) WHERE revoked_at IS NULL;
  `,
]
