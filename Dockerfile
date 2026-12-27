# Railway's native card dependencies and workspace overrides require glibc linux/amd64.
# CI reads the Node patch version here and boots this exact image configuration.
FROM --platform=linux/amd64 node:26.13.1-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager')"
COPY artifacts ./artifacts
COPY lib ./lib
COPY scripts ./scripts
COPY shared ./shared
RUN pnpm install --frozen-lockfile \
  && pnpm run typecheck:libs \
  && pnpm --filter @workspace/scanner-dashboard run build \
  && pnpm --filter @workspace/api-server run build
ENV NODE_ENV=production
CMD ["node", "artifacts/api-server/dist/index.mjs"]
