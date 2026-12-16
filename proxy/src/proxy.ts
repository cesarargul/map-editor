/**
 * Proxy CORS para servicios WMS: `GET /?url=<destino codificado>&<más parámetros>`. Pide el destino
 * (añadiéndole los parámetros extra, p. ej. la BBOX de cada tesela) y devuelve la respuesta con
 * cabeceras CORS. También acepta `POST` (asistente IA: reenvía cuerpo y claves, sin caché). No es
 * un proxy abierto: solo atiende a los orígenes y servidores permitidos.
 */

export interface ProxyEnv {
  /** Servidores de destino permitidos, separados por comas: `*.ign.es,ovc.catastro.meh.es` (`*` = cualquiera). */
  ALLOWED_HOSTS?: string;
  /** Webs que pueden usar el proxy (cabecera Origin), separadas por comas (`*` o vacío = cualquiera). */
  ALLOWED_ORIGINS?: string;
}

const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/** El servidor encaja en la lista (`*.dominio.es` incluye `dominio.es` y sus subdominios). */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase();
  return patterns.some((p) => p === '*' || p === h || (p.startsWith('*.') && (h === p.slice(2) || h.endsWith(p.slice(1)))));
}

/** Direcciones internas que nunca se piden (evita usar el proxy para llegar a la red interna). */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return h.includes(':');
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** URL de destino: el parámetro `url` más el resto de parámetros de la petición. */
export function targetFrom(requestUrl: URL): URL | string {
  const raw = requestUrl.searchParams.get('url');
  if (!raw) return 'Falta el parámetro url.';
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return 'El parámetro url no es una URL válida.';
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return 'Solo se admiten URL http y https.';
  for (const [k, v] of requestUrl.searchParams) if (k !== 'url') target.searchParams.append(k, v);
  return target;
}

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const error = (status: number, message: string, origin: string | null) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...corsHeaders(origin) } });

/** Cabeceras que se reenvían en un POST: tipo de contenido y claves de los proveedores de IA. */
const FORWARD = /^(accept|content-type|authorization|x-api-key|x-goog-api-key|anthropic-[a-z-]+|openai-[a-z-]+|x-opencode-[a-z-]+|http-referer|x-title)$/;

function forwardHeaders(request: Request): Headers {
  const out = new Headers();
  for (const [k, v] of request.headers) if (FORWARD.test(k.toLowerCase())) out.set(k, v);
  return out;
}

/** Atiende una petición. `fetchImpl` permite probarlo sin red. */
export async function handle(request: Request, env: ProxyEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const origin = request.headers.get('Origin');
  const origins = list(env.ALLOWED_ORIGINS);
  if (origin && origins.length && !origins.includes('*') && !origins.includes(origin.toLowerCase())) return error(403, 'Origen no permitido.', null);
  if (request.method === 'OPTIONS') {
    // `*` no incluye `Authorization`: se devuelven las cabeceras pedidas (las claves del asistente IA)
    const asked = request.headers.get('Access-Control-Request-Headers');
    return new Response(null, { status: 204, headers: { ...corsHeaders(origin), ...(asked ? { 'Access-Control-Allow-Headers': asked } : {}) } });
  }
  const post = request.method === 'POST';
  if (request.method !== 'GET' && request.method !== 'HEAD' && !post) return error(405, 'Método no permitido.', origin);

  let target = targetFrom(new URL(request.url));
  if (typeof target === 'string') return error(400, target, origin);
  const hosts = list(env.ALLOWED_HOSTS);
  // Seguir redirecciones a mano, comprobando cada destino
  for (let hop = 0; hop < 4; hop++) {
    if (isPrivateHost(target.hostname)) return error(403, 'Destino no permitido.', origin);
    if (!hostAllowed(target.hostname, hosts.length ? hosts : ['*'])) return error(403, `Servidor no permitido: ${target.hostname}`, origin);
    // POST (asistente IA): se reenvían el cuerpo y las cabeceras de la clave y no se siguen redirecciones
    const res: Response = post
      ? await fetchImpl(target.toString(), { method: 'POST', redirect: 'manual', headers: forwardHeaders(request), body: await request.arrayBuffer() })
      : await fetchImpl(target.toString(), { method: request.method, redirect: 'manual', headers: { Accept: request.headers.get('Accept') ?? '*/*' } });
    const location = res.headers.get('Location');
    if (!post && res.status >= 300 && res.status < 400 && location) {
      target = new URL(location, target);
      continue;
    }
    const headers = new Headers(corsHeaders(origin));
    for (const h of ['Content-Type', 'Content-Length', 'Cache-Control', 'Expires', 'Last-Modified', 'ETag']) {
      const v = res.headers.get(h);
      if (v) headers.set(h, v);
    }
    if (post) headers.set('Cache-Control', 'no-store');
    else if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'public, max-age=3600');
    return new Response(request.method === 'HEAD' ? null : res.body, { status: res.status, headers });
  }
  return error(508, 'Demasiadas redirecciones.', origin);
}
