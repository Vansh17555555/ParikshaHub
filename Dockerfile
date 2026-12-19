FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vitest.config.mjs ./
COPY src ./src
COPY tests ./tests
COPY web ./web
COPY migrations ./migrations
RUN npm run build
CMD ["node", "dist/src/main.js"]
