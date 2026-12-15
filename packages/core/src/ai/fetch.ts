import { proxiedUrl } from '../wms/source.js';
import { tr } from '../messages/index.js';
import { ProviderError } from './types.js';

/**
 * `fetch` de los proveedores: primero directo y, si falla por red o CORS (no llega respuesta) y hay
 * proxy, a través del proxy CORS del editor (`proxy/`, que reenvía el método, el cuerpo y las
 * cabeceras de la clave). Un error HTTP del proveedor no se reintenta.
 */
export function providerFetch(proxy: string | null, baseFetch: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    try {
      return await baseFetch(input, init);
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || init?.signal?.aborted) throw err;
      if (!proxy) throw new ProviderError(networkHint(url), undefined, true);
      try {
        return await baseFetch(proxiedUrl(proxy, url), init);
      } catch (err2) {
        if ((err2 as Error)?.name === 'AbortError' || init?.signal?.aborted) throw err2;
        throw new ProviderError(networkHint(url), undefined, true);
      }
    }
  };
}

function networkHint(url: string): string {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* URL relativa */
  }
  return tr('core.ai.network', { host });
}

/** Texto de error de una respuesta HTTP del proveedor (su mensaje, si lo da). */
export async function httpError(res: Response): Promise<ProviderError> {
  let detail = '';
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
      detail = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? body;
    } catch {
      detail = body;
    }
  } catch {
    /* sin cuerpo */
  }
  return new ProviderError(`HTTP ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`, res.status);
}
