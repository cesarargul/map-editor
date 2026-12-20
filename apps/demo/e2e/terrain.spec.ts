import { devices, expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

/** Responde al WCS del IGN con una rejilla de altura constante que cubre lo pedido. */
async function mockIgn(page: Page, height = 500) {
  const urls: string[] = [];
  await page.context().route('**/servicios.idee.es/wcs-inspire/mdt**', (route) => {
    const url = decodeURIComponent(route.request().url());
    urls.push(url);
    const lat = /Lat\(([-\d.]+),([-\d.]+)\)/.exec(url)!;
    const lon = /Long\(([-\d.]+),([-\d.]+)\)/.exec(url)!;
    const s = Number(lat[1]);
    const w = Number(lon[1]);
    const size = Math.max(Number(lat[2]) - s, Number(lon[2]) - w) / 4;
    const row = ` ${Array(4).fill(height.toFixed(3)).join(' ')}\n`;
    const body = `--wcs\nContent-Type: application/asc\n\nncols 4\nnrows 4\nxllcorner ${w}\nyllcorner ${s}\ncellsize ${size}\n${row.repeat(4)}\n--wcs--\n`;
    return route.fulfill({ status: 200, headers: { 'content-type': 'multipart/related; boundary=wcs', 'access-control-allow-origin': '*' }, body });
  });
  await page.context().route('**/tile.openstreetmap.org/**', (route) => route.abort());
  return urls;
}

/** Capas de prueba: edificaciones (con una explanada a cota 10), viales 3D y postes 2D. */
async function addLayers(page: Page) {
  await page.evaluate(() => {
    const d = 0.0002;
    const sq = (x0: number, y0: number, x1: number, y1: number, z: number) => ({
      type: 'Polygon' as const,
      coordinates: [
        [
          [x0, y0, z],
          [x1, y0, z],
          [x1, y1, z],
          [x0, y1, z],
          [x0, y0, z],
        ],
      ],
    });
    const st = window.editor.store;
    const src3 = { format: 'memory' as const, crs: 'EPSG:25830', hasZ: true };
    st.addLayer({
      name: 'Edificaciones',
      source: src3,
      fields: [{ name: 'tipo', type: 'string' }],
      features: [
        { geometry: sq(-3.7, 40.4, -3.7 + 4 * d, 40.4 + 4 * d, 10), properties: { tipo: 'explanada' } },
        { geometry: sq(-3.7 + d, 40.4 + d, -3.7 + 2 * d, 40.4 + 2 * d, 99), properties: { tipo: 'edificio' } },
      ],
    });
    st.addLayer({
      name: 'Viales',
      source: src3,
      fields: [{ name: 'nombre', type: 'string' }],
      features: [{ geometry: { type: 'LineString', coordinates: [[-3.7 + d, 40.4 + 3 * d, 0], [-3.7 + 3 * d, 40.4 + 3 * d, 0], [-3.7 + 9 * d, 40.4 + 3 * d, 0]] }, properties: { nombre: 'Calle' } }],
    });
    st.addLayer({
      name: 'Postes',
      source: { format: 'memory' as const, crs: 'EPSG:25830', hasZ: false },
      fields: [],
      features: [{ geometry: { type: 'Point', coordinates: [-3.7 + 2 * d, 40.4 + 3 * d] }, properties: {} }],
    });
    window.editor.zoomToLayer(window.editor.getLayers()[0]!.id);
  });
}

const zOf = (page: Page, layer: string) =>
  page.evaluate((name) => {
    const l = window.editor.getLayers().find((x) => x.name === name)!;
    const g = window.editor.store.getFeatures(l.id)[0]!.geometry!;
    return g.type === 'Point' ? [g.coordinates[2]] : g.type === 'LineString' ? g.coordinates.map((c) => c[2]) : null;
  }, layer);

async function openDrape(page: Page, tap: boolean) {
  await page.locator('map-editor button[aria-label="Procesos"]').first()[tap ? 'tap' : 'click']();
  const dialog = page.locator('me-processing-dialog');
  await dialog.locator('input[type="search"]').fill('subir a cota');
  await dialog.locator('button[data-process="setzfromsurface"]')[tap ? 'tap' : 'click']();
  return dialog;
}

test('Subir a cota: configuración de terreno con condición, MDT de respaldo, deshacer, exportar e importar', async ({ page }) => {
  const urls = await mockIgn(page);
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => localStorage.removeItem('map-editor:terrain-configs'));
  await addLayers(page);
  const dialog = await openDrape(page, false);

  // Sin configuraciones: se crea una nueva
  await expect(dialog.locator('select#p-CONFIG')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Ejecutar' })).toBeDisabled();
  await dialog.locator('button[data-action="new-config"]').click();
  const editor = dialog.locator('[data-terrain-editor]');
  await editor.locator('#t-name').fill('Base');
  const rows = editor.locator('me-terrain-rows');
  await rows.locator('button[data-action="add-row"]').click();
  // Solo las capas 3D, por orden alfabético
  await expect(rows.locator('select[data-field="layer"] option')).toHaveText(['Edificaciones', 'Viales']);
  await rows.locator('select[data-field="layer"]').selectOption('Edificaciones');
  await expect(rows.locator('.info')).toHaveText('2 de 2 elementos');
  await rows.locator('textarea[data-field="where"]').fill("tipo = 'explanada");
  await expect(rows.locator('.info.error')).toContainText('Comillas sin cerrar');
  await expect(dialog.locator('button[data-action="save-config"]')).toBeDisabled();
  await rows.locator('textarea[data-field="where"]').fill("tipo = 'explanada'");
  await expect(rows.locator('.info')).toHaveText('1 de 2 elementos');
  await editor.locator('#t-fallback').selectOption('ign25');
  await dialog.locator('button[data-action="save-config"]').click();

  // De vuelta en el formulario, con la configuración elegida
  await expect(dialog.locator('select#p-CONFIG')).toHaveValue('Base');
  await expect(dialog.locator('.terrain-summary')).toContainText("Edificaciones (tipo = 'explanada')");
  expect(await page.evaluate(() => window.editor.getTerrainConfigs())).toEqual([{ name: 'Base', rows: [{ layer: 'Edificaciones', where: "tipo = 'explanada'", breaklines: true }], maxEdge: 0, fallback: 'ign25' }]);

  // Sobre la selección (la calle), en la propia capa
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Viales')!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await expect(dialog.locator('[data-hint="selection"]')).toHaveText('1 elemento seleccionado.');
  await dialog.locator('#p-OFFSET').fill('0,5');
  await dialog.getByRole('button', { name: 'Ejecutar' }).click();
  await expect(dialog).toHaveCount(0);
  // Dentro de la explanada, su cota (sin el edificio de 99 m); fuera, el MDT de 25 m. Sin vértices nuevos
  expect(await zOf(page, 'Viales')).toEqual([10.5, 10.5, 500.5]);
  expect(urls.some((u) => u.includes('COVERAGEID=Elevacion4258_25'))).toBe(true);
  await page.keyboard.press('Control+z');
  expect(await zOf(page, 'Viales')).toEqual([0, 0, 0]);

  // «Seguir el terreno entre vértices» (opción avanzada, desactivada): añade vértices donde la calle
  // sale de la explanada hacia el MDT, y conserva los dibujados
  const follow = await openDrape(page, false);
  await follow.locator('details.advanced summary').click();
  await expect(follow.locator('[data-param="FOLLOW_TERRAIN"]')).not.toBeChecked();
  await follow.locator('[data-param="FOLLOW_TERRAIN"]').check();
  await follow.getByRole('button', { name: 'Ejecutar' }).click();
  await expect(follow).toHaveCount(0);
  const zs = (await zOf(page, 'Viales'))!;
  expect(zs.length).toBeGreaterThan(3);
  expect([zs[0], zs[1], zs.at(-1)]).toEqual([10, 10, 500]);
  await expect(page.locator('map-editor')).toContainText('para seguir el terreno');
  await page.keyboard.press('Control+z');
  expect(await zOf(page, 'Viales')).toEqual([0, 0, 0]);

  // Exportar e importar
  const again = await openDrape(page, false);
  await expect(again.locator('select#p-CONFIG')).toHaveValue('Base');
  const download = page.waitForEvent('download');
  await again.locator('button[data-action="export-config"]').click();
  const file = await (await download).path();
  expect(JSON.parse(readFileSync(file, 'utf8')).configs[0].name).toBe('Base');
  await expect(again.locator('button[data-action="export-config"]')).toBeVisible();
  await again.locator('input.terrain-file').setInputFiles({ name: 'otras.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ configs: [{ name: 'Solo viales', rows: [{ layer: 'Viales' }] }] })) });
  await expect(again.locator('select#p-CONFIG option')).toHaveText(['Base', 'Solo viales']);

  // MDT del IGN de 5 m sobre una capa 2D entera: copia 3D
  await again.locator('select#p-TARGET').selectOption('layers');
  await again.locator('[data-param="INPUT"] label', { hasText: 'Postes' }).locator('input').check();
  await again.locator('select#p-SURFACE').selectOption('ign5');
  await again.locator('select#p-OUTPUT').selectOption('copy');
  await again.getByRole('button', { name: 'Ejecutar' }).click();
  await expect(again).toHaveCount(0);
  expect(await zOf(page, 'Postes (cota)')).toEqual([500]);
  expect(urls.some((u) => u.includes('COVERAGEID=Elevacion4258_5&'))).toBe(true);
});

test.describe('móvil', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);

  test('móvil: Subir a cota triangulando capas solo esta vez, sin desbordar la pantalla', async ({ page }) => {
    await mockIgn(page);
    await page.goto('/');
    await page.waitForSelector('body[data-ready=true]');
    await addLayers(page);
    await page.evaluate(() => {
      const l = window.editor.getLayers().find((x) => x.name === 'Viales')!;
      window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
    });
    const dialog = await openDrape(page, true);
    await dialog.locator('select#p-SURFACE').selectOption('rows');
    const rows = dialog.locator('me-terrain-rows');
    await rows.locator('button[data-action="add-row"]').tap();
    await rows.locator('select[data-field="layer"]').selectOption('Edificaciones');
    await rows.locator('textarea[data-field="where"]').fill("tipo = 'explanada'");
    await expect(rows.locator('.info')).toHaveText('1 de 2 elementos');
    await dialog.locator('details.advanced summary').tap();
    await dialog.locator('[data-param="TRIANGLES"]').check();
    await expect(dialog.locator('[data-param="FOLLOW_TERRAIN"]')).not.toBeChecked();
    // Nada se sale por la derecha
    const overflow = await dialog.locator('.dialog').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
    await expect(dialog).toHaveCount(0);
    // Sin respaldo: el vértice que queda fuera de la explanada no cambia
    expect(await zOf(page, 'Viales')).toEqual([10, 10, 0]);
    expect(await page.evaluate(() => window.editor.getLayers().some((l) => l.name === 'Triangulación'))).toBe(true);
  });
});
