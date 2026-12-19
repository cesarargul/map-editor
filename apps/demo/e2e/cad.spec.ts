import { expect, test, type Page } from '@playwright/test';

type LngLat = [number, number];

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
});

/**
 * Prepara capas en un marco local en metros alrededor de Madrid y encuadra el mapa. Devuelve las
 * referencias de las entidades creadas (en el orden dado).
 */
async function setup(page: Page, layers: Array<{ name: string; kind: 'Point' | 'LineString' | 'Polygon'; features: Array<{ coords: number[][] | number[][][]; props?: Record<string, unknown> }> }>, view: [number, number, number, number] = [-20, -20, 120, 120]) {
  return page.evaluate(
    ({ layers, view }) => {
      const k = 1 / Math.cos((40.4 * Math.PI) / 180);
      const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
      const ll = (p: number[]) => window.mapEditorCore.fromMercator([ox! + p[0]! * k, oy! + p[1]! * k]);
      const refs = [];
      for (const l of layers) {
        const info = window.editor.createLayer(l.name, l.kind, { fields: [{ name: 'nombre', type: 'string' }] });
        for (const f of l.features) {
          const geometry =
            l.kind === 'LineString'
              ? { type: 'LineString' as const, coordinates: (f.coords as number[][]).map(ll) }
              : l.kind === 'Polygon'
                ? { type: 'Polygon' as const, coordinates: (f.coords as number[][][]).map((r) => r.map(ll)) }
                : { type: 'Point' as const, coordinates: ll(f.coords[0] as number[]) };
          refs.push(...window.editor.applyEdit({ label: 'prueba', add: [{ layerId: info.id, geometry, properties: f.props ?? {} }] }));
        }
      }
      window.editor.setSelection([]);
      window.editor.map.fitBounds([...ll([view[0], view[1]]), ...ll([view[2], view[3]])] as [number, number, number, number], { padding: 60, animate: false });
      return refs;
    },
    { layers, view },
  );
}

/** Punto de pantalla de unas coordenadas locales en metros. */
async function screen(page: Page, x: number, y: number) {
  return page.evaluate(
    ([x, y]) => {
      const k = 1 / Math.cos((40.4 * Math.PI) / 180);
      const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
      const c = window.mapEditorCore.fromMercator([ox! + x! * k, oy! + y! * k]) as LngLat;
      const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
      const p = window.editor.map.project(c);
      return { x: rect.left + p.x, y: rect.top + p.y };
    },
    [x, y],
  );
}

async function clickAt(page: Page, x: number, y: number) {
  const p = await screen(page, x, y);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y);
}

/** Geometrías de una capa en metros locales (redondeadas a 0,1 m). */
async function local(page: Page, layerName: string) {
  return page.evaluate((name) => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const conv = (c: unknown): unknown =>
      typeof (c as number[])[0] === 'number'
        ? (() => {
            const [x, y] = window.mapEditorCore.toMercator(c as LngLat);
            return [Math.round(((x! - ox!) / k) * 10) / 10, Math.round(((y! - oy!) / k) * 10) / 10];
          })()
        : (c as unknown[]).map(conv);
    const l = window.editor.getLayers().find((x) => x.name === name)!;
    return window.editor.store
      .getFeatures(l.id)
      .filter((f) => f.status !== 'deleted')
      .map((f) => ({ type: f.geometry!.type, coords: conv((f.geometry as { coordinates: unknown }).coordinates), props: f.properties }));
  }, layerName);
}

const openTool = async (page: Page, id: string) => {
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.locator(`me-geometry-menu button[data-tool="${id}"]`).click();
};

const openAction = async (page: Page, action: string) => {
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.locator(`me-geometry-menu button[data-action="${action}"]`).click();
};

const near = (a: number, b: number, tol = 0.6) => Math.abs(a - b) <= tol;

