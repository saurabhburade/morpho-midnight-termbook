FROM node:26.13.0-bookworm-slim
WORKDIR /srv/book
RUN npm install -g pnpm@12.18.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
COPY . .
USER node
ENV NODE_ENV=production BOOK_MODE=hosted BOOK_HOST=0.0.0.0 BOOK_PORT=8080
EXPOSE 8080
CMD ["node", "apps/orderbook/src/server.ts"]
