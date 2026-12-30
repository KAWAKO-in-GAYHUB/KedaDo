FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/holiday-data/package.json packages/holiday-data/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-stdio-bridge/package.json packages/mcp-stdio-bridge/
COPY apps/desktop/package.json apps/desktop/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/

RUN npm ci

COPY packages/ packages/
COPY apps/web/ apps/web/
COPY apps/server/ apps/server/

RUN npm run build

FROM node:24-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV KEDADO_DB_PATH=/app/data/kedado.db

COPY package.json package-lock.json ./
COPY packages/holiday-data/package.json packages/holiday-data/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-stdio-bridge/package.json packages/mcp-stdio-bridge/
COPY apps/desktop/package.json apps/desktop/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/

RUN npm ci --omit=dev

COPY --from=builder /app/packages/holiday-data/dist ./packages/holiday-data/dist
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist

RUN mkdir -p /app/data && chown -R node:node /app

USER node
EXPOSE 8787

CMD ["node", "apps/server/dist/entry-node.js"]
