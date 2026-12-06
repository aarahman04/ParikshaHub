FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src src
COPY test test
COPY web web
RUN npm run build && npm run build:web

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist dist
COPY migrations migrations
COPY examples examples
USER node
CMD ["node", "dist/src/main.js"]
