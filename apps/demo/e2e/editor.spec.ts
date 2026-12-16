import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

type LngLat = [number, number];

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
}

/** Simula soltar ficheros sobre el componente. */
async function dropFiles(page: Page, files: Array<{ name: string; path: string }>) {
  const payload = files.map((f) => ({ name: f.name, b64: readFileSync(f.path).toString('base64') }));
  await page.evaluate(async (items) => {
    const dt = new DataTransfer();
    for (const it of items) {
      const bin = Uint8Array.from(atob(it.b64), (c) => c.charCodeAt(0));
      dt.items.add(new File([bin], it.name));
    }
    const target = document.querySelector('map-editor')!;
    target.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
  }, payload);
}

const sample = (name: string) => ({ name, path: new URL(`../public/samples/${name}`, import.meta.url).pathname });

async function loadSample(page: Page, name: string) {
  const before = await page.evaluate(() => window.editor.getLayers().length);
  await page.click(`[data-sample="${name}"]`);
  await page.waitForFunction((n) => window.editor.getLayers().length > n, before);
  await page.evaluate(() => new Promise((r) => window.editor.map.once('idle', r)));
}

/** Coordenadas de página de un punto geográfico (UTM 30N → WGS84 ya resuelto en el test). */
async function toScreen(page: Page, lngLat: LngLat) {
  return page.evaluate((c) => {
    const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
    const p = window.editor.map.project(c);
    return { x: rect.left + p.x, y: rect.top + p.y };
  }, lngLat);
}

async function utm(page: Page, x: number, y: number): Promise<LngLat> {
  return page.evaluate(([a, b]) => {
    const g = window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [a!, b!] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: LngLat };
    return g.coordinates;
  }, [x, y]);
}

/** Centra el mapa en un punto UTM (zona libre de paneles) y espera a que se pinte. */
async function focusOn(page: Page, x: number, y: number, zoom = 17) {
  const c = await utm(page, x, y);
  await page.evaluate(([center, z]) => {
    window.editor.map.jumpTo({ center: center as LngLat, zoom: z as number });
    return new Promise((r) => window.editor.map.once('idle', r));
  }, [c, zoom] as const);
}

async function featureCount(page: Page, layerName: string) {
  return page.evaluate((n) => {
    const l = window.editor.getLayers().find((x) => x.name === n)!;
    return window.editor.store.featureCount(l.id);
  }, layerName);
}

test.beforeEach(async ({ page }) => {
  await ready(page);
});

test('carga ficheros arrastrándolos (GeoJSON 3D y Shapefile en ZIP)', async ({ page }) => {
  await dropFiles(page, [sample('red_abastecimiento.geojson'), sample('parcelas.zip')]);
  await expect(page.locator('me-layer-panel li')).toHaveCount(2);
  await expect(page.locator('me-layer-panel')).toContainText('red_abastecimiento');
  await expect(page.locator('me-layer-panel')).toContainText('EPSG:25830');
  const layers = await page.evaluate(() => window.editor.getLayers().map((l) => ({ name: l.name, z: l.source.hasZ, fmt: l.source.format })));
  expect(layers).toEqual([
    { name: 'parcelas', z: false, fmt: 'shapefile' },
    { name: 'red_abastecimiento', z: true, fmt: 'geojson' },
  ]);
});

test('dibuja una línea enganchando a un vértice y hereda su Z', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440200, 4474000);
  const vertex = await utm(page, 440200, 4474000);
  const p0 = await toScreen(page, vertex);
  const p1 = await toScreen(page, await utm(page, 440150, 4473930));
  const p2 = await toScreen(page, await utm(page, 440110, 4473880));

  await page.keyboard.press('Escape');
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  await page.mouse.move(p0.x + 5, p0.y - 4);
  await expect(page.locator('me-status-bar')).toContainText('vértice');
  await page.mouse.click(p0.x + 5, p0.y - 4);
  await page.mouse.click(p1.x, p1.y);
  await page.mouse.dblclick(p2.x, p2.y);

  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(4);
  const first = await page.evaluate(() => {
    const sel = window.editor.getSelection()[0]!;
    const f = window.editor.store.getFeature(sel.layerId, sel.featureId)!;
    return (f.geometry as { coordinates: number[][] }).coordinates[0]!;
  });
  expect(first[0]).toBeCloseTo(vertex[0], 9);
  expect(first[1]).toBeCloseTo(vertex[1], 9);
  expect(first[2]).toBe(650);
});

test('detecta el cruce sin conexión 3D entre tubería y calle', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await loadSample(page, 'calles.geojson');
  await focusOn(page, 440100, 4474000);
  const cross = await toScreen(page, await utm(page, 440100, 4474000));
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  await page.mouse.move(cross.x + 3, cross.y + 2);
  await expect(page.locator('me-status-bar')).toContainText('Cruce sin conexión 3D');
  await expect(page.locator('me-status-bar')).toContainText('650.00 / 651.');
});

test('edita un vértice, deshace y rehace', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440300, 4474000);
  const mid = await toScreen(page, await utm(page, 440275, 4474000));
  await page.mouse.click(mid.x, mid.y);
  await expect(page.locator('me-attribute-panel')).toContainText('Atributos');
  await expect(page.locator('me-attribute-panel input[aria-label="codigo"]')).toHaveValue('T-002');

  const end = await toScreen(page, await utm(page, 440350, 4474000));
  const target = await toScreen(page, await utm(page, 440330, 4473940));
  const original = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return JSON.stringify(window.editor.store.getFeature(s.layerId, s.featureId)!.geometry);
  });
  // Arrastrar el extremo a una zona libre (sin nada a lo que engancharse)
  await page.mouse.move(end.x, end.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();

  const changed = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return JSON.stringify(window.editor.store.getFeature(s.layerId, s.featureId)!.geometry);
  });
  expect(changed).not.toBe(original);
  // Ese extremo es un nodo compartido con otra tubería: con la topología se mueven las dos
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~2');

  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return window.editor.store.changeSummary(l.id).modified;
  })).toBe(0);
  await page.keyboard.press('Control+y');
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~2');
});

test('edita atributos y borra con Supr', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440100, 4474000);
  const mid = await toScreen(page, await utm(page, 440100, 4474000));
  await page.mouse.click(mid.x, mid.y);
  const input = page.locator('me-attribute-panel input[aria-label="material"]');
  await expect(input).toHaveValue('Fundición dúctil');
  await input.fill('Acero');
  await input.press('Enter');
  await input.blur();
  await expect.poll(() => page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return window.editor.store.getFeature(s.layerId, s.featureId)!.properties['material'];
  })).toBe('Acero');

  await page.mouse.click(mid.x, mid.y);
  await page.keyboard.press('Delete');
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(2);
  await expect(page.locator('me-layer-panel .badge.deleted')).toHaveText('−1');
});

test('descarga la capa en su formato y CRS originales', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await page.locator('me-layer-panel button[aria-label="Descargar capa"]').click();
  await expect(page.locator('me-export-dialog')).toContainText('Descargar «red_abastecimiento»');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('me-export-dialog button.primary').click()]);
  expect(download.suggestedFilename()).toBe('red_abastecimiento.geojson');
  const text = readFileSync((await download.path())!, 'utf8');
  const fc = JSON.parse(text);
  expect(fc.crs.properties.name).toBe('urn:ogc:def:crs:EPSG::25830');
  expect(fc.features[0].geometry.coordinates[0][0]).toBeCloseTo(440000, 2);
  expect(fc.features[0].geometry.coordinates[0][2]).toBe(650);
});

test('exporta GeoPackage y vuelve a leerlo', async ({ page }) => {
  await loadSample(page, 'hidrantes.gpkg');
  const res = await page.evaluate(async () => {
    const l = window.editor.getLayers()[0]!;
    const out = await window.editor.exportLayer(l.id);
    const layers = await window.editor.loadFiles([{ name: 'copia.gpkg', data: out.data }], { zoom: false });
    return { name: out.fileName, crs: layers[0]!.source.crs, z: layers[0]!.source.hasZ, n: window.editor.store.featureCount(layers[0]!.id) };
  });
  expect(res).toEqual({ name: 'hidrantes.gpkg', crs: 'EPSG:25830', z: true, n: 2 });
});

test('recupera la sesión autoguardada tras recargar', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440100, 4474000);
  const mid = await toScreen(page, await utm(page, 440100, 4474000));
  await page.mouse.click(mid.x, mid.y);
  const saved = page.evaluate(() => new Promise((r) => window.editor.on('autosaved', r)));
  await page.keyboard.press('Delete');
  await saved;

  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  const banner = page.locator('map-editor .banner');
  await expect(banner).toContainText('1 capa, 1 cambio');
  await banner.locator('button.primary').click();
  await expect(page.locator('me-layer-panel li')).toHaveCount(1);
  await expect(page.locator('me-layer-panel .badge.deleted')).toHaveText('−1');
  // El historial también se recupera
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(3);
});

test('al recuperar la sesión se recupera también la ubicación y el zoom', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await page.evaluate(() => {
    window.editor.map.jumpTo({ center: [-3.55, 40.33], zoom: 13.37, bearing: 20, pitch: 0 });
    return new Promise((r) => window.editor.map.once('idle', r));
  });
  await page.evaluate(() => window.editor.flushSession());

  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  // Antes de recuperar, el mapa está en su vista inicial
  expect(await page.evaluate(() => window.editor.map.getZoom())).toBeLessThan(6);
  await page.locator('map-editor .banner button.primary').click();
  await expect(page.locator('me-layer-panel li')).toHaveCount(1);
  const v = await page.evaluate(() => ({ c: window.editor.map.getCenter().toArray(), z: window.editor.map.getZoom(), b: window.editor.map.getBearing() }));
  expect(v.c[0]).toBeCloseTo(-3.55, 4);
  expect(v.c[1]).toBeCloseTo(40.33, 4);
  expect(v.z).toBeCloseTo(13.37, 2);
  expect(v.b).toBeCloseTo(20, 1);
});

test('una sesión guardada sin vista (versión anterior) encuadra las capas al recuperarla', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await page.evaluate(() => window.editor.flushSession());
  // Simular una sesión antigua: sin la vista ligera ni la incluida en la sesión
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('map-editor');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('sessions', 'readwrite');
          const st = tx.objectStore('sessions');
          st.delete('demo::view');
          const get = st.get('demo');
          get.onsuccess = () => {
            const s = get.result as { view?: unknown };
            delete s.view;
            st.put(s, 'demo');
          };
          tx.oncomplete = () => (db.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').click();
  await expect.poll(() => page.evaluate(() => window.editor.map.getZoom())).toBeGreaterThan(14);
  const c = await page.evaluate(() => window.editor.map.getCenter().toArray());
  expect(c[0]).toBeCloseTo(-3.7059, 2);
  expect(c[1]).toBeCloseTo(40.414, 2);
});

test('cambia el mapa base sin perder las capas', async ({ page }) => {
  await loadSample(page, 'parcelas.zip');
  await page.locator('me-basemap-switcher button.trigger').click();
  await page.locator('me-basemap-switcher button', { hasText: 'PNOA Máxima Actualidad' }).click();
  await expect.poll(() => page.evaluate(() => window.editor.getBasemap())).toBe('ign-pnoa');
  await page.evaluate(() => new Promise((r) => window.editor.map.once('idle', r)));
  const ok = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return !!window.editor.map.getLayer(`me-${l.id}-fill`) && !!window.editor.map.getLayer('basemap-0');
  });
  expect(ok).toBe(true);
});

test('atajos de teclado con el foco en un panel y mover entidad con Ctrl+Z', async ({ page }) => {
  await loadSample(page, 'hidrantes.gpkg');
  await page.locator('me-layer-panel .name').first().click();
  await page.keyboard.press('m');
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('move');
  // El botón «Tabla» desaparece al pulsarlo y el foco vuelve a <body>: los atajos deben seguir funcionando
  await page.locator('map-editor button', { hasText: 'Tabla' }).click();
  await page.keyboard.press('p'); // la capa activa es de puntos
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('draw-point');
  await page.keyboard.press('m');

  await focusOn(page, 440200, 4474150);
  const p = await toScreen(page, await utm(page, 440200, 4474150));
  const before = await page.evaluate(() => JSON.stringify(window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.geometry));
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 80, p.y + 60, { steps: 5 });
  await page.mouse.up();
  const after = await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.geometry as { coordinates: number[] });
  expect(JSON.stringify(after)).not.toBe(before);
  expect(after.coordinates[2]).toBe(651.4); // mover en planta conserva la cota
  await page.keyboard.press('Control+z');
  await expect.poll(() => page.evaluate(() => JSON.stringify(window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.geometry))).toBe(before);
});

test('las herramientas de dibujo solo aparecen si la capa activa es de ese tipo', async ({ page }) => {
  const draw = (label: string) => page.locator(`me-toolbar button[aria-label="${label}"]`);
  const expectOnly = async (only: 'Dibujar punto' | 'Dibujar línea' | 'Dibujar polígono') => {
    for (const l of ['Dibujar punto', 'Dibujar línea', 'Dibujar polígono']) await expect(draw(l)).toHaveCount(l === only ? 1 : 0);
  };
  await loadSample(page, 'red_abastecimiento.geojson');
  await expectOnly('Dibujar línea');
  await loadSample(page, 'parcelas.zip');
  await expectOnly('Dibujar polígono');
  await loadSample(page, 'hidrantes.gpkg');
  await expectOnly('Dibujar punto');
  await expect(page.locator('me-toolbar button[aria-label="Seleccionar y editar vértices"]')).toHaveCount(1);
  await expect(page.locator('me-toolbar button[aria-label="Mover entidades"]')).toHaveCount(1);

  // Con la herramienta de punto activa, cambiar a una capa de líneas devuelve a «Seleccionar»
  await page.evaluate(() => window.editor.setTool('draw-point'));
  await page.evaluate(() => window.editor.setActiveLayer(window.editor.getLayers().find((l) => l.name === 'red_abastecimiento')!.id));
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('select');
  await expectOnly('Dibujar línea');

  // El núcleo también lo exige (atajos, API): se rechaza con un aviso
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => r(m.text))));
  await page.evaluate(() => window.editor.setTool('draw-polygon'));
  expect(await page.evaluate(() => window.editor.getTool())).toBe('select');
  expect(await msg).toContain('necesita una capa activa de polígonos');

  // Una capa bloqueada no admite dibujo
  await page.evaluate(() => window.editor.updateLayer(window.editor.getActiveLayerId()!, { editable: false }));
  await expect(draw('Dibujar línea')).toHaveCount(0);
  // Sin capa activa tampoco
  await page.evaluate(() => window.editor.setActiveLayer(null));
  for (const l of ['Dibujar punto', 'Dibujar línea', 'Dibujar polígono']) await expect(draw(l)).toHaveCount(0);
  // Rotar, Escalar y Simetría actúan sobre la selección (de cualquier capa editable), no sobre la capa activa
  expect(await page.evaluate(() => window.editor.getAvailableTools())).toEqual(['select', 'select-network', 'move', 'vertices', 'rotate', 'scale', 'measure', 'info', 'mirror']);
});

test('capa nueva enganchada a elementos 3D: pasa a 3D y el snap sobre lo dibujado devuelve Z', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440200, 4474000);
  const newLayer = await page.evaluate(() => window.editor.createLayer('nueva', 'LineString').id);
  expect(await page.evaluate((id) => window.editor.getLayer(id)!.source.hasZ, newLayer)).toBe(false);

  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  const a = await toScreen(page, await utm(page, 440200, 4474000));
  const b = await toScreen(page, await utm(page, 440250, 4473930));
  const c = await toScreen(page, await utm(page, 440300, 4473900));
  await page.mouse.move(a.x + 4, a.y + 3);
  await page.mouse.click(a.x + 4, a.y + 3); // snap a un vértice con Z = 650
  await page.mouse.click(b.x, b.y); // libre
  await page.mouse.dblclick(c.x, c.y); // libre

  const saved = await page.evaluate((id) => {
    const f = window.editor.store.getFeatures(id).at(-1)!;
    return { hasZ: window.editor.getLayer(id)!.source.hasZ, coords: (f.geometry as unknown as { coordinates: number[][] }).coordinates };
  }, newLayer);
  expect(saved.hasZ).toBe(true);
  expect(saved.coords.map((p) => p.length)).toEqual([3, 3, 3]);
  expect(saved.coords.map((p) => p[2])).toEqual([650, 650, 650]); // los libres continúan a la cota del enganchado

  // El snap sobre la arista de la línea nueva reconoce su Z
  await page.evaluate(() => {
    window.editor.on('pointer-move', (e) => ((window as unknown as { snapSeen: unknown }).snapSeen = e.snap));
  });
  const mid = await toScreen(page, await utm(page, 440225, 4473965));
  await page.mouse.move(mid.x, mid.y);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { snapSeen: { layerId: string; coord: number[] } | null }).snapSeen))
    .toMatchObject({ layerId: newLayer });
  const seen = await page.evaluate(() => (window as unknown as { snapSeen: { coord: number[] } }).snapSeen);
  expect(seen.coord[2]).toBe(650);
});

