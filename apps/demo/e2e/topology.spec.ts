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
async function setup(page: Page, layers: Array<{ name: string; kind: 'Point' | 'LineString' | 'Polygon'; z?: boolean; features: Array<{ coords: number[][] | number[][][]; props?: Record<string, unknown> }> }>, view: [number, number, number, number] = [-20, -20, 120, 120]) {
  return page.evaluate(
    ({ layers, view }) => {
      const k = 1 / Math.cos((40.4 * Math.PI) / 180);
      const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
      const ll = (p: number[]) => [...window.mapEditorCore.fromMercator([ox! + p[0]! * k, oy! + p[1]! * k]).slice(0, 2), ...p.slice(2)];
      const refs = [];
      for (const l of layers) {
        const info = window.editor.createLayer(l.name, l.kind, { fields: [{ name: 'nombre', type: 'string' }], hasZ: !!l.z });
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

/** Geometrías de una capa en metros locales (redondeadas al metro: los arrastres son con el ratón). */
async function local(page: Page, layerName: string) {
  return page.evaluate((name) => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const conv = (c: unknown): unknown =>
      typeof (c as number[])[0] === 'number'
        ? (() => {
            const [x, y] = window.mapEditorCore.toMercator(c as LngLat);
            const z = (c as number[])[2];
            const xy = [Math.round((x! - ox!) / k) + 0, Math.round((y! - oy!) / k) + 0];
            return z === undefined ? xy : [...xy, z];
          })()
        : (c as unknown[]).map(conv);
    const l = window.editor.getLayers().find((x) => x.name === name)!;
    return window.editor.store
      .getFeatures(l.id)
      .filter((f) => f.status !== 'deleted')
      .map((f) => ({ type: f.geometry!.type, coords: conv((f.geometry as { coordinates: unknown }).coordinates), props: f.properties }));
  }, layerName);
}

/** Arrastra con el ratón de un punto a otro (metros locales). */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const a = await screen(page, ...from);
  const b = await screen(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

async function selectAndWaitHandles(page: Page, ref: { layerId: string; featureId: string }) {
  await page.evaluate((r) => window.editor.setSelection([r]), ref);
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-vertex'] }).length > 0);
}

const ring = (f: { coords: unknown }) => (f.coords as number[][][])[0]!;

test('Topología: mover, insertar en la arista compartida y borrar un vértice cambia las dos parcelas', async ({ page }) => {
  const [a] = await setup(page, [
    {
      name: 'Parcelas',
      kind: 'Polygon',
      features: [{ coords: [[[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]]] }, { coords: [[[50, 0], [100, 0], [100, 50], [50, 50], [50, 0]]] }],
    },
  ]);
  await selectAndWaitHandles(page, a!);
  // El nodo compartido se marca en el mapa
  expect(await page.evaluate(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-vertex'] }).filter((f) => f.properties['shared']).length)).toBe(2);

  await drag(page, [50, 50], [60, 70]);
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).some((p) => p[0] === 60 && p[1] === 70))).toEqual([true, true]);

  // Punto medio de la arista compartida: el vértice nuevo aparece en las dos
  await selectAndWaitHandles(page, a!);
  await drag(page, [55, 35], [45, 35]);
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).some((p) => p[0] === 45 && p[1] === 35))).toEqual([true, true]);
  expect((await local(page, 'Parcelas')).map((f) => ring(f).length)).toEqual([6, 6]);

  // Alt+clic borra el nodo en las dos
  await selectAndWaitHandles(page, a!);
  const v = await screen(page, 45, 35);
  await page.keyboard.down('Alt');
  await page.mouse.click(v.x, v.y);
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).length)).toEqual([5, 5]);

  // Deshacer vuelve a poner el vértice en las dos de una vez
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).length)).toEqual([6, 6]);
});

