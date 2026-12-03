# Conector PostGIS de Map Editor.
#   Personal: docker run --rm -p 127.0.0.1:47800:47800 -v map-editor-pg:/datos ghcr.io/cesarargul/map-editor-pg
#   Equipo:   docker run -d -p 47800:47800 -v ./conector.json:/conector.json -e MAP_EDITOR_PG_CONFIG=/conector.json ghcr.io/cesarargul/map-editor-pg --equipo
# Se construye desde la raíz del repositorio: docker build -f connector/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
COPY tsconfig.base.json ./
COPY connector/package.json connector/tsconfig.json connector/tsconfig.build.json connector/
RUN cd connector && npm install --no-audit --no-fund
COPY connector/src connector/src
RUN cd connector && npx tsc -p tsconfig.build.json && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/connector/package.json ./
COPY --from=build /app/connector/node_modules node_modules
COPY --from=build /app/connector/dist dist
ENV MAP_EDITOR_PG_HOST=0.0.0.0 MAP_EDITOR_PG_DATA=/datos NODE_ENV=production
RUN mkdir -p /datos && chown node:node /datos
VOLUME /datos
EXPOSE 47800
USER node
ENTRYPOINT ["node", "dist/cli.js"]
