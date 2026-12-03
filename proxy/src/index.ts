import { handle, type ProxyEnv } from './proxy.js';

/** Cloudflare Worker: proxy CORS para servicios WMS (ver README). */
export default {
  fetch(request: Request, env: ProxyEnv): Promise<Response> {
    return handle(request, env);
  },
};