test('Topología: con «Mover juntos los vértices compartidos» desmarcado el vértice se separa y solo cambia una parcela', async ({ page }) => {
  const [a] = await setup(page, [
    {
      name: 'Parcelas',
      kind: 'Polygon',
      features: [{ coords: [[[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]]] }, { coords: [[[50, 0], [100, 0], [100, 50], [50, 50], [50, 0]]] }],
    },
  ]);
  await selectAndWaitHandles(page, a!);
  const link = page.locator('me-edit-actions input[data-input="linkShared"]');
  await expect(link).toBeChecked();
  await link.uncheck();
  await expect.poll(() => page.evaluate(() => window.editor.getEditState().linkShared)).toBe(false);
  // Las reglas no cambian: solo la edición
  expect(await page.evaluate(() => window.editor.getTopologyConfig().enabled)).toBe(true);

  // Punto medio de la arista compartida: el vértice nuevo solo va a la seleccionada
  await drag(page, [50, 25], [45, 25]);
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).length)).toEqual([6, 5]);
  // Vértice compartido: se separa
  await selectAndWaitHandles(page, a!);
  await drag(page, [50, 50], [60, 70]);
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).some((p) => p[0] === 60 && p[1] === 70))).toEqual([true, false]);

  // Al volver a marcarlo, los nodos que siguen compartidos se mueven juntos otra vez
  await link.check();
  await selectAndWaitHandles(page, a!);
  await drag(page, [50, 0], [50, -10]);
  await expect.poll(async () => (await local(page, 'Parcelas')).map((f) => ring(f).some((p) => p[0] === 50 && p[1] === -10))).toEqual([true, true]);
});

test('Topología 3D: el nodo se mueve en planta y cada línea conserva su cota (o sigue la del vértice si era la misma)', async ({ page }) => {
  const [t1] = await setup(page, [
    {
      name: 'Tubos',
      kind: 'LineString',
      z: true,
      features: [{ coords: [[0, 50, 5], [50, 50, 10]] }, { coords: [[50, 50, 10], [100, 50, 15]] }, { coords: [[50, 50, 12], [50, 100, 12]] }],
    },
  ]);
  await selectAndWaitHandles(page, t1!);
  await drag(page, [50, 50], [40, 30]);
  await expect.poll(async () => (await local(page, 'Tubos')).map((f) => (f.coords as number[][]).find((p) => p[0] === 40 && p[1] === 30)?.[2] ?? null)).toEqual([10, 10, 12]);
});

test('Topología: capas distintas no forman nodo hasta que se configura, una capa puede quedar sin topología y T la desactiva', async ({ page }) => {
  const [calle] = await setup(page, [
    { name: 'Calles', kind: 'LineString', features: [{ coords: [[0, 50], [50, 50]] }] },
    { name: 'Apoyos', kind: 'LineString', features: [{ coords: [[50, 50], [50, 100]] }] },
  ]);
  const ids = await page.evaluate(() => Object.fromEntries(window.editor.getLayers().map((l) => [l.name, l.id])));
  const apoyoAt = async (x: number, y: number) => (await local(page, 'Apoyos'))[0]!.coords as number[][];
  // Por defecto no: solo se mueve la calle
  await selectAndWaitHandles(page, calle!);
  await drag(page, [50, 50], [55, 45]);
  await expect.poll(async () => ((await local(page, 'Calles'))[0]!.coords as number[][])[1]).toEqual([55, 45]);
  expect((await apoyoAt(0, 0))[0]).toEqual([50, 50]);
  await page.keyboard.press('Control+z');

  // Con la regla «Calles ↔ Apoyos» desde el diálogo
  await page.locator('me-toolbar button[aria-label="Configurar snapping"]').click();
  const dlg = page.locator('me-snap-settings');
  await dlg.locator('button[data-tab="topology"]').click();
  await dlg.locator(`input[aria-label="Calles ↔ Apoyos"]`).check();
  await expect(dlg.locator(`input[aria-label="Apoyos ↔ Calles"]`)).toBeChecked();
  await dlg.locator('button.primary').click();
  await expect.poll(() => page.evaluate((i) => window.mapEditorCore.layersConnect(window.editor.getTopologyConfig(), i['Calles']!, i['Apoyos']!), ids)).toBe(true);
  await page.keyboard.press('Escape');
  await selectAndWaitHandles(page, calle!);
  await drag(page, [50, 50], [55, 45]);
  await expect.poll(async () => (await apoyoAt(0, 0))[0]).toEqual([55, 45]);

  // T desactiva la edición topológica
  await page.keyboard.press('t');
  await expect.poll(() => page.evaluate(() => window.editor.getTopologyConfig().enabled)).toBe(false);
  await selectAndWaitHandles(page, calle!);
  await drag(page, [55, 45], [60, 40]);
  await expect.poll(async () => ((await local(page, 'Calles'))[0]!.coords as number[][])[1]).toEqual([60, 40]);
  expect((await apoyoAt(0, 0))[0]).toEqual([55, 45]);
});

