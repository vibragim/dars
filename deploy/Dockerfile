# Образ сайта. Собирается на самом сервере: deploy/up.sh
ARG NODE_IMAGE=node:22-bookworm-slim
# Та же версия, что у службы postgres в compose.yml: программы копии берём из неё.
ARG PG_IMAGE=pgvector/pgvector:0.8.1-pg16

FROM ${PG_IMAGE} AS pgtools
# pg_dump, pg_restore и их библиотеки, кроме самой glibc (в образе Node она своя).
RUN mkdir -p /pg/lib \
  && cp /usr/lib/postgresql/16/bin/pg_dump /usr/lib/postgresql/16/bin/pg_restore /pg/ \
  && ldd /pg/pg_dump /pg/pg_restore | awk '/=> \// { print $3 }' | sort -u \
    | grep -vE '/lib(c|m|resolv)\.so' | xargs -I{} cp -L {} /pg/lib/ \
  && for t in pg_dump pg_restore; do \
    printf '#!/bin/sh\nLD_LIBRARY_PATH=/opt/pg/lib exec /opt/pg/%s "$@"\n' "$t" > "/pg/run_$t"; \
    chmod 755 "/pg/run_$t"; \
  done

FROM ${NODE_IMAGE} AS app
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.28.0
WORKDIR /app

# Сначала только описания пакетов: зависимости не ставятся заново при каждой правке кода.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

COPY . .
ARG APP_VERSION
RUN APP_VERSION="${APP_VERSION}" NODE_ENV=production pnpm --filter @it/web build \
  && chown -R node:node apps/web/.next

ENV NODE_ENV=production
USER node
WORKDIR /app/apps/web
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000"]

# Обработчик звука: тот же код и ffmpeg (ADR 0008).
FROM app AS media
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
USER node
CMD ["node", "--import", "tsx", "scripts/media-worker.ts"]

# Резервные копии: тот же код, pg_dump и pg_restore.
FROM app AS backup
USER root
COPY --from=pgtools /pg /opt/pg
RUN ln -s /opt/pg/run_pg_dump /usr/local/bin/pg_dump \
  && ln -s /opt/pg/run_pg_restore /usr/local/bin/pg_restore \
  && pg_dump --version && pg_restore --version \
  && mkdir /backups && chown node:node /backups && chmod 700 /backups
USER node
CMD ["node", "--import", "tsx", "scripts/backup-worker.ts"]