test('capa 3D: los vértices libres no recuperan Z=0 y se puede fijar la Z por defecto', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440200, 4474000);
  const layerId = await page.evaluate(() => window.editor.getActiveLayerId()!);
  const lastZ = () =>
    page.evaluate((id) => (window.editor.store.getFeatures(id).at(-1)!.geometry as unknown as { coordinates: number[][] }).coordinates.map((p) => p[2]), layerId);

  // Empieza libre y termina enganchado: los vértices iniciales toman la cota del enganchado
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  const p1 = await toScreen(page, await utm(page, 440120, 4473900));
  const p2 = await toScreen(page, await utm(page, 440150, 4473940));
  const p3 = await toScreen(page, await utm(page, 440200, 4474000));
  await page.mouse.click(p1.x, p1.y);
  await page.mouse.click(p2.x, p2.y);
  await page.mouse.move(p3.x + 3, p3.y + 3);
  await page.mouse.dblclick(p3.x + 3, p3.y + 3);
  await expect.poll(lastZ).toEqual([650, 650, 650]);

  // Sin nada a lo que engancharse se usa la Z por defecto de la capa
  const z = page.locator('me-layer-panel input[aria-label="Z por defecto de los vértices nuevos"]');
  await z.fill('12.5');
  await z.blur();
  await expect.poll(() => page.evaluate((id) => window.editor.getLayer(id)!.defaultZ, layerId)).toBe(12.5);
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  const q1 = await toScreen(page, await utm(page, 440300, 4473880));
  const q2 = await toScreen(page, await utm(page, 440330, 4473860));
  await page.mouse.click(q1.x, q1.y);
  await page.mouse.dblclick(q2.x, q2.y);
  await expect.poll(lastZ).toEqual([12.5, 12.5]);
});

/** Selecciona la tubería T-001 (3 vértices) de la red de ejemplo y abre la tabla de vértices. */
async function openVertexTable(page: Page) {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440100, 4474000, 15);
  const mid = await toScreen(page, await utm(page, 440100, 4474000));
  await page.mouse.click(mid.x, mid.y);
  await expect(page.locator('me-attribute-panel input[aria-label="codigo"]')).toHaveValue('T-001');
  await page.locator('me-toolbar button[aria-label="Tabla de vértices"]').click();
  await expect(page.locator('me-vertex-table tbody tr')).toHaveCount(3);
}

/** Vértice de la entidad seleccionada, en ETRS89 / UTM 30N. */
const vertexUtm = (page: Page, i: number) =>
  page.evaluate((idx) => {
    const s = window.editor.getSelection()[0]!;
    const g = window.editor.store.getFeature(s.layerId, s.featureId)!.geometry as unknown as { coordinates: number[][] };
    const c = g.coordinates[idx]!;
    const u = window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [c[0]!, c[1]!] }, 'EPSG:4326', 'EPSG:25830') as unknown as { coordinates: number[] };
    return { x: u.coordinates[0]!, y: u.coordinates[1]!, z: c[2] };
  }, i);

test('tabla de vértices: muestra las coordenadas de la capa y las edita con deshacer', async ({ page }) => {
  await openVertexTable(page);
  const row = (n: number) => page.locator('me-vertex-table tbody tr').nth(n - 1);
  const input = (n: number, axis: string) => row(n).locator(`input[aria-label^="${axis} del vértice ${n}"]`);

  // Coordenadas en el CRS de la capa (ETRS89 / UTM 30N), con su cota
  await expect(page.locator('me-vertex-table select[aria-label="Sistema de coordenadas"]')).toContainText('EPSG:25830');
  await expect(input(1, 'X')).toHaveValue('440000.000');
  await expect(input(1, 'Y')).toHaveValue('4474000.000');
  await expect(input(1, 'Z')).toHaveValue('650.000');
  await expect(input(3, 'Z')).toHaveValue('649.500');
  // Información: tipo y distancias (horizontales, en metros)
  await expect(row(1).locator('td.info').nth(0)).toHaveText('Extremo');
  await expect(row(2).locator('td.info').nth(0)).toHaveText('Vértice');
  const d = async (n: number, col: number) => Number.parseFloat((await row(n).locator('td.info').nth(col).innerText()).replace(',', '.'));
  expect(await d(2, 1)).toBeGreaterThan(199);
  expect(await d(2, 1)).toBeLessThan(201);
  expect(await d(3, 2)).toBeGreaterThan(349); // distancia acumulada
  expect(await d(3, 2)).toBeLessThan(351);

  const original = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return JSON.stringify(window.editor.store.getFeature(s.layerId, s.featureId)!.geometry);
  });

  // Editar solo X: Y y Z no cambian
  await input(1, 'X').fill('440010.5');
  await input(1, 'X').blur();
  await expect.poll(async () => (await vertexUtm(page, 0)).x).toBeCloseTo(440010.5, 3);
  const v0 = await vertexUtm(page, 0);
  expect(v0.y).toBeCloseTo(4474000, 3);
  expect(v0.z).toBe(650);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~1');

  // Editar la cota
  await input(3, 'Z').fill('700');
  await input(3, 'Z').blur();
  await expect.poll(async () => (await vertexUtm(page, 2)).z).toBe(700);

  // Un valor que no es un número se descarta
  await input(2, 'Y').fill('');
  await input(2, 'Y').blur();
  await expect(input(2, 'Y')).toHaveValue('4474000.000');

  // Cada edición es una transacción: se deshacen una a una
  await page.evaluate(() => window.editor.undo());
  await page.evaluate(() => window.editor.undo());
  expect(
    await page.evaluate(() => {
      const s = window.editor.getSelection()[0]!;
      return JSON.stringify(window.editor.store.getFeature(s.layerId, s.featureId)!.geometry);
    }),
  ).toBe(original);
  await expect(input(1, 'X')).toHaveValue('440000.000');
});

test('tabla de vértices: insertar, borrar y localizar un vértice', async ({ page }) => {
  await openVertexTable(page);
  const rows = page.locator('me-vertex-table tbody tr');

  // Insertar después del 1: el nuevo queda en el punto medio del segmento, con su cota
  await page.locator('me-vertex-table button[aria-label^="Insertar vértice después del 1"]').click();
  await expect(rows).toHaveCount(4);
  const mid = await vertexUtm(page, 1);
  expect(mid.x).toBeCloseTo(440100, 1);
  expect(mid.y).toBeCloseTo(4474000, 1);
  expect(mid.z).toBe(650);
  await expect(rows.nth(1)).toHaveClass(/active/); // el nuevo vértice queda marcado
  // El último vértice de una línea no tiene segmento a continuación
  await expect(page.locator('me-vertex-table button[aria-label^="Insertar vértice después del 4"]')).toBeDisabled();

  // Borrar el recién insertado
  await page.locator('me-vertex-table button[aria-label^="Borrar vértice 2"]').click();
  await expect(rows).toHaveCount(3);
  await page.evaluate(() => window.editor.undo());
  await expect(rows).toHaveCount(4);
  await page.evaluate(() => window.editor.undo());
  await expect(rows).toHaveCount(3);

  // No se puede dejar una línea con menos de 2 vértices
  await page.locator('me-vertex-table button[aria-label^="Borrar vértice 3"]').click();
  await expect(rows).toHaveCount(2);
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => r(m.text))));
  await page.locator('me-vertex-table button[aria-label^="Borrar vértice 2"]').click();
  expect(await msg).toContain('muy pocos vértices');
  await expect(rows).toHaveCount(2);

  // Localizar: «Ir al vértice» marca la fila y acerca el mapa
  await page.evaluate(() => window.editor.undo());
  await expect(rows).toHaveCount(3);
  await page.locator('me-vertex-table button[aria-label^="Ir al vértice 3"]').click();
  expect(await page.evaluate(() => window.editor.getEditState().activeVertexPath)).toEqual([2]);
  await expect.poll(() => page.evaluate(() => window.editor.map.getZoom())).toBeGreaterThanOrEqual(17);
});

test('tabla de vértices: se sincroniza con el vértice que se toca en el mapa', async ({ page }) => {
  await openVertexTable(page);
  const rows = page.locator('me-vertex-table tbody tr');
  await focusOn(page, 440200, 4474000, 17);
  const v2 = await toScreen(page, await utm(page, 440200, 4474000));
  await page.mouse.click(v2.x, v2.y); // tocar el vértice 2 sin arrastrarlo
  await expect(rows.nth(1)).toHaveClass(/active/);
  expect(await page.evaluate(() => window.editor.getEditState().activeVertexPath)).toEqual([1]);

  // Elegir una fila marca el vértice en el mapa (asa resaltada)
  await rows.nth(2).locator('td.num').click();
  await expect(rows.nth(2)).toHaveClass(/active/);
  await expect
    .poll(() => page.evaluate(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-vertex'] }).filter((f) => f.properties?.['active']).length))
    .toBe(1);

  // Seleccionar otra cosa vacía la tabla; cerrarla vuelve a «Seleccionar»
  await page.evaluate(() => window.editor.setSelection([]));
  await expect(page.locator('me-vertex-table')).toContainText('Selecciona una entidad');
  await page.locator('me-vertex-table button[aria-label="Cerrar tabla de vértices"]').click();
  await expect(page.locator('me-vertex-table')).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.getTool())).toBe('select');
});

test('tabla de vértices: WGS84 y capa bloqueada (solo lectura)', async ({ page }) => {
  await openVertexTable(page);
  const x1 = page.locator('me-vertex-table tbody tr').first().locator('input').first();
  await page.locator('me-vertex-table select[aria-label="Sistema de coordenadas"]').selectOption('wgs84');
  await expect(page.locator('me-vertex-table thead')).toContainText('Lon');
  await expect(x1).toHaveValue(/^-3\.70\d{5}$/); // 7 decimales
  // Editar la latitud directamente en grados
  const y1 = page.locator('me-vertex-table tbody tr').first().locator('input').nth(1);
  await y1.fill('40.41');
  await y1.blur();
  await expect.poll(() => page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return (window.editor.store.getFeature(s.layerId, s.featureId)!.geometry as unknown as { coordinates: number[][] }).coordinates[0]![1];
  })).toBeCloseTo(40.41, 9);

  // Con la capa bloqueada se puede consultar y localizar, pero no editar
  await page.evaluate(() => window.editor.updateLayer(window.editor.getSelection()[0]!.layerId, { editable: false }));
  await expect(page.locator('me-vertex-table .badge.ro')).toHaveText('Solo lectura');
  await expect(x1).toBeDisabled();
  await expect(page.locator('me-vertex-table button[aria-label^="Borrar vértice"]')).toHaveCount(0);
  await expect(page.locator('me-vertex-table button[aria-label^="Insertar vértice"]')).toHaveCount(0);
  await page.locator('me-vertex-table tbody tr').nth(1).locator('td.num').click();
  await expect(page.locator('me-vertex-table tbody tr').nth(1)).toHaveClass(/active/);
  expect(await page.evaluate(() => window.editor.updateVertex(window.editor.getSelection()[0]!.layerId, window.editor.getSelection()[0]!.featureId, [0], { x: 1 }))).toBe(false);
});

test('los paneles de capas y de atributos tienen cada uno su propio scroll', async ({ page }) => {
  await ready(page);
  await page.setViewportSize({ width: 1200, height: 620 });
  await page.evaluate(() => {
    for (let i = 1; i <= 12; i++) window.editor.createLayer(`Capa de ejemplo ${i}`, 'Point');
    const fields = Array.from({ length: 40 }, (_, i) => ({ name: `campo_${i + 1}`, type: 'string' as const }));
    const layer = window.editor.createLayer('Datos', 'Point', { fields });
    const id = window.editor.store.transact('x', (tx) => tx.add(layer.id, { type: 'Point', coordinates: [-3.7, 40.4] }, {}));
    window.editor.setSelection([{ layerId: layer.id, featureId: id }]);
  });
  await expect(page.locator('me-attribute-panel input[aria-label="campo_1"]')).toBeVisible();

  const m = await page.evaluate(() => {
    const root = document.querySelector('map-editor')!.shadowRoot!;
    const side = root.querySelector('.side')!;
    const layers = root.querySelector('me-layer-panel')!;
    const attrs = root.querySelector('me-attribute-panel')!;
    const ul = layers.shadowRoot!.querySelector('.scroll')!;
    const wrap = attrs.shadowRoot!.querySelector('.wrap')!;
    const before = { ul: ul.scrollTop, wrap: wrap.scrollTop };
    wrap.scrollTop = 120;
    const after = { ul: ul.scrollTop, wrap: wrap.scrollTop };
    ul.scrollTop = 50;
    const lr = layers.getBoundingClientRect();
    const ar = attrs.getBoundingClientRect();
    return {
      sideScrolls: side.scrollHeight > side.clientHeight + 1,
      ulOverflows: ul.scrollHeight > ul.clientHeight + 1,
      wrapOverflows: wrap.scrollHeight > wrap.clientHeight + 1,
      before,
      after,
      wrapAfterUl: wrap.scrollTop,
      disjoint: lr.bottom <= ar.top + 1,
      inViewport: ar.bottom <= innerHeight && lr.top >= 0,
    };
  });
  expect(m.sideScrolls).toBe(false); // el contenedor no se desplaza: lo hace cada panel
  expect(m.ulOverflows).toBe(true);
  expect(m.wrapOverflows).toBe(true);
  expect(m.after.wrap).toBeGreaterThan(0);
  expect(m.after.ul).toBe(0); // desplazar atributos no mueve las capas
  expect(m.wrapAfterUl).toBe(m.after.wrap); // y al revés
  expect(m.disjoint).toBe(true);
  expect(m.inViewport).toBe(true);
});

test('el panel de atributos no depende del de capas: sitio propio con muchas capas, se cierra con su X', async ({ page }) => {
  await ready(page);
  await page.setViewportSize({ width: 1200, height: 700 });
  const ids = await page.evaluate(() => {
    for (let i = 1; i <= 61; i++) window.editor.createLayer(`Capa ${i}`, 'Point');
    const layer = window.editor.createLayer('Datos', 'Point', { fields: [{ name: 'nombre', type: 'string' as const }] });
    const a = window.editor.store.transact('x', (tx) => tx.add(layer.id, { type: 'Point', coordinates: [-3.7, 40.4] }, { nombre: 'A' }));
    const b = window.editor.store.transact('x', (tx) => tx.add(layer.id, { type: 'Point', coordinates: [-3.71, 40.4] }, { nombre: 'B' }));
    return { layer: layer.id, a, b };
  });
  // sin selección no hay panel de atributos: las capas usan todo el alto
  await expect(page.locator('me-attribute-panel')).toHaveCount(0);
  await page.evaluate((x) => window.editor.setSelection([{ layerId: x.layer, featureId: x.a }]), ids);
  const attrs = page.locator('me-attribute-panel');
  await expect(attrs.locator('input[aria-label="nombre"]')).toHaveValue('A');
  const h = await page.evaluate(() => {
    const root = document.querySelector('map-editor')!.shadowRoot!;
    return { side: root.querySelector('.side')!.getBoundingClientRect().height, attrs: root.querySelector('me-attribute-panel')!.getBoundingClientRect().height };
  });
  expect(h.attrs).toBeGreaterThan(h.side * 0.35); // las 62 capas no lo aplastan

  // cerrar las capas deja los atributos
  await page.locator('me-layer-panel').getByRole('button', { name: 'Cerrar capas' }).click();
  await expect(page.locator('me-layer-panel')).toHaveCount(0);
  await expect(attrs.locator('input[aria-label="nombre"]')).toBeVisible();
  // sin botón de plegar en escritorio; la X lo cierra y otra selección lo vuelve a abrir
  await expect(attrs.getByRole('button', { name: 'Ocultar atributos' })).toHaveCount(0);
  await attrs.getByRole('button', { name: 'Cerrar atributos' }).click();
  await expect(attrs).toHaveCount(0);
  await page.evaluate((x) => window.editor.setSelection([{ layerId: x.layer, featureId: x.b }]), ids);
  await expect(attrs.locator('input[aria-label="nombre"]')).toHaveValue('B');
});

declare global {
  interface Window {
    editor: import('@map-editor/core').MapEditor;
    mapEditorCore: typeof import('@map-editor/core');
  }
}

// --- Validación de geometrías ------------------------------------------------------------------

async function openValidation(page: Page) {
  await loadSample(page, 'errores_geometria.geojson');
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').click();
  const panel = page.locator('me-issues-panel');
  await panel.locator('button:has-text("Validar")').click();
  await expect(panel.locator('.badge.error')).toHaveText('2');
  await expect(panel.locator('.badge.warning')).toHaveText('7');
  return panel;
}

const summary = (page: Page) => page.evaluate(() => window.editor.getValidationSummary());

test('validación: detecta los errores, va a una incidencia y la arregla con deshacer', async ({ page }) => {
  const panel = await openValidation(page);
  await expect(page.locator('me-toolbar .issues .count')).toHaveText('9');
  for (const rule of ['ring-self-intersection', 'hole-outside', 'ring-orientation', 'duplicate-vertex', 'spike', 'line-self-intersection', 'tiny-geometry', 'duplicate-feature']) {
    await expect(panel.locator(`section[data-rule="${rule}"]`)).toHaveCount(1);
  }

  // Ir a la incidencia: selecciona la entidad y marca el punto en el mapa
  await panel.locator('section[data-rule="ring-self-intersection"] li').click();
  await expect(panel.locator('li.active')).toHaveCount(1);
  const sel = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return window.editor.store.getFeature(s.layerId, s.featureId)!.properties['nombre'];
  });
  expect(sel).toBe('Pajarita (se corta a sí mismo)');
  // los anillos que se cortan no tienen arreglo automático
  await expect(panel.locator('section[data-rule="ring-self-intersection"] li button:has-text("Arreglar")')).toHaveCount(0);

  // Arreglar las dos de vértice repetido de una vez y deshacer en un paso
  await panel.locator('section[data-rule="duplicate-vertex"] button:has-text("Arreglar todas (2)")').click();
  await expect(panel.locator('section[data-rule="duplicate-vertex"]')).toHaveCount(0);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~2');
  // al quitar el vértice repetido, las dos siguen siendo iguales: la copia sigue marcada
  await expect(panel.locator('section[data-rule="duplicate-feature"]')).toHaveCount(1);
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect(panel.locator('section[data-rule="duplicate-vertex"] li')).toHaveCount(2);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveCount(0);

  // Orientación: el arreglo automático marca la entidad como modificada
  await panel.locator('section[data-rule="ring-orientation"] li button:has-text("Arreglar")').click();
  await expect(panel.locator('section[data-rule="ring-orientation"]')).toHaveCount(0);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~1');

  // Borrar la copia duplicada
  await panel.locator('section[data-rule="duplicate-feature"] li button:has-text("Arreglar")').click();
  await expect(page.locator('me-layer-panel .badge.deleted')).toHaveText('−1');
  // −1 orientación, −1 duplicada y −1 vértice repetido (el de la copia borrada)
  expect(await summary(page)).toMatchObject({ errors: 2, warnings: 4 });
});