test('Nodos en cruces: al dibujar una línea que cruza otra se crea un nodo en las dos (cada una con su cota) y se resalta; con la casilla desmarcada, no', async ({ page }) => {
  await setup(page, [{ name: 'Tubos', kind: 'LineString', z: true, features: [{ coords: [[0, 50, 5], [100, 50, 15]] }] }]);
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  const nodes = page.locator('me-edit-actions input[data-input="nodeCrossings"]');
  await expect(nodes).toBeChecked();

  const a = await screen(page, 50, 0);
  const b = await screen(page, 50, 100);
  // Resalte del nodo durante medio segundo: se vigila desde antes de terminar la línea (en un equipo lento las comprobaciones de después tardan más que el resalte)
  const flashed = page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const check = () => window.editor.map.queryRenderedFeatures({ layers: ['me-flash'] }).length > 0;
        const timer = setInterval(() => check() && (clearInterval(timer), resolve(true)), 20);
        setTimeout(() => (clearInterval(timer), resolve(false)), 5000);
      }),
  );
  await page.mouse.click(a.x, a.y);
  await page.mouse.dblclick(b.x, b.y);
  expect(await flashed).toBe(true);
  await expect.poll(() => page.evaluate(() => window.editor.map.queryRenderedFeatures({ layers: ['me-flash'] }).length), { timeout: 3000 }).toBe(0);
  await expect.poll(async () => (await local(page, 'Tubos')).length).toBe(2);
  // La línea que ya estaba recibe el vértice con su cota interpolada (10); la nueva, el mismo punto en planta
  await expect.poll(async () => ((await local(page, 'Tubos'))[0]!.coords as number[][]).map((p) => [p[0], p[1], Math.round(p[2]! * 100) / 100].join(','))).toEqual(['0,50,5', '50,50,10', '100,50,15']);
  expect(((await local(page, 'Tubos'))[1]!.coords as number[][]).map((p) => p.slice(0, 2).join(','))).toEqual(['50,0', '50,50', '50,100']);
  // Un solo paso de deshacer: desaparecen la línea nueva y el nodo
  await page.keyboard.press('Control+z');
  await expect.poll(async () => ((await local(page, 'Tubos'))[0]!.coords as number[][]).length).toBe(2);
  expect((await local(page, 'Tubos')).length).toBe(1);

  // Sin la casilla no se crean nodos
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').click();
  await nodes.uncheck();
  await page.mouse.click(a.x, a.y);
  await page.mouse.dblclick(b.x, b.y);
  await expect.poll(async () => (await local(page, 'Tubos')).length).toBe(2);
  expect((await local(page, 'Tubos')).map((f) => (f.coords as number[][]).length)).toEqual([2, 2]);
});

test('Nodos en cruces: llevar el extremo de una línea sobre otra (unión en T) inserta el vértice en la otra', async ({ page }) => {
  const [, ramal] = await setup(page, [
    { name: 'Calles', kind: 'LineString', features: [{ coords: [[0, 50], [100, 50]] }, { coords: [[30, 0], [30, 30]] }] },
  ]);
  await selectAndWaitHandles(page, ramal!);
  await expect(page.locator('me-edit-actions input[data-input="nodeCrossings"]')).toBeChecked();
  await drag(page, [30, 30], [30, 50]);
  await expect.poll(async () => ((await local(page, 'Calles'))[0]!.coords as number[][]).map((p) => p.join(','))).toEqual(['0,50', '30,50', '100,50']);
  // Ahora es un nodo compartido: moverlo arrastra las dos
  await selectAndWaitHandles(page, ramal!);
  await drag(page, [30, 50], [40, 60]);
  await expect.poll(async () => (await local(page, 'Calles')).map((f) => (f.coords as number[][]).some((p) => p[0] === 40 && p[1] === 60))).toEqual([true, true]);
});

