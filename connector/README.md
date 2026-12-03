# map-editor-pg · conector PostGIS

Programa pequeño que ofrece las tablas de PostgreSQL/PostGIS a [Map Editor](../README.md) como un servicio **OGC API Features**. Hace falta porque el navegador no puede hablar directamente con PostgreSQL.

- Solo lectura por ahora: guardar los cambios llegará más adelante.
- Cada persona entra con **su usuario de PostgreSQL** y ve las tablas con geometría que puede leer (`geometry_columns` + permisos `SELECT`). Las conexiones a la base de datos son de solo lectura (`default_transaction_read_only`) y con límite de tiempo por consulta.
- Entidades en WGS84 con su Z, atributos e identificador (clave primaria). Las curvas se convierten en líneas. Se indica el SRID de la tabla (`storageCrs`) y si se podrá guardar: hace falta una clave primaria de una columna, y las vistas no se podrán guardar.

## Uso personal (en tu equipo)

1. Descarga el ejecutable de tu sistema desde las [releases](https://github.com/cesarargul/map-editor/releases) (el editor te ofrece el adecuado):
   - Windows: `map-editor-pg-windows-x64.exe`;
   - macOS: `map-editor-pg-macos-arm64` (Apple Silicon) o `map-editor-pg-macos-x64` (Intel);
   - Linux: `map-editor-pg-linux-x64` o `map-editor-pg-linux-arm64`.
2. Ábrelo y déjalo abierto mientras usas el editor. Escucha solo en `127.0.0.1:47800`.
3. En el editor, *Añadir capas → Base de datos (PostGIS)…*. La primera vez, escribe el **código de emparejamiento** que muestra la ventana del conector.
4. Añade una conexión (servidor, puerto, base de datos) e inicia sesión con tu usuario y contraseña.

Las conexiones y los navegadores emparejados se guardan en `~/.map-editor-pg/` (sin contraseñas).

**Los ejecutables aún no están firmados**, así que el sistema avisa la primera vez:
- **Windows:** SmartScreen → «Más información» → «Ejecutar de todas formas».
- **macOS:** `chmod +x map-editor-pg-macos-*` y `xattr -d com.apple.quarantine map-editor-pg-macos-*`, o clic derecho → Abrir.
- **Linux:** `chmod +x map-editor-pg-linux-*`.

**Otras formas de ejecutarlo:**

```sh
npx map-editor-pg                      # con Node.js 20 o posterior
docker run --rm -p 127.0.0.1:47800:47800 -v map-editor-pg:/datos ghcr.io/cesarargul/map-editor-pg
```

Con Docker, el servidor de base de datos del equipo es `host.docker.internal`, no `localhost`.

## Modo equipo (servidor en red)

Para que todo un equipo use las mismas conexiones, lo ejecuta quien administra, en un servidor:

```sh
map-editor-pg --equipo --config conector.json
```

```json
{
  "origenes": ["https://sig.mi-empresa.es"],
  "conexiones": [
    { "id": "sig", "nombre": "SIG corporativo", "host": "db.interno", "puerto": 5432, "baseDeDatos": "sig", "ssl": true }
  ]
}
```

- Escucha en todas las interfaces y no pide emparejamiento. Las conexiones son las del fichero (no se pueden añadir desde el editor).
- Cada persona inicia sesión con su propio usuario de PostgreSQL: los permisos son los de la base de datos.
- **Ponlo detrás de un proxy HTTPS** (nginx, Caddy, Traefik…). La web pública es HTTPS y el navegador no deja llamar a un `http://` que no sea el propio equipo. En el editor, escribe su dirección (`https://conector.mi-empresa.es`) en el paso «Comprobar de nuevo».

Con Docker:

```sh
docker run -d -p 47800:47800 -v $PWD/conector.json:/conector.json -e MAP_EDITOR_PG_CONFIG=/conector.json ghcr.io/cesarargul/map-editor-pg --equipo
```

## Opciones

| Opción | Variable de entorno | |
|---|---|---|
| `--puerto <n>` | `MAP_EDITOR_PG_PORT` | Puerto (47800, el que busca el editor) |
| `--equipo` | `MAP_EDITOR_PG_MODE=equipo` | Modo servidor de red |
| `--config <fichero>` | `MAP_EDITOR_PG_CONFIG` | Conexiones y orígenes |
| `--origen <url>` | `MAP_EDITOR_PG_ORIGINS` (separadas por comas) | Otra web que puede usar el conector |
| | `MAP_EDITOR_PG_HOST` | Interfaz en la que escuchar (Docker: `0.0.0.0`) |
| | `MAP_EDITOR_PG_DATA` | Carpeta de datos en modo personal |

## Seguridad

- **Orígenes:** solo atiende peticiones de la web oficial del editor y de `localhost` (desarrollo), más las que añadas con `--origen`. Responde a las cabeceras de *Private Network Access* de Chrome.
- **Emparejamiento (modo personal):** otra web que intentara usar el conector de tu equipo no puede listar ni añadir conexiones sin el código que solo se ve en su ventana. Tras 5 intentos fallidos el código cambia.
- **Contraseñas:** se usan para abrir la sesión y se guardan solo en memoria mientras dura (12 horas sin uso como máximo). Ni el conector ni el navegador las guardan en disco.
- **Solo lectura**, con tus permisos de PostgreSQL.

## API

- `GET /estado` → `{ app, version, mode, paired }`
- `POST /emparejar { codigo }` → `{ token }` (después, cabecera `X-Pair-Token`)
- `GET /conexiones`, `POST /conexiones { nombre, host, puerto, baseDeDatos, ssl }`, `DELETE /conexiones/:id`
- `POST /conexiones/:id/sesion { usuario, contrasena }` → `{ sesion, ogc, postgis, conexion }`
- `GET /ogc/:sesion/`, `/conformance`, `/collections`, `/collections/:id`, `/collections/:id/items?limit&offset&bbox` (OGC API Features)

## Desarrollo

```sh
pnpm --filter map-editor-pg build && node connector/dist/cli.js
MAP_EDITOR_PG_TEST=postgres://postgres:clave@127.0.0.1:5432/prueba pnpm --filter map-editor-pg test
pnpm --filter map-editor-pg compile   # ejecutable con Bun
```

Para publicar una versión: sube la versión en `package.json`, `src/version.ts` y `CONNECTOR_VERSION` (`packages/core/src/postgis/connector.ts`, la que enlaza el editor) y crea la etiqueta `conector-vX.Y.Z`. El flujo *Conector PostGIS* genera los ejecutables, la release, la imagen Docker y, si hay `NPM_TOKEN`, el paquete npm.