test('validación: se mantiene al día al editar y las ignoradas se recuerdan al recuperar la sesión', async ({ page }) => {
  const panel = await openValidation(page);
  // Corregir a mano el pico (editar el vértice desde la API, como haría la tabla de vértices)
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    const f = window.editor.store.getFeatures(l.id).find((x) => x.properties['nombre'] === 'Línea con pico')!;
    window.editor.deleteVertex(l.id, f.id, [2]);
  });
  await expect(panel.locator('section[data-rule="spike"]')).toHaveCount(0);

  // Ignorar la línea minúscula: desaparece de la lista y del recuento
  await panel.locator('section[data-rule="tiny-geometry"] li button[aria-label="Ignorar"]').click();
  await expect(panel.locator('section[data-rule="tiny-geometry"]')).toHaveCount(0);
  await expect(panel.locator('.badge.ignored')).toHaveText('1');
  await panel.locator('label:has-text("Ver ignoradas") input').check();
  await expect(panel.locator('li.ignored')).toHaveCount(1);

  const saved = page.evaluate(() => new Promise((r) => window.editor.on('autosaved', r)));
  await saved;
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').click();
  await expect(page.locator('me-layer-panel li')).toHaveCount(1);
  await page.evaluate(() => window.editor.validate());
  expect(await summary(page)).toMatchObject({ errors: 2, warnings: 5, ignored: 1 });
});

test('validación: tolerancias XY y Z y reglas en la configuración', async ({ page }) => {
  const panel = await openValidation(page);
  await panel.locator('button[aria-label="Configurar la validación"]').click();
  const dlg = page.locator('me-validation-settings');
  await expect(dlg.locator('#xyTolerance')).toHaveValue('0.001');
  await expect(dlg.locator('#zTolerance')).toHaveValue('0.001');
  // Desactivar la regla de orientación y subir la longitud mínima
  await dlg.locator('label:has-text("Orientación del anillo") input').uncheck();
  await dlg.locator('#minLength').fill('0.001');
  await dlg.locator('#xyTolerance').fill('0.0005');
  await dlg.locator('button:has-text("Guardar")').click();
  await expect(dlg).toHaveCount(0);
  // Se vuelve a validar sola con la configuración nueva
  await expect(panel.locator('section[data-rule="ring-orientation"]')).toHaveCount(0);
  await expect(panel.locator('section[data-rule="tiny-geometry"]')).toHaveCount(0);
  const cfg = await page.evaluate(() => window.editor.getValidationConfig());
  expect(cfg).toMatchObject({ xyTolerance: 0.0005, zTolerance: 0.001, minLength: 0.001, rules: { 'ring-orientation': false } });
});

test('validación: avisa al descargar una capa con errores y descarga el informe', async ({ page }) => {
  const panel = await openValidation(page);
  const [report] = await Promise.all([page.waitForEvent('download'), panel.locator('select[aria-label="Descargar informe"]').selectOption('csv')]);
  expect(report.suggestedFilename()).toMatch(/^incidencias-.*\.csv$/);
  const csv = readFileSync((await report.path())!, 'utf8');
  expect(csv.split('\r\n').filter(Boolean)).toHaveLength(10); // cabecera + 9

  let asked = '';
  page.once('dialog', (d) => ((asked = d.message()), void d.dismiss()));
  await page.locator('me-layer-panel button[aria-label="Descargar capa"]').click();
  await page.locator('me-export-dialog button.primary').click();
  await expect.poll(() => asked).toContain('2 errores');
  await expect(page.locator('me-export-dialog')).toHaveCount(1); // cancelado: no se descarga
});

test('filtro de capas por nombre: siempre visible, según se escribe, sin tildes y con X para limpiar', async ({ page }) => {
  const panel = page.locator('me-layer-panel');
  const input = panel.locator('input[aria-label="Filtrar capas por nombre"]');
  await expect(input).toHaveCount(0); // sin capas no hay nada que filtrar
  await page.evaluate(() => {
    for (const n of ['Tuberías de abastecimiento', 'Vía pública', 'Hidrantes', 'Parcelas catastrales', 'Viales urbanos']) window.editor.createLayer(n, 'LineString');
  });
  await expect(input).toBeVisible();
  await expect(panel.locator('li')).toHaveCount(5);
  await expect(panel.locator('button[aria-label="Limpiar el filtro"]')).toHaveCount(0);

  await input.pressSequentially('via');
  // Sin distinguir mayúsculas ni tildes: «via» encuentra «Vía pública» y «Viales urbanos»
  await expect(panel.locator('li')).toHaveCount(2);
  await expect(panel.locator('li .name')).toContainText(['Viales urbanos', 'Vía pública']); // la más reciente arriba
  await expect(panel.locator('h3')).toHaveText('Capas (2 de 5)');
  await input.fill('TUBER');
  await expect(panel.locator('li')).toHaveCount(1);
  await input.fill('zzz');
  await expect(panel.locator('li')).toHaveCount(0);
  await expect(panel.locator('.empty')).toContainText('Ninguna capa coincide con «zzz»');

  // La X está dentro del cuadro y lo limpia
  const clear = panel.locator('button[aria-label="Limpiar el filtro"]');
  const ib = (await input.boundingBox())!;
  const cb = (await clear.boundingBox())!;
  expect(cb.x).toBeGreaterThanOrEqual(ib.x);
  expect(cb.x + cb.width).toBeLessThanOrEqual(ib.x + ib.width);
  expect(cb.y).toBeGreaterThanOrEqual(ib.y - 1);
  expect(cb.y + cb.height).toBeLessThanOrEqual(ib.y + ib.height + 1);
  await clear.click();
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await expect(panel.locator('li')).toHaveCount(5);

  // Esc también limpia; las capas nuevas que coinciden aparecen al momento
  await input.fill('hidr');
  await page.evaluate(() => window.editor.createLayer('Hidrantes nuevos', 'Point'));
  await expect(panel.locator('li')).toHaveCount(2);
  await input.press('Escape');
  await expect(panel.locator('li')).toHaveCount(6);
});

/** Multipolígono de prueba: polígono 1 con 2 anillos interiores (5 y 4 vértices) y polígono 2 sin huecos. */
async function multiPolygonWithHoles(page: Page) {
  return page.evaluate(() => {
    const sq = (x: number, y: number, s: number, n = 4) => {
      const r: number[][] = [];
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n;
        r.push([x + s * Math.cos(a), y + s * Math.sin(a)]);
      }
      r.push([...r[0]!]);
      return r;
    };
    const layer = window.editor.createLayer('Manzanas', 'Polygon');
    let id = '';
    window.editor.store.transact('prueba', (tx) => {
      id = tx.add(layer.id, {
        type: 'MultiPolygon',
        coordinates: [
          [sq(-3.7, 40.4, 0.004, 6), sq(-3.701, 40.4, 0.001, 5).reverse(), sq(-3.698, 40.4, 0.001).reverse()],
          [sq(-3.69, 40.4, 0.002)],
        ],
      });
    });
    window.editor.zoomToLayer(layer.id);
    window.editor.setSelection([{ layerId: layer.id, featureId: id }]);
    window.editor.setTool('vertices');
    return { layerId: layer.id, featureId: id };
  });
}

test('tabla de vértices: selector en árbol de partes (polígonos y anillos interiores) sincronizado con el mapa', async ({ page }) => {
  const ref = await multiPolygonWithHoles(page);
  const table = page.locator('me-vertex-table');
  const picker = table.locator('select[aria-label="Parte de la geometría"]');
  const rows = table.locator('tbody tr');
  await expect(picker).toBeVisible();
  await expect(table.locator('.part-picker')).toContainText('MultiPolygon · 2 polígonos · 2 anillos interiores');
  // Árbol: un grupo por polígono con su exterior y sus interiores
  const tree = await picker.evaluate((s: HTMLSelectElement) => [...s.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent!.trim())]));
  expect(tree).toEqual([
    ['Polígono 1 · 2 anillos interiores', ['Anillo exterior · 6 vértices', '└ Anillo interior 1 · 5 vértices', '└ Anillo interior 2 · 4 vértices']],
    ['Polígono 2', ['Anillo exterior · 4 vértices']],
  ]);

  // Por defecto, el anillo exterior del primer polígono; la numeración empieza en 1 en cada anillo
  await expect(picker).toHaveValue('0,0');
  await expect(rows).toHaveCount(6);
  await expect(table.locator('header')).toContainText('6 vértices de 19');
  const zoomBefore = await page.evaluate(() => window.editor.map.getZoom());
  await picker.selectOption('0,1');
  await expect(rows).toHaveCount(5);
  // Elegir una parte en la lista la encuadra en el mapa (el anillo interior es más pequeño: acerca)
  await expect.poll(() => page.evaluate(() => window.editor.map.getZoom())).toBeGreaterThan(zoomBefore + 1);
  const fits = await page.evaluate((r) => {
    const ring = (window.editor.store.getFeature(r.layerId, r.featureId)!.geometry as unknown as { coordinates: number[][][][] }).coordinates[0]![1]!;
    const b = window.editor.map.getBounds();
    return ring.every((c) => b.contains(c as [number, number]));
  }, ref);
  expect(fits).toBe(true);
  await expect(rows.first().locator('td.num')).toHaveText('1');
  await expect(table.locator('header')).toContainText('5 vértices de 19');
  // La parte elegida se resalta en el mapa
  await expect
    .poll(() => page.evaluate(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-part'] }).length))
    .toBeGreaterThan(0);

  // Editar un vértice del anillo interior cambia ese anillo
  const x = rows.first().locator('input[aria-label^="X del vértice 1"]');
  await expect(x).toHaveCount(0); // la capa es WGS84: Longitud
  const lon = rows.first().locator('input[aria-label^="Longitud del vértice 1 (Polígono 1 · Anillo interior 1)"]');
  await lon.fill('-3.70105');
  await lon.blur();
  await expect
    .poll(() => page.evaluate((r) => (window.editor.store.getFeature(r.layerId, r.featureId)!.geometry as unknown as { coordinates: number[][][][] }).coordinates[0]![1]![0]![0], ref))
    .toBeCloseTo(-3.70105, 7);

  // Marcar un vértice de otra parte (como al tocarlo en el mapa) cambia el selector a esa parte
  await page.evaluate((r) => window.editor.focusVertex(r.layerId, r.featureId, [1, 0, 2]), ref);
  await expect(picker).toHaveValue('1,0');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(2)).toHaveClass(/active/);

  // Una geometría de una sola parte no muestra el selector
  await page.evaluate(() => {
    const l = window.editor.createLayer('Simple', 'Polygon');
    let id = '';
    window.editor.store.transact('x', (tx) => (id = tx.add(l.id, { type: 'Polygon', coordinates: [[[-3.7, 40.41], [-3.69, 40.41], [-3.69, 40.42], [-3.7, 40.41]]] })));
    window.editor.setSelection([{ layerId: l.id, featureId: id }]);
  });
  await expect(rows).toHaveCount(3);
  await expect(picker).toHaveCount(0);
});

// --- Herramientas de geometría -----------------------------------------------------------------

const lineCoords = (page: Page, i = 0) =>
  page.evaluate((n) => {
    const l = window.editor.getLayers().find((x) => x.name === 'red_abastecimiento')!;
    return (window.editor.store.getFeatures(l.id)[n]!.geometry as unknown as { coordinates: number[][] }).coordinates;
  }, i);

test('menú Geometría: Invertir línea con motivos cuando no se puede, una sola operación para deshacer', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await loadSample(page, 'parcelas.zip');
  const menuButton = page.locator('me-toolbar button[aria-label="Herramientas de geometría"]');
  const menu = page.locator('me-geometry-menu');
  const reverse = menu.locator('button[data-command="reverse-line"]');

  await menuButton.click();
  await expect(menuButton).toHaveAttribute('aria-expanded', 'true');
  await expect(reverse).toBeDisabled();
  await expect(reverse).toContainText('Selecciona una o más líneas.');

  // Con un polígono seleccionado: no disponible y dice por qué
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'parcelas')!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await expect(reverse).toContainText('Solo se puede invertir el sentido de líneas');

  // Con una línea de una capa bloqueada tampoco
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'red_abastecimiento')!;
    window.editor.updateLayer(l.id, { editable: false });
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await expect(reverse).toContainText('bloqueadas u ocultas');
  await page.evaluate(() => window.editor.updateLayer(window.editor.getLayers().find((x) => x.name === 'red_abastecimiento')!.id, { editable: true }));

  // Invertir: el último vértice pasa a ser el primero, con su Z; el menú se cierra y la selección se conserva
  const before = await lineCoords(page);
  await expect(reverse).toBeEnabled();
  await reverse.click();
  await expect(menu).toHaveCount(0);
  expect(await lineCoords(page)).toEqual(before.slice().reverse());
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(1);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~1');

  // Deshacer en un paso
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  expect(await lineCoords(page)).toEqual(before);

  // Tocar el mapa cierra el menú
  await menuButton.click();
  await expect(menu).toBeVisible();
  const box = (await page.locator('map-editor #map').boundingBox())!;
  // (a un lado: abajo en el centro está la barra de acciones)
  await page.mouse.click(box.x + 60, box.y + box.height - 140);
  await expect(menu).toHaveCount(0);
});

test('Continuar línea: desde el final o el principio, con Quitar vértice, Aplicar y deshacer en un paso', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440200, 4474100, 16.5);
  const select = (i: number) =>
    page.evaluate((n) => {
      const l = window.editor.getLayers()[0]!;
      window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[n]!.id }]);
    }, i);
  const click = async (x: number, y: number) => {
    const p = await toScreen(page, await utm(page, x, y));
    await page.mouse.click(p.x, p.y);
  };
  const actions = page.locator('me-edit-actions');
  await select(0);
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.locator('me-geometry-menu button[data-tool="continue-line"]').click();
  expect(await page.evaluate(() => window.editor.getTool())).toBe('continue-line');
  await expect(actions).toContainText('Toca el extremo desde el que continuar');

  // Extremo final (440200, 4474150) y dos vértices; quitar uno y añadir otro
  await click(440200, 4474150);
  await expect(actions).toContainText('Toca el mapa para añadir vértices');
  await click(440250, 4474200);
  await click(440300, 4474230);
  await actions.locator('button:has-text("Quitar vértice")').click();
  await click(440320, 4474200);
  await actions.locator('button:has-text("Aplicar")').click();
  const coords = await lineCoords(page, 0);
  expect(coords).toHaveLength(5);
  const lastUtm = await page.evaluate((c) => window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: c }, 'EPSG:4326', 'EPSG:25830') as unknown as { coordinates: number[] }, coords[4]!);
  expect(lastUtm.coordinates[0]).toBeCloseTo(440320, -0.5);
  expect(coords[3]![2]).toBe(649.5); // la Z continúa la del extremo
  expect(coords[4]![2]).toBe(649.5);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~1');

  // Deshacer en un paso
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  expect(await lineCoords(page, 0)).toHaveLength(3);

  // Desde el principio (extremo libre 440000, 4474000), tocando la línea directamente en su extremo, y terminar con Intro
  await page.evaluate(() => window.editor.setSelection([]));
  await click(440000, 4474000);
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(1);
  await click(439950, 4474040);
  await page.keyboard.press('Enter');
  const c0 = await lineCoords(page, 0);
  expect(c0).toHaveLength(4);
  const firstUtm = await page.evaluate((c) => window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: c }, 'EPSG:4326', 'EPSG:25830') as unknown as { coordinates: number[] }, c0[0]!);
  expect(firstUtm.coordinates[0]).toBeCloseTo(439950, -0.5); // el vértice nuevo es ahora el primero
  expect(c0[0]![2]).toBe(650);

  // Esc descarta lo añadido sin salir de la herramienta
  await click(440350, 4473850); // extremo libre de la tercera línea
  await expect(actions).toContainText('Toca el mapa para añadir vértices');
  await click(440300, 4473800);
  await page.keyboard.press('Escape');
  await expect(actions).not.toContainText('Aplicar');
  expect(await page.evaluate(() => window.editor.getTool())).toBe('continue-line');
});

test('Continuar línea: no disponible si la capa activa no es de líneas', async ({ page }) => {
  await loadSample(page, 'parcelas.zip');
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  const item = page.locator('me-geometry-menu button[data-tool="continue-line"]');
  await expect(item).toBeDisabled();
  await expect(item).toContainText('no es de líneas');
});

/** Coordenadas UTM 30N de los vértices de una línea de la red. */
const lineUtm = (page: Page, i: number) =>
  page.evaluate((n) => {
    const l = window.editor.getLayers().find((x) => x.name === 'red_abastecimiento')!;
    const g = window.editor.store.getFeatures(l.id)[n]!.geometry!;
    return (window.mapEditorCore.transformGeometry(g, 'EPSG:4326', 'EPSG:25830') as unknown as { coordinates: number[][] }).coordinates;
  }, i);

async function chooseGeometryTool(page: Page, id: string) {
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.locator(`me-geometry-menu button[data-tool="${id}"]`).click();
  expect(await page.evaluate(() => window.editor.getTool())).toBe(id);
}

