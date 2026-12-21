FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY relay-server/package.json relay-server/
COPY apps/web/package.json apps/web/

RUN npm install --workspace=@warpdeck/shared --workspace=@warpdeck/relay-server --workspace=@warpdeck/web

COPY packages/shared packages/shared
COPY relay-server relay-server
COPY apps/web apps/web

RUN npm run build -w @warpdeck/shared && npm run build -w @warpdeck/relay-server && npm run build -w @warpdeck/web

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV WARPDECK_PORT=8787
ENV WARPDECK_STATIC_DIR=/app/apps/web/dist

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/relay-server/dist ./relay-server/dist
COPY --from=builder /app/relay-server/package.json ./relay-server/package.json
COPY --from=builder /app/apps/web/dist ./apps/web/dist

EXPOSE 8787
CMD ["node", "relay-server/dist/cli.js"]
