FROM mcr.microsoft.com/playwright:v1.62.1-noble@sha256:dcc5531e97840b9b5e794f2814476b21571c5124a3fca2267d73041f56e7580e
WORKDIR /work
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=/api/v1 NEXT_PUBLIC_POS_INTEGRATIONS_ENABLED=false
COPY package.json package-lock.json ./
COPY apps/business/package.json apps/business/package.json
RUN npm ci
COPY apps/business apps/business
RUN npm run build \
    && cp -r apps/business/public apps/business/.next/standalone/apps/business/public \
    && cp -r apps/business/.next/static apps/business/.next/standalone/apps/business/.next/static
COPY playwright.visual.config.ts ./
COPY tests/visual tests/visual
CMD ["npx", "playwright", "test", "--config=playwright.visual.config.ts"]
