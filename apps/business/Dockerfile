FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/business/package.json apps/business/package.json
COPY packages/next-lint-glob ./packages/next-lint-glob
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ARG NEXT_PUBLIC_API_URL=/api/v1
ARG NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED=false
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED=$NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/business ./apps/business
COPY --from=deps /app/packages/next-lint-glob ./packages/next-lint-glob
COPY package.json package-lock.json ./
COPY apps/business ./apps/business
RUN npm --workspace @tappix/business run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S nodejs && adduser -S nextjs -G nodejs
COPY --from=build --chown=nextjs:nodejs /app/apps/business/.next/standalone ./
COPY --from=build --chown=nextjs:nodejs /app/apps/business/.next/static ./apps/business/.next/static
COPY --from=build --chown=nextjs:nodejs /app/apps/business/public ./apps/business/public
USER nextjs
EXPOSE 3000
CMD ["node", "apps/business/server.js"]
