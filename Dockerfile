# SocialTroll container image (Phase 6).
# Debian slim base (not alpine) because Prisma's query engine wants glibc + openssl.
# Ships the full node_modules so the Prisma CLI (db push) and tsx (worker/seed) are
# available at runtime; reliability over image size for a self-hosted app.

FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV PORT=3000
# Whole app incl. node_modules (Prisma CLI + tsx needed at runtime).
COPY --from=build /app ./
RUN mkdir -p /data
EXPOSE 3000
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["npm", "start"]
