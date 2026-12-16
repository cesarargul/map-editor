import { describe, expect, it } from 'vitest';
import { handle, hostAllowed, isPrivateHost, targetFrom } from '../src/proxy.js';

const env = { ALLOWED_HOSTS: '*.ign.es,ovc.catastro.meh.es', ALLOWED_ORIGINS: 'https://app.test' };
const ok = (body = 'ok', headers: Record<string, string> = { 'Content-Type': 'image/png' }) => new Response(body, { status: 200, headers });

describe('proxy', () => {
  it('servidores permitidos y direcciones internas', () => {
    expect(hostAllowed('www.ign.es', ['*.ign.es'])).toBe(true);
    expect(hostAllowed('ign.es', ['*.ign.es'])).toBe(true);
    expect(hostAllowed('malign.es', ['*.ign.es'])).toBe(false);
    expect(hostAllowed('cualquiera.com', ['*'])).toBe(true);
    for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '[::1]']) expect(isPrivateHost(h)).toBe(true);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('www.ign.es')).toBe(false);
  });

  it('el destino lleva los parámetros extra (la BBOX de las teselas)', () => {
    const t = targetFrom(new URL('https://p.test/?url=' + encodeURIComponent('https://www.ign.es/wms?LAYERS=a') + '&BBOX=1,2,3,4'));
    expect(String(t)).toBe('https://www.ign.es/wms?LAYERS=a&BBOX=1%2C2%2C3%2C4');
    expect(targetFrom(new URL('https://p.test/'))).toMatch(/Falta/);
    expect(targetFrom(new URL('https://p.test/?url=file%3A%2F%2F%2Fetc%2Fpasswd'))).toMatch(/http/);
  });

  it('pide el destino y añade CORS; rechaza orígenes, servidores y métodos no permitidos', async () => {
    let asked = '';
    const fetchImpl = (async (u: string) => ((asked = u), ok())) as unknown as typeof fetch;
    const req = (url: string, init: RequestInit & { origin?: string } = {}) => new Request(url, { ...init, headers: { Origin: init.origin ?? 'https://app.test' } });
    const good = 'https://p.test/?url=' + encodeURIComponent('https://www.ign.es/wms?REQUEST=GetMap') + '&BBOX=0,0,1,1';
    const res = await handle(req(good), env, fetchImpl);
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.test');
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(asked).toBe('https://www.ign.es/wms?REQUEST=GetMap&BBOX=0%2C0%2C1%2C1');
    expect((await handle(req(good, { origin: 'https://otra.test' }), env, fetchImpl)).status).toBe(403);
    expect((await handle(req('https://p.test/?url=' + encodeURIComponent('https://evil.com/x')), env, fetchImpl)).status).toBe(403);
    expect((await handle(req('https://p.test/?url=' + encodeURIComponent('http://127.0.0.1/x')), { ALLOWED_HOSTS: '*' }, fetchImpl)).status).toBe(403);
    expect((await handle(req(good, { method: 'PUT', body: 'x' }), env, fetchImpl)).status).toBe(405);
    expect((await handle(req(good, { method: 'OPTIONS' }), env, fetchImpl)).status).toBe(204);
  });

  it('sigue redirecciones solo hacia servidores permitidos', async () => {
    const fetchImpl = (async (u: string) =>
      u.includes('www.ign.es') ? new Response(null, { status: 302, headers: { Location: 'https://evil.com/x' } }) : ok()) as unknown as typeof fetch;
    const res = await handle(new Request('https://p.test/?url=' + encodeURIComponent('https://www.ign.es/a')), env, fetchImpl);
    expect(res.status).toBe(403);
  });

  it('POST (asistente IA): reenvía cuerpo y claves, sin caché ni redirecciones', async () => {
    let got: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => ((got = { url, init }), ok('data: {}\n\n', { 'Content-Type': 'text/event-stream', 'Cache-Control': 'public, max-age=60' }))) as unknown as typeof fetch;
    const aiEnv = { ALLOWED_HOSTS: 'api.anthropic.com', ALLOWED_ORIGINS: 'https://app.test' };
    const res = await handle(
      new Request('https://p.test/?url=' + encodeURIComponent('https://api.anthropic.com/v1/messages'), {
        method: 'POST',
        body: '{"a":1}',
        headers: { Origin: 'https://app.test', 'Content-Type': 'application/json', 'x-api-key': 'k', 'anthropic-version': '2023-06-01', 'x-opencode-session': 'ses-1', Cookie: 'no' },
      }),
      aiEnv,
      fetchImpl,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('data: {}\n\n');
    const sent = got!;
    expect(sent.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent.init.method).toBe('POST');
    expect(new TextDecoder().decode(sent.init.body as ArrayBuffer)).toBe('{"a":1}');
    const h = sent.init.headers as Headers;
    expect(h.get('x-api-key')).toBe('k');
    expect(h.get('anthropic-version')).toBe('2023-06-01');
    expect(h.get('x-opencode-session')).toBe('ses-1');
    expect(h.get('content-type')).toBe('application/json');
    expect(h.get('cookie')).toBeNull();
    const redirect = (async () => new Response(null, { status: 307, headers: { Location: 'https://api.anthropic.com/otra' } })) as unknown as typeof fetch;
    const r2 = await handle(new Request('https://p.test/?url=' + encodeURIComponent('https://api.anthropic.com/v1/messages'), { method: 'POST', body: '{}', headers: { Origin: 'https://app.test' } }), aiEnv, redirect);
    expect(r2.status).toBe(307);
    const pre = await handle(new Request('https://p.test/?url=x', { method: 'OPTIONS', headers: { Origin: 'https://app.test', 'Access-Control-Request-Headers': 'authorization,content-type' } }), aiEnv, fetchImpl);
    expect(pre.headers.get('Access-Control-Allow-Headers')).toBe('authorization,content-type');
    expect(pre.headers.get('Access-Control-Allow-Methods')).toContain('POST');
  });
});
