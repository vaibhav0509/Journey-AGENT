# API + widget + dashboard + sandbox browser in one image (Railway or any Docker host). Settings come from the host's variables, never from .env.
FROM node:24-slim
WORKDIR /app
COPY . .
# Chromium and its system libraries for the remote sandbox (playwright is a server dependency, pinned).
RUN npm ci && npx playwright install --with-deps chromium && npm run build && npm prune --omit=dev
ENV NODE_ENV=production
EXPOSE 8787
# main.ts reads PORT, which Railway sets.
CMD ["node", "apps/server/src/main.ts"]
