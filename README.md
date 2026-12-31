# Good Goblin

A browser-based dungeon and battle-map editor, plus the table your players join to play on those maps. See [canvas/README.md](canvas/README.md) for what the editor does.

## Run the latest build

Every push to `main` is checked and published as Docker images on GitHub Container Registry. All you need is [Docker](https://docs.docker.com/get-docker/) with Compose.

```bash
git clone https://github.com/psianion/map-goblin.git
cd map-goblin
docker compose pull
docker compose up -d
```

| What | Where |
| --- | --- |
| Editor | http://localhost:5621 |
| Table (players) | http://localhost:5622 |
| Handouts (card editor, [handouts/README.md](handouts/README.md)) | http://localhost:5623 |
| Game server | http://localhost:5620 (this machine only; the editor and table reach it inside Docker) |

The game server prints a one-time admin pass to its log the first time it starts. Read it with `docker compose logs game-server` and keep it: only its hash is stored, in the `game-server-data` volume, so it cannot be shown again. That log line goes away once the container is recreated (an update does that). If the pass is lost, the only way back is a fresh one, which costs every campaign on the server:

```bash
docker compose stop game-server
docker volume rm map-goblin_game-server-data
docker compose up -d game-server
docker compose logs game-server
```

To update, pull and start again. Your data lives in named volumes and survives both.

```bash
git pull
docker compose pull
docker compose up -d
```

Each build is also tagged with its commit, so you can run or roll back to an exact one:

```bash
MAP_GOBLIN_TAG=sha-1a2b3c4 docker compose up -d
```

Host ports can be moved with `DOCKER_EDITOR_PORT`, `DOCKER_TABLE_PORT`, `DOCKER_HANDOUTS_PORT` and `DOCKER_SERVER_PORT`. The Discord bot (`--profile bot`, needs `bot/.env`), the Cloudflare Tunnel (`--profile public`, needs `TUNNEL_TOKEN`) and the bot's voice transcripts (`--profile voice`, needs an NVIDIA card and `TRANSCRIBER_URL=http://transcriber:8790`) are opt-in.

The server limits wrong guesses (invite codes, the admin pass) per visitor address. Each web container has two entrances for that: port `80`, published to your LAN, counts the connecting address and ignores any address headers; port `8080`, reachable only inside Docker, is for the tunnel and counts the address Cloudflare reports. If you run the tunnel, point its routes at `session-client:8080`, `map-goblin:8080` and `handouts:8080` — routes at port `80` keep working, but every player through the tunnel then shares one address.

## Develop

Needs Node 22 and pnpm 10 (pnpm 12 skips the native builds for better-sqlite3, sharp and esbuild).

```bash
pnpm install
pnpm dev          # server :5600, editor :5601, table :5602
pnpm -r check     # typecheck, lint and tests in every package
```

`docker compose up -d --build` builds the images from your working tree instead of pulling them.

## License

Copyright (C) 2026 Sainayan Mahto

The code in this repository is free software under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). The full text is in [LICENSE](LICENSE). It comes without warranty. If you run a changed copy for other people over a network, the license asks you to offer them the source of your version. The "Source code" link on each app's home page is there for that, so point it at your own copy.

The license covers the code. These files sit in the repository under their own terms:

- **Map art.** The `gg-demo` and `gg-forge` packs in `canvas/public/packs` are not covered by the license above. Their terms will be stated separately.
- **Fonts.** Cardo in `bot/assets/fonts` is under the SIL Open Font License 1.1, with its text beside it in `OFL.txt`. Mayonice in `handouts/src/fonts` is by Khurasan and keeps the terms in `mayonice-info.txt` beside it. The other typefaces are installed from Fontsource packages, each under its own license.
- **Sounds.** The four files in `canvas/public/sounds` are CC0. `index.json` beside them names each author and source.
- **Monsters.** `handouts/src/srd` holds material from the System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC, licensed under CC BY 4.0. The full credit is in [handouts/README.md](handouts/README.md).
- **Paper.** The vellum sheets in `handouts/src/papers` come from a public domain scan, credited in the same file.
