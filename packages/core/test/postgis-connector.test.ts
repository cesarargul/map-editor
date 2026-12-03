import { describe, expect, it } from 'vitest';
import { connectorDownloads, detectOs, versionBefore } from '../src/postgis/connector.js';

describe('conector PostGIS (cliente)', () => {
  it('detecta el sistema operativo para ofrecer la descarga adecuada', () => {
    expect(detectOs({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe('windows');
    expect(detectOs({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' })).toBe('macos');
    expect(detectOs({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })).toBe('linux');
    expect(detectOs({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)' })).toBe('android');
    expect(detectOs({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' })).toBe('ios');
  });

  it('enlaza los ejecutables de la última release', () => {
    const d = connectorDownloads();
    expect(d.map((x) => x.file)).toEqual(['map-editor-pg-windows-x64.exe', 'map-editor-pg-macos-arm64', 'map-editor-pg-macos-x64', 'map-editor-pg-linux-x64', 'map-editor-pg-linux-arm64']);
    expect(d[0]!.url).toBe('https://github.com/cesarargul/map-editor/releases/download/conector-v0.1.0/map-editor-pg-windows-x64.exe');
  });

  it('compara versiones', () => {
    expect(versionBefore('0.1.0', '0.2.0')).toBe(true);
    expect(versionBefore('0.10.0', '0.9.1')).toBe(false);
    expect(versionBefore('1.0.0', '1.0.0')).toBe(false);
  });
});