test('Dividir línea: corta en el punto tocado (Z interpolada), copia los atributos y se deshace en un paso', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440100, 4474050, 17);
  await chooseGeometryTool(page, 'split-line');
  await expect(page.locator('me-edit-actions')).toContainText('Toca una línea donde quieras dividirla');
  const p = await toScreen(page, await utm(page, 440100, 4474000));
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(4);
  const first = await lineUtm(page, 0);
  expect(first).toHaveLength(2);
  expect(first[1]![0]).toBeCloseTo(440100, -0.5);
  expect(first[1]![2]).toBe(650);
  const added = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    const f = window.editor.store.getFeatures(l.id).find((x) => x.status === 'new')!;
    return { props: f.properties, n: (f.geometry as unknown as { coordinates: unknown[] }).coordinates.length };
  });
  expect(added).toEqual({ props: expect.objectContaining({ codigo: 'T-001', material: 'Fundición dúctil' }), n: 3 });
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(2);

  // Por un extremo no se puede
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => r(m.text))));
  const end = await toScreen(page, await utm(page, 440000, 4474000));
  await page.mouse.click(end.x, end.y);
  expect(await msg).toContain('extremo');

  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(3);
  expect(await lineUtm(page, 0)).toHaveLength(3);
});

test('Rotar y Escalar: arrastrando respecto al centro de la selección, con Aplicar, Intro y deshacer', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440275, 4474000, 17);
  await page.evaluate(() => {
    // Solo se comprueba la transformación: sin nodos en los cruces con las otras tuberías
    window.editor.setNodeCrossings(false);
    const l = window.editor.getLayers()[0]!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[1]!.id }]); // T-002: 440200 → 440350
  });
  const drag = async (from: [number, number], to: [number, number]) => {
    const a = await toScreen(page, await utm(page, ...from));
    const b = await toScreen(page, await utm(page, ...to));
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
    await page.mouse.up();
  };
  const actions = page.locator('me-edit-actions');

  // Rotar 90° en sentido antihorario alrededor del centro (440275, 4474000)
  await chooseGeometryTool(page, 'rotate');
  await expect(actions).toContainText('Arrastra en el mapa para rotar');
  await drag([440340, 4474000], [440275, 4474065]);
  await expect(actions).toContainText(/Giro (89|90)/);
  await actions.locator('button:has-text("Aplicar")').click();
  let c = await lineUtm(page, 1);
  expect(c[0]![0]).toBeCloseTo(440275, -1);
  expect(c[0]![1]).toBeCloseTo(4473925, -1);
  expect(c[1]![1]).toBeCloseTo(4474075, -1);
  expect(c[1]![2]).toBe(650.2); // conserva la Z
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  c = await lineUtm(page, 1);
  expect(c[0]![0]).toBeCloseTo(440200, 1);

  // Escalar ×2 y aplicar con Intro; Cancelar descarta
  await chooseGeometryTool(page, 'scale');
  await drag([440340, 4474000], [440405, 4474000]); // 65 m → 130 m del centro (no empezar en 440350: es también el inicio de otra línea)
  await expect(actions).toContainText(/Escala × (1,9|2,0)/);
  await actions.locator('button:has-text("Cancelar")').click();
  expect((await lineUtm(page, 1))[0]![0]).toBeCloseTo(440200, 1);
  await drag([440340, 4474000], [440405, 4474000]);
  await page.keyboard.press('Enter');
  c = await lineUtm(page, 1);
  expect(c[0]![0]).toBeCloseTo(440125, -1);
  expect(c[1]![0]).toBeCloseTo(440425, -1);
  await expect(page.locator('me-layer-panel .badge.modified')).toHaveText('~1');
});

test('Unir: encadena líneas contiguas y junta polígonos separados en uno, con los atributos de la primera', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await loadSample(page, 'parcelas.zip');
  const ids = (name: string) =>
    page.evaluate((n) => {
      const l = window.editor.getLayers().find((x) => x.name === n)!;
      return window.editor.store.getFeatures(l.id).map((f) => ({ layerId: l.id, featureId: f.id }));
    }, name);
  const red = await ids('red_abastecimiento');
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  const merge = page.locator('me-geometry-menu button[data-command="merge"]');
  await page.evaluate((r) => window.editor.setSelection([r[1]!]), red);
  await expect(merge).toContainText('Selecciona dos o más entidades');

  // Una línea y un polígono: no
  const parcelas = await ids('parcelas');
  await page.evaluate(([a, b]) => window.editor.setSelection([a!, b!]), [red[1]!, parcelas[0]!]);
  await expect(merge).toContainText('misma capa');

  // T-002 (440200 → 440350) y T-003 (440350 → 440350, 4473850) se tocan: una sola línea
  await page.evaluate(([a, b]) => window.editor.setSelection([a!, b!]), [red[1]!, red[2]!]);
  await expect(merge).toBeEnabled();
  await merge.click();
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(2);
  const merged = await page.evaluate((r) => {
    const f = window.editor.store.getFeature(r.layerId, r.featureId)!;
    return { type: f.geometry!.type, n: (f.geometry as unknown as { coordinates: unknown[] }).coordinates.length, codigo: f.properties['codigo'] };
  }, red[1]!);
  expect(merged).toEqual({ type: 'LineString', n: 3, codigo: 'T-002' });
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(3);

  // Dos parcelas separadas: un multipolígono
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.evaluate(([a, b]) => window.editor.setSelection([a!, b!]), [parcelas[0]!, parcelas[1]!]);
  await merge.click();
  await expect.poll(() => featureCount(page, 'parcelas')).toBe(1);
  expect(await page.evaluate((r) => window.editor.store.getFeature(r.layerId, r.featureId)!.geometry!.type, parcelas[0]!)).toBe('MultiPolygon');
});

test('Cortar polígono: elegir el polígono, dibujar la línea de corte y aplicar; cada trozo con los atributos', async ({ page }) => {
  await loadSample(page, 'parcelas.zip');
  await focusOn(page, 440050, 4474050, 17);
  await chooseGeometryTool(page, 'cut-polygon');
  const actions = page.locator('me-edit-actions');
  const click = async (x: number, y: number) => {
    const p = await toScreen(page, await utm(page, x, y));
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(650); // que no cuente como doble clic
  };
  await expect(actions).toContainText('Toca el polígono que quieres cortar');
  await click(440030, 4474050);
  await expect(actions).toContainText('Dibuja una línea que atraviese el polígono');
  await click(440050, 4473985);
  await click(440050, 4474115);
  await actions.locator('button:has-text("Aplicar")').click();
  await expect.poll(() => featureCount(page, 'parcelas')).toBe(3);
  const pieces = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return window.editor.store
      .getFeatures(l.id)
      .filter((f) => f.properties['refcat'] === '9872023VH5797S')
      .map((f) => {
        const g = window.mapEditorCore.transformGeometry(f.geometry!, 'EPSG:4326', 'EPSG:25830') as unknown as { coordinates: number[][][] };
        const r = g.coordinates[0]!;
        let a = 0;
        for (let i = 0; i + 1 < r.length; i++) a += r[i]![0]! * r[i + 1]![1]! - r[i + 1]![0]! * r[i]![1]!;
        return Math.round(Math.abs(a / 2));
      })
      .sort((a, b) => a - b);
  });
  // 80 × 80 m cortado por la mitad (±1 m de precisión del clic a este zoom)
  expect(pieces).toHaveLength(2);
  for (const a of pieces) expect(Math.abs(a - 3200)).toBeLessThan(80);
  expect(pieces[0]! + pieces[1]!).toBe(6400);
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'parcelas')).toBe(2);

  // Una línea que no lo atraviesa: aviso y no se corta
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => m.level === 'warning' && r(m.text))));
  await click(440095, 4473985);
  await click(440097, 4474115);
  await page.keyboard.press('Enter');
  expect(await msg).toContain('atravesar el polígono');
  await expect.poll(() => featureCount(page, 'parcelas')).toBe(2);
});

// --- Productividad -----------------------------------------------------------------------------

test('Medir: longitud, desnivel y área con snap a vértices; Terminar y empezar otra medida', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await focusOn(page, 440200, 4474050, 16.5);
  await page.locator('me-toolbar button[aria-label="Medir distancias y áreas"]').click();
  expect(await page.evaluate(() => window.editor.getTool())).toBe('measure');
  const actions = page.locator('me-edit-actions');
  await expect(actions).toContainText('Toca para medir distancias');
  const click = async (x: number, y: number) => {
    const p = await toScreen(page, await utm(page, x, y));
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(650);
  };
  await click(440200, 4474000); // vértice (Z 650)
  await click(440200, 4474150); // extremo (Z 649,5)
  const hint = async () => (await actions.locator('.hint').textContent())!;
  const num = (re: RegExp, s: string) => Number(re.exec(s)![1]!.replace(/\./g, '').replace(',', '.'));
  // Al mover el ratón cambia la medida en vivo; leerla con el cursor sobre el último punto
  await expect.poll(async () => num(/Longitud ([\d.,]+) m/, await hint())).toBeGreaterThan(149.5);
  let h = await hint();
  expect(num(/Longitud ([\d.,]+) m/, h)).toBeLessThan(150.5);
  expect(h).toContain('ΔZ -0,50 m');
  await click(440350, 4474000);
  h = await hint();
  expect(h).toMatch(/Área [\d.,]+ (m²|ha)/);
  await actions.locator('button:has-text("Terminar")').click();
  h = await hint();
  // Triángulo de 150 × 150 / 2 ≈ 11.250 m² (por encima de 1 ha se muestra en ha con los m² entre paréntesis)
  expect(num(/\(([\d.,]+) m²\)/, h)).toBeGreaterThan(11000);
  expect(num(/\(([\d.,]+) m²\)/, h)).toBeLessThan(11500);
  // Un toque más empieza una medida nueva
  await click(440000, 4474000);
  await expect(actions).not.toContainText('Área');
  // Medir no cambia los datos
  expect(await page.evaluate(() => window.editor.canUndo())).toBe(false);
});

test('Atributos: muestran la longitud o el área de la entidad seleccionada', async ({ page }) => {
  await loadSample(page, 'parcelas.zip');
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await expect(page.locator('me-attribute-panel .meta')).toContainText(/64\d\d,\d m²/); // 80 × 80 m (en español, sin separador de miles con 4 cifras)
});

test('Copiar y pegar entre capas: emparejar atributos, añadir campos y deshacer en un paso', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await loadSample(page, 'calles.geojson');
  await loadSample(page, 'parcelas.zip');
  const layer = (name: string) => page.evaluate((n) => window.editor.getLayers().find((l) => l.name === n)!, name);
  const red = await layer('red_abastecimiento');
  const calles = await layer('calles');
  const parcelas = await layer('parcelas');
  const openMenu = () => page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  const menu = page.locator('me-geometry-menu');

  // Copiar dos tuberías con Ctrl+C
  await page.evaluate((id) => {
    const fs = window.editor.store.getFeatures(id);
    window.editor.setSelection([{ layerId: id, featureId: fs[0]!.id }, { layerId: id, featureId: fs[1]!.id }]);
  }, red.id);
  await page.locator('map-editor').focus();
  await page.keyboard.press('Control+c');
  expect(await page.evaluate(() => window.editor.getClipboardInfo()?.count)).toBe(2);

  // En una capa de polígonos no se pueden pegar: el menú dice por qué
  await page.evaluate((id) => window.editor.setActiveLayer(id), parcelas.id);
  await openMenu();
  await expect(menu.locator('button[data-action="paste"]')).toBeDisabled();
  await expect(menu.locator('button[data-action="paste"]')).toContainText('Lo copiado son líneas');

  // En «calles» (otros campos): diálogo de emparejamiento
  await page.evaluate((id) => window.editor.setActiveLayer(id), calles.id);
  await expect(menu.locator('button[data-action="paste"]')).toContainText('Elegirás cómo pasar los atributos');
  await menu.locator('button[data-action="paste"]').click();
  const dlg = page.locator('me-paste-dialog');
  await expect(dlg).toContainText('Pegar 2 entidades en «calles»');
  await dlg.locator('select[aria-label="Origen de nombre"]').selectOption('codigo');
  // material y diametro se añaden a la capa; presion no
  await dlg.locator('label:has-text("presion") input').uncheck();
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  await expect.poll(() => featureCount(page, 'calles')).toBe(4);
  const pasted = await page.evaluate((id) => {
    const l = window.editor.getLayer(id)!;
    const f = window.editor.store.getFeatures(id).find((x) => x.status === 'new')!;
    return { fields: l.fields.map((x) => x.name), props: f.properties, z: (f.geometry as unknown as { coordinates: number[][] }).coordinates[0]!.length };
  }, calles.id);
  expect(pasted.fields).toEqual(['nombre', 'tipo', 'material', 'diametro']);
  expect(pasted.props).toEqual({ nombre: 'T-001', material: 'Fundición dúctil', diametro: 300 });
  expect(pasted.z).toBe(3); // la capa es 3D: conserva la Z
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(2);

  // Deshacer en un paso: entidades y campos
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'calles')).toBe(2);
  expect(await page.evaluate((id) => window.editor.getLayer(id)!.fields.map((x) => x.name), calles.id)).toEqual(['nombre', 'tipo']);
});

const distAz = (page: Page, a: number[], b: number[]) =>
  page.evaluate(([p, q]) => {
    const c = window.mapEditorCore as unknown as { haversine(a: number[], b: number[]): number; azimuth(a: number[], b: number[]): number };
    return { d: c.haversine(p!, q!), az: c.azimuth(p!, q!) };
  }, [a, b]);

test('Entrada numérica al dibujar: distancia y rumbo, o hacia el cursor; empezar a teclear un número', async ({ page }) => {
  await page.evaluate(() => {
    window.editor.createLayer('Trazado', 'LineString');
    window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 17 });
  });
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  const box = (await page.locator('map-editor #map').boundingBox())!;
  const cx = box.x + box.width / 2 - 150;
  const cy = box.y + box.height / 2;
  await page.mouse.click(cx, cy);
  const len = page.locator('me-edit-actions input[aria-label="Distancia del siguiente tramo (m)"]');
  await expect(len).toBeVisible();
  // Teclear un número con el foco en el mapa lleva a la distancia
  await page.keyboard.press('1');
  await expect(len).toBeFocused();
  await page.keyboard.type('00');
  await page.locator('me-edit-actions input[aria-label="Rumbo (grados desde el norte)"]').fill('90');
  await page.keyboard.press('Enter');
  await expect(len).toHaveValue('');
  const coords = () =>
    page.evaluate(() => (window.editor as unknown as { tools: Record<string, { coords: number[][] }> }).tools['draw-line']!.coords);
  let c = await coords();
  expect(c).toHaveLength(2);
  let m = await distAz(page, c[0]!, c[1]!);
  expect(m.d).toBeCloseTo(100, 3);
  expect(m.az).toBeCloseTo(90, 3);

  // Sin rumbo: hacia el cursor (al norte del último vértice)
  const p = await page.evaluate((q) => window.editor.map.project(q as [number, number]), c[1]!);
  await page.mouse.move(box.x + p.x, box.y + p.y - 120);
  await len.fill('50');
  await len.press('Enter');
  c = await coords();
  m = await distAz(page, c[1]!, c[2]!);
  expect(m.d).toBeCloseTo(50, 3);
  expect(Math.abs(m.az - 360) < 1 || m.az < 1).toBe(true);

  await page.locator('me-edit-actions button:has-text("Terminar")').click();
  expect(await page.evaluate(() => window.editor.store.featureCount(window.editor.getLayers()[0]!.id))).toBe(1);
});

test('Desplazar en paralelo y Zona de influencia desde el menú, con deshacer', async ({ page }) => {
  await loadSample(page, 'red_abastecimiento.geojson');
  await loadSample(page, 'parcelas.zip');
  const red = await page.evaluate(() => window.editor.getLayers().find((l) => l.name === 'red_abastecimiento')!.id);
  const select = (i: number[]) => page.evaluate(([id, idx]) => window.editor.setSelection((idx as number[]).map((n) => ({ layerId: id as string, featureId: window.editor.store.getFeatures(id as string)[n]!.id }))), [red, i] as const);
  const openMenu = () => page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();

  // Paralela a 10 m a la izquierda de T-002 (va hacia el este): queda al norte
  await select([1]);
  await openMenu();
  await page.locator('me-geometry-menu button[data-action="offset"]').click();
  const dlg = page.locator('me-distance-dialog');
  await dlg.locator('#dist').fill('10');
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(4);
  const par = await lineUtm(page, 3);
  expect(par[0]![0]).toBeCloseTo(440200, 0);
  expect(par[0]![1]).toBeCloseTo(4474010, 0);
  expect(par[1]![2]).toBe(650.2); // conserva la Z
  expect(await page.evaluate((id) => window.editor.store.getFeatures(id)[3]!.properties['codigo'], red)).toBe('T-002');
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(() => featureCount(page, 'red_abastecimiento')).toBe(3);

  // Con un polígono seleccionado no se puede desplazar en paralelo
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'parcelas')!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await openMenu();
  await expect(page.locator('me-geometry-menu button[data-action="offset"]')).toContainText('Solo se pueden desplazar en paralelo líneas');
  await page.keyboard.press('Escape');

  // Zona de 10 m de T-002 en una capa nueva, con sus atributos
  await select([1]);
  await openMenu();
  await page.locator('me-geometry-menu button[data-action="buffer"]').click();
  await dlg.locator('#dist').fill('10');
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  const zone = await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name.startsWith('Zona de 10 m'))!;
    const f = window.editor.store.getFeatures(l.id)[0]!;
    return { n: window.editor.store.featureCount(l.id), area: (window.mapEditorCore as unknown as { areaM2(g: unknown): number }).areaM2(f.geometry), codigo: f.properties['codigo'], kind: l.geometryKind };
  });
  expect(zone).toMatchObject({ n: 1, codigo: 'T-002', kind: 'Polygon' });
  expect(Math.abs(zone.area - (2 * 10 * 150 + Math.PI * 100)) / zone.area).toBeLessThan(0.01);

  // Dos tuberías fundidas en una zona dentro de «parcelas»
  await select([1, 2]);
  await openMenu();
  await page.locator('me-geometry-menu button[data-action="buffer"]').click();
  await dlg.locator('#dist').fill('5');
  await dlg.locator('#target').selectOption({ label: 'parcelas' });
  await dlg.locator('#dissolve').check();
  await dlg.locator('button.primary').click();
  await expect.poll(() => featureCount(page, 'parcelas')).toBe(3);
});