test('validación: extremos sueltos de muros contra edificios y cruces sin nodo, con arreglo, deshacer y distancia configurable', async ({ page }) => {
  await setup(
    page,
    [
      { name: 'Muros', kind: 'LineString', features: [{ coords: [[-10, 5], [-0.5, 5]] }, { coords: [[-10, 8], [0.3, 8]] }] },
      { name: 'Edificios', kind: 'Polygon', features: [{ coords: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] }] },
    ],
    [-12, -2, 12, 12],
  );
  // Sin regla de topología entre las dos capas no se comparan
  await page.evaluate(() => window.editor.validate({ scope: 'all' }));
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').click();
  const panel = page.locator('me-issues-panel');
  await expect(panel.locator('section[data-rule="dangle"]')).toHaveCount(0);

  // Muros forma nodo con Edificios: se vuelve a calcular sola
  await page.evaluate(() => {
    const id = (name: string) => window.editor.getLayers().find((l) => l.name === name)!.id;
    const [muros, edificios] = [id('Muros'), id('Edificios')];
    window.editor.setTopologyConfig({ rules: { [muros!]: ['self', edificios!] } });
  });
  await expect(panel.locator('section[data-rule="dangle"] li')).toHaveCount(2);
  await expect(panel.locator('section[data-rule="dangle"]')).toContainText('se queda a 0,5 m');
  await expect(panel.locator('section[data-rule="dangle"]')).toContainText('se pasa 0,3 m');
  // El cruce del muro que se pasa se marca en el edificio (en el muro ya va como extremo suelto)
  await expect(panel.locator('section[data-rule="missing-node"] li')).toHaveCount(1);

  // Arreglar todas: los muros acaban en la fachada y el edificio tiene los dos vértices nuevos
  await panel.locator('section[data-rule="dangle"] button:has-text("Arreglar todas (2)")').click();
  await expect(panel.locator('section[data-rule="dangle"]')).toHaveCount(0);
  await expect(panel.locator('section[data-rule="missing-node"]')).toHaveCount(0);
  const ring = () => page.evaluate(() => (window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Edificios')!.id)[0]!.geometry as GeoJSON.Polygon).coordinates[0]!.length);
  expect(await ring()).toBe(7);
  // Se deshace en un paso
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect(panel.locator('section[data-rule="dangle"] li')).toHaveCount(2);
  expect(await ring()).toBe(5);

  // Con una distancia de 0,4 m solo queda el muro que se pasa 0,3 m
  await panel.locator('button[aria-label="Configurar la validación"]').click();
  const dlg = page.locator('me-validation-settings');
  await expect(dlg.locator('#dangleDistance')).toHaveValue('1');
  await dlg.locator('#dangleDistance').fill('0.4');
  await dlg.locator('button:has-text("Guardar")').click();
  await expect(panel.locator('section[data-rule="dangle"] li')).toHaveCount(1);
  await expect(panel.locator('section[data-rule="dangle"]')).toContainText('se pasa 0,3 m');
});

test('Puntos sobre líneas: dibujar un apoyo sobre el tendido crea el vértice en la línea; la validación marca el que se queda cerca y lo lleva a la línea', async ({ page }) => {
  await setup(page, [
    { name: 'Tendido', kind: 'LineString', features: [{ coords: [[0, 50], [100, 50]] }] },
    { name: 'Apoyos', kind: 'Point', features: [{ coords: [[70, 50.6]] }] },
  ]);
  await page.evaluate(() => {
    const id = (name: string) => window.editor.getLayers().find((l) => l.name === name)!.id;
    window.editor.setTopologyConfig({ rules: { [id('Apoyos')]: ['self', id('Tendido')] } });
    window.editor.setActiveLayer(id('Apoyos'));
  });
  await page.locator('me-toolbar button[aria-label="Dibujar punto"]').click();
  await expect(page.locator('me-edit-actions input[data-input="nodeCrossings"]')).toBeChecked();
  await clickAt(page, 40, 50);
  await expect.poll(async () => (await local(page, 'Apoyos')).length).toBe(2);
  const tendido = async () => ((await local(page, 'Tendido'))[0]!.coords as number[][]).map((p) => p.join(','));
  await expect.poll(tendido).toEqual(['0,50', '40,50', '100,50']);
  // Un solo paso de deshacer: el punto y el vértice
  await page.keyboard.press('Control+z');
  await expect.poll(tendido).toEqual(['0,50', '100,50']);
  expect((await local(page, 'Apoyos')).length).toBe(1);

  // Validación: el apoyo que se queda a 0,6 m
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.editor.validate({ scope: 'all' }));
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').click();
  const panel = page.locator('me-issues-panel');
  const item = panel.locator('section[data-rule="point-off-line"] li');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('se queda a 0,6 m');
  await item.locator('button:has-text("Arreglar")').click();
  await expect(panel.locator('section[data-rule="point-off-line"]')).toHaveCount(0);
  await expect.poll(tendido).toEqual(['0,50', '70,50', '100,50']);
  expect((await local(page, 'Apoyos'))[0]!.coords).toEqual([70, 50]);
});