test('Extender línea: hasta la primera línea que corta y una distancia escrita', async ({ page }) => {
  await setup(page, [
    { name: 'Muro', kind: 'LineString', features: [{ coords: [[100, -10], [100, 110]] }] },
    { name: 'Calle', kind: 'LineString', features: [{ coords: [[0, 50], [60, 50]] }] },
  ]);
  await openTool(page, 'extend-line');
  await expect(page.locator('me-edit-actions')).toContainText('alargarla hasta lo primero que corte');
  await clickAt(page, 58, 50);
  await expect.poll(async () => (await local(page, 'Calle'))[0]!.coords).toEqual([[0, 50], [100, 50]]);

  // Con una distancia: 15 m más por el principio
  const dist = page.locator('me-edit-actions input[data-input="distance"]');
  await dist.fill('15');
  await dist.press('Enter');
  await expect(page.locator('me-edit-actions')).toContainText('alargarla 15 m');
  await clickAt(page, 2, 50);
  await expect.poll(async () => (await local(page, 'Calle'))[0]!.coords).toEqual([[-15, 50], [100, 50]]);

  // Deshacer vuelve atrás de un paso
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await local(page, 'Calle'))[0]!.coords).toEqual([[0, 50], [100, 50]]);
});

test('Recortar línea: quita el tramo tocado entre dos cruces y deja dos entidades con los atributos', async ({ page }) => {
  await setup(page, [
    { name: 'Cortes', kind: 'LineString', features: [{ coords: [[30, -10], [30, 110]] }, { coords: [[70, -10], [70, 110]] }] },
    { name: 'Calle', kind: 'LineString', features: [{ coords: [[0, 50], [100, 50]], props: { nombre: 'Mayor' } }] },
  ]);
  await openTool(page, 'trim-line');
  // El extremo suelto: queda una sola entidad
  await clickAt(page, 90, 50);
  await expect.poll(async () => (await local(page, 'Calle')).map((f) => f.coords)).toEqual([[[0, 50], [70, 50]]]);
  // Un tramo entre dos cruces: la línea se parte en dos entidades con los mismos atributos
  await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const l = window.editor.getLayers().find((x) => x.name === 'Cortes')!;
    window.editor.applyEdit({ label: 'prueba', add: [{ layerId: l.id, geometry: { type: 'LineString', coordinates: [[ox! + 50 * k, oy! - 10 * k], [ox! + 50 * k, oy! + 110 * k]].map((c) => window.mapEditorCore.fromMercator(c)) }, properties: {} }] });
    window.editor.setSelection([]);
  });
  await clickAt(page, 40, 50);
  await expect.poll(async () => (await local(page, 'Calle')).length).toBe(2);
  const calle = await local(page, 'Calle');
  expect(calle.map((f) => f.coords).sort()).toEqual([
    [[0, 50], [30, 50]],
    [[50, 50], [70, 50]],
  ]);
  expect(calle.every((f) => f.props['nombre'] === 'Mayor')).toBe(true);
});

test('Empalme: redondea la esquina tocada con el radio indicado', async ({ page }) => {
  await setup(page, [{ name: 'Linde', kind: 'LineString', features: [{ coords: [[0, 0], [80, 0], [80, 80]] }] }]);
  await openTool(page, 'fillet');
  const radius = page.locator('me-edit-actions input[data-input="radius"]');
  await radius.fill('20');
  await radius.press('Enter');
  await expect(page.locator('me-edit-actions')).toContainText('radio 20 m');
  await clickAt(page, 80, 0);
  await expect.poll(async () => ((await local(page, 'Linde'))[0]!.coords as number[][]).length).toBeGreaterThan(5);
  const c = (await local(page, 'Linde'))[0]!.coords as number[][];
  expect(c[0]).toEqual([0, 0]);
  expect(c[c.length - 1]).toEqual([80, 80]);
  // Tangente a 20 m de la esquina y todos los puntos del arco a 20 m del centro (60, 20)
  expect(c[1]).toEqual([60, 0]);
  expect(c[c.length - 2]).toEqual([80, 20]);
  for (const p of c.slice(1, -1)) expect(near(Math.hypot(p[0]! - 60, p[1]! - 20), 20)).toBe(true);
});