test('Ejes de polígonos desde el menú: una calle en T da tres tramos, o solo el eje principal, en una capa nueva', async ({ page }) => {
  // Calle en T (ancho 10 m) en metros alrededor de Madrid, y una línea para el aviso
  const ids = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const t = [[0, 0], [200, 0], [200, 10], [105, 10], [105, 100], [95, 100], [95, 10], [0, 10], [0, 0]].map(([x, y]) => ll(x!, y!));
    const calles = window.editor.createLayer('Calles', 'Polygon', { fields: [{ name: 'nombre', type: 'string' }] });
    const lineas = window.editor.createLayer('Bordillos', 'LineString');
    const [ref] = window.editor.applyEdit({ label: 'prueba', add: [{ layerId: calles.id, geometry: { type: 'Polygon', coordinates: [t] }, properties: { nombre: 'Calle Mayor' } }] });
    const [line] = window.editor.applyEdit({ label: 'prueba', add: [{ layerId: lineas.id, geometry: { type: 'LineString', coordinates: [ll(0, -5), ll(200, -5)] }, properties: {} }] });
    window.editor.map.fitBounds(window.mapEditorCore.bbox({ type: 'Polygon', coordinates: [t] }) as [number, number, number, number], { padding: 40, animate: false });
    return { ref: ref!, line: line! };
  });
  const openMenu = () => page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  const item = page.locator('me-geometry-menu button[data-action="centerline"]');

  // Con una línea seleccionada no se puede
  await page.evaluate((r) => window.editor.setSelection([r]), ids.line);
  await openMenu();
  await expect(item).toBeDisabled();
  await expect(item).toContainText('Solo se pueden sacar ejes de polígonos');
  await page.keyboard.press('Escape');

  await page.evaluate((r) => window.editor.setSelection([r]), ids.ref);
  await openMenu();
  await item.click();
  const dlg = page.locator('me-centerline-dialog');
  await expect(dlg).toContainText('1 polígono');
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  const axes = () =>
    page.evaluate(() => {
      const l = window.editor.getLayers().find((x) => x.name === 'Ejes · Calles');
      if (!l) return null;
      const f = window.editor.store.getFeatures(l.id).filter((x) => x.status !== 'deleted');
      return { kind: l.geometryKind, n: f.length, nombre: f[0]?.properties['nombre'], type: f[0]?.geometry?.type, parts: f[0]?.geometry?.type === 'MultiLineString' ? f[0].geometry.coordinates.length : 1 };
    });
  expect(await axes()).toEqual({ kind: 'LineString', n: 1, nombre: 'Calle Mayor', type: 'MultiLineString', parts: 3 });

  // Deshacer quita el eje; con «solo el eje principal», una sola línea
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect.poll(async () => (await axes())?.n).toBe(0);
  await page.evaluate((r) => window.editor.setSelection([r]), ids.ref);
  await openMenu();
  await item.click();
  await dlg.locator('#target').selectOption({ label: 'Ejes · Calles' });
  await dlg.locator('#main').check();
  await dlg.locator('button.primary').click();
  await expect.poll(axes).toEqual({ kind: 'LineString', n: 1, nombre: 'Calle Mayor', type: 'LineString', parts: 1 });
});

// --- Servicios WMS -----------------------------------------------------------------------------

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const capsXml = (host: string) => readFileSync(new URL('../../../packages/core/test/fixtures/wms-130.xml', import.meta.url), 'utf8').replaceAll('wms.ejemplo.test', host);

/** Simula un WMS con CORS, otro sin CORS y el proxy. Devuelve las URL pedidas. */
async function mockWms(page: Page) {
  const asked: string[] = [];
  const answer = (url: URL) => {
    const req = (url.searchParams.get('REQUEST') ?? url.searchParams.get('request') ?? '').toLowerCase();
    const headers: Record<string, string> = { 'Access-Control-Allow-Origin': '*' };
    return req === 'getcapabilities' ? { status: 200, headers: { ...headers, 'Content-Type': 'text/xml' }, body: capsXml(url.hostname) } : { status: 200, headers: { ...headers, 'Content-Type': 'image/png' }, body: PNG };
  };
  await page.context().route('https://wms.ejemplo.test/**', (r) => (asked.push(r.request().url()), r.fulfill(answer(new URL(r.request().url())))));
  // Sin CORS: el navegador lo ve como un fallo de red (al responder a una petición interceptada, Playwright no aplica CORS)
  await page.context().route('https://nocors.ejemplo.test/**', (r) => (asked.push(r.request().url()), r.abort('failed')));
  await page.context().route('https://proxy.ejemplo.test/**', (r) => {
    const u = new URL(r.request().url());
    asked.push(u.toString());
    const target = new URL(u.searchParams.get('url')!);
    for (const [k, v] of u.searchParams) if (k !== 'url') target.searchParams.append(k, v);
    return r.fulfill(answer(target));
  });
  return asked;
}

async function addWms(page: Page, url: string, layer: string) {
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMS"]').click();
  const dlg = page.locator('me-wms-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMS"]').fill(url);
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.service')).toContainText('Servicio de prueba');
  await dlg.locator(`input[data-layer="${layer}"]`).check();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();
  await expect(dlg).toHaveCount(0);
  return dlg;
}

test('WMS: conectar, elegir capas, ver las imágenes en Web Mercator, opacidad, visibilidad y recuperar la sesión', async ({ page }) => {
  const asked = await mockWms(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 6 }));
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMS"]').click();
  const dlg = page.locator('me-wms-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMS"]').fill('https://wms.ejemplo.test/wms');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.service')).toContainText('Servicio de prueba');
  await expect(dlg.locator('.service')).not.toContainText('proxy');
  // Una capa que solo está en UTM no se puede elegir
  await expect(dlg.locator('input[data-layer="solo25830"]')).toBeDisabled();
  await expect(dlg).toContainText('no la ofrece en Web Mercator');
  // Filtrar
  await dlg.locator('input[aria-label="Filtrar capas del servicio"]').fill('carre');
  await expect(dlg.locator('input[data-layer="solo25830"]')).toHaveCount(0);
  await dlg.locator('input[data-layer="carreteras"]').check();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();

  const item = page.locator('me-layer-panel li[data-raster]');
  await expect(item).toContainText('Carreteras');
  await expect(item.locator('img.legend')).toHaveAttribute('src', 'https://wms.ejemplo.test/leyenda.png');
  await expect.poll(() => asked.filter((u) => u.includes('REQUEST=GetMap')).length).toBeGreaterThan(0);
  const getMap = new URL(asked.find((u) => u.includes('REQUEST=GetMap'))!);
  expect(getMap.searchParams.get('LAYERS')).toBe('carreteras');
  expect(getMap.searchParams.get('CRS')).toBe('EPSG:3857');
  expect(getMap.searchParams.get('map')).toBe('base');
  expect(getMap.searchParams.get('BBOX')!.split(',').map(Number).every(Number.isFinite)).toBe(true);

  // Va por debajo de las capas vectoriales del editor
  await loadSample(page, 'parcelas.zip');
  const order = await page.evaluate(() => window.editor.map.getStyle().layers.map((l) => l.id));
  const wmsIdx = order.findIndex((id) => id.startsWith('wms-'));
  expect(wmsIdx).toBeGreaterThan(-1);
  expect(wmsIdx).toBeLessThan(order.findIndex((id) => id.startsWith('me-')));

  // Opacidad y visibilidad
  const rid = await page.evaluate(() => window.editor.getRasterLayers()[0]!.id);
  await item.locator('input[aria-label="Opacidad de la capa WMS"]').fill('0.5');
  await expect.poll(() => page.evaluate((id) => window.editor.map.getPaintProperty(`wms-${id}`, 'raster-opacity'), rid)).toBe(0.5);
  await item.locator('button[aria-label="Ocultar capa WMS"]').click();
  await expect.poll(() => page.evaluate((id) => window.editor.map.getLayoutProperty(`wms-${id}`, 'visibility'), rid)).toBe('none');

  // Se recupera con la sesión
  const saved = page.evaluate(() => new Promise((r) => window.editor.on('autosaved', r)));
  await item.locator('button[aria-label="Mostrar capa WMS"]').click();
  await saved;
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').click();
  await expect(page.locator('me-layer-panel li[data-raster]')).toContainText('Carreteras');
  expect(await page.evaluate(() => window.editor.getRasterLayers()[0]!.opacity)).toBe(0.5);

  // Quitar
  await page.locator('me-layer-panel li[data-raster] button[aria-label="Quitar capa WMS"]').click();
  await expect(page.locator('me-layer-panel li[data-raster]')).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.map.getStyle().layers.some((l) => l.id.startsWith('wms-')))).toBe(false);
});

test('WMS sin CORS: sin proxy avisa; con proxy conecta y pide las imágenes a través de él', async ({ page }) => {
  const asked = await mockWms(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 6 }));
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMS"]').click();
  const dlg = page.locator('me-wms-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMS"]').fill('https://nocors.ejemplo.test/wms');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.error')).toContainText('configura un proxy');
  await dlg.locator('button[aria-label="Cerrar"]').click();

  await page.evaluate(() => window.editor.setWmsProxy('https://proxy.ejemplo.test/'));
  await addWms(page, 'https://nocors.ejemplo.test/wms', 'carreteras');
  await expect(page.locator('me-layer-panel li[data-raster]')).toContainText('a través del proxy');
  await expect.poll(() => asked.filter((u) => u.startsWith('https://proxy.ejemplo.test/') && u.includes('GetMap')).length).toBeGreaterThan(0);
  const viaProxy = new URL(asked.find((u) => u.startsWith('https://proxy.ejemplo.test/') && u.includes('GetMap'))!);
  expect(new URL(viaProxy.searchParams.get('url')!).hostname).toBe('nocors.ejemplo.test');
  expect(viaProxy.searchParams.get('BBOX')!.split(',')).toHaveLength(4); // la caja, sustituida por MapLibre
});

// --- OGC API Features --------------------------------------------------------------------------

/** Simula un servicio OGC API Features con dos colecciones; «pozos» tiene 5 entidades en páginas de 2. */
async function mockOgc(page: Page) {
  const B = 'https://ogc.ejemplo.test/api';
  const pozo = (i: number) => ({ type: 'Feature', id: 100 + i, geometry: { type: 'Point', coordinates: [-3.70 + i * 0.001, 40.40, 640 + i] }, properties: { codigo: `P-${i}`, profundidad: 10 + i } });
  const all = [0, 1, 2, 3, 4].map(pozo);
  const json = (body: unknown, type = 'application/json') => ({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': type }, body: JSON.stringify(body) });
  await page.context().route('https://ogc.ejemplo.test/**', (r) => {
    const u = new URL(r.request().url());
    // La portada devuelve HTML si no se pide f=json (como algunos servidores)
    if (u.pathname === '/api' || u.pathname === '/api/') {
      if (u.searchParams.get('f') !== 'json') return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' }, body: '<html>Portada</html>' });
      return r.fulfill(json({ title: 'Servicio de prueba', links: [{ rel: 'data', type: 'application/json', href: `${B}/collections` }] }));
    }
    if (u.pathname === '/api/collections')
      return r.fulfill(json({ collections: [
        { id: 'pozos', title: 'Pozos', description: 'Pozos de registro', storageCrs: 'http://www.opengis.net/def/crs/EPSG/0/25830', extent: { spatial: { bbox: [[-3.71, 40.39, -3.69, 40.41]] } }, links: [{ rel: 'items', type: 'application/geo+json', href: `${B}/collections/pozos/items` }] },
        { id: 'tramos', title: 'Tramos', links: [{ rel: 'items', type: 'application/geo+json', href: `${B}/collections/tramos/items` }] },
      ] }));
    if (u.pathname === '/api/collections/pozos/items') {
      const off = Number(u.searchParams.get('offset') ?? 0);
      const lim = Math.min(Number(u.searchParams.get('limit') ?? 2), 2);
      const next = off + lim < all.length ? [{ rel: 'next', type: 'application/geo+json', href: `${B}/collections/pozos/items?offset=${off + lim}&limit=${lim}` }] : [];
      return r.fulfill(json({ type: 'FeatureCollection', numberMatched: all.length, features: all.slice(off, off + lim), links: next }, 'application/geo+json'));
    }
    return r.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'no' });
  });
  return B;
}

async function openOgcDialog(page: Page) {
  await page.locator('me-layer-panel button[aria-label="Servicio OGC API Features"]').click();
  return page.locator('me-ogc-dialog');
}

test('OGC API Features: conectar, cargar una colección paginada con Z y su CRS, y descargarla en GeoPackage', async ({ page }) => {
  const B = await mockOgc(page);
  const dlg = await openOgcDialog(page);
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill(`${B}/`);
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.service')).toContainText('Servicio de prueba');
  await expect(dlg.locator('input[data-collection]')).toHaveCount(2);
  await dlg.locator('input[aria-label="Filtrar colecciones"]').fill('pozo');
  await expect(dlg.locator('input[data-collection]')).toHaveCount(1);
  await dlg.locator('input[data-collection="pozos"]').check();
  await dlg.locator('button:has-text("Cargar 1 colección")').click();
  await expect(dlg).toHaveCount(0);

  const info = await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Pozos')!;
    const fs = window.editor.store.getFeatures(l.id);
    return { n: fs.length, crs: l.source.crs, format: l.source.format, hasZ: l.source.hasZ, ids: fs.map((f) => f.sourceId), z: (fs[0]!.geometry as unknown as { coordinates: number[] }).coordinates[2], fields: l.fields.map((f) => f.name) };
  });
  expect(info).toEqual({ n: 5, crs: 'EPSG:25830', format: 'ogcapi', hasZ: true, ids: [100, 101, 102, 103, 104], z: 640, fields: ['codigo', 'profundidad'] });
  await expect(page.locator('me-layer-panel li').filter({ hasText: 'Pozos' })).toContainText('OGC API');

  // Descargar: GeoPackage recomendado y en su CRS de almacenamiento
  await page.locator('me-layer-panel li').filter({ hasText: 'Pozos' }).locator('button[aria-label="Descargar capa"]').click();
  const exp = page.locator('me-export-dialog');
  await expect(exp.locator('#fmt')).toHaveValue('gpkg');
  await expect(exp.locator('#fmt option:checked')).toContainText('(recomendado)');
  await expect(exp.locator('#crs')).toHaveValue('EPSG:25830');
  const [download] = await Promise.all([page.waitForEvent('download'), exp.locator('button.primary').click()]);
  expect(download.suggestedFilename()).toBe('Pozos.gpkg');
});

test('OGC API Features: límite de entidades con aviso, y errores claros', async ({ page }) => {
  const B = await mockOgc(page);
  const dlg = await openOgcDialog(page);
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill('https://ogc.ejemplo.test/nada');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.error')).toContainText('404');
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill(B);
  await dlg.locator('button:has-text("Conectar")').click();
  await dlg.locator('input[data-collection="pozos"]').check();
  await dlg.locator('input[aria-label="Máximo de entidades por colección"]').fill('3');
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => m.level === 'warning' && r(m.text))));
  await dlg.locator('button:has-text("Cargar 1 colección")').click();
  expect(await msg).toContain('cargadas 3 de 5');
  await expect.poll(() => featureCount(page, 'Pozos')).toBe(3);
});

// --- PostGIS (conector) ------------------------------------------------------------------------

