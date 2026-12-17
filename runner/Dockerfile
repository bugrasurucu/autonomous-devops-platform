FROM node:25-alpine
# The runner is the only image that ships a docker CLI and is the only one given the Docker socket.
RUN apk add --no-cache docker-cli docker-cli-buildx tar
WORKDIR /app
COPY server.js ./
ENV NODE_ENV=production
EXPOSE 4600
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:4600/healthz || exit 1
CMD ["node", "server.js"]
