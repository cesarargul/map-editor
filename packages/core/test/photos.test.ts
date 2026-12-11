import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { readFiles } from '../src/io/index.js';
import { exportPhotoPath, formatPhotoList, isImageFile, MemoryPhotoStorage, newPhotoName, parsePhotoList, photoName } from '../src/photos/photos.js';

describe('fotos', () => {
  it('lee y escribe la lista de rutas del campo', () => {
    expect(parsePhotoList('fotos/a.jpg; fotos/b.jpg\nc.png;;')).toEqual(['fotos/a.jpg', 'fotos/b.jpg', 'c.png']);
    expect(parsePhotoList(null)).toEqual([]);
    expect(parsePhotoList(3)).toEqual([]);
    expect(formatPhotoList(['fotos/a.jpg', 'fotos/b.jpg'])).toBe('fotos/a.jpg;fotos/b.jpg');
    expect(photoName('C:\\DCIM\\x.JPG')).toBe('x.JPG');
    expect(isImageFile('a.JPEG')).toBe(true);
    expect(isImageFile('a.geojson')).toBe(false);
  });

  it('pone nombres de fecha y hora sin repetir', () => {
    const d = new Date(2026, 11, 11, 9, 5, 3);
    expect(newPhotoName(d, new Set())).toBe('IMG_20261211_090503.jpg');
    expect(newPhotoName(d, new Set(['img_20261211_090503.jpg', 'img_20261211_090503_2.jpg']))).toBe('IMG_20261211_090503_3.jpg');
  });

  it('solo deja rutas relativas seguras en el ZIP', () => {
    expect(exportPhotoPath('fotos/a.jpg')).toBe('fotos/a.jpg');
    expect(exportPhotoPath('DCIM\\b.jpg')).toBe('DCIM/b.jpg');
    expect(exportPhotoPath('../a.jpg')).toBe('fotos/a.jpg');
    expect(exportPhotoPath('/home/u/a.jpg')).toBe('fotos/a.jpg');
    expect(exportPhotoPath('C:\\fotos\\a.jpg')).toBe('fotos/a.jpg');
  });

  it('guarda por nombre sin distinguir mayúsculas', async () => {
    const s = new MemoryPhotoStorage();
    await s.put('A.jpg', new Blob(['x']));
    expect(await (await s.get('a.JPG'))!.text()).toBe('x');
    expect(await s.list()).toEqual(['a.jpg']);
    await s.clear();
    expect(await s.get('a.jpg')).toBeNull();
  });

  it('separa las imágenes al leer un ZIP con datos y fotos', async () => {
    const zip = new JSZip();
    zip.file('arquetas.geojson', JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-3.7, 40.4] }, properties: { fotos: 'fotos/a.jpg' } }] }));
    zip.file('fotos/a.jpg', new Uint8Array([0xff, 0xd8, 0xff]));
    const res = await readFiles([{ name: 'campo.zip', data: await zip.generateAsync({ type: 'uint8array' }) }]);
    expect(res.errors).toEqual([]);
    expect(res.layers).toHaveLength(1);
    expect(res.images.map((i) => i.name)).toEqual(['fotos/a.jpg']);
  });
});

describe('ajustes de las fotos', () => {
  it('WebP a 2048 px por defecto y valores fuera de rango corregidos', async () => {
    const { normalizePhotoSettings, DEFAULT_PHOTO_SETTINGS } = await import('../src/photos/photos.js');
    expect(DEFAULT_PHOTO_SETTINGS).toEqual({ maxSize: 2048, format: 'webp', quality: 0.85 });
    expect(normalizePhotoSettings({ maxSize: 0, format: 'jpeg', quality: 1 })).toEqual({ maxSize: 0, format: 'jpeg', quality: 1 });
    expect(normalizePhotoSettings({ maxSize: 10, quality: 0.923 })).toEqual({ maxSize: 64, format: 'webp', quality: 0.92 });
    expect(normalizePhotoSettings({ maxSize: -5, format: 'png' as never, quality: 7 }, { maxSize: 1024, format: 'jpeg', quality: 0.7 })).toEqual({ maxSize: 1024, format: 'jpeg', quality: 1 });
    expect(normalizePhotoSettings({ quality: Number.NaN }, { maxSize: 1024, format: 'jpeg', quality: 0.7 }).quality).toBe(0.7);
  });
});