/** Simula el conector PostGIS en 127.0.0.1:47800 (apagado hasta que se llama a `start`). */
async function mockConnector(page: Page) {
  const B = await mockOgc(page);
  const state = { running: false, token: 'tok-123', conns: [] as Array<Record<string, unknown>>, logins: [] as Array<Record<string, unknown>> };
  const json = (status: number, body: unknown) => ({ status, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await page.context().route('http://127.0.0.1:47800/**', async (r) => {
    if (!state.running) return r.abort('connectionrefused');
    const u = new URL(r.request().url());
    const m = r.request().method();
    const body = r.request().postData() ? JSON.parse(r.request().postData()!) : {};
    const paired = r.request().headers()['x-pair-token'] === state.token;
    if (u.pathname === '/estado') return r.fulfill(json(200, { app: 'map-editor-pg', version: '0.1.0', mode: 'personal', paired }));
    if (u.pathname === '/emparejar') return body.codigo === '123456' ? r.fulfill(json(200, { token: state.token })) : r.fulfill(json(403, { error: 'Código de emparejamiento incorrecto.' }));
    if (!paired) return r.fulfill(json(401, { error: 'Este navegador no está emparejado con el conector.' }));
    if (u.pathname === '/conexiones' && m === 'GET') return r.fulfill(json(200, { conexiones: state.conns, editable: true }));
    if (u.pathname === '/conexiones' && m === 'POST') {
      const c = { id: `c${state.conns.length + 1}`, name: body.nombre || `${body.baseDeDatos} en ${body.host}`, host: body.host, port: body.puerto, database: body.baseDeDatos, ssl: body.ssl, fixed: false };
      state.conns.push(c);
      return r.fulfill(json(201, c));
    }
    const s = /^\/conexiones\/([^/]+)\/sesion$/.exec(u.pathname);
    if (s && m === 'POST') {
      state.logins.push(body);
      if (body.contrasena !== 'buena') return r.fulfill(json(401, { error: 'Usuario o contraseña incorrectos.' }));
      return r.fulfill(json(201, { sesion: 's1', ogc: B, postgis: '3.4.2', conexion: 'Red' }));
    }
    return r.fulfill(json(404, { error: 'no' }));
  });
  return state;
}

test('PostGIS: sin conector ofrece la descarga; luego empareja, añade conexión, inicia sesión y carga tablas', async ({ page }) => {
  const state = await mockConnector(page);
  await page.locator('me-layer-panel button[aria-label="Base de datos PostGIS"]').click();
  const dlg = page.locator('me-postgis-dialog');
  // Sin conector: descargas para cada sistema (ejecutables de las releases)
  await expect(dlg).toContainText('no se ha encontrado en este equipo');
  const links = await dlg.locator('.downloads a').evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
  expect(links).toContain('https://github.com/cesarargul/map-editor/releases/latest/download/map-editor-pg-windows-x64.exe');
  expect(links).toHaveLength(5);

  // Se abre el conector y se comprueba de nuevo: pide el código de emparejamiento
  state.running = true;
  await dlg.locator('button:has-text("Comprobar de nuevo")').click();
  await dlg.locator('input[aria-label="Código de emparejamiento"]').fill('111 111');
  await dlg.locator('button:has-text("Emparejar")').click();
  await expect(dlg.locator('.error')).toContainText('Código de emparejamiento incorrecto');
  await dlg.locator('input[aria-label="Código de emparejamiento"]').fill('123 456');
  await dlg.locator('button:has-text("Emparejar")').click();

  // Sin conexiones: formulario para añadir la primera
  await dlg.locator('input[name="baseDeDatos"]').fill('red');
  await dlg.locator('button:has-text("Guardar")').click();
  await expect(dlg.locator('ul[aria-label="Conexiones"] li')).toContainText('localhost:5432/red');

  // Contraseña mala: error claro; buena: abre el diálogo OGC con la sesión y sus tablas
  await dlg.locator('input[name="usuario"]').fill('ana');
  await dlg.locator('input[name="contrasena"]').fill('mala');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.error')).toContainText('Usuario o contraseña incorrectos');
  await dlg.locator('input[name="contrasena"]').fill('buena');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg).toHaveCount(0);
  const ogc = page.locator('me-ogc-dialog');
  await expect(ogc.locator('.service')).toContainText('Servicio de prueba');
  await ogc.locator('input[data-collection="pozos"]').check();
  await ogc.locator('button:has-text("Cargar 1 colección")').click();
  await expect(ogc).toHaveCount(0);
  expect(await featureCount(page, 'Pozos')).toBe(5);
  expect(state.logins.at(-1)).toEqual({ usuario: 'ana', contrasena: 'buena' });

  // La contraseña no se guarda; el emparejamiento sí (la segunda vez va directo a las conexiones)
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toContain('buena');
  expect(stored).toContain('tok-123');
  await page.locator('me-layer-panel button[aria-label="Base de datos PostGIS"]').click();
  await expect(dlg.locator('ul[aria-label="Conexiones"] li')).toHaveCount(1);
  await expect(dlg.locator('input[aria-label="Código de emparejamiento"]')).toHaveCount(0);
});

/** Conector con una tabla editable («tuberias», clave «id», versión xmin) y una vista. Registra los guardados. */
async function mockEditableOgc(page: Page) {
  const B = 'http://127.0.0.1:47800/ogc/s1';
  const state = { saves: [] as Array<Record<string, any>>, reply: null as null | { status: number; body: unknown }, nextId: 10, version: 500 };
  const tuberia = (id: number, x: number) => ({ type: 'Feature', id, version: String(100 + id), geometry: { type: 'LineString', coordinates: [[-3.7 + x, 40.4], [-3.699 + x, 40.4]] }, properties: { id, codigo: `T-${id}` } });
  const json = (status: number, body: unknown, type = 'application/json') => ({ status, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': type }, body: JSON.stringify(body) });
  await page.context().route('http://127.0.0.1:47800/**', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === '/ogc/s1') return r.fulfill(json(200, { title: 'Red (PostGIS)', links: [{ rel: 'data', type: 'application/json', href: `${B}/collections` }] }));
    if (u.pathname === '/ogc/s1/collections')
      return r.fulfill(json(200, { collections: [
        { id: 'red.tuberias', title: 'red.tuberias', 'x-primaryKey': 'id', 'x-editable': true, links: [{ rel: 'items', type: 'application/geo+json', href: `${B}/collections/red.tuberias/items` }, { rel: 'x-transaction', type: 'application/json', href: `${B}/collections/red.tuberias/transaction` }] },
        { id: 'red.grandes', title: 'red.grandes', 'x-primaryKey': 'id', 'x-editable': false, links: [{ rel: 'items', type: 'application/geo+json', href: `${B}/collections/red.grandes/items` }] },
      ] }));
    if (/\/items$/.test(u.pathname)) return r.fulfill(json(200, { type: 'FeatureCollection', numberMatched: 3, features: [tuberia(1, 0), tuberia(2, 0.002), tuberia(3, 0.004)], links: [] }, 'application/geo+json'));
    if (u.pathname === '/ogc/s1/collections/red.tuberias/transaction' && r.request().method() === 'POST') {
      const body = JSON.parse(r.request().postData()!);
      state.saves.push(body);
      if (state.reply) return r.fulfill(json(state.reply.status, state.reply.body));
      return r.fulfill(json(200, {
        inserted: body.insert.map(() => ({ id: state.nextId++, version: String(state.version++) })),
        updated: body.update.map((f: { id: number }) => ({ id: f.id, version: String(state.version++) })),
        deleted: body.delete.length,
      }));
    }
    return r.fulfill(json(404, { error: 'no' }));
  });
  return { B, state };
}

test('PostGIS: guardar en la base de datos altas, cambios y bajas; conflictos y errores sin perder nada', async ({ page }) => {
  const { B, state } = await mockEditableOgc(page);
  const dlg = await openOgcDialog(page);
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill(B);
  await dlg.locator('button:has-text("Conectar")').click();
  await dlg.locator('input[data-collection="red.tuberias"]').check();
  await dlg.locator('input[data-collection="red.grandes"]').check();
  await dlg.locator('button:has-text("Cargar 2 colecciones")').click();
  await expect(dlg).toHaveCount(0);
  const item = page.locator('me-layer-panel li').filter({ hasText: 'red.tuberias' });
  const save = item.locator('button[aria-label="Guardar en la base de datos"]');
  // Solo las tablas editables tienen el botón, desactivado mientras no haya cambios
  await expect(save).toBeDisabled();
  await expect(page.locator('me-layer-panel li').filter({ hasText: 'red.grandes' }).locator('button[aria-label="Guardar en la base de datos"]')).toHaveCount(0);

  // Editar: mover la 1, cambiar un atributo de la 2, borrar la 3 y añadir una copia de la 1 (con su id)
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'red.tuberias')!;
    const [f1, f2, f3] = window.editor.store.getFeatures(l.id);
    window.editor.store.transact('editar', (tx) => {
      tx.setGeometry(l.id, f1!.id, { type: 'LineString', coordinates: [[-3.7, 40.401], [-3.699, 40.401]] });
      tx.setProperties(l.id, f2!.id, { codigo: 'T-2b' });
      tx.delete(l.id, f3!.id);
      tx.add(l.id, { type: 'LineString', coordinates: [[-3.7, 40.402], [-3.699, 40.402]] }, { id: 1, codigo: 'T-nueva' });
    });
  });
  await expect(save).toBeEnabled();
  await expect(save).toHaveAttribute('title', 'Guardar 4 cambios en la base de datos');

  // Conflicto: no se guarda nada, se selecciona la entidad y los cambios siguen pendientes
  state.reply = { status: 409, body: { error: 'Una entidad ha cambiado en la base de datos desde que cargaste la capa.', conflicts: [{ op: 'update', index: 1, id: 2, deleted: false }] } };
  let asked = '';
  page.once('dialog', (d) => ((asked = d.message()), void d.accept()));
  await save.click();
  await expect(page.locator('map-editor .toast', { hasText: 'Una entidad ha cambiado' })).toBeVisible();
  expect(asked).toContain('1 nueva, 2 modificadas, 1 borrada');
  expect(state.saves[0]).toMatchObject({
    insert: [{ properties: { id: 1, codigo: 'T-nueva' } }],
    update: [{ id: 1, version: '101' }, { id: 2, version: '102', properties: { id: 2, codigo: 'T-2b' } }],
    delete: [{ id: 3, version: '103' }],
  });
  const sel = await page.evaluate(() => window.editor.getSelection().map((r) => window.editor.store.getFeature(r.layerId, r.featureId)!.sourceId));
  expect(sel).toEqual([2]);
  await expect(save).toBeEnabled();

  // Sesión caducada: aviso para volver a conectar
  state.reply = { status: 401, body: { error: 'La sesión no existe o ha caducado: vuelve a conectar.' } };
  page.once('dialog', (d) => void d.accept());
  await save.click();
  await expect(page.locator('map-editor .toast', { hasText: 'Vuelve a conectar' })).toBeVisible();

  // Ahora sí: id y versiones nuevos, todo guardado y sin deshacer
  state.reply = null;
  page.once('dialog', (d) => void d.accept());
  await save.click();
  await expect(page.locator('map-editor .toast', { hasText: 'guardada en la base de datos: 1 nueva, 2 modificadas, 1 borrada' })).toBeVisible();
  await expect(save).toBeDisabled();
  const after = await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'red.tuberias')!;
    return { fs: window.editor.store.getFeatures(l.id, { includeDeleted: true }).map((f) => [f.status, f.sourceId, f.sourceVersion, f.properties['id']]), undo: window.editor.store.canUndo() };
  });
  expect(after).toEqual({ fs: [['original', 1, '501', 1], ['original', 2, '502', 2], ['original', 10, '500', 10]], undo: false });
  // Al guardar otra vez se envía la versión nueva
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'red.tuberias')!;
    const f = window.editor.store.getFeatures(l.id).find((x) => x.sourceId === 10)!;
    window.editor.store.transact('editar', (tx) => tx.setProperties(l.id, f.id, { codigo: 'T-10' }));
  });
  page.once('dialog', (d) => void d.accept());
  await save.click();
  await expect(save).toBeDisabled();
  expect(state.saves.at(-1)).toMatchObject({ insert: [], update: [{ id: 10, version: '500' }], delete: [] });
});

test('panel de capas: un botón para cada forma de añadir capas', async ({ page }) => {
  await ready(page);
  const labels = await page.locator('me-layer-panel header .tools button').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
  expect(labels).toEqual(['Nueva capa', 'Abrir archivos', 'Añadir servicio WMS', 'Añadir servicio WMTS', 'Servicio OGC API Features', 'Base de datos PostGIS', 'Catálogo de servicios']);
  // «Abrir archivos» abre directamente el selector de ficheros
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('me-layer-panel button[aria-label="Abrir archivos"]').click()]);
  expect(chooser.isMultiple()).toBe(true);
  await page.locator('me-layer-panel button[aria-label="Base de datos PostGIS"]').click();
  await expect(page.locator('me-postgis-dialog')).toHaveCount(1);
});

// --- Servicios WMTS ----------------------------------------------------------------------------

const wmtsXml = (name: string) => readFileSync(new URL(`../../../packages/core/test/fixtures/${name}`, import.meta.url), 'utf8');

/** WMTS en KVP con CORS (wmts.ejemplo.test), otro REST sin CORS (rest.ejemplo.test) y el proxy. */
async function mockWmts(page: Page) {
  const asked: string[] = [];
  const answer = (url: URL) => {
    const caps = /GetCapabilities/i.test(url.search) || url.pathname.endsWith('.xml');
    const body = caps ? wmtsXml(url.hostname.startsWith('rest') ? 'wmts-rest.xml' : 'wmts-kvp.xml') : PNG;
    return { status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': caps ? 'text/xml' : 'image/png' }, body };
  };
  await page.context().route('https://wmts.ejemplo.test/**', (r) => (asked.push(r.request().url()), r.fulfill(answer(new URL(r.request().url())))));
  await page.context().route('https://rest.ejemplo.test/**', (r) => (asked.push(r.request().url()), r.abort('failed')));
  await page.context().route('https://proxy.ejemplo.test/**', (r) => {
    const u = new URL(r.request().url());
    asked.push(u.toString());
    return r.fulfill(answer(new URL(u.searchParams.get('url')!)));
  });
  return asked;
}

test('WMTS: conectar, elegir capas, teselas en la rejilla de Web Mercator y recuperar la sesión', async ({ page }) => {
  const asked = await mockWmts(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 6 }));
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMTS"]').click();
  const dlg = page.locator('me-wmts-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMTS"]').fill('https://wmts.ejemplo.test/pnoa');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.service')).toContainText('Servicio WMTS de ortofotos');
  // La capa que solo está en UTM no se puede elegir
  await expect(dlg.locator('input[data-layer="solo_utm"]')).toBeDisabled();
  await expect(dlg).toContainText('no la ofrece en la rejilla de Web Mercator');
  await dlg.locator('input[data-layer="OI.OrthoimageCoverage"]').check();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();
  await expect(dlg).toHaveCount(0);

  const item = page.locator('me-layer-panel li[data-raster]');
  await expect(item).toContainText('Ortofoto');
  await expect(item).toContainText('WMTS · Servicio WMTS de ortofotos');
  await expect(item.locator('img.legend')).toHaveAttribute('src', 'https://wmts.ejemplo.test/leyenda.png');
  await expect.poll(() => asked.filter((u) => u.includes('REQUEST=GetTile')).length).toBeGreaterThan(0);
  const tile = new URL(asked.find((u) => u.includes('REQUEST=GetTile'))!);
  expect(Object.fromEntries(['LAYER', 'STYLE', 'FORMAT', 'TILEMATRIXSET', 'TILEMATRIX'].map((k) => [k, tile.searchParams.get(k)]))).toEqual({
    LAYER: 'OI.OrthoimageCoverage',
    STYLE: 'default',
    FORMAT: 'image/png',
    TILEMATRIXSET: 'GoogleMapsCompatible',
    TILEMATRIX: expect.stringMatching(/^\d+$/),
  });
  expect(Number(tile.searchParams.get('TILECOL'))).toBeGreaterThanOrEqual(0);
  const info = await page.evaluate(() => {
    const r = window.editor.getRasterLayers()[0]!;
    const src = window.editor.map.getSource(`wms-src-${r.id}`) as unknown as { minzoom: number; maxzoom: number; tileSize: number };
    return { kind: r.kind, minzoom: src.minzoom, maxzoom: src.maxzoom, tileSize: src.tileSize };
  });
  expect(info).toEqual({ kind: 'wmts', minzoom: 0, maxzoom: 20, tileSize: 256 });

  // Se recupera con la sesión
  const saved = page.evaluate(() => new Promise((r) => window.editor.on('autosaved', r)));
  await item.locator('input[aria-label="Opacidad de la capa WMTS"]').fill('0.5');
  await saved;
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').click();
  await expect(page.locator('me-layer-panel li[data-raster][data-kind="wmts"]')).toContainText('Ortofoto');
});

test('WMTS REST sin CORS: se conecta y pide las teselas a través del proxy; un WMS en el diálogo de WMTS avisa', async ({ page }) => {
  // El WMS primero: la última ruta del proxy registrada (la del WMTS) es la que responde
  await mockWms(page);
  const asked = await mockWmts(page);
  await page.evaluate(() => window.editor.setWmsProxy('https://proxy.ejemplo.test/'));
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.5, 40.5], zoom: 7 }));
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMTS"]').click();
  const dlg = page.locator('me-wmts-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMTS"]').fill('https://wms.ejemplo.test/wms');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.error')).toContainText('Es un servicio WMS');
  await dlg.locator('input[aria-label="URL del servicio WMTS"]').fill('https://rest.ejemplo.test/gwc/rest/wmts/WMTSCapabilities.xml');
  await dlg.locator('button:has-text("Conectar")').click();
  await expect(dlg.locator('.service')).toContainText('a través del proxy');
  await dlg.locator('input[data-layer="red:carreteras"]').check();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();
  await expect.poll(() => asked.filter((u) => u.startsWith('https://proxy.ejemplo.test/') && u.includes('gwc')).length).toBeGreaterThan(1);
  const target = new URL(new URL(asked.filter((u) => u.startsWith('https://proxy.ejemplo.test/') && u.includes('gwc')).at(-1)!).searchParams.get('url')!);
  expect(target.pathname).toMatch(/^\/gwc\/rest\/wmts\/red:carreteras\/lineas\/EPSG:900913\/EPSG:900913:\d+\/\d+\/\d+$/);
  expect(target.searchParams.get('time')).toBe('2024');
});

// --- Consulta de información (GetFeatureInfo) --------------------------------------------------

/** Toca el centro del mapa con la herramienta «Información». */
async function identifyAtCenter(page: Page) {
  await page.locator('me-toolbar button[aria-label="Información de capas WMS/WMTS"]').click();
  const c = await page.evaluate(() => window.editor.map.getCenter().toArray() as [number, number]);
  const p = await toScreen(page, c);
  await page.mouse.click(p.x, p.y);
}

