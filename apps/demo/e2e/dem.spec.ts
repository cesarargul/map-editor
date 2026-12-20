import { devices, expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

/**
 * MDT propios: el GeoTIFF de prueba (60×60 celdas de 2 m en ETRS89 / UTM 30, cerca de Madrid) tiene
 * cota 700 + (distancia al borde oeste)/10: de 700 a 712 m. El relieve base simulado está a 650 m.
 */
const TIF = new URL('./fixtures/mdt-utm30.tif', import.meta.url).pathname;
const X0 = 440000;
const Y0 = 4474000;
const N = 60;
const PRJ =
  'PROJCS["ETRS89_UTM_zone_30N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-3.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';

/** El mismo MDT en ESRI ASCII Grid, desplazado 120 m al norte (para no solaparse con el GeoTIFF) y a cota fija. */
function asc(height = 800): string {
  const row = Array(N).fill(String(height)).join(' ');
  return `ncols ${N}\nnrows ${N}\nxllcorner ${X0}\nyllcorner ${Y0 + 120}\ncellsize 2\nNODATA_value -9999\n${Array(N).fill(row).join('\n')}\n`;
}

/** PNG de 256×256 de un solo color (tesela de relieve Terrarium). */
function solidPng(r: number, g: number, b: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = table[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(256, 0);
  ihdr.writeUInt32BE(256, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + 256 * 3);
  for (let i = 0; i < 256; i++) row.set([r, g, b], 1 + i * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 256 }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

/** Relieve base simulado: 650 m en todas partes ((130·256 + 138) − 32768). */
async function mockBase(page: Page) {
  const tile = solidPng(130, 138, 0);
  await page.context().route('https://s3.amazonaws.com/elevation-tiles-prod/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: tile, headers: { 'access-control-allow-origin': '*' } }));
  await page.context().route('**/tile.openstreetmap.org/**', (route) => route.abort());
}

/** Cota del relieve 3D en un punto en metros UTM 30, cuando ya ha llegado (con tolerancia). */
async function waitRelief(page: Page, x: number, y: number, expected: number, tol = 1) {
  await page.waitForFunction(
    ({ x, y, expected, tol }) => {
      const [lng, lat] = window.mapEditorCore.transformPosition([x, y], 'EPSG:25830', 'EPSG:4326');
      const h = window.editor.map.queryTerrainElevation([lng!, lat!]);
      return h != null && Math.abs(h / (window.editor.map.getTerrain()?.exaggeration ?? 1) - expected) < tol;
    },
    { x, y, expected, tol },
    { timeout: 20_000 },
  );
}

/**
 * Centra el MDT a zoom 16 y sin inclinación: con la GPU por software de la CI, la vista inclinada a
 * zoom 18 tarda mucho en cada fotograma (la cota del relieve se consulta igual).
 */
async function frameDem(page: Page) {
  await page.evaluate(({ X0, Y0 }) => {
    const c = window.mapEditorCore.transformPosition([X0 + 60, Y0 + 100], 'EPSG:25830', 'EPSG:4326');
    window.editor.map.jumpTo({ center: [c[0]!, c[1]!], zoom: 16, pitch: 0 });
  }, { X0, Y0 });
}

const terrainTiles = (page: Page) => page.evaluate(() => (window.editor.map.getStyle().sources['me-terrain'] as { tiles?: string[] } | undefined)?.tiles?.[0] ?? null);

test('MDT propio: GeoTIFF y ASC desde el panel, sombreado, relieve 3D, exageración, Subir a cota y quitar', async ({ page }) => {
  await mockBase(page);
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const panel = page.locator('me-layer-panel');
  if (!(await panel.isVisible())) await page.locator('map-editor button[aria-label="Paneles"]').click();

  // GeoTIFF (COG) desde el botón de abrir ficheros
  await panel.locator('input[type=file]').setInputFiles(TIF);
  const row = panel.locator('li[data-dem]');
  await expect(row).toHaveCount(1);
  await expect(panel.locator('h4.sub', { hasText: 'Modelos del terreno' })).toBeVisible();
  await expect(row).toContainText('mdt-utm30');
  await expect(row).toContainText('celda 2 m');
  await expect(row).toContainText('700–712 m');
  const dem = await page.evaluate(() => window.editor.getDems()[0]!);
  expect(dem).toMatchObject({ crs: 'EPSG:25830', ncols: N, nrows: N, visible: true });
  // No es una capa vectorial
  expect(await page.evaluate(() => window.editor.getLayers().length)).toBe(0);
  // Sombreado en el mapa, por debajo de las capas del editor
  expect(await page.evaluate((id) => !!window.editor.map.getLayer(`dem-shade-${id}`), dem.id)).toBe(true);

  // ASC con su .prj: segundo MDT
  await panel.locator('input[type=file]').setInputFiles([
    { name: 'hoja-norte.asc', mimeType: 'text/plain', buffer: Buffer.from(asc()) },
    { name: 'hoja-norte.prj', mimeType: 'text/plain', buffer: Buffer.from(PRJ) },
  ]);
  await expect(row).toHaveCount(2);
  // El último cargado, arriba
  await expect(row.first()).toContainText('hoja-norte');
  expect(await page.evaluate(() => window.editor.getLayers().length)).toBe(0); // el .prj no se toma por un Shapefile

  // Vista 3D. Con la GPU por software de la CI cada fotograma del relieve es muy lento: se pasa en
  // 3D lo justo, sin inclinar, y se sale por la API (un clic esperaría a que la página responda)
  await page.locator('me-view3d').getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForFunction(() => window.editor.is3DView(), undefined, { timeout: 20_000 });
  const tiles = await terrainTiles(page);
  expect(tiles).toMatch(/^me-dem-\d+:\/\/3d\//);
  expect(await page.evaluate(() => window.editor.map.getStyle().sources['me-terrain'] as { maxzoom?: number })).toMatchObject({ maxzoom: 16 });
  await frameDem(page);

  // Ajustes: exageración libre y relieve base
  const view = page.locator('me-view3d');
  await view.getByRole('button', { name: 'Ajustes de la vista 3D' }).click();
  const settings = view.getByRole('group', { name: 'Ajustes de la vista 3D' });
  await expect(settings).toContainText('Donde hay MDT cargado');
  const ex = settings.getByLabel('Exageración vertical');
  await ex.fill('2,5');
  await ex.press('Tab');
  await page.waitForFunction(() => window.editor.map.getTerrain()?.exaggeration === 2.5);
  await ex.fill('0');
  await ex.press('Tab');
  await expect(ex).toHaveValue('2,5'); // fuera de rango: no cambia
  // Plantilla sin {z}: aviso y no se aplica
  await settings.locator('select.base').selectOption('custom');
  const url = settings.getByLabel('Plantilla de las teselas de elevación');
  await url.fill('https://example.com/dem.png');
  await url.press('Tab');
  await expect(page.locator('map-editor')).toContainText('{z}, {x} e {y}');
  await settings.locator('select.base').selectOption('world');
  expect(await page.evaluate(() => window.editor.get3DSettings().terrainUrl)).toContain('elevation-tiles-prod');

  // El relieve es el del MDT donde lo hay y el base fuera
  await waitRelief(page, X0 + 60, Y0 + 60, 706);
  await waitRelief(page, X0 + 60, Y0 + 180, 800);
  await waitRelief(page, X0 + 400, Y0 + 60, 650);

  // Ocultar el MDT: sin sombreado y el relieve se rehace sin él (teselas nuevas); al mostrarlo, otra vez
  await row.nth(1).getByRole('button', { name: /Ocultar el MDT mdt-utm30/ }).click();
  expect(await page.evaluate((id) => window.editor.map.getLayoutProperty(`dem-shade-${id}`, 'visibility'), dem.id)).toBe('none');
  const hidden = await terrainTiles(page);
  expect(hidden).not.toBe(tiles);
  expect(await page.evaluate(() => window.editor.demHeightAt(window.mapEditorCore.transformPosition([440060, 4474060], 'EPSG:25830', 'EPSG:4326')))).toBeCloseTo(706, 0); // «Subir a cota» usa todos
  await row.nth(1).getByRole('button', { name: /Mostrar el MDT mdt-utm30/ }).click();
  expect(await terrainTiles(page)).not.toBe(hidden);
  await page.evaluate(() => window.editor.set3DView(false));
  await page.waitForFunction(() => !window.editor.is3DView());

  // Subir a cota con «MDT cargado»
  const z = await page.evaluate(async ({ X0, Y0 }) => {
    const core = window.mapEditorCore;
    const p = (x: number, y: number) => [...core.transformPosition([x, y], 'EPSG:25830', 'EPSG:4326'), 0];
    const layer = window.editor.store.addLayer({
      name: 'Tubos',
      source: { format: 'memory', crs: 'EPSG:25830', hasZ: true },
      fields: [],
      features: [{ geometry: { type: 'LineString', coordinates: [p(X0 + 10, Y0 + 10), p(X0 + 100, Y0 + 10), p(X0 + 1000, Y0 + 10)] }, properties: {} }],
    });
    await window.editor.runProcess('setzfromsurface', { TARGET: 'layers', INPUT: [layer.id], SURFACE: 'dem', OUTPUT: 'edit' });
    const f = window.editor.store.getFeatures(layer.id)[0]!;
    return (f.geometry as { coordinates: number[][] }).coordinates.map((c) => Math.round(c[2]! * 10) / 10);
  }, { X0, Y0 });
  expect(z).toEqual([701, 710, 0]); // el último vértice queda fuera del MDT

  // Quitar los dos (en el mapa plano); al volver al 3D, el relieve es el base
  await row.first().getByRole('button', { name: /Quitar el MDT/ }).click();
  await row.first().getByRole('button', { name: /Quitar el MDT/ }).click();
  await expect(row).toHaveCount(0);
  await expect(panel.locator('h4.sub', { hasText: 'Modelos del terreno' })).toHaveCount(0);
  expect(await page.evaluate((id) => !!window.editor.map.getLayer(`dem-shade-${id}`), dem.id)).toBe(false);
  await page.evaluate(() => window.editor.map.jumpTo({ zoom: 12, pitch: 0 }));
  await page.evaluate(() => window.editor.set3DView(true));
  await page.waitForFunction(() => window.editor.is3DView());
  expect(await terrainTiles(page)).toContain('elevation-tiles-prod');
  await page.evaluate(() => window.editor.set3DView(false));

  // Sin MDT, «MDT cargado» avisa
  await page.evaluate(() => window.editor.runProcess('setzfromsurface', { TARGET: 'layers', INPUT: [window.editor.getLayers()[0]!.id], SURFACE: 'dem', OUTPUT: 'edit' }).catch(() => null));
  await expect(page.locator('map-editor')).toContainText('No hay ningún MDT cargado');
});

test('MDT propio: errores (ortofoto, ASC sin georreferencia) y recuperación con la sesión', async ({ page }) => {
  await mockBase(page);
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    (window as unknown as { saved: Promise<unknown> }).saved = new Promise((r) => window.editor.on('autosaved', r));
  });
  const res = await page.evaluate(async (bytes) => {
    const tif = new File([new Uint8Array(bytes)], 'mdt.tif');
    const bad = new File(['hola'], 'malo.asc');
    return (await window.editor.loadDems([tif, bad])).map((d) => d.name);
  }, [...readFileSync(TIF)]);
  expect(res).toEqual(['mdt']);
  await expect(page.locator('map-editor')).toContainText('malo.asc: No es un ESRI ASCII Grid');

  // Tras recargar, al recuperar la sesión vuelve el MDT (rejilla guardada en IndexedDB)
  await page.evaluate(() => (window as unknown as { saved: Promise<unknown> }).saved);
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await expect(page.locator('map-editor .banner')).toContainText('1 capa');
  await page.locator('map-editor .banner button.primary').click();
  await page.waitForFunction(() => window.editor.getDems().length === 1);
  expect(await page.evaluate(() => window.editor.demHeightAt(window.mapEditorCore.transformPosition([440060, 4474060], 'EPSG:25830', 'EPSG:4326')))).toBeCloseTo(706, 0);
});

test.describe('móvil', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);

  test('móvil: MDT desde el panel, fila dentro de la pantalla y relieve 3D', async ({ page }) => {
    await mockBase(page);
    await page.goto('/');
    await page.waitForSelector('body[data-ready=true]');
    await page.locator('map-editor button[aria-label="Paneles"]').tap();
    const panel = page.locator('me-layer-panel');
    await panel.locator('input[type=file]').setInputFiles(TIF);
    const row = panel.locator('li[data-dem]');
    await expect(row).toHaveCount(1);
    const vp = page.viewportSize()!.width;
    for (const b of await row.locator('button, input').all()) {
      const box = (await b.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp);
    }
    await row.getByRole('button', { name: /Zoom al MDT/ }).tap();
    await page.getByRole('button', { name: 'Cerrar capas' }).tap();
    await page.locator('me-view3d').getByRole('button', { name: '3D', exact: true }).tap();
    await page.waitForFunction(() => window.editor.is3DView(), undefined, { timeout: 20_000 });
    await frameDem(page);
    await waitRelief(page, X0 + 60, Y0 + 60, 706);
    const view = page.locator('me-view3d');
    await view.getByRole('button', { name: 'Ajustes de la vista 3D' }).tap();
    const settings = view.getByRole('group', { name: 'Ajustes de la vista 3D' });
    const box = (await settings.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp);
    const ex = settings.getByLabel('Exageración vertical');
    await ex.fill('3');
    await ex.dispatchEvent('change');
    await page.waitForFunction(() => window.editor.map.getTerrain()?.exaggeration === 3);
  });
});
