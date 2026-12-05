# ---- build ----
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY website ./website
# SITE_URL (optional build arg) = public https address, used for canonical links and sitemap.xml of the website.
ARG SITE_URL=
ENV SITE_URL=$SITE_URL
RUN npx tsc -p tsconfig.json && node website/functions/build.js

# ---- runtime ----
FROM node:24-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3020 \
    DATABASE_PATH=/data/osswasm.db
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY public ./public
# Only the built website (plain HTML/CSS/JS). Sources and dev dependencies (marked) stay in the build stage.
COPY --from=build /app/website/dist ./website/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3020
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3020/health || exit 1
CMD ["node", "dist/index.js"]
