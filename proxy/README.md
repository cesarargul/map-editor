# Proxy CORS para servicios WMS

Muchos servicios WMS no envían las cabeceras CORS, y el navegador no deja que el editor lea sus respuestas. Este Cloudflare Worker hace de intermediario. El editor le pide `/?url=<destino codificado>&...` y él:

1. Pide el destino, añadiéndole el resto de parámetros (p. ej. la `BBOX` de cada tesela).
2. Devuelve la respuesta con las cabeceras CORS.

**No es un proxy abierto:**
- **`ALLOWED_HOSTS`:** solo llama a los servidores de esta lista. Por defecto `*.es` y las API de los proveedores de IA del asistente (`api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, `opencode.ai`).
- **`ALLOWED_ORIGINS`:** solo atiende a las webs de esta lista (cabecera `Origin`).
- **Direcciones internas:** nunca pide direcciones privadas (`localhost`, `10.x`, `192.168.x`…).
- **Redirecciones:** sigue como máximo 3 y comprueba cada destino.
- **Métodos:** `GET` y `HEAD`; `POST` para el asistente IA, que reenvía el cuerpo y solo las cabeceras de tipo y clave (`Authorization`, `x-api-key`, `anthropic-*`, `x-opencode-*`…), sin caché y sin seguir redirecciones.

## Despliegue

```sh
cd proxy
npx wrangler login
# Edita ALLOWED_ORIGINS (y si quieres ALLOWED_HOSTS) en wrangler.toml
npx wrangler deploy
```

Sin Node en el equipo también se puede crear desde el panel de Cloudflare (*Workers & Pages* → *Create Worker*): pega el código empaquetado en un solo fichero (`npx esbuild src/index.ts --bundle --format=esm --outfile=worker.js`) y añade `ALLOWED_HOSTS` y `ALLOWED_ORIGINS` en *Settings* → *Variables and Secrets* (sin ellas atiende a cualquier web y llama a cualquier servidor).

Wrangler muestra la URL del Worker, p. ej. `https://map-editor-proxy.<tu-cuenta>.workers.dev/`. El plan gratuito de Cloudflare permite 100.000 peticiones al día. Cada tesela es una petición, así que conviene usarlo solo con los servicios que lo necesitan; es el comportamiento por defecto (`auto`).

## Uso en el editor

```html
<map-editor wms-proxy="https://map-editor-proxy.<tu-cuenta>.workers.dev/"></map-editor>
```

- **Modo `auto`** (por defecto): se intenta la conexión directa y, si falla por CORS, se usa el proxy para ese servicio.
- **Modo `always`:** usa siempre el proxy (`wms-proxy-mode="always"`).
- **Modo `never`:** nunca lo usa (`wms-proxy-mode="never"`).

Desde el núcleo: `new MapEditor({ wmsProxy, wmsProxyMode })` o `editor.setWmsProxy(url, modo)`.

Cualquier otro proxy sirve si sigue el mismo contrato: el destino en el parámetro `url` y el resto de parámetros añadidos al destino.

## Pruebas

```sh
pnpm --filter map-editor-proxy test
```
