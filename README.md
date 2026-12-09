# Map Editor

**Español** · [English](README.en.md)

Editor web de capas vectoriales sobre **MapLibre GL JS**, en **TypeScript**: arrastrar y soltar ficheros, editarlos con snapping configurable (con conectividad 3D por cota Z) y volver a descargarlos en su formato y sistema de referencia originales.

Se distribuye en tres paquetes, para usarlo en Angular o en cualquier otra aplicación:

| Paquete | Qué es | Cuándo usarlo |
|---|---|---|
| `@map-editor/core` | Núcleo *headless* (sin interfaz): mapa, edición, snapping, importación/exportación, autoguardado | Para construir una interfaz propia |
| `@map-editor/web-component` | `<map-editor>` (Lit) con interfaz completa | En cualquier framework o HTML plano |
| `@map-editor/angular` | `<me-map-editor>` standalone con signals (Angular ≥ 22.2) | En aplicaciones Angular |

El análisis y las decisiones de diseño están en [`docs/ANALISIS.md`](docs/ANALISIS.md).

## Estado: fase 1

- [x] Mapas base: OpenStreetMap (por defecto), OpenFreeMap vectorial, IGN Base, PNOA Máxima Actualidad, PNOA + rótulos, MTN y Mapa Base IGN vectorial
- [x] Arrastrar y soltar ficheros y carpetas: GeoJSON, Shapefile (sueltos o en ZIP), KML/KMZ, GPX, GeoPackage, FlatGeobuf; DXF, GML, CSV y otros con GDAL-WASM bajo demanda
- [x] Conserva el CRS original (p. ej. ETRS89 / UTM 30N) y la coordenada Z en la ida y vuelta; deduce UTM si el fichero no declara CRS
- [x] Seguimiento de cambios por entidad (nueva / modificada / borrada) y exportación completa o solo de cambios
- [x] Herramientas esenciales: seleccionar (clic, Mayús, rectángulo y botón «Añadir a la selección» para móvil), dibujar punto/línea/polígono, editar vértices (mover, insertar, borrar), mover entidades, borrar, deshacer/rehacer, atributos (formulario, tabla y campos)
- [x] Snapping a vértice, extremo, arista, punto medio e intersección, con matriz configurable entre capas y tipos por capa
- [x] Snapping 3D: hereda la Z del vértice o la interpola en la arista; marca los cruces en planta que no coinciden en cota
- [x] Autoguardado en IndexedDB con recuperación de la sesión: capas, cambios, historial de deshacer y vista del mapa (ubicación, zoom y orientación; las sesiones antiguas sin vista encuadran las capas)
- [x] Fase 2 (1.ª entrega): validación de geometrías con panel de incidencias, arreglos automáticos y tolerancias XY y Z
- [x] Estilo de las capas por tipo de geometría (color, grosor, trazo, opacidad y tamaño de los puntos)
- [ ] Fase 2: grafo de conectividad 3D, extremos sueltos, cruces sin nodo y edición topológica
- [x] Fase 3 (geometría): menú Geometría con invertir, continuar y dividir línea, rotar, escalar, unir y cortar polígono
- [x] Fase 3 (productividad): medir, copiar/pegar entre capas con emparejamiento de atributos, distancia y rumbo al dibujar, paralela y zona de influencia
- [x] Fase 4 (1.ª entrega): WMS dinámicos por URL con proxy CORS (Cloudflare Worker incluido)
- [x] Cliente OGC API Features (colecciones como capas editables)
- [x] Capas de PostgreSQL/PostGIS (conector local o de red con OGC API Features)
- [x] Guardar en PostGIS: altas, cambios y bajas en una transacción, con detección de conflictos
- [x] Fase 4: WMTS por URL
- [x] Fase 4: GetFeatureInfo (consultar capas WMS y WMTS), con los datos del Catastro
- [x] Fase 4: catálogo de servicios WMS/WMTS con buscador (capas con GitHub Actions; servicios nuevos con una tarea semanal de Claude)

## Demo en línea

https://cesarargul.github.io/map-editor/: se publica automáticamente en cada push a `main` (workflow `pages.yml`). Hay que activarla una vez en *Settings → Pages → Source: GitHub Actions*.

### En el móvil

- Tocar añade vértices. Mientras dibujas aparece una barra con **Terminar**, **Quitar vértice** y **Cancelar** (sustituyen al doble clic, a Intro, a Retroceso y a Esc).
- Con *Seleccionar*, toca una entidad y luego uno de sus vértices: puedes arrastrarlo con el dedo o borrarlo con **Borrar vértice** (sustituye a Alt+clic).
- En pantallas táctiles las asas son más grandes y la tolerancia del snapping y de la selección se duplica.
- En pantallas estrechas los paneles empiezan plegados (botón de capas, arriba a la derecha).

## Desarrollo

Requisitos: Node 22 y pnpm 10.

```bash
pnpm install
pnpm build          # core → web-component → angular
pnpm test           # pruebas unitarias del núcleo (Vitest)
pnpm dev            # demo en http://localhost:5173 (usa las fuentes, con recarga en caliente)
pnpm e2e            # pruebas en navegador de la demo (Playwright)
```

Hay dos aplicaciones de ejemplo:

- `apps/demo`: Vite + `<map-editor>`, con datos de ejemplo (red de abastecimiento 3D en UTM 30N, calles a otra cota, parcelas en Shapefile e hidrantes en GeoPackage). Para regenerarlos: `pnpm --filter @map-editor/core build && pnpm --filter demo samples`.
- `apps/angular-demo`: Angular 22 *zoneless* con `<me-map-editor>` (`pnpm --filter angular-demo build`).

## Uso

### HTML / cualquier framework (Web Component)

```bash
npm i @map-editor/web-component maplibre-gl
```

```html
<map-editor storage-key="mi-proyecto" basemap="osm" style="height: 600px"></map-editor>

<script type="module">
  import { setMapLibreWorkerUrl } from '@map-editor/web-component';
  // Vite: MapLibre 6 carga su worker desde un fichero aparte
  import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
  setMapLibreWorkerUrl(workerUrl);

  const el = document.querySelector('map-editor');
  el.addEventListener('editor-ready', (e) => {
    const editor = e.detail.editor; // API completa del núcleo
  });
</script>
```

