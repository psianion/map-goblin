import { defineConfig, type Plugin, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

/**
 * The pages that draw the game come in chunks of their own (`src/pages/routeChunks.ts`), so the
 * home page never loads the renderer or Pixi. A cold load of one of those pages must still get
 * its chunks in the first wave, as it did when they sat in the entry: this writes a few lines
 * into the head of the built `index.html` that add `modulepreload` links for the page's chunks
 * when the address is that page's, with the hashed names filled in from the bundle. `/` and
 * `/campaign/:id` get none. The table's host serves no Content-Security-Policy (see the note
 * in index.html), so the script can be inline.
 *
 * It also holds the line the split draws, and fails the build when it slips: the entry's
 * static imports must take in no Pixi, renderer, scene graph or table page, and the table's
 * preloads must cover every chunk the table page imports before it can draw.
 */
const ROUTE_PAGES: Record<string, string[]> = {
  // Each list mirrors `startRouteChunks` in src/pages/routeChunks.ts.
  table: ['src/pages/GameTable.tsx', 'src/modules/sound/SoundDirector.tsx', 'src/testProbe.ts'],
  join: ['src/pages/JoinSession.tsx', 'src/pages/GameTable.tsx', 'src/modules/sound/SoundDirector.tsx', 'src/testProbe.ts'],
  replay: ['src/pages/Replay.tsx', 'src/modules/sound/SoundDirector.tsx', 'src/testProbe.ts'],
}
// The same paths `matchRoute` in src/router.ts gives those names.
const ROUTE_PATHS = `[["table",/^\\/table\\/?$/],["join",/^\\/join(?:\\/[^/]+)?\\/?$/],["replay",/^\\/replay\\/[^/]+\\/?$/]]`
const NOT_ON_HOME = [
  /\/node_modules\/(pixi\.js|@pixi)\//,
  /\/session\/client\/src\/renderer\//,
  /\/packages\/core\/src\/engine\/sceneGraph\.ts$/,
  /\/session\/client\/src\/pages\/GameTable\.tsx$/,
]

function routePreloads(): Plugin {
  let base = '/'
  return {
    name: 'route-preloads',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const bundle = ctx.bundle
        const entry = ctx.chunk
        if (!bundle || !entry || !ctx.filename.replace(/\\/g, '/').endsWith('/index.html')) return
        const chunks = Object.values(bundle).filter((c): c is Rollup.OutputChunk => c.type === 'chunk')
        const byFile = new Map(chunks.map((c) => [c.fileName, c]))
        const closure = (start: Rollup.OutputChunk, into = new Set<string>()): Set<string> => {
          if (into.has(start.fileName)) return into
          into.add(start.fileName)
          for (const next of start.imports) {
            const chunk = byFile.get(next)
            if (chunk) closure(chunk, into)
          }
          return into
        }
        const onHome = closure(entry)
        for (const file of onHome) {
          const bad = byFile.get(file)!.moduleIds.find((id) => NOT_ON_HOME.some((re) => re.test(id.replace(/\\/g, '/'))))
          if (bad) throw new Error(`route-preloads: the home page's chunk ${file} takes in ${bad}; it belongs with the table`)
        }
        const pageChunk = (src: string): Rollup.OutputChunk => {
          const hit = chunks.find((c) => c.facadeModuleId?.replace(/\\/g, '/').endsWith(`/session/client/${src}`))
          if (!hit) throw new Error(`route-preloads: no chunk of its own for ${src}`)
          return hit
        }
        const cssOf = (files: Iterable<string>): string[] => [...files].flatMap((file) => [...(byFile.get(file)!.viteMetadata?.importedCss ?? [])])
        const homeCss = new Set(cssOf(onHome))
        const lists: Record<string, string[]> = {}
        for (const [route, pages] of Object.entries(ROUTE_PAGES)) {
          const files = new Set<string>()
          for (const page of pages) for (const file of closure(pageChunk(page))) if (!onHome.has(file)) files.add(file)
          lists[route] = [...files, ...new Set(cssOf(files).filter((f) => !homeCss.has(f)))].map((f) => base + f)
        }
        // Everything the table page imports before it draws is in the entry or in its preloads.
        const needed = closure(pageChunk('src/pages/GameTable.tsx'))
        const missing = [...needed].filter((f) => !onHome.has(f) && !lists.table!.includes(base + f))
        if (missing.length) throw new Error(`route-preloads: /table would wait on ${missing.join(', ')}`)

        const script =
          `(function(){var p=location.pathname,r=null,t=${ROUTE_PATHS};` +
          `for(var i=0;i<t.length;i++)if(t[i][1].test(p)){r=t[i][0];break}if(!r)return;` +
          `var m=${JSON.stringify(lists)}[r];for(var j=0;j<m.length;j++){var l=document.createElement("link");` +
          `if(/\\.css$/.test(m[j])){l.rel="preload";l.as="style"}else l.rel="modulepreload";` +
          `l.crossOrigin="";l.href=m[j];document.head.appendChild(l)}})()`
        // At the end of the head, so `<meta charset>` stays in the first 1024 bytes; it still runs
        // as the head is read, before the entry module (deferred) does.
        return [{ tag: 'script', children: script, injectTo: 'head' }]
      },
    },
  }
}

