# @dnd/handouts. Build context is the repo root, same as the other images: pnpm needs the
# workspace manifests. The app is browser-only; its studio is built on @dnd/ui.
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.7.0 --activate

# Manifests first so a source edit does not re-install. Every workspace manifest is
# copied, not just this app's: `--frozen-lockfile` checks the lockfile against the
# workspace it can see, and a half-visible workspace reads as an outdated lockfile.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/mechanics/package.json ./packages/mechanics/
COPY packages/ui/package.json ./packages/ui/package.json
COPY canvas/package.json ./canvas/
COPY session/client/package.json ./session/client/
COPY session/server/package.json ./session/server/
COPY handouts/package.json ./handouts/
# The install reads every patch the root package.json lists, whichever package it is for.
COPY patches ./patches
RUN pnpm install --frozen-lockfile --filter @dnd/handouts...

# @dnd/ui ships its sources (package exports point at src), so vite builds them with the app.
COPY packages/ui ./packages/ui
COPY handouts ./handouts

# vite only, not the package's `tsc --noEmit && vite build`, like the table client:
# types are enforced locally and in CI on the full tree.
RUN pnpm --filter @dnd/handouts exec vite build

FROM nginx:alpine AS runtime
COPY --from=build /app/handouts/dist /usr/share/nginx/html
COPY handouts/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80 8080