test('Información: consulta a la vez las capas WMS y WMTS visibles y muestra una sección por capa', async ({ page }) => {
  await mockWms(page);
  await mockWmts(page);
  const info: string[] = [];
  // Las rutas de la página van antes que las del contexto: solo se responde aquí a GetFeatureInfo
  await page.route('https://wms.ejemplo.test/**', (r) => {
    const u = r.request().url();
    if (!/GetFeatureInfo/i.test(u)) return r.fallback();
    info.push(u);
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' }, body: '<html><body><table><tr><th>Nombre</th><td>Autovía A-6</td></tr></table><script>parent.hacked=1</script></body></html>' });
  });
  await page.route('https://wmts.ejemplo.test/**', (r) => {
    const u = r.request().url();
    if (!/GetFeatureInfo/i.test(u)) return r.fallback();
    info.push(u);
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' }, body: '<html><body>  </body></html>' });
  });
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 8 }));
  await addWms(page, 'https://wms.ejemplo.test/wms', 'carreteras');
  await expect(page.locator('me-layer-panel li[data-raster]')).toContainText('Carreteras');

  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMTS"]').click();
  const dlg = page.locator('me-wmts-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMTS"]').fill('https://wmts.ejemplo.test/pnoa');
  await dlg.locator('button:has-text("Conectar")').click();
  await dlg.locator('input[data-layer="OI.OrthoimageCoverage"]').check();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();
  await expect(dlg).toHaveCount(0);

  await identifyAtCenter(page);
  const panel = page.locator('me-feature-info');
  await expect(panel).toBeVisible();
  // La capa con datos, con su HTML aislado (sin scripts)
  const wmsSection = panel.locator('section[data-layer]').filter({ hasText: 'Carreteras' });
  await expect(wmsSection).toContainText('WMS');
  await expect(wmsSection.locator('iframe')).toHaveAttribute('sandbox', '');
  await expect(page.frameLocator('me-feature-info iframe').locator('td')).toHaveText('Autovía A-6');
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  // La vacía, agrupada al final
  await expect(panel.locator('.empty-list')).toContainText('Sin datos en este punto');
  await expect(panel.locator('.empty-list')).toContainText('Ortofoto');

  const wms = new URL(info.find((u) => u.includes('wms.ejemplo.test'))!);
  expect(Object.fromEntries(['QUERY_LAYERS', 'INFO_FORMAT', 'CRS', 'I', 'J', 'WIDTH'].map((k) => [k, wms.searchParams.get(k)]))).toEqual({ QUERY_LAYERS: 'carreteras', INFO_FORMAT: 'text/html', CRS: 'EPSG:3857', I: '50', J: '50', WIDTH: '101' });
  const bbox = wms.searchParams.get('BBOX')!.split(',').map(Number);
  const [cx, cy] = await page.evaluate(() => window.mapEditorCore.toMercator(window.editor.map.getCenter().toArray()));
  expect(Math.abs((bbox[0]! + bbox[2]!) / 2 - cx!)).toBeLessThan(1000);
  expect(Math.abs((bbox[1]! + bbox[3]!) / 2 - cy!)).toBeLessThan(1000);
  const wmts = new URL(info.find((u) => u.includes('wmts.ejemplo.test'))!);
  expect(wmts.searchParams.get('REQUEST')).toBe('GetFeatureInfo');
  expect(wmts.searchParams.get('LAYER')).toBe('OI.OrthoimageCoverage');
  expect(wmts.searchParams.get('INFOFORMAT')).toBe('text/html');
  for (const k of ['TILEMATRIX', 'TILEROW', 'TILECOL', 'I', 'J']) expect(wmts.searchParams.get(k)).toMatch(/^\d+$/);

  // Una capa oculta no se consulta
  info.length = 0;
  await page.locator('me-layer-panel li[data-raster][data-kind="wmts"] button[aria-label="Ocultar capa WMTS"]').click();
  await identifyAtCenter(page);
  await expect(panel.locator('.empty-list')).toHaveCount(0);
  await expect(panel.locator('section[data-layer]')).toHaveCount(1);
  expect(info.every((u) => !u.includes('wmts.ejemplo.test'))).toBe(true);

  // Cerrar y salir de la herramienta quitan el panel
  await panel.locator('button[aria-label="Cerrar la información"]').click();
  await expect(panel).toHaveCount(0);
  await identifyAtCenter(page);
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.getTool())).toBe('select');
});

test('Información: sin capas consultables avisa; un error del servicio se muestra junto a su capa', async ({ page }) => {
  await mockWms(page);
  await page.route('https://wms.ejemplo.test/**', (r) => (/GetFeatureInfo/i.test(r.request().url()) ? r.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'fallo' }) : r.fallback()));
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 8 }));
  await identifyAtCenter(page);
  const panel = page.locator('me-feature-info');
  await expect(panel).toContainText('No hay capas WMS ni WMTS visibles que se puedan consultar');

  await addWms(page, 'https://wms.ejemplo.test/wms', 'carreteras');
  await identifyAtCenter(page);
  await expect(panel.locator('.empty-list')).toContainText('Carreteras');
  await expect(panel.locator('.empty-list .error')).toContainText('500');
});

// --- Catálogo de servicios ---------------------------------------------------------------------

const TEST_CATALOG = {
  version: 1,
  services: [
    { id: 'wms.ejemplo.test/wms', kind: 'wms', url: 'https://wms.ejemplo.test/wms', title: 'Servicio de prueba', organism: 'Organismo de prueba', layers: [{ name: 'carreteras', title: 'Carreteras', queryable: true }] },
    { id: 'wmts.ejemplo.test/pnoa', kind: 'wmts', url: 'https://wmts.ejemplo.test/pnoa', title: 'Ortofotos de prueba', organism: 'Otro organismo', keywords: ['PNOA'], layers: [{ name: 'OI.OrthoimageCoverage', title: 'Ortofoto' }] },
    { id: 'geologia.ejemplo.test/wms', kind: 'wms', url: 'https://geologia.ejemplo.test/wms', title: 'Mapa geológico', organism: 'Instituto geológico', layers: [] },
  ],
};

async function mockCatalog(page: Page, body: unknown = TEST_CATALOG, status = 200) {
  await page.route('**/catalog.json', (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }));
}

test('Catálogo: buscar una capa y añadirla (abre el diálogo del servicio con la capa elegida)', async ({ page }) => {
  await mockWms(page);
  await mockWmts(page);
  await mockCatalog(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 6 }));
  await page.locator('me-layer-panel button[aria-label="Catálogo de servicios"]').click();
  const cat = page.locator('me-catalog-dialog');
  await expect(cat).toContainText('3 servicios · 2 capas');
  // Sin texto: la lista de servicios
  await expect(cat.locator('li[data-service]')).toHaveCount(3);
  // Busca sin tildes y en los datos del servicio
  const search = cat.locator('input[aria-label="Buscar en el catálogo"]');
  await expect(search).toBeFocused();
  await search.fill('pnoa');
  await expect(cat.locator('li[data-layer]')).toHaveCount(1);
  await expect(cat.locator('li[data-layer]')).toContainText('Ortofoto');
  await search.fill('nada de nada');
  await expect(cat).toContainText('No hay resultados');
  // Filtro por tipo
  await search.fill('');
  await cat.locator('button:has-text("WMTS")').click();
  await expect(cat.locator('li[data-service]')).toHaveCount(1);
  await cat.locator('button:has-text("Todos")').click();

  await search.fill('carretera');
  const hit = cat.locator('li[data-layer="carreteras"]');
  await expect(hit).toContainText('Servicio de prueba · Organismo de prueba · consultable');
  await hit.locator('button').click();
  await expect(cat).toHaveCount(0);
  // Se abre el diálogo WMS ya conectado y con la capa elegida
  const dlg = page.locator('me-wms-dialog');
  await expect(dlg.locator('input[aria-label="URL del servicio WMS"]')).toHaveValue('https://wms.ejemplo.test/wms');
  await expect(dlg.locator('input[data-layer="carreteras"]')).toBeChecked();
  await dlg.locator('button:has-text("Añadir 1 capa")').click();
  await expect(page.locator('me-layer-panel li[data-raster]')).toContainText('Carreteras');

  // Una capa WMTS
  await page.locator('me-layer-panel button[aria-label="Catálogo de servicios"]').click();
  await cat.locator('input[aria-label="Buscar en el catálogo"]').fill('ortofoto');
  await cat.locator('li[data-layer="OI.OrthoimageCoverage"] button').click();
  const wmts = page.locator('me-wmts-dialog');
  await expect(wmts.locator('input[data-layer="OI.OrthoimageCoverage"]')).toBeChecked();
  await wmts.locator('button:has-text("Añadir 1 capa")').click();
  await expect(page.locator('me-layer-panel li[data-raster][data-kind="wmts"]')).toContainText('Ortofoto');

  // Un servicio aún sin capas recolectadas se abre entero
  await page.locator('me-layer-panel button[aria-label="Catálogo de servicios"]').click();
  await cat.locator('input[aria-label="Buscar en el catálogo"]').fill('geologico');
  await cat.locator('li[data-service="geologia.ejemplo.test/wms"] button[aria-label="Abrir el servicio Mapa geológico"]').click();
  await expect(page.locator('me-wms-dialog input[aria-label="URL del servicio WMS"]')).toHaveValue('https://geologia.ejemplo.test/wms');
});

test('Catálogo: si no se puede descargar, lo dice', async ({ page }) => {
  await mockCatalog(page, { error: 'x' }, 404);
  await page.locator('me-layer-panel button[aria-label="Catálogo de servicios"]').click();
  await expect(page.locator('me-catalog-dialog [role=alert]')).toContainText('No se ha podido descargar el catálogo (404)');
  await page.keyboard.press('Escape');
  await expect(page.locator('me-catalog-dialog')).toHaveCount(0);
});

test('Información sobre el Catastro: referencia, inmuebles, edificio, foto, enlaces a la Sede y cargar la parcela', async ({ page }) => {
  const asked: string[] = [];
  const xml = (body: string) => ({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/xml; charset=utf-8' }, body });
  const ns = 'xmlns="http://www.catastro.meh.es/"';
  const rcXml = (car: string, c1: string, c2: string) => `<rc><pc1>9872023</pc1><pc2>VH5797S</pc2><car>${car}</car><cc1>${c1}</cc1><cc2>${c2}</cc2></rc>`;
  await page.context().route('https://ovc.catastro.meh.es/**', (r) => {
    const u = new URL(r.request().url());
    asked.push(u.toString());
    const p = u.pathname;
    if (p.endsWith('Consulta_RCCOOR'))
      return r.fulfill(xml(`<consulta_coordenadas ${ns}><coordenadas><coord><pc><pc1>9872023</pc1><pc2>VH5797S</pc2></pc><ldt>CL MAYOR 1 MADRID (MADRID)</ldt></coord></coordenadas></consulta_coordenadas>`));
    if (p.endsWith('Consulta_DNPRC')) {
      const rc = u.searchParams.get('RC')!;
      if (rc.length === 14)
        return r.fulfill(
          xml(`<consulta_dnp ${ns}><lrcdnp>
            <rcdnp>${rcXml('0001', 'W', 'X')}<dt><locs><lous><lourb><loint><es>1</es><pt>01</pt><pu>A</pu></loint></lourb></lous></locs></dt></rcdnp>
            <rcdnp>${rcXml('0002', 'E', 'M')}<dt><locs><lous><lourb><loint><es>1</es><pt>01</pt><pu>B</pu></loint></lourb></lous></locs></dt></rcdnp>
          </lrcdnp></consulta_dnp>`),
        );
      return r.fulfill(
        xml(`<consulta_dnp ${ns}><bico><bi><idbi><cn>UR</cn>${rcXml('0002', 'E', 'M')}</idbi><ldt>CL MAYOR 1 Es:1 Pl:01 Pt:B MADRID (MADRID)</ldt><debi><luso>Residencial</luso><sfc>95</sfc><cpt>4,250000</cpt><ant>1965</ant></debi></bi>
          <lcons><cons><lcd>VIVIENDA</lcd><dfcons><stl>80</stl></dfcons></cons><cons><lcd>ELEMENTOS COMUNES</lcd><dfcons><stl>15</stl></dfcons></cons></lcons></bico></consulta_dnp>`),
      );
    }
    if (p.endsWith('wfsBU.aspx'))
      return r.fulfill(
        xml(`<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:bu="http://inspire.jrc.ec.europa.eu/schemas/bu-ext2d/2.0"><wfs:member><bu:Building>
          <bu:conditionOfConstruction>functional</bu:conditionOfConstruction><bu:currentUse>1_residential</bu:currentUse><bu:numberOfDwellings>10</bu:numberOfDwellings><bu:numberOfFloorsAboveGround>6</bu:numberOfFloorsAboveGround>
        </bu:Building></wfs:member></wfs:FeatureCollection>`),
      );
    if (p.endsWith('wfsCP.aspx'))
      return r.fulfill(
        xml(`<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:cp="http://inspire.ec.europa.eu/schemas/cp/4.0"><wfs:member><cp:CadastralParcel>
          <cp:areaValue uom="m2">640</cp:areaValue><cp:geometry><gml:MultiSurface><gml:surfaceMember><gml:Surface><gml:patches><gml:PolygonPatch><gml:exterior><gml:LinearRing>
          <gml:posList>40.4168 -3.7038 40.4168 -3.7030 40.4174 -3.7030 40.4174 -3.7038 40.4168 -3.7038</gml:posList></gml:LinearRing></gml:exterior></gml:PolygonPatch></gml:patches></gml:Surface></gml:surfaceMember></gml:MultiSurface></cp:geometry>
          <cp:label>23</cp:label><cp:nationalCadastralReference>9872023VH5797S</cp:nationalCadastralReference></cp:CadastralParcel></wfs:member></wfs:FeatureCollection>`),
      );
    if (/GetFeatureInfo/i.test(u.search)) return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' }, body: '<html><body>9872023VH5797S</body></html>' });
    // GetMap y foto de fachada
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'image/png' }, body: PNG });
  });
  await page.evaluate(() => {
    window.editor.map.jumpTo({ center: [-3.7034, 40.4171], zoom: 17 });
    window.editor.addWmsLayer({ title: 'Catastro', url: 'https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx', version: '1.1.1', layers: ['Catastro'], styles: [''], format: 'image/png', transparent: true, crs: 'EPSG:3857', useProxy: false } as never);
  });

  await identifyAtCenter(page);
  const sec = page.locator('me-feature-info section[data-catastro]');
  await expect(sec).toContainText('9872023VH5797S');
  // Enlaces a la Sede en una pestaña nueva
  const ficha = sec.locator('a', { hasText: 'Ficha en la Sede' });
  await expect(ficha).toHaveAttribute('href', 'https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1=9872023&rc2=VH5797S');
  await expect(ficha).toHaveAttribute('target', '_blank');
  await expect(sec.locator('a', { hasText: 'mapa de la Sede' })).toHaveAttribute('href', /refcat=9872023VH5797S/);
  // División horizontal: lista de inmuebles; el edificio, del WFS INSPIRE
  await expect(sec).toContainText('2 inmuebles en la parcela');
  await expect(sec.locator('details', { hasText: 'Edificio' })).toContainText('Viviendas');
  await expect(sec.locator('details', { hasText: 'Edificio' })).toContainText('10');
  await expect(sec.locator('img')).toHaveAttribute('src', /RecuperarFotoFachadaGet\?ReferenciaCatastral=9872023VH5797S/);

  // Elegir un inmueble consulta sus datos sin perder la lista
  await sec.locator('select[aria-label="Inmueble"]').selectOption('9872023VH5797S0002EM');
  await expect(sec).toContainText('Residencial');
  await expect(sec).toContainText('Urbano');
  await expect(sec).toContainText('1965');
  await expect(sec.locator('summary', { hasText: 'Construcciones (2)' })).toBeVisible();
  await expect(sec.locator('select[aria-label="Inmueble"] option')).toHaveCount(3);
  expect(asked.some((u) => u.includes('RC=9872023VH5797S0002EM'))).toBe(true);

  // Cargar la parcela como capa: polígono con su referencia y superficie, seleccionado
  await sec.locator('button', { hasText: 'Cargar la parcela como capa' }).click();
  await expect.poll(() => page.evaluate(() => window.editor.getLayers().find((l) => l.name === 'Parcelas del Catastro')?.id ?? null)).not.toBeNull();
  const f = await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Parcelas del Catastro')!;
    return window.editor.store.getFeatures(l.id).map((x) => ({ type: x.geometry?.type, props: x.properties }));
  });
  expect(f).toEqual([{ type: 'Polygon', props: { refcat: '9872023VH5797S', superficie: 640, etiqueta: '23' } }]);
});