/**
 * Vendor and workspace code in chunks of their own, so an app release does not
 * invalidate Pixi or React in the browser cache. Matched on the module path: @dnd/core
 * ships as source and is imported by deep path. Same rules as canvas/vite.config.ts,
 * which explains why `core` holds only the core modules that do not reach Pixi.
 */
const PIXI_PATH = /\/node_modules\/(pixi\.js|@pixi)\//
type ModuleInfoOf = (id: string) => { importedIds: readonly string[] } | null
const pullsPixi = new Map<string, boolean>()

function walk(id: string, info: ModuleInfoOf, seen: Set<string>): boolean {
  const known = pullsPixi.get(id)
  if (known !== undefined) return known
  if (seen.has(id)) return false
  seen.add(id)
  const hit = PIXI_PATH.test(id.replace(/\\/g, '/')) || (info(id)?.importedIds ?? []).some((n) => walk(n, info, seen))
  // A false found mid-walk may hang on a cycle still open; only a hit is certain.
  if (hit) pullsPixi.set(id, true)
  return hit
}

function reachesPixi(id: string, info: ModuleInfoOf): boolean {
  const hit = walk(id, info, new Set())
  pullsPixi.set(id, hit)
  return hit
}

function manualChunks(id: string, { getModuleInfo }: { getModuleInfo: ModuleInfoOf }): string | undefined {
  const p = id.replace(/\\/g, '/')
  if (PIXI_PATH.test(p)) return 'pixi'
  if (/\/node_modules\/(react|react-dom|scheduler)\//.test(p)) return 'react'
  if (p.includes('/packages/ui/') || /\/node_modules\/(@base-ui|lucide-react|sonner)\//.test(p)) return 'ui'
  if (p.includes('/packages/core/') && !reachesPixi(id, getModuleInfo)) return 'core'
  return undefined
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), routePreloads()],
  build: {
    rollupOptions: {
      // `view.html` is the hidden page the DM's table draws the players' view in (bot step B).
      input: { main: path.resolve(__dirname, 'index.html'), view: path.resolve(__dirname, 'view.html') },
      output: { manualChunks },
    },
  },
  // ponytail: the renderer resolves floor/wall textures from the bundled asset
  // pack, which @dnd/core hardcodes to `/packs/…`. Serving canvas's public dir
  // is one line instead of a copy step. Point this at the game server's
  // `assetBase` the day it hosts packs itself.
  publicDir: path.resolve(__dirname, '../../canvas/public'),
  server: {
    // Defaults are the dev lane (table 5602, server 5600 — see
    // docs/2026-08-15-dev-runner-ports-plan.md). The E2E harness runs on its own 561x lane
    // and states its ports explicitly via `webServer.env` in playwright.config.ts, so the
    // lanes never collide and both can run at once.
    port: Number(process.env.E2E_DEV_PORT ?? 5602),
    strictPort: true,
    // A player opening `/join/CODE` never types a server address — the whole point of the
    // link — so `endpoints` falls back to `window.location.origin`, which in dev is this
    // dev server. Proxying makes that origin answer for the game server too, which is also
    // how the deployed build will look (one origin, a reverse proxy in front). The DM's
    // typed-in address still bypasses this via `setServerUrl` (CORS is open, see http.ts).
    proxy: {
      '/api': `http://localhost:${process.env.E2E_SERVER_PORT ?? 5600}`,
      '/ws': { target: `ws://localhost:${process.env.E2E_SERVER_PORT ?? 5600}`, ws: true },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
