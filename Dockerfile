# Mirage (Hono + node:sqlite). TypeScript se ejecuta con type-stripping nativo: sin paso de build.
FROM node:24-bookworm-slim
LABEL org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/aurora33labs/mirage"
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data NODE_NO_WARNINGS=1
WORKDIR /app
COPY package.json package-lock.json ./
# npm solo hace falta para instalar: se quita de la imagen final porque trae dependencias propias con vulnerabilidades.
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
COPY src ./src
COPY public ./public
COPY cli ./cli
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY mirage-admin.sh /usr/local/bin/mirage-admin
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/mirage-admin && mkdir -p /data && chown 1001:1001 /data
# Commit que se reporta en /api/aurora/health (opcional: docker build --build-arg GIT_COMMIT=$(git rev-parse --short HEAD))
ARG GIT_COMMIT=
ENV GIT_COMMIT=$GIT_COMMIT
VOLUME /data
EXPOSE 3000
# Sin USER fijo: el entrypoint arregla permisos del volumen (Railway lo monta como root) y baja a uid 1001.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "src/server.ts"]
