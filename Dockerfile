FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
# 훅 설치(prepare)는 개발자 컴퓨터에서만 필요하다
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
COPY src/db/migrations ./dist/db/migrations
USER node
EXPOSE 3000
# 서버보다 먼저 마이그레이션을 적용한다(docs/decisions/001)
CMD ["sh", "-c", "node dist/db/migrate.js && node dist/main.js"]