test('Simetría: refleja como copia respecto a un eje de dos puntos', async ({ page }) => {
  await setup(page, [{ name: 'Casas', kind: 'Polygon', features: [{ coords: [[[10, 10], [30, 10], [30, 30], [10, 30], [10, 10]]], props: { nombre: 'A' } }] }]);
  await openTool(page, 'mirror');
  await expect(page.locator('me-edit-actions')).toContainText('Selecciona las entidades');
  await clickAt(page, 20, 20);
  await expect(page.locator('me-edit-actions')).toContainText('primer punto del eje');
  await page.locator('me-edit-actions input[data-input="copy"]').check();
  await clickAt(page, 50, 0);
  await clickAt(page, 50, 100);
  await page.locator('me-edit-actions button.primary').click();
  await expect.poll(async () => (await local(page, 'Casas')).length).toBe(2);
  const casas = await local(page, 'Casas');
  expect(casas[1]!.props['nombre']).toBe('A');
  const xs = (casas[1]!.coords as number[][][])[0]!.map((p) => p[0]!);
  expect(Math.min(...xs)).toBeCloseTo(70, 0);
  expect(Math.max(...xs)).toBeCloseTo(90, 0);
});

test('Rectángulo por tres toques y círculo con el radio escrito', async ({ page }) => {
  await setup(page, [{ name: 'Parcelas', kind: 'Polygon', features: [] }]);
  await openTool(page, 'draw-rectangle');
  await clickAt(page, 0, 0);
  await clickAt(page, 60, 0);
  await expect(page.locator('me-edit-actions')).toContainText('lado opuesto');
  await clickAt(page, 30, 25);
  await expect.poll(async () => (await local(page, 'Parcelas')).length).toBe(1);
  const ring = ((await local(page, 'Parcelas'))[0]!.coords as number[][][])[0]!;
  expect(ring.length).toBe(5);
  expect(ring.slice(0, 4).map((p) => p.map((v) => Math.round(v) + 0))).toEqual([[0, 0], [60, 0], [60, 25], [0, 25]]);

  await openTool(page, 'draw-circle');
  const r = page.locator('me-edit-actions input[data-input="radius"]');
  await r.fill('10');
  await r.press('Enter');
  await clickAt(page, 80, 80);
  await expect.poll(async () => (await local(page, 'Parcelas')).length).toBe(2);
  const circle = ((await local(page, 'Parcelas'))[1]!.coords as number[][][])[0]!;
  for (const p of circle) expect(near(Math.hypot(p[0]! - 80, p[1]! - 80), 10, 0.3)).toBe(true);
});

test('Dibujo ortogonal con el botón 90° y giro relativo en la entrada numérica', async ({ page }) => {
  await setup(page, [{ name: 'Lindes', kind: 'LineString', features: [] }]);
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  await clickAt(page, 0, 0);
  await clickAt(page, 50, 0);
  const ortho = page.locator('me-edit-actions button.ortho');
  await expect(ortho).toHaveAttribute('aria-pressed', 'false');
  await ortho.click();
  await expect(ortho).toHaveAttribute('aria-pressed', 'true');
  // El toque se lleva a la perpendicular del tramo anterior
  await clickAt(page, 58, 40);
  // Giro de +90° (a la derecha) respecto al tramo anterior, 20 m
  await page.locator('me-edit-actions input.len').fill('20');
  await page.locator('me-edit-actions input.az').fill('+90');
  await page.locator('me-edit-actions input.az').press('Enter');
  await page.locator('me-edit-actions button.primary').click();
  await expect.poll(async () => (await local(page, 'Lindes')).length).toBe(1);
  const c = (await local(page, 'Lindes'))[0]!.coords as number[][];
  expect(c.length).toBe(4);
  expect(near(c[2]![0]!, 50)).toBe(true);
  expect(near(c[2]![1]!, 40, 1)).toBe(true);
  expect(near(c[3]![0]!, 70)).toBe(true);
  expect(near(c[3]![1]!, c[2]![1]!)).toBe(true);
});

