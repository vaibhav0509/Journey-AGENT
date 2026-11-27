# API + widget + dashboard in one image (Railway or any Docker host). Settings come from the host's variables, never from .env.
FROM node:24-slim
WORKDIR /app
COPY . .
RUN npm ci && npm run build -w @journey-agent/widget -w @journey-agent/dashboard && npm prune --omit=dev
ENV NODE_ENV=production
EXPOSE 8787
# main.ts reads PORT, which Railway sets.
CMD ["node", "apps/server/src/main.ts"]