test('«Añadir a la selección» (menú de selección): toques que añaden y quitan, y rectángulo sin Mayús', async ({ page }) => {
  // Dos cuadrados de 50 m separados 50 m, cerca de Madrid
  const centers = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const sq = (x0: number) => [[x0, 0], [x0 + 50, 0], [x0 + 50, 50], [x0, 50], [x0, 0]].map(([x, y]) => ll(x!, y!));
    const layer = window.editor.createLayer('Parcelas', 'Polygon');
    window.editor.applyEdit({ label: 'prueba', add: [0, 100].map((x0) => ({ layerId: layer.id, geometry: { type: 'Polygon' as const, coordinates: [sq(x0)] }, properties: {} })) });
    window.editor.setSelection([]);
    window.editor.map.fitBounds([ll(-20, -20), ll(170, 70)].flat() as [number, number, number, number], { padding: 40, animate: false });
    // Rectángulo de arriba a la izquierda a abajo a la derecha y clics en la parte baja de los cuadrados: arriba a la derecha están los paneles de capas y atributos
    return [ll(25, 10), ll(125, 10), ll(-15, 65), ll(165, -15)];
  });
  await page.evaluate(() => new Promise((r) => window.editor.map.once('idle', r)));
  const [a, b, c1, c2] = await Promise.all(centers.map((c) => toScreen(page, c as LngLat)));
  const count = () => page.evaluate(() => window.editor.getSelection().length);
  const caret = page.locator('me-toolbar button[aria-label="Opciones de selección"]');
  const additive = page.locator('me-selection-menu button[data-action="additive"]');
  const toggle = async (on: boolean) => {
    await caret.click();
    await expect(additive).toHaveAttribute('aria-checked', String(!on));
    await additive.click();
    await expect(page.locator('me-selection-menu')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.editor.isAdditiveSelection())).toBe(on);
  };

  await page.mouse.click(a!.x, a!.y);
  await page.mouse.click(b!.x, b!.y);
  expect(await count()).toBe(1);

  await toggle(true);
  await page.mouse.click(a!.x, a!.y);
  await expect.poll(count).toBe(2);
  // Tocar otra vez una seleccionada la quita
  await page.mouse.click(b!.x, b!.y);
  await expect.poll(count).toBe(1);

  // Arrastrar dibuja un rectángulo que añade todo lo que toca
  await page.mouse.move(c1!.x, c1!.y);
  await page.mouse.down();
  await page.mouse.move((c1!.x + c2!.x) / 2, (c1!.y + c2!.y) / 2, { steps: 4 });
  await page.mouse.move(c2!.x, c2!.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(count).toBe(2);

  // Desactivado, tocar vuelve a sustituir la selección
  await toggle(false);
  await page.mouse.click(a!.x, a!.y);
  await expect.poll(count).toBe(1);

  // «Seleccionar» (botón o tecla V) sale del modo añadir: vuelve la selección normal, con edición de vértices
  const isAdditive = () => page.evaluate(() => window.editor.isAdditiveSelection());
  await toggle(true);
  await page.locator('me-toolbar button[aria-label="Seleccionar y editar vértices"]').click();
  await expect.poll(isAdditive).toBe(false);
  await toggle(true);
  await page.locator('map-editor .maplibregl-canvas').focus();
  await page.keyboard.press('v');
  await expect.poll(isAdditive).toBe(false);
  await toggle(true);
  await caret.click();
  await expect(page.locator('me-selection-menu button[data-action="select"]')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('me-selection-menu button[data-action="select"]').click();
  await expect.poll(isAdditive).toBe(false);
  await page.mouse.click(b!.x, b!.y);
  await expect.poll(count).toBe(1);

  // Seleccionar todo e invertir, en la capa activa
  await caret.click();
  await page.locator('me-selection-menu button[data-action="invert"]').click();
  await expect.poll(count).toBe(1);
  const sel = await page.evaluate(() => window.editor.getSelection()[0]!.featureId);
  await caret.click();
  await page.locator('me-selection-menu button[data-action="all"]').click();
  await expect.poll(count).toBe(2);
  await caret.click();
  await page.locator('me-selection-menu button[data-action="invert"]').click();
  await expect.poll(count).toBe(0);
  expect(sel).toBeTruthy();
});

test('Ejes de dos polígonos que forman una T: unidos sale un eje conectado; sin unir, uno por polígono', async ({ page }) => {
  const refs = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const ring = (pts: number[][]) => [pts.map(([x, y]) => ll(x!, y!))];
    const calles = window.editor.createLayer('Calles', 'Polygon', { fields: [{ name: 'nombre', type: 'string' }] });
    const out = window.editor.applyEdit({
      label: 'prueba',
      add: [
        { layerId: calles.id, geometry: { type: 'Polygon', coordinates: ring([[0, 0], [200, 0], [200, 10], [0, 10], [0, 0]]) }, properties: { nombre: 'Calle Mayor' } },
        { layerId: calles.id, geometry: { type: 'Polygon', coordinates: ring([[95, 10], [105, 10], [105, 100], [95, 100], [95, 10]]) }, properties: { nombre: 'Calle Nueva' } },
      ],
    });
    window.editor.map.fitBounds([ll(-10, -10), ll(210, 110)].flat() as [number, number, number, number], { padding: 40, animate: false });
    return out;
  });
  const run = async (merge: boolean) => {
    await page.evaluate((r) => window.editor.setSelection(r), refs);
    await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
    await page.locator('me-geometry-menu button[data-action="centerline"]').click();
    const dlg = page.locator('me-centerline-dialog');
    await expect(dlg).toContainText('2 polígonos');
    const merge_ = dlg.locator('#merge');
    await expect(merge_).toBeChecked();
    if (!merge) await merge_.uncheck();
    await dlg.locator('button.primary').click();
    await expect(dlg).toHaveCount(0);
    return page.evaluate(() => {
      const l = window.editor.getLayers().filter((x) => x.name === 'Ejes · Calles').at(-1)!;
      const f = window.editor.store.getFeatures(l.id).filter((x) => x.status !== 'deleted');
      return f.map((x) => ({ nombre: x.properties['nombre'], parts: x.geometry?.type === 'MultiLineString' ? x.geometry.coordinates.length : 1 }));
    });
  };
  // Unidos: un único eje con tres tramos que se encuentran en el cruce
  expect(await run(true)).toEqual([{ nombre: 'Calle Mayor', parts: 3 }]);
  await page.evaluate(() => window.editor.undo());
  // Sin unir: un eje recto por calle
  expect(await run(false)).toEqual([{ nombre: 'Calle Mayor', parts: 1 }, { nombre: 'Calle Nueva', parts: 1 }]);
});

test('Información: si el servicio rechaza el formato (ArcGIS), prueba otro y lo recuerda', async ({ page }) => {
  await mockWms(page);
  const formats: string[] = [];
  await page.route('https://wms.ejemplo.test/**', (r) => {
    const u = new URL(r.request().url());
    if (!/GetFeatureInfo/i.test(u.search)) return r.fallback();
    const f = u.searchParams.get('INFO_FORMAT')!;
    formats.push(f);
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (f !== 'application/json')
      return r.fulfill({ status: 200, headers: { ...headers, 'Content-Type': 'text/xml' }, body: `<?xml version="1.0" encoding="UTF-8"?><ServiceExceptionReport version="1.3.0"><ServiceException code="InvalidFormat">Parameter 'InfoFormat' contains unacceptable value.</ServiceException></ServiceExceptionReport>` });
    return r.fulfill({ status: 200, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', id: 1, properties: { nombre: 'Autovía A-6' }, geometry: null }] }) });
  });
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 8 }));
  await addWms(page, 'https://wms.ejemplo.test/wms', 'carreteras');
  await identifyAtCenter(page);
  const panel = page.locator('me-feature-info');
  await expect(panel.locator('section[data-layer]').filter({ hasText: 'Carreteras' })).toContainText('Autovía A-6');
  await expect(panel).not.toContainText('InfoFormat');
  // Anuncia text/html (rechazado); se prueba y acepta application/json
  expect(formats).toEqual(['text/html', 'application/json']);
  // La siguiente consulta va directamente con el formato que funciona
  formats.length = 0;
  await page.locator('me-feature-info button[aria-label="Cerrar la información"]').click();
  const c = await page.evaluate(() => window.editor.map.getCenter().toArray() as [number, number]);
  const p = await toScreen(page, c);
  await page.mouse.click(p.x + 5, p.y + 5);
  await expect(panel.locator('section[data-layer]')).toContainText('Autovía A-6');
  expect(formats).toEqual(['application/json']);
});

test('Escala del mapa: se muestra, se escribe y se bloquea (rueda, botones e ir a la capa)', async ({ page }) => {
  await ready(page);
  // Esperar a que acabe la carga y su encuadre animado: si no, el encuadre pisa la escala escrita
  const loaded = page.evaluate(() => new Promise((r) => window.editor.on('files-loaded', r)));
  await page.click('[data-sample="red_abastecimiento.geojson"]');
  await loaded;
  await page.waitForFunction(() => window.editor.getLayers().length === 1 && !window.editor.map.isMoving());
  const scaleBox = page.locator('me-scale');
  const input = scaleBox.locator('input');
  const lock = scaleBox.locator('button.lock');
  const scale = () => page.evaluate(() => window.editor.getScale());
  const settled = () => page.waitForFunction(() => !window.editor.map.isMoving());

  // Escribir una escala: el mapa va a ella y el cuadro la muestra
  await input.fill('1:2.000');
  await input.press('Enter');
  await settled();
  await expect.poll(scale).toBeCloseTo(2000, -1);
  await expect(input).toHaveValue(/^2[.  ]?000$/);

  // Bloquear: la rueda y los botones de zoom no la cambian; «ir a la capa» solo centra
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.editor.getScaleLock())).toBe(2000);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -800);
  await page.waitForTimeout(500);
  await settled();
  expect(await scale()).toBeCloseTo(2000, 0);
  await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeDisabled();
  await page.evaluate(() => window.editor.zoomToLayer(window.editor.getLayers()[0]!.id));
  await page.waitForTimeout(800);
  await settled();
  expect(await scale()).toBeCloseTo(2000, 0);
  // Al desplazarse se mantiene
  await page.evaluate(() => window.editor.map.panBy([0, -300], { duration: 0 }));
  await settled();
  expect(await scale()).toBeCloseTo(2000, 0);
  // Con la escala bloqueada, escribir otra la bloquea en la nueva
  await input.fill('5000');
  await input.press('Enter');
  await settled();
  expect(await page.evaluate(() => window.editor.getScaleLock())).toBe(5000);
  expect(await scale()).toBeCloseTo(5000, 0);

  // Desbloquear: vuelve a acercarse con la rueda
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -800);
  await page.waitForTimeout(500);
  await settled();
  expect(await scale()).toBeLessThan(4000);
  await expect(input).not.toHaveValue(/^5[.  ]?000$/);
});

/** ZIP sin comprimir con esos ficheros (para cargar varias capas de un solo fichero). */
function storedZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, f.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(f.data.length, 20);
    c.writeUInt32LE(f.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

test('Grupos de capas: un fichero con varias capas se agrupa; ojo del grupo, plegar, mover y acciones globales', async ({ page }) => {
  await ready(page);
  const zip = storedZip(['calles.geojson', 'red_abastecimiento.geojson'].map((n) => ({ name: n, data: readFileSync(sample(n).path) })));
  await page.evaluate(async (b64) => {
    await window.editor.loadFiles([{ name: 'redes.zip', data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }]);
    window.editor.createLayer('Suelta', 'Point');
  }, zip.toString('base64'));
  const panel = page.locator('me-layer-panel');
  const group = panel.locator('li.group-row');
  await expect(group).toHaveCount(1);
  await expect(group).toContainText('redes');
  await expect(group).toContainText('2 capas');
  await expect(panel.locator('li.in-group')).toHaveCount(2);

  // Ojo del grupo: oculta todas; con una visible queda a medias y vuelve a mostrar todas
  await group.getByRole('button', { name: 'Ocultar el grupo «redes»' }).click();
  expect(await page.evaluate(() => window.editor.getLayers().filter((l) => l.visible).map((l) => l.name))).toEqual(['Suelta']);
  await panel.locator('li.in-group').first().getByRole('button', { name: 'Mostrar capa' }).click();
  await expect(group.locator('button.partial')).toHaveCount(1);
  await group.getByRole('button', { name: 'Mostrar el grupo «redes»' }).click();
  expect(await page.evaluate(() => window.editor.getLayers().every((l) => l.visible))).toBe(true);

  // Plegar oculta sus capas en la lista
  await group.getByRole('button', { name: 'Plegar el grupo «redes»' }).click();
  await expect(panel.locator('li.in-group')).toHaveCount(0);
  await group.getByRole('button', { name: 'Desplegar el grupo «redes»' }).click();
  await expect(panel.locator('li.in-group')).toHaveCount(2);

  // Mover la capa suelta al grupo con «Mover a grupo»
  const loose = panel.locator('li[data-layer]:not(.in-group)');
  await loose.getByRole('button', { name: 'Mover a grupo' }).click();
  await loose.getByRole('menuitem', { name: 'redes' }).click();
  await expect(panel.locator('li.in-group')).toHaveCount(3);
  await expect(group).toContainText('3 capas');

  // Botones de visibilidad de todas las capas, bajo el filtro (también las capas WMS)
  await panel.getByRole('button', { name: 'Ocultar todas las capas' }).click();
  expect(await page.evaluate(() => window.editor.getLayers().some((l) => l.visible))).toBe(false);
  await panel.locator('li.in-group').first().getByRole('button', { name: 'Mostrar capa' }).click();
  await panel.getByRole('button', { name: 'Invertir la visibilidad de las capas' }).click();
  expect(await page.evaluate(() => window.editor.getLayers().filter((l) => l.visible).length)).toBe(2);

  // Renombrar y desagrupar
  // Renombrar con doble clic sobre el nombre, como las capas
  await group.locator('.name').dblclick();
  await group.getByRole('textbox', { name: 'Nombre del grupo' }).fill('Redes urbanas');
  await page.keyboard.press('Enter');
  await expect(group).toContainText('Redes urbanas');

  // Descargar el grupo: un ZIP con todas sus capas (aquí, todas en Shapefile) que al abrirlo vuelve a ser un grupo
  await group.getByRole('button', { name: 'Descargar grupo' }).click();
  const dialog = page.locator('me-export-dialog');
  await expect(dialog).toContainText('Descargar el grupo «Redes urbanas»');
  await dialog.locator('#fmt').selectOption('shapefile');
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Descargar' }).click()]);
  expect(download.suggestedFilename()).toBe('Redes urbanas.zip');
  const back = readFileSync((await download.path())!).toString('base64');
  const reloaded = await page.evaluate(async (b64) => {
    const added = await window.editor.loadFiles([{ name: 'copia.zip', data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }], { zoom: false });
    const g = window.editor.getLayerGroups().find((x) => x.name === 'copia')!;
    return { formats: added.map((l) => l.source.format), names: added.map((l) => l.name).sort(), inGroup: window.editor.getLayerGroupLayers(g.id).length };
  }, back);
  // «Suelta» no tiene entidades: su Shapefile vacío no se vuelve a leer como capa
  expect(reloaded).toEqual({ formats: ['shapefile', 'shapefile'], names: ['calles', 'red_abastecimiento'], inGroup: 2 });
  await page.evaluate(() => {
    const g = window.editor.getLayerGroups().find((x) => x.name === 'copia')!;
    window.editor.removeLayerGroup(g.id);
  });

  // Desagrupar pide confirmación: cancelar no cambia nada
  let asked = '';
  page.once('dialog', (d) => ((asked = d.message()), d.dismiss()));
  await group.getByRole('button', { name: 'Desagrupar' }).click();
  expect(asked).toContain('«Redes urbanas»');
  await expect(panel.locator('li.group-row')).toHaveCount(1);
  page.once('dialog', (d) => d.accept());
  await group.getByRole('button', { name: 'Desagrupar' }).click();
  await expect(panel.locator('li.group-row')).toHaveCount(0);
  await expect(panel.locator('li[data-layer]')).toHaveCount(3);
});

test('Grupos de capas: se recuperan con la sesión', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const a = window.editor.createLayer('A', 'Point');
    const b = window.editor.createLayer('B', 'Point');
    window.editor.createLayer('C', 'Point');
    const g = window.editor.createLayerGroup('Mi grupo', [a.id, b.id])!;
    window.editor.setLayerGroupCollapsed(g.id, true);
  });
  await page.evaluate(() => new Promise((r) => window.editor.on('autosaved', r)));
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').click();
  await page.waitForFunction(() => window.editor.getLayers().length === 3);
  const groups = await page.evaluate(() => window.editor.getLayerGroups().map((g) => ({ name: g.name, collapsed: g.collapsed, layers: window.editor.getLayerGroupLayers(g.id).map((id) => window.editor.store.getLayer(id)!.name) })));
  expect(groups).toEqual([{ name: 'Mi grupo', collapsed: true, layers: ['A', 'B'] }]);
  await expect(page.locator('me-layer-panel li.group-row')).toContainText('Mi grupo');
  await expect(page.locator('me-layer-panel li.in-group')).toHaveCount(0);
});

test('un estilo que el mapa no admite avisa y la capa sigue dibujada al cambiar el mapa base', async ({ page }) => {
  await ready(page);
  const r = await page.evaluate(async () => {
    const ed = window.editor;
    const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
    const l = ed.createLayer('Curvas', 'LineString', { fields: [{ name: 'c', type: 'number' }] });
    ed.store.transact('x', (tx) => {
      for (let k = 0; k < 10; k++) tx.add(l.id, { type: 'LineString', coordinates: [[-3.7 + k * 0.001, 40], [-3.7 + k * 0.001, 40.001]] }, { c: k });
    });
    ed.map.jumpTo({ center: [-3.695, 40.0005], zoom: 15 });
    await sleep(500);
    // Rangos con cortes repetidos: la expresión «step» no es válida para MapLibre
    ed.store.updateLayer(l.id, { style: { ...l.style, thematic: { kind: 'ranges', field: 'c', classes: [{ min: 0, max: 5, color: '#ff0000' }, { min: 5, max: 5, color: '#00ff00' }, { min: 5, max: 9, color: '#0000ff' }], otherColor: '#999999' } } as never });
    await sleep(300);
    const drawn = () => (ed.map.getLayer(`me-${l.id}-line`) ? ed.map.queryRenderedFeatures({ layers: [`me-${l.id}-line`] }).length : -1);
    const before = drawn();
    ed.setBasemap('none');
    await sleep(1500);
    return { before, after: drawn() };
  });
  await expect(page.locator('map-editor .toast', { hasText: 'El mapa no admite el estilo de «Curvas»' }).first()).toBeVisible();
  expect(r.before).toBeGreaterThan(0);
  expect(r.after).toBeGreaterThan(0);
});
