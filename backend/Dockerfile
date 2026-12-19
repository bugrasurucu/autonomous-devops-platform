# syntax=docker/dockerfile:1
# Two images from one build:
#   api      the default target: the compiled API and its production packages, nothing else
#   migrate  applies the versioned migrations and exits; runs before every API start
#            (docker compose: the migrate service, Helm: an init container)
# Both images start with the same layers, so the second one adds only the Prisma CLI.

FROM node:24-alpine AS build
# the CLI's schema engine is linked against OpenSSL, and its install picks the build that matches it
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# the postinstall script generates the Prisma client into src/generated
RUN npm ci
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# The API's packages. The Prisma CLI is a devDependency and, like TypeScript, an optional peer of @prisma/client,
# so leaving out dev and optional packages also leaves out the CLI, Prisma Studio and its local database server.
FROM build AS api-modules
RUN npm prune --omit=dev --omit=optional

# What only the migration step needs: the production packages with the CLI, minus everything api-modules has
FROM build AS cli-modules
RUN --mount=type=bind,from=api-modules,source=/app/node_modules,target=/api-modules \
    npm prune --omit=dev \
 && cd /api-modules \
 && { find . -mindepth 1 -maxdepth 1 ! -name '@*' ! -name .bin ! -name .package-lock.json; \
      find . -mindepth 2 -maxdepth 2 -path './@*/*'; \
      find .bin -mindepth 1 -maxdepth 1 2>/dev/null; } \
    | while read -r path; do rm -rf "/app/node_modules/$path"; done

FROM node:24-alpine AS base
WORKDIR /app
ENV NODE_ENV=production
COPY --from=api-modules --chown=node:node /app/node_modules ./node_modules

FROM base AS migrate
RUN apk add --no-cache openssl
# no update checks or usage reports from the CLI
ENV CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
COPY --from=cli-modules --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/prisma ./prisma
COPY --chown=node:node package.json prisma.config.ts migrate.sh ./
USER node
CMD ["./migrate.sh"]

FROM base AS api
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD ["wget", "-qO-", "http://127.0.0.1:3001/api/health"]
CMD ["node", "dist/main.js"]