Atributos: `basemap`, `center` (`"lon,lat"`), `zoom`, `storage-key`, `no-autosave`, `osm-tile-url`, `sql-wasm-url`, `gdal-path`, `worker-url`, `ui` (partes visibles: `toolbar layers attributes table basemaps status`), `theme` (`light` | `dark`) y `lang` (idioma de la interfaz, ver [Idiomas](#idiomas)).
Propiedades: `snapping`, `basemaps` y `editor` (solo lectura). También `whenReady` (promesa) y `loadFiles(files)`.
Eventos: `editor-ready`, `editor-change`, `selection-change`, `layers-change` y `editor-message`.

El aspecto se personaliza con variables CSS: `--me-primary`, `--me-bg`, `--me-fg`, `--me-border`, `--me-radius`, `--me-font`…

### Angular

```bash
npm i @map-editor/angular @map-editor/web-component maplibre-gl sql.js
```

`angular.json` → copiar el worker de MapLibre y el wasm de sql.js:

```json
"assets": [
  { "glob": "maplibre-gl-worker.mjs", "input": "node_modules/maplibre-gl/dist", "output": "maplibre" },
  { "glob": "sql-wasm.wasm", "input": "node_modules/sql.js/dist", "output": "sqljs" }
],
"allowedCommonJsDependencies": ["jszip", "sql.js", "gdal3.js", "proj4"]
```

```ts
// main.ts
bootstrapApplication(App, {
  providers: [provideMapEditor({ workerUrl: '/maplibre/maplibre-gl-worker.mjs', sqlWasmUrl: '/sqljs/sql-wasm.wasm' })],
});
```

```ts
@Component({
  imports: [MapEditorComponent],
  template: `<me-map-editor storageKey="obras" (ready)="onReady($event)" (selectionChange)="sel.set($event)" />`,
})
export class Obras {
  private readonly mapEditor = viewChild.required(MapEditorComponent);
  readonly capas = computed(() => this.mapEditor().layers()); // también editor() y selection()
}
```

### Núcleo headless (interfaz propia)

```ts
import { MapEditor } from '@map-editor/core';

const editor = new MapEditor({ container: 'map', workerUrl, snapping: { tolerancePx: 10 } });
await editor.ready;

const [capa] = await editor.loadFiles(files);            // File[] o { name, data }[]
editor.setTool('draw-line');                              // select | draw-point | draw-line | draw-polygon | move
editor.on('selection-changed', ({ selection }) => …);
editor.setFeatureProperties(capa.id, featureId, { estado: 'revisado' });
editor.undo();
await editor.downloadLayer(capa.id);                      // mismo formato y CRS que el original
await editor.exportLayer(capa.id, { format: 'gpkg', crs: 'EPSG:25830', scope: 'changes' });
```

## Tabla de vértices

La herramienta **Vértices** (botón de lista en la barra, atajo `E`) funciona como *Seleccionar* y, al elegir una entidad, abre abajo la tabla de sus vértices:

- **Consultar:** número, coordenadas X, Y y Z, tipo (extremo, vértice o punto), distancia horizontal al vértice anterior y acumulada, y la longitud o el perímetro total.
- **Partes:** si la geometría tiene varias partes, un selector en árbol elige cuál se lista, con los términos de OGC Simple Features. En un multipolígono hay un grupo por polígono («Polígono 2 · 3 anillos interiores») con su *anillo exterior* y sus *anillos interiores*; en un polígono con huecos, el anillo exterior y los interiores; en una multilínea, sus líneas. Cada opción indica sus vértices y la cabecera resume la geometría («MultiPolygon · 2 polígonos · 5 anillos interiores»). La tabla muestra solo la parte elegida (numerada desde 1, con su perímetro o longitud), el mapa la encuadra y la resalta en azul turquesa. Al tocar en el mapa un vértice de otra parte, el selector cambia a ella.
- **Editar:** las coordenadas son campos editables; se confirman al terminar de editar y un valor no válido se descarta. Se muestran en el sistema de la capa (p. ej. ETRS89 / UTM 30N) o en WGS84, a elegir. Solo cambia lo que editas: el resto del vértice conserva su valor. Cada cambio es una transacción que se puede deshacer.
- **Localizar:** tocar una fila marca el vértice en el mapa (y lo centra si estaba fuera de la vista) y tocar un vértice en el mapa marca su fila; «Ir al vértice» acerca el mapa.
- **Insertar y borrar:** insertar crea un vértice en el punto medio del segmento siguiente (con su cota); borrar rechaza dejar una línea con menos de 2 vértices o un anillo con menos de 3.
- En una capa bloqueada la tabla es de solo lectura. La Z solo se edita en capas 3D.

API: `editor.updateVertex(capa, entidad, ruta, { x, y, z }, crs)`, `deleteVertex`, `insertVertexAfter`, `focusVertex`, `zoomToVertex`, `highlightPart(capa, entidad, prefijo)`, y los cálculos puros `describeVertices(geometría)`, `describeParts(geometría)` y `lengthM(geometría)`.

## Herramientas de geometría

El botón **Geometría** de la barra abre un menú con las operaciones sobre geometrías, para que la barra no crezca con cada herramienta. Cada opción indica por qué no se puede usar en ese momento (no hay selección, la selección incluye polígonos, la capa está bloqueada…).

- **Sobre la selección** (se aplican de golpe):
  - **Invertir línea:** invierte el sentido de las líneas seleccionadas; el último vértice pasa a ser el primero y se conserva la Z. En una multilínea se invierte el recorrido completo.
  - **Unir:** une dos o más entidades de la misma capa en la primera seleccionada, que conserva sus atributos (las demás se borran). Las líneas que se tocan por los extremos se encadenan, dándoles la vuelta si hace falta, y las demás forman una multilínea. Los polígonos contiguos o solapados se fusionan quitando los bordes comunes; si no se tocan, forman un multipolígono. Los puntos forman un multipunto. Los vértices originales se conservan exactos, con su Z.
- **Herramientas** (se usan en el mapa). Mientras se usan, la barra inferior muestra la instrucción y los botones *Aplicar*, *Quitar vértice* y *Cancelar*, pensados para el móvil:
  - **Continuar línea:** toca la línea (o usa la seleccionada) y el extremo desde el que seguir —sus extremos se marcan en rojo; si tocas la línea justo en un extremo, empieza directamente— y añade vértices con snap y Z como al dibujar. Termina con doble clic, Intro o *Aplicar*; Retroceso quita el último vértice y Esc descarta lo añadido. Funciona desde el principio o el final de líneas y multilíneas, y la Z de los vértices sin enganche continúa la del extremo.
  - **Dividir línea:** toca una línea donde quieras cortarla (el punto de corte se marca al pasar por encima). Queda dividida en dos entidades y la nueva copia los atributos. Cerca de un vértice, o con snap a él, corta por ese vértice; si no, crea uno con la Z interpolada. No se puede cortar por un extremo. En una multilínea, cada entidad se queda con las partes de su lado.
  - **Rotar** y **Escalar:** actúan sobre la selección (tocar otra entidad la selecciona; con Mayús se añade). El centro es el de la selección y un toque en el mapa lo mueve a otro sitio, con snap. Arrastrando en el mapa se gira o se escala; la barra muestra el ángulo o el factor, y Mayús ajusta el giro de 15 en 15° o el factor de décima en décima. Se confirma con *Aplicar* o Intro y se descarta con *Cancelar* o Esc. Se conserva la Z.
  - **Cortar polígono:** toca el polígono (o usa el seleccionado) y dibuja una línea que lo atraviese, tocando fuera a un lado y al otro. Si la línea no llega a salir, se prolonga por sus extremos. Al aplicar, cada trozo pasa a ser una entidad con los mismos atributos (en un multipolígono, una por cada lado del corte). Los vértices nuevos del borde toman la Z interpolada.

Cada operación es una sola entrada del historial: se deshace de una vez. API: `editor.getCommands()`, `editor.runCommand(id)` y el evento `commands-changed`; para operaciones propias, `editor.applyEdit({ label, update, add, remove })` aplica cambios agrupados y `editor.getToolUnavailableReason(id)` explica por qué una herramienta no está disponible.

## Servicios OGC API Features

La cabecera del panel de capas tiene un botón para cada forma de añadir capas: **nueva capa** (+), **abrir archivos** (flecha), **servicio WMS** (globo), **servicio WMTS** (cuadrícula), **servicio OGC API Features** (nube), **base de datos PostGIS** (cilindro) y **catálogo de servicios** (libro con lupa).

**Cómo se usa:**
- Escribe la URL del servicio (o elige un ejemplo) y pulsa *Conectar*. Vale la página de inicio, la de colecciones o la de una colección.
- El editor lista sus colecciones, con filtro.
- Elige las que quieras cargar, si solo la zona visible y el máximo de entidades por colección (10.000 por defecto).

Cada colección se carga como una capa normal: se edita, se valida y se descarga.

**Al cargar:**
- **Paginación:** se siguen los enlaces `next` del servicio hasta el máximo. Si se queda corto, avisa de cuántas había.
- **Datos que se conservan:** la Z; el sistema de referencia de almacenamiento (`storageCrs`), que es el que se propone al descargar; y el identificador de cada entidad (y su versión, si el servicio la da), para poder guardar los cambios en origen.
- **Formato:** como la capa no viene de un fichero, al descargar se recomienda GeoPackage.
- **CORS:** si el servidor lo bloquea, se usa el mismo proxy que para los WMS.

También sirve con GeoServer, QGIS Server, pg_featureserv, ldproxy o pygeoapi.

API: `connectOgcFeatures(url)` y `loadOgcCollection(servicio, colección, { bbox: 'view', max })`; sin mapa, `readOgcService` y `readOgcItems`. Para guardar: `canSaveToSource(capa)` y `saveToSource(capa)` (lanza `SaveError` con las entidades afectadas).

## Bases de datos PostGIS

El navegador no puede conectarse directamente a PostgreSQL, así que se usa el **conector PostGIS** (`map-editor-pg`): un pequeño programa que ofrece las tablas como OGC API Features. Detalles en [connector/README.md](connector/README.md).

**Cómo se usa:** botón **Base de datos PostGIS** (el cilindro) del panel de capas
1. El editor busca el conector en este equipo (`http://127.0.0.1:47800`). Si no lo encuentra, ofrece la descarga para tu sistema (Windows, macOS o Linux), o la dirección de un conector de red.
2. La primera vez, escribe el **código de emparejamiento** que muestra la ventana del conector.
3. Añade una conexión (servidor, puerto, base de datos) o elige una existente, e inicia sesión con tu usuario de PostgreSQL. La contraseña no se guarda en el navegador.
4. Se abre la lista de tablas con geometría que puedes leer; las elegidas se cargan como capas editables.

Las tablas se cargan, se editan, se descargan y se **guardan en la base de datos**. Las curvas se convierten en líneas, la Z se conserva y se propone su SRID al descargar.

### Guardar en la base de datos

En el panel de capas, las tablas que se pueden guardar tienen el botón **Guardar en la base de datos** (el disquete). Se activa cuando hay cambios y dice cuántos. Al pulsarlo pide confirmación con el resumen (nuevas, modificadas, borradas).

- **Todo o nada:** los cambios se guardan en una sola transacción. Si algo falla, no se guarda nada y los cambios siguen en el editor.
- **Conflictos:** si otra persona ha cambiado o borrado alguna de esas filas desde que cargaste la capa (se comprueba con su versión, `xmin`), no se guarda nada y se seleccionan las entidades en conflicto. Descarga tus cambios si los quieres conservar y vuelve a cargar la capa.
- **Errores de la base de datos** (campo obligatorio vacío, valor repetido, tipo de geometría distinto, sin permiso…): mensaje claro y se selecciona la entidad que lo ha causado.
- **Geometría:** se transforma al SRID de la tabla, con o sin Z según la columna, y a multi si la columna es MULTI. Si solo has cambiado atributos, la geometría guardada no se toca (conserva sus curvas y no hay deriva por reproyectar).
- **Atributos:** se escriben las columnas de la tabla, convertidas a su tipo. Los campos que no existen en la tabla se ignoran. Si la clave primaria la genera la base de datos (serial, identity), la de las entidades nuevas se ignora y se recibe la nueva.
- **Después de guardar** las entidades quedan como originales, con su id y versión nuevos, y esas ediciones ya no se pueden deshacer.
- **Sesión caducada o conector reiniciado:** vuelve a conectar (botón PostGIS) y pulsa otra vez *Guardar*. Las capas cargadas usan la nueva conexión y los cambios se conservan, también si recuperas la sesión del editor otro día.

Solo se pueden guardar **tablas con clave primaria de una columna** (las vistas y las tablas sin clave se marcan al elegirlas). Se guarda con **tu usuario** de PostgreSQL: necesitas permisos `INSERT`, `UPDATE` o `DELETE` sobre la tabla.

Desde el móvil no se puede ejecutar el conector, pero sí usar uno de red (modo equipo, con HTTPS).

## Servicios WMS

**Añadir un servicio:** el botón del globo del panel de capas abre «Añadir servicio WMS». Se escribe la URL del servicio (o se elige un ejemplo del IGN o del Catastro) y se pulsa *Conectar*. El editor lee su GetCapabilities (WMS 1.1.1 y 1.3.0) y muestra el árbol de capas, con filtro y formato de imagen. Se marcan las que se quieren añadir.

**Limitación:** MapLibre pide las imágenes en Web Mercator, así que las capas que el servicio no ofrece en EPSG:3857 (o equivalente) aparecen deshabilitadas, con el motivo.

**En el panel de capas,** las capas WMS forman su propia sección, por encima del mapa base y por debajo de las capas vectoriales. Cada una tiene visibilidad, opacidad, orden entre ellas, zoom a su extensión, leyenda (si el servicio la ofrece) y quitar. El filtro por nombre también las filtra, y se guardan con la sesión.

**Proxy CORS.** Muchos WMS no permiten que el navegador lea sus respuestas (CORS). Con un proxy configurado (`wms-proxy="https://…"`), el editor se conecta directamente y, si falla, repite a través del proxy y pide también las imágenes por él. Esto es el modo `auto`, por defecto; también hay `always` y `never` (`wms-proxy-mode`). En [`proxy/`](proxy/README.md) hay un Cloudflare Worker listo para desplegar:
- solo atiende a las webs permitidas (`ALLOWED_ORIGINS`);
- solo llama a los servidores permitidos (`ALLOWED_HOSTS`, por defecto `*.es`);
- nunca pide direcciones internas.

API: `connectWms(url)`, `addWmsLayer(...)`, `getRasterLayers()`, `updateRasterLayer(id, { visible, opacity })`, `moveRasterLayer`, `removeRasterLayer`, `zoomToRasterLayer`, `setWmsProxy(url, modo)` y el evento `raster-layers-changed`. En Angular: entradas `wmsProxy` y `wmsProxyMode` (o en `provideMapEditor`).

## Servicios WMTS

**Añadir un servicio:** el botón de la cuadrícula del panel de capas abre «Añadir servicio WMTS». Vale la URL del servicio en KVP (p. ej. `https://www.ign.es/wmts/pnoa-ma`) o la del `WMTSCapabilities.xml` REST. Hay ejemplos del IGN. El editor lee el GetCapabilities (WMTS 1.0.0) y lista las capas, con filtro y formato de imagen.

**Rejilla:** las teselas ya vienen hechas, así que solo se pueden mostrar las capas que el servicio ofrece en la rejilla de Web Mercator (GoogleMapsCompatible o equivalente en EPSG:3857/900913, teselas de 256 o 512 px). Las demás aparecen deshabilitadas, con el motivo. Se usan los niveles de zoom que ofrece el servicio, también si no empiezan en 0.

**Teselas:** se usa la plantilla REST del servicio si la tiene (con el estilo y las dimensiones, como TIME, en su valor por defecto); si no, GetTile en KVP. El proxy CORS funciona igual que en los WMS.

En el panel de capas van en la misma sección que los WMS («Servicios WMS / WMTS»), con las mismas opciones, y se guardan con la sesión. Si se pega la URL de un WMS en el diálogo de WMTS (o al revés), avisa de qué botón usar.

API: `connectWmts(url)` y `addWmtsLayer(...)`; sin mapa, `parseWmtsCapabilities`, `layerMercatorGrid` y `wmtsTemplate`.

## Catálogo de servicios

El botón del libro con lupa del panel de capas abre el **catálogo de servicios**: un buscador de capas WMS y WMTS de organismos públicos. Incluye **todos los servicios del [directorio de la IDEE](https://www.idee.es/web/idee/segun-tipo-de-servicio)** (unos 3.000, de organismos estatales, autonómicos, locales y de países vecinos) y los de una lista propia.

- **Buscar:** se escribe lo que se busca («ortofoto», «catastro», «ríos», «geología»…). Las tildes y las mayúsculas dan igual. Tienen que aparecer todas las palabras, en la capa o en su servicio (título, organismo, temas, comunidad autónoma o municipio): «ortofoto andalucía», «urbanismo zaragoza». Se puede filtrar por WMS o WMTS. Sin texto, se listan los servicios.
- **Añadir:** el botón de un resultado abre «Añadir servicio WMS/WMTS» ya conectado y con esa capa elegida (con su proxy si hace falta); queda pulsar «Añadir 1 capa». Los servicios aún sin capas recolectadas se abren enteros.
- Solo aparecen las capas que el mapa puede mostrar (en Web Mercator).

**Cómo se recolecta** (carpeta `catalog/` y workflow `.github/workflows/catalog.yml`):

- **Capas (GitHub Actions, cada lunes y a mano desde *Actions → Catálogo de servicios*):** se descarga el directorio de servicios de la IDEE (sus WMS y WMTS, en JSON), se junta con `catalog/sources.json` sin repetir (manda la lista propia), se pide el GetCapabilities de cada servicio (24 a la vez, como mucho 3 contra el mismo servidor; tarda alrededor de una hora) y se escribe `apps/demo/public/catalog.json` (un servicio por línea). Si un servicio que ya funcionaba no responde, se conservan sus capas anteriores y se anota el error y desde cuándo falla (el catálogo lo muestra como «no respondía en la última revisión»); si lleva más de 4 semanas seguidas sin responder, se retira. Los que nunca han respondido no entran. Unos y otros vuelven solos en cuanto responden, porque siguen en las fuentes. Esto vale para los servicios que responden con un error; si **no se puede conectar** (fallo de red o sin respuesta a tiempo), el servicio se mantiene «sin comprobar» y nunca se retira, porque muchos servidores, como los del Principado de Asturias, cortan las conexiones desde centros de datos o desde fuera de España (la recolección se hace en GitHub) y desde un navegador funcionan; si el directorio de la IDEE no responde, se usan sus servicios del catálogo anterior. Los servicios sin ninguna capa en Web Mercator no se incluyen (no se podrían ver en el mapa). Los servicios nuevos que registre la IDEE entran solos la semana siguiente. Si cambia algo, llega una PR («Catálogo de servicios: actualización automática») con el informe. Para que el workflow pueda abrirla hay que activar *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*; esas PR no lanzan la CI por sí mismas. No usa ninguna clave ni tiene coste.
- **Servicios nuevos (tarea programada de Claude Code, cada lunes a las 6:55, hora de Madrid):** Claude busca en la web servicios WMS/WMTS públicos españoles que no están en la lista ni en el directorio de la IDEE, los añade a `catalog/sources.json` (con `"origin": "ia"`) y abre una PR. En esa PR, el workflow comprueba que cada servicio nuevo responde a su GetCapabilities y tiene capas en Web Mercator: el resumen del job lista cuáles valen, y la comprobación falla si alguno no; hay que quitarlo antes de fusionar. Cuenta como uso de la suscripción de Claude, no de la API.

En local: `pnpm --filter map-editor-catalog collect` (todo el catálogo) o `collect --check` (solo los servicios nuevos de la lista).

El componente usa por defecto el catálogo publicado en este repositorio; otro se indica con el atributo `catalog-url`. API: `searchCatalog(catalogo, texto, { kind })`, `wmsCatalogLayers` y `wmtsCatalogLayers`.

## Consultar información (GetFeatureInfo)

La herramienta **Información** (botón ⓘ, tecla **I**) consulta lo que hay en un punto en las capas WMS y WMTS. Al tocar el mapa se consultan **a la vez todas las capas WMS y WMTS visibles** que el servicio permite consultar (en los WMS, las marcadas como `queryable`; en los WMTS, las que declaran `InfoFormat`). En el panel de capas, los WMS consultables lo indican con «· consultable».

Los resultados salen en un panel (abajo a la izquierda; en el móvil, a todo el ancho):

- **una sección por capa con datos**, en el orden del panel de capas (la de arriba primero). Si el servicio devuelve GeoJSON/JSON se ve una tabla de atributos por entidad; si devuelve HTML, se muestra aislado (sin scripts ni acceso a la página); si es texto o GML, tal cual;
- **«Sin datos en este punto»**, al final, con las capas que no tienen nada ahí. Si una falla (error del servicio, sin CORS y sin proxy…), el motivo aparece junto a su nombre;
- si no hay ninguna capa consultable visible, un aviso.

Una consulta nueva sustituye a la anterior; el panel se cierra con la X o al cambiar de herramienta (Esc vuelve a Seleccionar). Se pide el formato más útil que ofrezca el servicio (GeoJSON > JSON > HTML > texto > GML). Si el servicio rechaza ese formato aunque lo anuncie (ArcGIS responde «Parameter 'InfoFormat' contains unacceptable value»), se prueban los demás que anuncia y después los habituales, y la capa se queda con el primero que funcione. En los WMS se consulta una ventana de 101 × 101 px a la escala del mapa (la tolerancia del servidor equivale a la de la pantalla); en los WMTS, el píxel de la tesela que se está viendo. Si el servicio no permite CORS, se usa el proxy como en las imágenes.

API: `identify([lng, lat])` (devuelve los resultados y emite `feature-info`), `clearFeatureInfo()` y `getQueryableRasterLayers()`; sin mapa, `wmsFeatureInfoUrl`, `wmtsFeatureInfoUrl`, `parseFeatureInfo`, `orderInfoFormats` e `isInfoFormatError`.

### Catastro

Si hay visible una capa del Catastro (WMS o WMTS de `ovc.catastro.meh.es`, `ovc.catastro.hacienda.gob.es` o `sedecatastro.gob.es`), la consulta añade una sección **Catastro** arriba del panel, con los servicios públicos de datos no protegidos de la Dirección General del Catastro (los titulares y el valor catastral están protegidos y no se muestran):

- **referencia catastral** y dirección de la parcela del punto (OVCCoordenadas). Si el punto no cae en ninguna parcela (una calle, un camino), las más cercanas con su distancia, para elegir;
- **datos del inmueble** (OVCCallejero, Consulta_DNPRC): clase (urbano, rústico o de características especiales), uso principal, superficie construida, año de construcción, coeficiente de participación, construcciones (vivienda, elementos comunes… con su superficie) y, en rústica, los cultivos de cada subparcela. Si hay división horizontal, una lista de inmuebles para elegir;
- **edificio** (WFS INSPIRE de edificios): uso, estado, año, plantas sobre y bajo rasante, viviendas, inmuebles y superficie construida;
- **foto de fachada**, si el Catastro la tiene;
- **«Ficha en la Sede»** y **«Ver en el mapa de la Sede»**, que abren la Sede Electrónica del Catastro en una pestaña nueva;
- **«Cargar la parcela como capa»**: descarga el polígono de la parcela (WFS INSPIRE de parcelas) a la capa «Parcelas del Catastro» (se crea si no existe), con la referencia, la superficie y la etiqueta, y lo selecciona.

Cada consulta falla por separado: si una no responde, su error sale en la sección y el resto se muestra. Los servicios del Catastro no permiten CORS, así que se usa el proxy (`wms-proxy`) como con las imágenes.

API: `catastroAt([lng, lat])`, `selectCatastro(rc)`, `loadCatastroParcel(rc)` y el campo `catastro` del evento `feature-info`; sin mapa, `rcAtPointUrl`, `propertyDataUrl`, `parcelWfsUrl`, `buildingWfsUrl`, `sedeFichaUrl`… y sus lectores (`parseRcAtPoint`, `parsePropertyData`, `parseBuildings`, `parseParcel`).


## Medir

El botón de la regla (atajo `R`) mide sin cambiar los datos. Cada toque añade un punto, con snap, así que la Z la aporta el enganche. La barra inferior muestra en vivo:
- la longitud en planta;
- la longitud en 3D y el desnivel, si los puntos tienen cota;
- con tres o más puntos, el área y el perímetro del polígono que forman.

Las medidas son geodésicas. Doble clic, Intro o *Terminar* acaba la medida, y el siguiente toque empieza otra. El panel de atributos también muestra la longitud de la línea o el área del polígono seleccionado.

## Distancia y rumbo al dibujar

Mientras se dibuja una línea o un polígono, o se continúa una línea, la barra inferior tiene dos campos para colocar el siguiente vértice:
- **Distancia** en metros desde el vértice anterior.
- **Rumbo** en grados desde el norte, en sentido horario. Si se deja vacío, se usa la dirección hacia el cursor, o la del último tramo.

Se confirma con Intro o con *+*. En el PC basta con empezar a teclear un número con el foco en el mapa. API: `editor.addVertexByDistance(distancia, rumbo?)`.

## Desplazar en paralelo, zona de influencia y ejes

En «Sobre la selección» del menú «Geometría»:
- **Desplazar en paralelo…** (líneas): crea una paralela a la distancia indicada. Si es positiva queda a la izquierda según el sentido de la línea; si es negativa, a la derecha. En los vértices los tramos se prolongan hasta cortarse, con chaflán en ángulos muy agudos. Por defecto crea copias con los mismos atributos; desmarcando la opción, mueve las originales. Conserva la Z.
- **Zona de influencia (buffer)…:** crea polígonos a la distancia indicada de puntos, líneas o polígonos (en polígonos, una distancia negativa los encoge).
  - Se guardan en una capa nueva, con los campos de origen, o en una capa de polígonos existente (los atributos pasan por nombre).
  - Se pueden fundir en un solo polígono, que queda sin atributos.
  - Se puede elegir el número de segmentos de las curvas.

- **Ejes de polígonos…:** crea la línea central de los polígonos alargados seleccionados (calles, ríos, canales…). Es el esqueleto del polígono, calculado con el diagrama de Voronoi de su borde:
  - **Ramas cortas.** Se quitan las ramas sueltas de menos de la longitud indicada. En automático es 1,5 veces el ancho medio del polígono: así desaparecen las que van hacia las esquinas y se mantienen los cruces con otras calles. Un cruce en T da tres tramos.
  - **Unir los polígonos que se tocan.** Aparece al seleccionar varios y está activada por defecto: los polígonos que comparten borde o se solapan se unen antes de calcular, así que dos calles que forman una T o un cruce dan un eje conectado en la intersección. Cada grupo da una entidad con los atributos del primer polígono seleccionado. Desactivada, cada polígono da su propio eje, que acaba en su borde. Si entre dos polígonos queda una rendija, aunque sea mínima, no se unen.
  - **Solo el eje principal.** Deja únicamente el eje más largo de cada polígono, sin ramificaciones.
  - **Prolongar hasta el borde.** Está activado por defecto: los extremos sueltos llegan hasta el borde del polígono.
  - **Dónde se guarda.** En una capa nueva de líneas con los campos de origen, o en una capa de líneas que ya exista (los atributos pasan por nombre). Cada polígono (o grupo unido) da una entidad, que es una multilínea si tiene varios tramos.
  - **Límites.** Un polígono con huecos (una rotonda, por ejemplo) da un eje cerrado alrededor del hueco. En formas que no son alargadas, como un cuadrado o un círculo, el resultado tiene poco sentido. Los ejes no llevan Z.

API: `offsetSelection({ distance, keepOriginal })`, `bufferSelection({ distance, segments, dissolve, targetLayerId })`, `centerlineSelection({ minBranch, mainOnly, extend, merge, targetLayerId })`, y las funciones puras `offsetLine`, `bufferGeometry` y `centerline`.

## Copiar y pegar entre capas

- **Copiar:** *Copiar* (menú «Geometría» o Ctrl+C) copia las entidades seleccionadas. También las deja como GeoJSON en el portapapeles del sistema, si el navegador lo permite.
- **Pegar:** *Pegar* (Ctrl+V) las pega en la capa activa, en la misma posición, como entidades nuevas y en una sola operación al deshacer.
- **Atributos:** se emparejan por nombre, sin distinguir mayúsculas, tildes ni guiones bajos. Si algún campo copiado no tiene destino, se abre un diálogo para elegir de qué campo toma su valor cada campo de la capa y qué campos copiados se añaden a la capa (los no marcados se pierden).
- **Geometría:** las entidades que la capa no admite (por ejemplo, líneas en una capa de polígonos) no se pegan, y el menú lo explica. La Z se adapta a la capa de destino.

API: `copySelection()`, `getClipboardInfo()`, `getPastePlan(capa)`, `paste({ targetLayerId, mapping, addFields })`, `requestPaste()` y los eventos `clipboard-changed` y `paste-mapping-needed`.

## Validación de geometrías

El botón del escudo (último de la barra) abre abajo el panel de **Validación**. Se elige qué validar (capa activa, capas visibles, todas o la selección) y se pulsa *Validar*. A partir de ahí, cada edición vuelve a comprobar solo las entidades que cambian: al corregir algo a mano, su incidencia desaparece sola. El botón muestra cuántas quedan.

Las reglas solo miran la geometría, no lo que representa cada objeto:

| Regla | Nivel | Arreglo automático |
|---|---|---|
| Geometría vacía | Error | Borrar la entidad |
| Coordenadas no válidas (no numéricas o fuera de rango) | Error | — |
| Pocos vértices (línea < 2 distintos, anillo < 3) | Error | Quitar la parte |
| Anillo sin cerrar (en planta o en cota) | Error | Cerrar el anillo |
| Anillo que se corta o se toca a sí mismo | Error | — |
| Anillos o partes que se cruzan | Error | — |
| Hueco fuera del exterior o dentro de otro hueco | Error | — |
| Parte de un multipolígono dentro de otra | Error | — |
| Orientación del anillo (RFC 7946: exterior antihorario, huecos horarios) | Aviso | Invertir el anillo |
| Vértice repetido (dentro de las tolerancias XY y Z) | Aviso | Quitar el vértice |
| Vértices superpuestos en planta con distinta Z | Aviso | — |
| Pico (el trazado vuelve sobre sí mismo) | Aviso | Quitar el vértice |
| Línea que se cruza consigo misma | Aviso | — |
| Elemento minúsculo (longitud o área bajo el mínimo) | Aviso | Quitar la parte |
| Z incompleta en capa 3D | Aviso | Completar la Z |
| Entidad duplicada en la misma capa | Aviso | Borrar la copia |

- **Ir a una incidencia:** al tocarla en la lista, el mapa va a ella, selecciona la entidad y marca el punto (el cruce, el vértice…). En el mapa, los errores se ven en rojo y los avisos en naranja.
- **Arreglar:** una incidencia o *todas* las de una regla, en una sola operación que se deshace de una vez. Las entidades corregidas quedan marcadas como modificadas, igual que al editarlas a mano.
- **Ignorar:** da una incidencia por buena. Se recuerda en la sesión y se puede volver a ver con *Ver ignoradas*.
- **Configuración** (engranaje del panel): tolerancia **XY** y tolerancia **Z** en metros (1 mm por defecto), longitud y área mínimas, ángulo de pico y reglas activas. Al guardar se repite la validación.
- **Informe:** se descarga en CSV o en GeoJSON (un punto por incidencia).
- **Al descargar una capa con errores** (no avisos) se pide confirmación, sin bloquear la descarga.

En el móvil el panel ocupa la parte inferior y se puede plegar. En la demo, *Geometrías con errores* carga un fichero de prueba.

API: `editor.validate({ scope })`, `getIssues()`, `getValidationSummary()`, `focusIssue(id)`, `fixIssue(id)`, `fixIssues(ids)`, `setIssueIgnored(id)`, `setValidationConfig({ xyTolerance, zTolerance, … })`, `issueReport('csv' | 'geojson')`, `layerErrorCount(capa)` y el evento `validation-changed`. Las reglas también se pueden usar sin mapa: `checkGeometry(geometría, { config, hasZ })` y la clase `Validator`. En el Web Component y en Angular, la configuración inicial se pasa con la propiedad o entrada `validation`.

## Idiomas

La interfaz está en **español** e **inglés**. Sin indicar nada, usa el idioma del navegador si está traducido y, si no, el inglés. Para fijarlo:

- Web Component: `<map-editor lang="en">` (se puede cambiar en caliente: `editor.lang = 'es'`).
- Angular: entrada `lang` de `<me-map-editor>` o `provideMapEditor({ lang: 'en' })`.
- Núcleo: `setLocale('en')`; `t(clave, parámetros)` traduce, `detectLocale()` elige el del navegador y el evento `i18nEvents.on('locale-changed', …)` avisa del cambio.

La demo tiene un selector de idioma arriba a la derecha (se recuerda en el navegador).

Los textos se buscan por clave en diccionarios por idioma (`packages/web-component/src/i18n/es.ts` es la referencia y `en.ts` su traducción; TypeScript y una prueba comprueban que no falte ninguna clave ni parámetro). Los plurales usan las reglas de `Intl.PluralRules` de cada idioma y los números se formatean con `Intl`. Para añadir otro idioma o cambiar textos: `registerMessages('fr', { … })`.

Los textos que genera el núcleo (avisos, errores de lectura y de los servicios, motivos de las herramientas y acciones desactivadas, instrucciones de la barra inferior, reglas e incidencias de la validación, nombres de los mapas base, etiquetas del historial y formato de longitudes y áreas) tienen sus propios diccionarios en `packages/core/src/messages/` (`es.ts` y `en.ts`), con las mismas comprobaciones. Al cambiar de idioma, las incidencias de la validación y las instrucciones se rehacen en el idioma nuevo; los avisos ya mostrados no cambian. El informe CSV de la validación usa el idioma activo (cabeceras incluidas); el GeoJSON mantiene sus nombres de campo para que otros programas lo lean igual.

## Paneles

**Filtro de capas:** encima de la lista de capas hay siempre un cuadro para filtrarlas por nombre. Filtra según se escribe, sin distinguir mayúsculas ni tildes, y la cabecera indica cuántas se muestran («Capas (3 de 12)»). La X dentro del cuadro, o Esc, lo limpia.

En escritorio, los paneles de capas y de atributos van en una columna y **cada uno tiene su propio scroll**. En pantallas estrechas (móvil) el botón de capas despliega la lista, y los atributos de la entidad seleccionada salen solos en una hoja inferior que aparece **plegada** (solo la cabecera, para no tapar el mapa); se despliega con la flecha y se cierra con la X hasta la siguiente selección. No aparece mientras se dibuja ni con la tabla de vértices abierta.

## Estilo de las capas

Cada capa de la lista muestra su **símbolo** según el tipo, como en una leyenda: un punto, una línea o un rectángulo (las capas mixtas, un rectángulo con un punto), con sus colores, grosor y trazo. Al tocarlo se abre debajo el editor de estilo; los cambios se ven al momento en el mapa y se guardan con la sesión.

| Tipo | Opciones |
| --- | --- |
| Puntos | color, opacidad, tamaño, color y grosor del borde |
| Líneas | color, grosor, trazo (continuo, discontinuo, punteado, raya y punto) y opacidad |
| Polígonos | relleno y su opacidad, color, grosor (0 = sin contorno), trazo y opacidad del contorno |
| Mixtas | todas las anteriores |

Las entidades seleccionadas siguen pintándose en amarillo, y las nuevas o modificadas con su halo verde o naranja (en los puntos, el borde). Por API: `editor.updateLayer(id, { style: { lineWidth: 4, lineDash: 'dashed' } })` cambia solo las propiedades indicadas (tipo `LayerStyle`).

## Herramientas de dibujo y capa activa

Las herramientas de dibujo se dibujan siempre en la **capa activa** y solo están disponibles cuando esta es editable, visible y del tipo correspondiente: *punto* en capas de puntos, *línea* en capas de líneas y *polígono* en capas de polígonos (las capas de tipo mixto admiten las tres). La barra solo muestra las que sirven; si cambias de capa mientras dibujas, vuelve a *Seleccionar*. El núcleo lo exige también por API y atajos: `editor.getAvailableTools()`, `editor.isToolAvailable(id)` y el evento `available-tools-changed`.

## Cota Z al dibujar y editar

La Z de cada vértice nuevo se decide así, para que el snap la encuentre siempre:

- Si se engancha a un elemento con cota, hereda su Z (o la interpola en una arista).
- Si no, **continúa a la cota del vértice anterior**; los del principio toman la del primero enganchado. Si no hay ningún enganche, se usa la **Z por defecto** de la capa (campo «Z por defecto» del panel de capas, en capas 3D).
- Una capa **nueva** 2D que se engancha a elementos con cota pasa a 3D; una capa 2D **de fichero** descarta la cota (con un aviso).

## Operaciones largas

`editor.on('busy-changed', ({ busy, label }) => …)` avisa de que se están leyendo ficheros, recuperando la sesión o generando un fichero. `<map-editor>` lo muestra como un aviso con indicador de progreso (al menos 0,45 s, para que no parpadee).

## Snapping

```ts
editor.setSnapConfig({
  tolerancePx: 12,
  defaultTypes: ['vertex', 'endpoint', 'edge', 'midpoint', 'intersection'],
  defaultTargets: ['*'],                      // capas a las que engancharse si no hay regla
  rules: { tuberias: ['self', 'acometidas'] }, // capa que editas → capas destino
  targets: { parcelas: { types: ['vertex'], priority: 1 } },
  inheritZ: true,                              // heredar/interpolar la Z del destino
  zTolerance: 0.01,                            // misma cota = conectados en 3D
});
```

La configuración es JSON serializable. Desde la interfaz se edita con el botón ⚙ de la barra de herramientas.

## Atajos de teclado

| Tecla | Acción |
|---|---|
| V · P · L · G · M · E · R · I | Seleccionar · Punto · Línea · Polígono · Mover · Tabla de vértices · Medir · Información de capas WMS/WMTS (P, L y G solo si la capa activa es de ese tipo) |
| Ctrl+C · Ctrl+V | Copiar la selección · Pegar en la capa activa |
| S | Activar/desactivar snapping |
| Ctrl+Z · Ctrl+Y (Ctrl+Mayús+Z) | Deshacer · Rehacer |
| Supr / Retroceso | Borrar selección (en dibujo: quitar el último vértice) |
| Intro · doble clic | Terminar línea o polígono |
| Esc | Cancelar dibujo o arrastre · quitar selección |
| Mayús+clic · Mayús+arrastrar | Añadir a la selección · Selección por rectángulo |
| Alt+clic en vértice | Borrar vértice |

En el móvil, donde no hay Mayús, el botón **Añadir a la selección** de la barra hace lo mismo mientras está activo: cada toque añade o quita una entidad de la selección (también en la tabla de atributos) y arrastrar dibuja el rectángulo de selección en lugar de mover el mapa (para desplazarte, desactívalo). Desde código: `editor.setAdditiveSelection(true)` / `editor.isAdditiveSelection()` (evento `selection-mode-changed`).

## Formatos

| Formato | Leer | Escribir | Notas |
|---|---|---|---|
| GeoJSON | ✅ | ✅ | Respeta el miembro `crs` (GeoJSON 2008) |
| Shapefile | ✅ | ✅ | Lector/escritor propio con Z; codificación por `.cpg` o deducida (UTF-8 / Windows-1252); un fichero por tipo de geometría si la capa es mixta |
| GeoPackage | ✅ | ✅ | sql.js (wasm, ~600 KB, se carga al usarse) |
| FlatGeobuf | ✅ | ✅ | |
| KML / KMZ | ✅ | ✅ | Siempre WGS84 |
| GPX | ✅ | ✅ | Puntos y tracks; sin polígonos |
| DXF, GML, CSV, MapInfo, DGN, FileGDB… | ✅ | DXF, GML, CSV | GDAL-WASM (~10 MB, solo si se necesita) |

## Limitaciones conocidas

- MapLibre es 2.5D: la Z se ve en la barra de estado, en el formulario de atributos y en los avisos de cruce, no como geometría en 3D.
- ED50 se transforma con parámetros aproximados (±1-2 m). Para precisión centimétrica hace falta la rejilla NTv2 del IGN.
- La vista del mapa se guarda aparte y de forma ligera al moverlo (`flushSession()` fuerza el guardado). El autoguardado de las capas serializa todas en cada guardado (con retardo de 1,5 s). Con capas de cientos de miles de entidades conviene desactivarlo o usar un `SessionStorage` propio.
- La política de uso de `tile.openstreetmap.org` no permite uso intensivo: en producción, configura `osm-tile-url` con un proveedor propio.