test('Conectividad con Z: el extremo que llega a otra cota se marca y se iguala; «Seleccionar red conectada» sigue los nodos con la misma cota', async ({ page }) => {
  const refs = await setup(page, [
    {
      name: 'Tuberías',
      kind: 'LineString',
      z: true,
      features: [
        { coords: [[0, 50, 10], [20, 50, 10], [50, 50, 10], [100, 50, 10]] }, // 0: principal
        { coords: [[50, 50, 12], [50, 90, 12]] }, // 1: acometida que llega a otra cota
        { coords: [[100, 50, 10], [100, 0, 10]] }, // 2: sigue por el extremo
        { coords: [[20, 20, 30], [20, 50, 30], [20, 80, 30]] }, // 3: pasa por encima (paso a distinto nivel)
        { coords: [[0, 0, 10], [0, 20, 10]] }, // 4: aislada
      ],
    },
  ]);
  await page.evaluate(() => window.editor.validate({ scope: 'all' }));
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').click();
  const panel = page.locator('me-issues-panel');
  const item = panel.locator('section[data-rule="z-mismatch"] li');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('2 m de diferencia de cota');
  await expect(panel.locator('section[data-rule="missing-node"]')).toHaveCount(0);

  // Herramienta «Seleccionar red conectada» desde el menú de la flecha; sin arreglar, la acometida no está conectada en 3D
  const caret = page.locator('me-toolbar button[aria-label="Opciones de selección"]');
  await page.evaluate(() => window.editor.setSelection([]));
  await caret.click();
  await page.locator('me-selection-menu button[data-action="connected"]').click();
  await expect(page.locator('me-selection-menu')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('select-network');
  await expect(page.locator('me-toolbar button[aria-label="Seleccionar y editar vértices"]')).toHaveAttribute('aria-pressed', 'true');
  const selected = () => page.evaluate((all) => window.editor.getSelection().map((s) => all.findIndex((r) => r.featureId === s.featureId)).sort(), refs);
  await clickAt(page, 10, 50);
  await expect.poll(selected).toEqual([0, 2]);

  await item.locator('button:has-text("Arreglar")').click();
  await expect(panel.locator('section[data-rule="z-mismatch"]')).toHaveCount(0);
  expect(((await local(page, 'Tuberías'))[1]!.coords as number[][]).map((p) => p[2])).toEqual([10, 12]);

  // Ahora sí: tocar la acometida selecciona toda la red (sin la tubería que pasa por encima ni la aislada)
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('select-network');
  await page.waitForFunction(() => !window.editor.map.isMoving()); // ir a la incidencia anima el mapa
  await expect(page.locator('map-editor .busy')).toHaveCount(0);
  // Al acercar el mapa, los avisos tapan la acometida: se cierran
  await page.evaluate(() => ((document.querySelector('map-editor') as unknown as { toasts: unknown[] }).toasts = []));
  await expect(page.locator('map-editor .toast')).toHaveCount(0);
  await clickAt(page, 50, 60);
  await expect.poll(selected).toEqual([0, 1, 2]);
  await expect(page.locator('map-editor .toasts')).toContainText('Red conectada: 3 entidades.');
  // Tocar la aislada sustituye la selección; Mayús+clic añade su red
  await clickAt(page, 0, 10);
  await expect.poll(selected).toEqual([4]);
  await page.keyboard.down('Shift');
  await clickAt(page, 20, 70);
  await page.keyboard.up('Shift');
  await expect.poll(selected).toEqual([3, 4]);
  // Esc vuelve a Seleccionar
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('select');
});

test('Solapes y huecos entre polígonos: se marcan en amarillo con «!», no entran en «Arreglar todas» y se arreglan eligiendo el polígono', async ({ page }) => {
  await setup(
    page,
    [
      {
        name: 'Parcelas',
        kind: 'Polygon',
        features: [
          { coords: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]] },
          // Pisa 1 m de la primera
          { coords: [[[9, 0], [20, 0], [20, 5], [9, 5], [9, 0]]] },
          // Deja una rendija de 0,3 m con la primera
          { coords: [[[10.3, 5], [20, 5], [20, 10], [10.3, 10], [10.3, 5]]] },
        ],
      },
    ],
    [-2, -2, 22, 12],
  );
  await page.evaluate(() => window.editor.validate({ scope: 'all' }));
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').click();
  const panel = page.locator('me-issues-panel');
  const overlap = panel.locator('section[data-rule="polygon-overlap"]');
  const gap = panel.locator('section[data-rule="polygon-gap"]');
  await expect(overlap.locator('li')).toHaveCount(1);
  await expect(gap.locator('li')).toHaveCount(1);
  await expect(overlap.locator('.group-head strong')).toContainText('Solape entre polígonos ! (1)');
  await expect(gap.locator('.group-head strong')).toContainText('Hueco entre polígonos ! (1)');
  await expect(overlap).toHaveClass(/manual/);
  await expect(overlap).toContainText('Solape de 5 m²');
  await expect(gap).toContainText('Hueco de 0,3 m de ancho');
  await expect(overlap.locator('button:has-text("Arreglar todas")')).toHaveCount(0);
  await expect(gap.locator('button:has-text("Arreglar todas")')).toHaveCount(0);
  // La zona se dibuja en el mapa como polígono
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-issues-area'] }).length >= 2);

  // Solape: se ofrecen las dos parcelas; se la queda la grande y la pequeña la pierde
  await overlap.locator('button:has-text("Arreglar…")').click();
  const options = overlap.locator('.choices button');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText(/Que se lo quede «Parcelas · 55(,0)? m²»/);
  await expect(options.nth(1)).toContainText(/Que se lo quede «Parcelas · 100(,0)? m²»/);
  await options.nth(1).click();
  await expect(overlap).toHaveCount(0);
  const areas = () => page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id).map((f) => Math.round(window.mapEditorCore.areaM2(f.geometry!) * 10) / 10));
  expect(await areas()).toEqual([100, 50, 48.5]);
  await expect(gap.locator('li')).toHaveCount(1);

  // Hueco: se añade a la parcela elegida
  await gap.locator('button:has-text("Arreglar…")').click();
  await expect(gap.locator('.choices button')).toHaveCount(3);
  await gap.locator('.choices button').nth(0).click();
  await expect(gap).toHaveCount(0);
  // Las tres parcelas cubren ahora todo el rectángulo de 20 × 10 m
  const total = await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id).reduce((a, f) => a + window.mapEditorCore.areaM2(f.geometry!), 0));
  expect(total).toBeCloseTo(200, 0);

  // Cada arreglo se deshace por separado
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect(gap.locator('li')).toHaveCount(1);
  await page.locator('me-toolbar button[aria-label="Deshacer"]').click();
  await expect(overlap.locator('li')).toHaveCount(1);
  expect(await areas()).toEqual([100, 55, 48.5]);
});