test('Ortogonalizar, desplazar por distancia y rumbo, puntos sobre la línea, simplificar y densificar desde el menú', async ({ page }) => {
  const [casa, linea] = await setup(page, [
    { name: 'Casas', kind: 'Polygon', features: [{ coords: [[[0, 0], [40, 1.5], [39, 30], [-1, 29], [0, 0]]] }] },
    { name: 'Tubos', kind: 'LineString', features: [{ coords: [[0, 60], [25, 60.2], [50, 59.9], [100, 60]] }] },
  ]);

  // Ortogonalizar: todos los ángulos rectos
  await page.evaluate((r) => window.editor.setSelection([r]), casa!);
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await page.locator('me-geometry-menu button[data-action="orthogonalize"]').click();
  await expect
    .poll(async () => {
      const ring = ((await local(page, 'Casas'))[0]!.coords as number[][][])[0]!;
      const dot = (i: number) => {
        const [a, b, c] = [ring[i]!, ring[(i + 1) % 4]!, ring[(i + 2) % 4]!];
        return Math.abs((b[0]! - a[0]!) * (c[0]! - b[0]!) + (b[1]! - a[1]!) * (c[1]! - b[1]!)) / (Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) * Math.hypot(c[0]! - b[0]!, c[1]! - b[1]!));
      };
      return ring.length === 5 && [0, 1, 2, 3].every((i) => dot(i) < 0.01);
    })
    .toBe(true);

  // Desplazar 100 m al este, como copia
  await openAction(page, 'move-by');
  const dlg = page.locator('me-cad-dialog');
  await dlg.locator('#dist').fill('100');
  await dlg.locator('#az').fill('90');
  await dlg.locator('#copy').check();
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  const casas = await local(page, 'Casas');
  expect(casas.length).toBe(2);
  const x0 = ((casas[0]!.coords as number[][][])[0]![0]![0])!;
  const x1 = ((casas[1]!.coords as number[][][])[0]![0]![0])!;
  expect(near(x1 - x0, 100, 0.3)).toBe(true);

  // Puntos cada 25 m sobre la línea, con los extremos, en una capa nueva con la distancia
  await page.evaluate((r) => window.editor.setSelection([r]), linea!);
  await openAction(page, 'points-along');
  await dlg.locator('#spacing').fill('25');
  await dlg.locator('button.primary').click();
  await expect(dlg).toHaveCount(0);
  const pts = await local(page, 'Puntos sobre Tubos');
  expect(pts.length).toBe(5);
  expect(pts.map((p) => Math.round(p.props['distancia'] as number))).toEqual([0, 25, 50, 75, 100]);

  // Simplificar con 1 m de tolerancia deja solo los extremos; densificar a 10 m añade vértices
  await page.evaluate((r) => window.editor.setSelection([r]), linea!);
  await openAction(page, 'simplify');
  await dlg.locator('#dist').fill('1');
  await dlg.locator('button.primary').click();
  await expect.poll(async () => ((await local(page, 'Tubos'))[0]!.coords as number[][]).length).toBe(2);
  await openAction(page, 'densify');
  await dlg.locator('#dist').fill('10');
  await dlg.locator('button.primary').click();
  await expect.poll(async () => ((await local(page, 'Tubos'))[0]!.coords as number[][]).length).toBe(11);
});

test('Guías al dibujar: pie de la perpendicular sobre una arista y dirección paralela a la última arista tocada', async ({ page }) => {
  await setup(page, [
    { name: 'Calle', kind: 'LineString', features: [{ coords: [[0, 0], [100, 0]] }] },
    { name: 'Lindes', kind: 'LineString', features: [] },
  ]);
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  await clickAt(page, 30, 60);
  // Sobre la arista, cerca del pie de la perpendicular desde (30, 60): se engancha al pie
  const p = await screen(page, 31.5, 0.3);
  await page.mouse.move(p.x, p.y);
  await expect(page.locator('me-status-bar')).toContainText('perpendicular');
  await page.mouse.click(p.x, p.y);
  // Paralela a la arista tocada desde el último vértice
  const q = await screen(page, 80, 1.5);
  await page.mouse.move(q.x, q.y);
  await page.mouse.move(q.x + 1, q.y);
  await expect(page.locator('me-status-bar')).toContainText('paralela');
  await page.mouse.click(q.x + 1, q.y);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await local(page, 'Lindes')).length).toBe(1);
  const c = (await local(page, 'Lindes'))[0]!.coords as number[][];
  expect(c[1]).toEqual([30, 0]);
  expect(c[2]![1]).toBe(0);
});

/**
 * Recortador falso: un cuadrado de `r` píxeles alrededor del primer punto de dentro; cada punto de
 * fuera quita lo que queda a su derecha. Cuenta los análisis de la vista en `window.__segPrepared`.
 */
