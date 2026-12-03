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
    expect((await handle(req(good, { method: 'POST', body: 'x' }), env, fetchImpl)).status).toBe(405);
    expect((await handle(req(good, { method: 'OPTIONS' }), env, fetchImpl)).status).toBe(204);
  });

  it('sigue redirecciones solo hacia servidores permitidos', async () => {
    const fetchImpl = (async (u: string) =>
      u.includes('www.ign.es') ? new Response(null, { status: 302, headers: { Location: 'https://evil.com/x' } }) : ok()) as unknown as typeof fetch;
    const res = await handle(new Request('https://p.test/?url=' + encodeURIComponent('https://www.ign.es/a')), env, fetchImpl);
    expect(res.status).toBe(403);
  });
});
