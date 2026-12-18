# syntax=docker/dockerfile:1
# The documentation pages are rendered from the repository's docs/ at build time. Pass that folder as a named
# context (docker compose and CD do): docker build --build-context docs=./docs frontend
# Without it this stage stays empty and the build stops with a message that says so.
FROM scratch AS docs

FROM node:24-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
COPY --from=docs / /docs
ENV DOCS_DIR=/docs
# where the Next.js server forwards /api and /socket.io (rewrites are resolved at build time)
ARG BACKEND_URL=http://localhost:3001
ENV BACKEND_URL=${BACKEND_URL}
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD ["wget", "-qO-", "http://127.0.0.1:3000/"]
CMD ["node", "server.js"]