async function fakeSegmenter(page: Page, r = 40) {
  await page.evaluate((r) => {
    const w = window as unknown as { __segPrepared: number };
    w.__segPrepared = 0;
    window.editor.setSegmenter({
      prepare: async (img) => {
        w.__segPrepared++;
        return {
          segment: async (pts) => {
            const data = new Uint8Array(img.width * img.height);
            const c = pts.find((p) => p.positive)!;
            const cut = Math.min(...pts.filter((p) => !p.positive).map((p) => p.x), Infinity);
            for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (Math.abs(x - c.x) <= r && Math.abs(y - c.y) <= r && x < cut) data[y * img.width + x] = 1;
            return { width: img.width, height: img.height, data };
          },
        };
      },
    });
  }, r);
}

test('Recortar de la imagen: un toque propone el contorno, Alt quita zona y Aplicar crea el polígono en un paso', async ({ page }) => {
  // Sin teselas del mapa base: el primer toque espera a que el mapa termine de cargarlas
  await page.context().route('**/tile.openstreetmap.org/**', (r) => r.abort());
  await setup(page, [{ name: 'Edificios', kind: 'Polygon', features: [] }]);
  await fakeSegmenter(page);
  await openTool(page, 'segment');
  const bar = page.locator('me-edit-actions');
  await expect(bar).toContainText('Toca un objeto de la imagen');
  await expect(bar.locator('input[data-input="square"]')).toBeChecked();
  await clickAt(page, 50, 50);
  // El primer toque espera a que el mapa termine de cargar (hasta 8 s si las teselas del fondo no llegan)
  await expect(bar).toContainText('Toca más para ajustar', { timeout: 20_000 });
  await expect(bar.locator('button:has-text("Aplicar")')).toBeVisible();
  // El aviso de «Analizando…» tapa el mapa hasta que se cierra del todo
  await expect(page.locator('map-editor .busy')).toBeHidden();
  // Un punto de fuera (con Alt) recorta la parte derecha; la vista no se vuelve a analizar
  const p = await screen(page, 58, 50);
  await page.keyboard.down('Alt');
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up('Alt');
  await expect.poll(() => page.evaluate(() => window.editor.getEditState().sketchVertices)).toBe(2);
  await bar.locator('button:has-text("Aplicar")').click();
  await expect.poll(async () => (await local(page, 'Edificios')).length).toBe(1);
  const ring = ((await local(page, 'Edificios'))[0]!.coords as number[][][])[0]!;
  const xs = ring.map((q) => q[0]!);
  const ys = ring.map((q) => q[1]!);
  expect(Math.max(...xs)).toBeLessThan(59);
  expect(Math.min(...xs)).toBeLessThan(50);
  expect(Math.min(...ys)).toBeLessThan(50);
  expect(Math.max(...ys)).toBeGreaterThan(50);
  expect(await page.evaluate(() => (window as unknown as { __segPrepared: number }).__segPrepared)).toBe(1);
  // Se deshace de una vez
  await page.evaluate(() => window.editor.undo());
  await expect.poll(async () => (await local(page, 'Edificios')).length).toBe(0);
});

test('Recortar de la imagen: sin objeto avisa y no crea nada; no está en capas de líneas', async ({ page }) => {
  await setup(page, [
    { name: 'Lindes', kind: 'LineString', features: [] },
    { name: 'Edificios', kind: 'Polygon', features: [] },
  ]);
  await page.evaluate(() => window.editor.setSegmenter({ prepare: async (img) => ({ segment: async () => ({ width: img.width, height: img.height, data: new Uint8Array(img.width * img.height) }) }) }));
  await openTool(page, 'segment');
  const msg = page.evaluate(() => new Promise<string>((r) => window.editor.on('message', (m) => /objeto/.test(m.text) && r(m.text))));
  await clickAt(page, 50, 50);
  expect(await msg).toBe('No se ha encontrado ningún objeto ahí.');
  expect(await page.evaluate(() => window.editor.getEditState().sketchVertices)).toBe(0);
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Lindes')!;
    window.editor.setActiveLayer(l.id);
  });
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').click();
  await expect(page.locator('me-geometry-menu button[data-tool="segment"]')).toBeDisabled();
});
