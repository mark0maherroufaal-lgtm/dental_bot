# Multi-stage Dockerfile for Oracle Cloud Always-Free ARM (Ampere A1) & x86_64
FROM node:20-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.json ./
RUN npm install --no-audit --no-fund

COPY src ./src
RUN npm run build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && mkdir -p /app/auth_wa && chown -R node:node /app

COPY --from=builder /app/dist ./dist

USER node
VOLUME ["/app/auth_wa"]

CMD ["node", "dist/index.js"]
