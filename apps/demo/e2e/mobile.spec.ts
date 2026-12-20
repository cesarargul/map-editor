import { devices, expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
test.use(pixel);

test('móvil: se ve el aviso de carga al abrir ficheros desde el panel y al recuperar la sesión', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  // Escuchar el autoguardado antes de cargar nada, para no perderse el evento
  await page.evaluate(() => {
    (window as unknown as { saved: Promise<unknown> }).saved = new Promise((r) => window.editor.on('autosaved', r));
  });

  const busy = page.locator('map-editor .busy');
  await page.locator('me-layer-panel input[type=file]').setInputFiles(new URL('../public/samples/red_abastecimiento.geojson', import.meta.url).pathname);
  await expect(busy).toBeVisible();
  await expect(busy).toContainText('Leyendo ficheros');
  // La primera carga en un runner de CI en frío puede pasar de los 5 s por defecto
  await expect(busy).toBeHidden({ timeout: 20_000 });
  await expect(page.locator('me-layer-panel li')).toHaveCount(1);

  // Recuperar la sesión guardada tras recargar
  await page.evaluate(() => (window as unknown as { saved: Promise<unknown> }).saved);
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').tap();
  await expect(busy).toBeVisible();
  await expect(busy).toContainText('Recuperando la sesión');
  await expect(busy).toBeHidden({ timeout: 20_000 });
});

test('móvil: tabla con muchos campos (scroll lateral y X visible) y nombres largos completos', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const longName = 'Red de abastecimiento de agua potable del municipio – tramo norte (ampliación 2026)';
  await page.evaluate((name) => {
    const fields = Array.from({ length: 30 }, (_, i) => ({ name: `campo_largo_numero_${i + 1}`, type: 'string' as const }));
    const layer = window.editor.createLayer(name, 'Point', { fields });
    const props = Object.fromEntries(fields.map((f) => [f.name, `valor ${f.name}`]));
    window.editor.store.transact('prueba', (tx) => void tx.add(layer.id, { type: 'Point', coordinates: [-3.7, 40.4] }, props));
  }, longName);
  const vp = page.viewportSize()!.width;

  // Nombre de capa: se ajusta a varias líneas, sin recortes, y las acciones caben en la pantalla
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const name = await page.locator('me-layer-panel li .name').first().evaluate((el) => {
    const cs = getComputedStyle(el);
    return { clippedX: el.scrollWidth > el.clientWidth + 1, clippedY: el.scrollHeight > el.clientHeight + 1, ellipsis: cs.textOverflow === 'ellipsis', wraps: cs.whiteSpace !== 'nowrap', height: el.getBoundingClientRect().height, line: parseFloat(cs.lineHeight) || 16 };
  });
  expect(name).toMatchObject({ clippedX: false, clippedY: false, ellipsis: false, wraps: true });
  expect(name.height).toBeGreaterThan(name.line * 2); // ocupa varias líneas
  for (const b of await page.locator('me-layer-panel li .actions button').all()) {
    const box = (await b.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp);
  }

  // Tabla: ocupa el ancho de la pantalla, hace scroll lateral con el dedo y la X se ve
  await page.locator('map-editor button', { hasText: 'Tabla' }).tap();
  const close = page.locator('me-attribute-table button[aria-label="Cerrar tabla"]');
  await expect(close).toBeInViewport();
  const scroll = page.locator('me-attribute-table .scroll');
  const dims = () => scroll.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, left: el.scrollLeft }));
  const d0 = await dims();
  expect(d0.cw).toBeLessThanOrEqual(vp);
  expect(d0.sw).toBeGreaterThan(d0.cw * 2);

  const box = (await scroll.boundingBox())!;
  const y = box.y + box.height / 2;
  const cdp = await context.newCDPSession(page);
  const touch = (type: string, x = 0) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', vp - 40);
  for (let i = 1; i <= 10; i++) await touch('touchMove', vp - 40 - i * 32);
  await touch('touchEnd');
  await expect.poll(async () => (await dims()).left).toBeGreaterThan(100);
  // Esperar a que acabe la inercia del gesto: un toque durante ella solo la detiene
  await expect
    .poll(async () => {
      const a = (await dims()).left;
      await page.waitForTimeout(200);
      return a === (await dims()).left;
    })
    .toBe(true);

  await close.tap();
  await expect(page.locator('me-attribute-table')).toHaveCount(0);
});

test('móvil: los atributos aparecen al seleccionar una entidad, se pueden cerrar y el botón de paneles no tapa la brújula', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  const attrs = page.locator('me-attribute-panel');
  const select = (on: boolean) =>
    page.evaluate((o) => {
      const l = window.editor.getLayers()[0]!;
      const f = window.editor.store.getFeatures(l.id)[0]!;
      window.editor.setSelection(o ? [{ layerId: l.id, featureId: f.id }] : []);
    }, on);

  // Sin selección no se muestra nada; el panel de capas sigue plegado
  await expect(attrs).toHaveCount(0);
  await expect(page.locator('me-layer-panel')).toHaveCount(0);
  await select(true);
  // Aparece plegada (solo la cabecera) para no tapar la entidad seleccionada
  await expect(attrs).toBeVisible();
  await expect(attrs).toContainText('red_abastecimiento');
  await expect(attrs.locator('input[aria-label="codigo"]')).toHaveCount(0);
  await expect(page.locator('me-layer-panel')).toHaveCount(0);
  // Se despliega y se vuelve a plegar
  await attrs.locator('button[aria-label="Mostrar atributos"]').tap();
  await expect(attrs.locator('input[aria-label="codigo"]')).toBeInViewport();
  await attrs.locator('button[aria-label="Ocultar atributos"]').tap();
  await expect(attrs.locator('input[aria-label="codigo"]')).toHaveCount(0);

  // Se cierra con la X y vuelve a salir con una selección nueva
  await attrs.locator('button[aria-label="Cerrar atributos"]').tap();
  await expect(attrs).toHaveCount(0);
  await select(false);
  await select(true);
  await expect(attrs).toBeVisible();

  // No aparece mientras se dibuja
  await page.evaluate(() => window.editor.setTool('draw-line'));
  await expect(attrs).toHaveCount(0);
  await page.evaluate(() => window.editor.setTool('select'));
  await expect(attrs).toBeVisible();

  // El botón de paneles no tapa la brújula
  const toggleBox = await page.evaluate(() => {
    const root = document.querySelector('map-editor')!.shadowRoot!;
    return { toggle: root.querySelector('.side-toggle')!.getBoundingClientRect().top, compass: root.querySelector('.maplibregl-ctrl-compass')!.getBoundingClientRect().bottom };
  });
  expect(toggleBox.toggle).toBeGreaterThanOrEqual(toggleBox.compass - 1);

  // Con las capas abiertas, cada panel conserva su sitio (el de capas encima)
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await expect(page.locator('me-layer-panel')).toBeVisible();
  const boxes = await page.evaluate(() => {
    const root = document.querySelector('map-editor')!.shadowRoot!;
    const r = (el: Element | null) => el!.getBoundingClientRect();
    return {
      layers: r(root.querySelector('me-layer-panel')),
      attrs: r(root.querySelector('me-attribute-panel')),
      vh: innerHeight,
    };
  });
  expect(boxes.layers.bottom).toBeLessThanOrEqual(boxes.attrs.top + 1);
  expect(boxes.attrs.bottom).toBeLessThanOrEqual(boxes.vh);
});

test('móvil: grupos de capas con el dedo (plegar, acciones del grupo y botones de visibilidad de todas)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const a = window.editor.createLayer('Tuberías', 'LineString');
    const b = window.editor.createLayer('Válvulas', 'Point');
    window.editor.createLayer('Suelta', 'Point');
    window.editor.createLayerGroup('Red', [a.id, b.id]);
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  const group = panel.locator('li.group-row');
  await expect(group).toBeInViewport();
  // Las acciones del grupo caben dentro del panel
  const [p, last] = await Promise.all([panel.boundingBox(), group.getByRole('button', { name: 'Quitar grupo y capas' }).boundingBox()]);
  expect(last!.x + last!.width).toBeLessThanOrEqual(p!.x + p!.width);
  await group.getByRole('button', { name: 'Plegar el grupo «Red»' }).tap();
  await expect(panel.locator('li.in-group')).toHaveCount(0);
  await group.getByRole('button', { name: 'Desplegar el grupo «Red»' }).tap();
  await expect(panel.locator('li.in-group')).toHaveCount(2);
  await group.getByRole('button', { name: 'Ocultar el grupo «Red»' }).tap();
  // Los tres botones de visibilidad caben en una fila bajo el filtro
  const vis = panel.locator('.visibility button');
  await expect(vis).toHaveCount(3);
  const boxes = await Promise.all([0, 1, 2].map((i) => vis.nth(i).boundingBox()));
  expect(new Set(boxes.map((b) => Math.round(b!.y))).size).toBe(1);
  expect(boxes[2]!.x + boxes[2]!.width).toBeLessThanOrEqual(p!.x + p!.width);
  await panel.getByRole('button', { name: 'Invertir la visibilidad de las capas' }).tap();
  expect(await page.evaluate(() => window.editor.getLayers().map((l) => `${l.name}:${l.visible}`))).toEqual(['Tuberías:true', 'Válvulas:true', 'Suelta:false']);
  await group.getByRole('button', { name: 'Descargar grupo' }).tap();
  const dialog = page.locator('me-export-dialog .dialog');
  await expect(dialog).toContainText('Descargar el grupo «Red»');
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await dialog.getByRole('button', { name: 'Cancelar' }).tap();
  await expect(dialog).toHaveCount(0);
  page.once('dialog', (d) => d.accept());
  await group.getByRole('button', { name: 'Quitar grupo y capas' }).tap();
  await expect(panel.locator('li.group-row')).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.getLayers().map((l) => l.name))).toEqual(['Suelta']);
});

test('móvil: el panel de capas se cierra con su X, arriba a la derecha del propio panel', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const toggle = page.locator('map-editor button[aria-label="Paneles"]');
  await toggle.tap();
  const panel = page.locator('me-layer-panel');
  await expect(panel).toBeVisible();
  // Mientras está abierto, el botón flotante no se muestra: la X va en la cabecera del panel
  await expect(toggle).toHaveCount(0);
  const close = panel.locator('button[aria-label="Cerrar capas"]');
  await expect(close).toBeInViewport();
  const [p, c, add] = await Promise.all([panel.boundingBox(), close.boundingBox(), panel.locator('button[aria-label="Nueva capa"]').boundingBox()]);
  expect(c!.x + c!.width).toBeGreaterThan(p!.x + p!.width - 60); // a la derecha
  expect(c!.y).toBeLessThan(add!.y); // en la fila del título, por encima de los botones de añadir
  expect(c!.x + c!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await close.tap();
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeVisible();
  await toggle.tap();
  await expect(panel).toBeVisible();
});

test('móvil: tabla de vértices (editar coordenadas y ver la X de cierre)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await page.locator('me-toolbar button[aria-label="Tabla de vértices"]').tap();
  const table = page.locator('me-vertex-table');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  // La hoja de atributos no se superpone con la tabla de vértices
  await expect(page.locator('me-attribute-panel')).toHaveCount(0);

  const vp = page.viewportSize()!.width;
  await expect(table.locator('button[aria-label="Cerrar tabla de vértices"]')).toBeInViewport();
  const dims = await table.locator('.scroll').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(dims.cw).toBeLessThanOrEqual(vp);
  expect(dims.sw).toBeGreaterThan(dims.cw); // más columnas que ancho: se desliza en horizontal

  const z = table.locator('tbody tr').nth(1).locator('input[aria-label^="Z del vértice 2"]');
  await z.fill('655.25');
  await z.blur();
  await expect
    .poll(() => page.evaluate(() => {
      const s = window.editor.getSelection()[0]!;
      return (window.editor.store.getFeature(s.layerId, s.featureId)!.geometry as unknown as { coordinates: number[][] }).coordinates[1]![2];
    }))
    .toBe(655.25);

  await table.locator('button[aria-label="Cerrar tabla de vértices"]').tap();
  await expect(table).toHaveCount(0);
});

test('móvil: dibujar con toques, terminar con botón, arrastrar y borrar vértice', async ({ page, context }) => {
  if (process.env['CPU_THROTTLE']) {
    const c = await context.newCDPSession(page);
    await c.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env['CPU_THROTTLE']) });
  }
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => new Promise((r) => window.editor.map.once('idle', r)));
  const count = () => page.evaluate(() => window.editor.store.featureCount(window.editor.getLayers()[0]!.id));

  // Los paneles empiezan plegados en pantallas pequeñas
  await expect(page.locator('me-layer-panel')).toHaveCount(0);

  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').tap();
  for (const [x, y] of [[80, 600], [150, 650], [220, 610]] as const) await page.touchscreen.tap(x, y);
  const finish = page.locator('me-edit-actions button', { hasText: 'Terminar' });
  await expect(finish).toBeEnabled();
  await page.locator('me-edit-actions button', { hasText: 'Quitar vértice' }).tap();
  await finish.tap();
  await expect.poll(count).toBe(4);

  // Arrastrar el último vértice con el dedo
  await page.locator('me-toolbar button[aria-label="Seleccionar y editar vértices"]').tap();
  const v = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    const g = window.editor.store.getFeature(s.layerId, s.featureId)!.geometry as unknown as { coordinates: [number, number][] };
    const r = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
    const p = window.editor.map.project(g.coordinates[1]!);
    return { x: r.left + p.x, y: r.top + p.y, before: JSON.stringify(g) };
  });
  // Esperar a que el mapa haya pintado las asas de los vértices antes de tocarlas
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-vertex'] }).length > 0);
  const cdp = await context.newCDPSession(page);
  const touch = (type: string, x = 0, y = 0) =>
    cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', v.x, v.y);
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', v.x + i * 5, v.y - i * 8);
    await page.waitForTimeout(30);
  }
  await touch('touchEnd');
  const geom = () =>
    page.evaluate(() => {
      const s = window.editor.getSelection()[0]!;
      return JSON.stringify(window.editor.store.getFeature(s.layerId, s.featureId)!.geometry);
    });
  await expect.poll(geom).not.toBe(v.before);

  // Tocar el vértice lo activa; en una línea de 2 vértices, borrarlo debe avisar en lugar de romperla
  await page.touchscreen.tap(v.x + 30, v.y - 48);
  await page.locator('me-edit-actions button', { hasText: 'Borrar vértice' }).tap();
  await expect(page.locator('map-editor .toast', { hasText: 'muy pocos vértices' })).toBeVisible();
});

test('móvil: panel de validación (ir a una incidencia, plegar y cerrar)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="errores_geometria.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').tap();
  const panel = page.locator('me-issues-panel');
  await panel.locator('button:has-text("Validar")').tap();
  await expect(panel.locator('.badge.error')).toHaveText('2');

  const item = panel.locator('section[data-rule="hole-outside"] li');
  await item.tap();
  await expect(item).toHaveClass(/active/);
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(1);
  // El panel no se sale de la pantalla y el mapa sigue visible encima
  const box = await page.locator('map-editor .table.issues').boundingBox();
  const vh = page.viewportSize()!.height;
  expect(box!.y + box!.height).toBeLessThanOrEqual(vh + 1);
  expect(box!.y).toBeGreaterThan(vh * 0.4);

  await panel.locator('button[aria-label="Ocultar incidencias"]').tap();
  await expect(panel.locator('li')).toHaveCount(0);
  await panel.locator('button[aria-label="Mostrar incidencias"]').tap();
  await expect(panel.locator('li').first()).toBeVisible();
  await panel.locator('button[aria-label="Cerrar la validación"]').tap();
  await expect(panel).toHaveCount(0);
});

test('móvil: salto de cota en una capa 3D, arreglo interpolando y umbral en la configuración', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const ref = await page.evaluate(() => {
    const layer = window.editor.createLayer('Bordillos 3D', 'LineString', { hasZ: true });
    let id = '';
    window.editor.store.transact('prueba', (tx) => {
      id = tx.add(layer.id, { type: 'LineString', coordinates: [[-3.7, 40.4, 650], [-3.699, 40.4, 712], [-3.698, 40.4, 652], [-3.697, 40.4, 653]] });
    });
    window.editor.zoomToLayer(layer.id);
    return { layerId: layer.id, featureId: id };
  });
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').tap();
  const panel = page.locator('me-issues-panel');
  await panel.locator('button:has-text("Validar")').tap();
  const section = panel.locator('section[data-rule="z-jump"]');
  await expect(section.locator('li')).toHaveCount(1);
  await expect(section).toContainText('60 m por encima');

  // Arreglar: la cota pasa a la interpolada entre los vecinos, en un paso de deshacer
  await section.locator('li button:has-text("Arreglar")').tap();
  await expect(section).toHaveCount(0);
  const z = () => page.evaluate((r) => (window.editor.store.getFeature(r.layerId, r.featureId)!.geometry as { coordinates: number[][] }).coordinates[1]![2], ref);
  expect(await z()).toBe(651);
  await page.evaluate(() => window.editor.undo());
  expect(await z()).toBe(712);
  await expect(section.locator('li')).toHaveCount(1);

  // Con un umbral mayor que el salto deja de marcarse
  await panel.locator('button[aria-label="Configurar la validación"]').tap();
  const dlg = page.locator('me-validation-settings');
  await expect(dlg.locator('#zJump')).toHaveValue('10');
  await dlg.locator('#zJump').fill('100');
  await dlg.locator('button:has-text("Guardar")').tap();
  await expect(dlg).toHaveCount(0);
  await expect(section).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.getValidationConfig().zJump)).toBe(100);
});

test('móvil: color por atributo (categorías y rangos) con leyenda, y vuelta al color único', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  await panel.locator('button.symbol').tap();
  const lineColor = () =>
    page.evaluate(() => {
      const id = window.editor.getLayers()[0]!.id;
      return JSON.stringify(window.editor.map.getPaintProperty(`me-${id}-line`, 'line-color'));
    });

  // Por categorías: una clase por material, con su número de entidades
  await panel.locator('select[aria-label="Colorear"]').selectOption('categories');
  await panel.locator('select[aria-label="Campo"]').selectOption('material');
  const classes = panel.locator('ul.classes li');
  await expect(classes).toHaveCount(3); // PEAD, Fundición dúctil y Otros
  await expect(classes.nth(0)).toContainText('PEAD');
  await expect(classes.nth(0)).toContainText('2');
  expect(await lineColor()).toContain('"match"');
  // Cambiar el color de una clase
  await classes.nth(1).locator('input[type=color]').fill('#123456');
  expect(await lineColor()).toContain('#123456');

  // Por rangos de un campo numérico (los campos de texto no aparecen)
  await panel.locator('select[aria-label="Colorear"]').selectOption('ranges');
  await expect(panel.locator('select[aria-label="Campo"] option')).toHaveText(['diametro', 'presion']);
  await panel.locator('select[aria-label="Campo"]').selectOption('diametro');
  await panel.locator('select[aria-label="Clases"]').selectOption('3');
  await expect(classes).toHaveCount(3);
  await expect(classes.nth(0)).toContainText('110 – 173,3');
  expect(await lineColor()).toContain('"step"');

  // Leyenda plegable debajo de la capa al cerrar el estilo
  await panel.locator('.style .close').tap();
  await panel.locator('.legend summary').tap();
  await expect(panel.locator('.legend li')).toHaveCount(3);
  await expect(panel.locator('.legend summary')).toHaveText('Leyenda: diametro');

  // Volver al color único
  await panel.locator('button.symbol').tap();
  await panel.locator('select[aria-label="Colorear"]').selectOption('single');
  await expect(panel.locator('ul.classes')).toHaveCount(0);
  expect(await lineColor()).not.toContain('step');
  expect(await page.evaluate(() => window.editor.getLayers()[0]!.style.thematic)).toBeUndefined();
});

test('móvil: etiquetas en su pestaña: texto con campos y funciones, fuente, halo y posición', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.tap('[data-sample="hidrantes.gpkg"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 2);
  await page.evaluate(() => window.editor.zoomToLayer(window.editor.getLayers()[0]!.id));
  // Etiquetas dibujadas de cada capa (sin servidor de glifos: con las fuentes del dispositivo)
  const rendered = () =>
    page.evaluate(() => window.editor.getLayers().map((l) => window.editor.map.queryRenderedFeatures({ layers: [`me-${l.id}-label`, `me-${l.id}-label-line`] }).length));
  const layout = (i: number, kind: 'label' | 'label-line', prop: string) =>
    page.evaluate(([i, kind, prop]) => window.editor.map.getLayoutProperty(`me-${window.editor.getLayers()[i as number]!.id}-${kind}`, prop as 'text-font'), [i, kind, prop] as const);

  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  // Red (líneas) es la segunda de la lista; las etiquetas, en su propia pestaña
  await panel.locator('button.symbol').nth(1).tap();
  await expect(panel.locator('select[aria-label="Colorear"]')).toBeVisible();
  await panel.getByRole('tab', { name: 'Etiquetas' }).tap();
  await expect(panel.locator('select[aria-label="Colorear"]')).toHaveCount(0);
  const text = panel.locator('textarea#label-text');
  const status = panel.locator('#label-status');
  await expect(text).toHaveValue('');

  // Insertar un campo
  await panel.locator('select[aria-label="Insertar campo…"]').selectOption('material');
  await expect(text).toHaveValue('{material}');
  await expect(status).toContainText('Ejemplo: Fundición dúctil');
  await expect.poll(async () => (await rendered())[0], { timeout: 10_000 }).toBeGreaterThan(0);

  // Plantilla con funciones y salto de línea; un error se explica y no rompe el mapa
  await text.fill('{MAYUS(material');
  await expect(status).toContainText('Falta cerrar');
  await text.fill('{MAYUS(material)}\nØ {REDONDEAR(presion, 1)} bar');
  await expect(status).toContainText('FUNDICIÓN DÚCTIL\nØ 6,5 bar');
  expect(await page.evaluate(() => window.editor.getLayers()[0]!.style.label?.text)).toBe('{MAYUS(material)}\nØ {REDONDEAR(presion, 1)} bar');
  await expect.poll(async () => (await rendered())[0]).toBeGreaterThan(0);
  // Insertar una función donde está el cursor
  await text.fill('');
  await panel.locator('select[aria-label="Insertar función…"]').selectOption('MAYUS');
  await expect(text).toHaveValue('{MAYUS(codigo)}');

  // Fuente: negrita y tipografía con serifa
  await panel.getByLabel('Negrita').check();
  expect(await layout(0, 'label-line', 'text-font')).toEqual(expect.arrayContaining(['Noto Sans Bold']));
  await panel.locator('select[aria-label="Tipografía"]').selectOption('serif');
  await expect.poll(() => layout(0, 'label-line', 'text-font').then((f) => (f as string[])[0])).toBe('Noto Serif Bold');

  // Halo
  await panel.locator('summary', { hasText: 'Halo' }).tap();
  await panel.locator('input[aria-label="Grosor del halo"]').fill('3');
  expect(await page.evaluate(() => window.editor.map.getPaintProperty(`me-${window.editor.getLayers()[0]!.id}-label-line`, 'text-halo-width'))).toBe(3);

  // Líneas: una sola vez en el centro (sin «Posición», que es para puntos y polígonos)
  await panel.locator('summary', { hasText: 'Posición y alineación' }).tap();
  await expect(panel.locator('select[aria-label="Posición"]')).toHaveCount(0);
  await panel.locator('select[aria-label="En las líneas"]').selectOption('line-center');
  expect(await layout(0, 'label-line', 'symbol-placement')).toBe('line-center');

  // Hidrantes (puntos): encima del punto y luego «donde quepa»
  await panel.locator('.style .close').tap();
  await panel.locator('button.symbol').nth(0).tap();
  await expect(panel.getByRole('tab', { name: 'Etiquetas' })).toHaveAttribute('aria-selected', 'true');
  await panel.locator('select[aria-label="Insertar campo…"]').selectOption('codigo');
  await expect(status).toContainText('Ejemplo: H-0');
  await panel.locator('summary', { hasText: 'Posición y alineación' }).tap();
  await panel.locator('select[aria-label="Posición"]').selectOption('top');
  expect(await layout(1, 'label', 'text-anchor')).toBe('bottom');
  await panel.locator('select[aria-label="Posición"]').selectOption('free');
  expect(await layout(1, 'label', 'text-variable-anchor')).toContain('top');
  await expect(panel.locator('input[aria-label="Desplazamiento horizontal"]')).toHaveCount(0);
  await expect.poll(async () => (await rendered())[1]).toBe(2);

  // Quitar las etiquetas
  await panel.getByRole('button', { name: 'Quitar etiquetas' }).tap();
  await expect(text).toHaveValue('');
  await expect.poll(async () => (await rendered())[1]).toBe(0);
  expect(await page.evaluate(() => window.editor.getLayers()[1]!.style.label)).toBeUndefined();
  await panel.getByRole('tab', { name: 'Estilo' }).tap();
  await expect(panel.locator('select[aria-label="Colorear"]')).toBeVisible();
});

test('móvil: caja de procesos: buscar, intersección con los campos de las dos capas, cortar líneas y eliminar astillas', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  // Dos capas de polígonos que se solapan (con un campo del mismo nombre), una astilla y una línea que las cruza
  await page.evaluate(() => {
    const sq = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'Polygon' as const, coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
    const src = { format: 'memory' as const, crs: 'EPSG:25830', hasZ: false };
    const st = window.editor.store;
    st.addLayer({ name: 'Zonas', source: src, fields: [{ name: 'nombre', type: 'string' }], features: [{ geometry: sq(-3.7, 40.4, -3.68, 40.41), properties: { nombre: 'Z1' } }, { geometry: sq(-3.68, 40.4, -3.6799, 40.41), properties: { nombre: 'astilla' } }, { geometry: sq(-3.6799, 40.4, -3.67, 40.41), properties: { nombre: 'Z2' } }] });
    st.addLayer({ name: 'Usos', source: src, fields: [{ name: 'nombre', type: 'string' }, { name: 'uso', type: 'string' }], features: [{ geometry: sq(-3.69, 40.4, -3.66, 40.41), properties: { nombre: 'U1', uso: 'verde' } }] });
    st.addLayer({ name: 'Tubería', source: src, fields: [{ name: 'codigo', type: 'string' }], features: [{ geometry: { type: 'LineString', coordinates: [[-3.72, 40.405], [-3.65, 40.405]] }, properties: { codigo: 'T1' } }] });
    window.editor.zoomToLayer(window.editor.getLayers()[0]!.id);
  });
  const layerByName = (name: string) =>
    page.evaluate((name) => {
      const l = window.editor.getLayers().find((x) => x.name === name);
      return l ? { fields: l.fields.map((f) => f.name), crs: l.source.crs, features: window.editor.store.getFeatures(l.id).filter((f) => f.status !== 'deleted').map((f) => ({ type: f.geometry?.type, props: f.properties })) } : null;
    }, name);

  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  const dialog = page.locator('me-processing-dialog');
  // Grupos plegables: el de geoproceso abierto con sus 9 herramientas
  await expect(dialog.locator('details[open] button[data-process]')).toHaveCount(9);
  expect(await dialog.locator('button[data-process]').count()).toBeGreaterThan(80);
  await dialog.locator('input[type="search"]').fill('intersecc');
  await expect(dialog.locator('button[data-process]')).toHaveCount(2);

  // Intersección: Zonas × Usos. La capa de superposición ofrece todas las demás capas, también la de líneas
  await dialog.locator('button[data-process="intersection"]').tap();
  // Las capas salen por orden alfabético
  await expect(dialog.locator('select#p-INPUT option')).toHaveText(['Tubería', 'Usos', 'Zonas']);
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Zonas' });
  await expect(dialog.locator('select#p-OVERLAY option', { hasText: 'Tubería' })).toHaveCount(1);
  await dialog.locator('select#p-OVERLAY').selectOption({ label: 'Usos' });
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog).toHaveCount(0);
  const inter = await layerByName('Intersección · Zonas');
  expect(inter?.fields).toEqual(['nombre', 'nombre_2', 'uso']);
  expect(inter?.crs).toBe('EPSG:25830');
  expect(inter?.features.map((f) => f.props['nombre'])).toEqual(['Z1', 'astilla', 'Z2']);
  expect(inter?.features[0]!.props).toEqual({ nombre: 'Z1', nombre_2: 'U1', uso: 'verde' });

  // Intersección de polígonos con líneas: el resultado son las líneas dentro de cada zona
  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  await dialog.locator('input[type="search"]').fill('');
  await dialog.locator('button[data-process="intersection"]').tap();
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Zonas' });
  await dialog.locator('select#p-OVERLAY').selectOption({ label: 'Tubería' });
  await dialog.locator('input#name').fill('Tubería por zonas');
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog).toHaveCount(0);
  const byZone = await layerByName('Tubería por zonas');
  expect(byZone?.features.map((f) => [f.type, f.props['nombre'], f.props['codigo']])).toEqual([
    ['LineString', 'Z1', 'T1'],
    ['LineString', 'astilla', 'T1'],
    ['LineString', 'Z2', 'T1'],
  ]);

  // Cortar la tubería con Usos, con nombre propio para la capa nueva
  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  await dialog.locator('button[data-process="clip"]').tap();
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Tubería' });
  await dialog.locator('select#p-OVERLAY').selectOption({ label: 'Usos' });
  await dialog.locator('input#name').fill('Tubería en Usos');
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog).toHaveCount(0);
  const clipped = await layerByName('Tubería en Usos');
  expect(clipped?.features).toEqual([{ type: 'LineString', props: { codigo: 'T1' } }]);

  // Seleccionar por localización: las zonas que cruza la tubería que también tocan Usos
  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  await dialog.locator('input[type="search"]').fill('seleccionar por loc');
  await dialog.locator('button[data-process="selectbylocation"]').tap();
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Zonas' });
  await dialog.locator('select#p-INTERSECT').selectOption({ label: 'Usos' });
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(3);
  await page.evaluate(() => window.editor.setSelection([]));

  // Informe de valores únicos, que se ve en una tabla
  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  await dialog.locator('input[type="search"]').fill('valores únicos');
  await dialog.locator('button[data-process="listuniquevalues"]').tap();
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Zonas' });
  await dialog.locator('[data-param="FIELDS"] input').first().check();
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog.locator('.report tbody tr')).toHaveCount(3);
  await expect(dialog.getByRole('button', { name: 'Descargar CSV' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cerrar' }).first().tap();

  // Eliminar la astilla: sin selección no se puede ejecutar
  await page.locator('map-editor .map-buttons button[aria-label="Procesos"]').tap();
  await dialog.locator('input[type="search"]').fill('');
  await dialog.locator('button[data-process="eliminate"]').tap();
  await dialog.locator('select#p-INPUT').selectOption({ label: 'Zonas' });
  await expect(dialog.getByRole('button', { name: 'Ejecutar' })).toBeDisabled();
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Zonas')!;
    const sliver = window.editor.store.getFeatures(l.id).find((f) => f.properties['nombre'] === 'astilla')!;
    window.editor.setSelection([{ layerId: l.id, featureId: sliver.id }]);
  });
  await expect(dialog.locator('.hint', { hasText: '1 polígono seleccionado' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Ejecutar' }).tap();
  await expect(dialog).toHaveCount(0);
  expect((await layerByName('Zonas'))?.features.map((f) => f.props['nombre'])).toEqual(['Z1', 'Z2']);
  await page.evaluate(() => window.editor.undo());
  expect((await layerByName('Zonas'))?.features.map((f) => f.props['nombre'])).toEqual(['Z1', 'astilla', 'Z2']);
});

test('móvil: filtro de capas con la X dentro del cuadro', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    for (let i = 1; i <= 12; i++) window.editor.createLayer(`Capa ${i} ${i % 3 ? 'red' : 'calles'}`, 'LineString');
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  const input = panel.locator('input[aria-label="Filtrar capas por nombre"]');
  await expect(input).toBeInViewport();
  await input.tap();
  await input.pressSequentially('calles');
  await expect(panel.locator('li')).toHaveCount(4);
  const clear = panel.locator('button[aria-label="Limpiar el filtro"]');
  await expect(clear).toBeInViewport();
  await clear.tap();
  await expect(panel.locator('li')).toHaveCount(12);
});

test('móvil: estilo de las capas según su tipo (color, grosor, trazo y tamaño)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const ids = await page.evaluate(() => ({
    pol: window.editor.createLayer('Parcelas', 'Polygon').id,
    lin: window.editor.createLayer('Calles', 'LineString').id,
    pun: window.editor.createLayer('Hidrantes', 'Point').id,
  }));
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  // Símbolo según el tipo: punto, línea o rectángulo
  const symbols = panel.locator('button[aria-label="Estilo de la capa"]');
  await expect(symbols.nth(0).locator('circle')).toHaveCount(1);
  await expect(symbols.nth(1).locator('path')).toHaveCount(1);
  await expect(symbols.nth(2).locator('rect')).toHaveCount(1);

  // Polígonos (la última de la lista): el editor se desplaza a la vista
  await symbols.nth(2).tap();
  const editor = panel.locator('.style');
  await expect(editor.locator('input[aria-label="Tamaño del punto"]')).toHaveCount(0);
  const contorno = editor.locator('input[aria-label="Grosor del contorno"]');
  await expect(contorno).toBeInViewport();
  await contorno.fill('6');
  await editor.locator('select[aria-label="Trazo"]').selectOption('dotted');
  await expect(symbols.nth(2).locator('rect')).toHaveAttribute('stroke-dasharray', '0 8');

  // Líneas: al abrir otra capa se cierra la anterior
  await symbols.nth(1).tap();
  await expect(panel.locator('.style')).toHaveCount(1);
  await panel.locator('.style select[aria-label="Trazo"]').selectOption('dashed');
  await panel.locator('.style input[aria-label="Opacidad"]').fill('0.5');

  // Puntos
  await symbols.nth(0).tap();
  await panel.locator('.style input[aria-label="Tamaño del punto"]').fill('20');
  await panel.locator('.style input[aria-label="Grosor del borde"]').fill('3');
  await panel.locator('.style button', { hasText: 'Cerrar' }).tap();
  await expect(panel.locator('.style')).toHaveCount(0);

  const res = await page.evaluate(({ pol, lin, pun }) => {
    const map = window.editor.map;
    const st = (id: string) => window.editor.getLayers().find((l) => l.id === id)!.style;
    return {
      pol: st(pol),
      lin: st(lin),
      pun: st(pun),
      dash: map.getPaintProperty(`me-${lin}-line`, 'line-dasharray'),
      radius: JSON.stringify(map.getPaintProperty(`me-${pun}-point`, 'circle-radius')),
    };
  }, ids);
  expect(res.pol).toMatchObject({ lineWidth: 6, lineDash: 'dotted' });
  expect(res.lin).toMatchObject({ lineDash: 'dashed', opacity: 0.5 });
  expect(res.pun).toMatchObject({ pointRadius: 10, pointStrokeWidth: 3 });
  expect(res.dash).toEqual([2, 3]);
  expect(res.radius).toContain('10');
});

test('móvil: interfaz en inglés con el selector de idioma y cambio en caliente', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('#lang').selectOption('en');
  await expect(page.locator('map-editor')).toHaveAttribute('lang', 'en');
  await expect(page.locator('header [data-text=samples]')).toHaveText('Sample data:');
  await page.locator('map-editor button[aria-label="Panels"]').tap();
  const panel = page.locator('me-layer-panel');
  await expect(panel.locator('h3')).toHaveText('Layers');
  await expect(panel.locator('.empty')).toContainText('Drop GeoJSON');
  // Plurales y números con formato inglés
  await page.evaluate(() => {
    const l = window.editor.createLayer('Points', 'Point');
    window.editor.store.transact('x', (tx) => {
      for (let i = 0; i < 1200; i++) tx.add(l.id, { type: 'Point', coordinates: [-3.7 + i * 1e-4, 40.4] }, {});
    });
  });
  await expect(panel.locator('li small').first()).toContainText('Points · 1,200');
  await expect(page.locator('me-toolbar button[aria-label="Validate geometries"]')).toHaveCount(1);
  // Mensajes del núcleo: avisos, motivos de las acciones desactivadas y mapas base
  await page.evaluate(() => window.editor.copySelection());
  await expect(page.locator('map-editor .toast').last()).toContainText('Select the features you want to copy.');
  await page.locator('me-toolbar button[aria-label="Geometry tools"]').tap();
  const menu = page.locator('me-geometry-menu');
  await expect(menu).toContainText('Reverse line');
  await expect(menu).toContainText('Select one or more lines.');
  await menu.locator('button[aria-label="Close the geometry menu"]').tap();
  await page.evaluate(() => window.editor.setBasemap('none'));
  await expect(page.locator('me-basemap-switcher .trigger')).toContainText('No basemap');
  // Se recuerda al recargar y se puede volver al español sin recargar
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await expect(page.locator('#lang')).toHaveValue('en');
  await page.evaluate(() => window.editor.setBasemap('none'));
  await expect(page.locator('me-basemap-switcher .trigger')).toContainText('No basemap');
  await page.locator('#lang').selectOption('es');
  await expect(page.locator('me-toolbar button[aria-label="Validar geometrías"]')).toHaveCount(1);
  await expect(page.locator('me-basemap-switcher .trigger')).toContainText('Sin fondo');
});

test('móvil: validación e instrucciones de las herramientas en inglés, y cambio en caliente', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('#lang').selectOption('en');
  await page.evaluate(async () => {
    const l = window.editor.createLayer('Plots', 'Polygon');
    window.editor.store.transact('x', (tx) => tx.add(l.id, { type: 'Polygon', coordinates: [[[-3.7, 40.4], [-3.69, 40.4], [-3.69, 40.41], [-3.7, 40.41]]] }, {}));
    window.editor.zoomToLayer(l.id);
    await window.editor.validate({ scope: 'all' });
  });
  await page.locator('me-toolbar button[aria-label="Validate geometries"]').tap();
  const issues = page.locator('me-issues-panel');
  await expect(issues).toContainText('Unclosed ring');
  await expect(issues).toContainText('The outline is not closed');
  // Instrucciones de una herramienta en la barra inferior
  await page.evaluate(() => window.editor.setTool('measure'));
  await expect(page.locator('me-edit-actions .hint')).toHaveText('Tap to measure distances; with 3 or more points, also the area');
  // Al volver al español, las incidencias ya calculadas y la instrucción cambian sin volver a validar
  await page.locator('#lang').selectOption('es');
  await expect(issues).toContainText('Anillo sin cerrar');
  await expect(issues).toContainText('El contorno no está cerrado');
  await expect(page.locator('me-edit-actions .hint')).toHaveText('Toca para medir distancias; con 3 o más puntos, también el área');
});

test('móvil: tabla de vértices con selector de parte visible', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const ring = (x: number, s: number) => [[x, 40.4], [x + s, 40.4], [x + s, 40.4 + s], [x, 40.4 + s], [x, 40.4]];
    const l = window.editor.createLayer('Parcela con patios', 'Polygon');
    let id = '';
    window.editor.store.transact('x', (tx) => (id = tx.add(l.id, { type: 'Polygon', coordinates: [ring(-3.7, 0.01), ring(-3.698, 0.002).reverse(), ring(-3.694, 0.002).reverse()] })));
    window.editor.zoomToLayer(l.id);
    window.editor.setSelection([{ layerId: l.id, featureId: id }]);
  });
  await page.locator('me-toolbar button[aria-label="Tabla de vértices"]').tap();
  const picker = page.locator('me-vertex-table select[aria-label="Parte de la geometría"]');
  await expect(picker).toBeInViewport();
  const box = (await picker.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await picker.selectOption('2');
  await expect(page.locator('me-vertex-table tbody tr')).toHaveCount(4);
  await expect(page.locator('me-vertex-table .part-picker')).toContainText('Polygon · 1 anillo exterior · 2 anillos interiores');
});

test('móvil: menú Geometría dentro de la pantalla e Invertir línea', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[1]!.id }]);
  });
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  const menu = page.locator('me-geometry-menu');
  await expect(menu).toBeInViewport({ ratio: 1 });
  const before = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return (window.editor.store.getFeatures(l.id)[1]!.geometry as unknown as { coordinates: number[][] }).coordinates;
  });
  await menu.locator('button[data-command="reverse-line"]').tap();
  await expect(menu).toHaveCount(0);
  const after = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return (window.editor.store.getFeatures(l.id)[1]!.geometry as unknown as { coordinates: number[][] }).coordinates;
  });
  expect(after).toEqual(before.slice().reverse());
});

test('móvil: Continuar línea con toques y el botón Aplicar', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  const toScreen = (x: number, y: number) =>
    page.evaluate(([a, b]) => {
      const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [a!, b!] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
      const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
      const p = window.editor.map.project(c);
      return { x: rect.left + p.x, y: rect.top + p.y };
    }, [x, y]);
  await page.evaluate(() => {
    const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [440200, 4474080] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
    window.editor.map.jumpTo({ center: c, zoom: 16 });
    return new Promise((r) => window.editor.map.once('idle', r));
  });
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  await page.locator('me-geometry-menu button[data-tool="continue-line"]').tap();
  const tap = async (x: number, y: number) => {
    const p = await toScreen(x, y);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(250);
  };
  await tap(440200, 4474150); // toca la línea justo en su extremo final: se elige y empieza
  await expect(page.locator('me-edit-actions')).toContainText('Toca el mapa para añadir vértices');
  await tap(440150, 4474190);
  await page.locator('me-edit-actions button:has-text("Aplicar")').tap();
  const n = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return (window.editor.store.getFeatures(l.id)[0]!.geometry as unknown as { coordinates: number[][] }).coordinates.length;
  });
  expect(n).toBe(4);
});

test('móvil: Dividir línea con un toque y Rotar con el dedo', async ({ page, context }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  const screen = (x: number, y: number) =>
    page.evaluate(([a, b]) => {
      const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [a!, b!] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
      const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
      const p = window.editor.map.project(c);
      return { x: rect.left + p.x, y: rect.top + p.y };
    }, [x, y]);
  await page.evaluate(() => {
    const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [440275, 4474000] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
    window.editor.map.jumpTo({ center: c, zoom: 16.5 });
    return new Promise((r) => window.editor.map.once('idle', r));
  });
  const count = () => page.evaluate(() => window.editor.store.featureCount(window.editor.getLayers()[0]!.id));
  const openTool = async (id: string) => {
    await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
    await page.locator(`me-geometry-menu button[data-tool="${id}"]`).tap();
  };

  await openTool('split-line');
  const p = await screen(440280, 4474000);
  await page.touchscreen.tap(p.x, p.y);
  await expect.poll(count).toBe(4);

  // Rotar la parte nueva arrastrando con el dedo
  await openTool('rotate');
  await expect(page.locator('me-edit-actions')).toContainText('Arrastra en el mapa para rotar');
  const before = await page.evaluate(() => JSON.stringify(window.editor.getSelection()));
  expect(JSON.parse(before)).toHaveLength(2);
  const cdp = await context.newCDPSession(page);
  const touch = (type: string, x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const a = await screen(440340, 4474000);
  const b = await screen(440275, 4474065);
  await touch('touchStart', a.x, a.y);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
    await page.waitForTimeout(25);
  }
  await touch('touchEnd');
  await expect(page.locator('me-edit-actions')).toContainText('Giro');
  await page.locator('me-edit-actions button:has-text("Aplicar")').tap();
  // El mapa no se ha desplazado con el gesto y la selección ha girado
  const moved = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    return window.editor.store.getFeatures(l.id).filter((f) => f.status !== 'original').length;
  });
  expect(moved).toBe(2);
});

test('móvil: Cortar polígono con toques y Unir desde el menú', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="parcelas.zip"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  const screen = (x: number, y: number) =>
    page.evaluate(([a, b]) => {
      const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [a!, b!] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
      const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
      const p = window.editor.map.project(c);
      return { x: rect.left + p.x, y: rect.top + p.y };
    }, [x, y]);
  await page.evaluate(() => {
    const c = (window.mapEditorCore.transformGeometry({ type: 'Point', coordinates: [440050, 4474050] }, 'EPSG:25830', 'EPSG:4326') as unknown as { coordinates: [number, number] }).coordinates;
    window.editor.map.jumpTo({ center: c, zoom: 17 });
    return new Promise((r) => window.editor.map.once('idle', r));
  });
  const count = () => page.evaluate(() => window.editor.store.featureCount(window.editor.getLayers()[0]!.id));
  const tap = async (x: number, y: number) => {
    const p = await screen(x, y);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(700);
  };
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  await page.locator('me-geometry-menu button[data-tool="cut-polygon"]').tap();
  await tap(440030, 4474050);
  await tap(440050, 4473990);
  await tap(440050, 4474110);
  await page.locator('me-edit-actions button:has-text("Aplicar")').tap();
  await expect.poll(count).toBe(3);

  // Volver a unir los dos trozos
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    const refs = window.editor.store.getFeatures(l.id).filter((f) => f.properties['refcat'] === '9872023VH5797S').map((f) => ({ layerId: l.id, featureId: f.id }));
    window.editor.setTool('select');
    window.editor.setSelection(refs);
  });
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  await page.locator('me-geometry-menu button[data-command="merge"]').tap();
  await expect.poll(count).toBe(2);
  const type = await page.evaluate(() => {
    const s = window.editor.getSelection()[0]!;
    return window.editor.store.getFeature(s.layerId, s.featureId)!.geometry!.type;
  });
  expect(type).toBe('Polygon'); // contiguos: vuelven a ser un solo polígono
});

test('móvil: copiar y pegar desde el menú en la misma capa', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  const menuButton = page.locator('me-toolbar button[aria-label="Herramientas de geometría"]');
  await menuButton.tap();
  await page.locator('me-geometry-menu button[data-action="copy"]').tap();
  await menuButton.tap();
  const paste = page.locator('me-geometry-menu button[data-action="paste"]');
  // El menú es largo: «Pegar» se alcanza desplazándolo
  await paste.scrollIntoViewIfNeeded();
  await expect(paste).toBeInViewport();
  await paste.tap();
  await expect(page.locator('me-paste-dialog')).toHaveCount(0); // mismos campos: sin diálogo
  await expect.poll(() => page.evaluate(() => window.editor.store.featureCount(window.editor.getLayers()[0]!.id))).toBe(4);
});

test('móvil: Medir con toques y botón Terminar', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('me-toolbar button[aria-label="Medir distancias y áreas"]').tap();
  const box = (await page.locator('map-editor #map').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (const [dx, dy] of [[-80, 60], [80, 60], [0, -60]]) {
    await page.touchscreen.tap(cx + dx!, cy + dy!);
    await page.waitForTimeout(700);
  }
  const actions = page.locator('me-edit-actions');
  await expect(actions).toContainText('Área');
  await actions.locator('button:has-text("Terminar")').tap();
  await expect(actions.locator('button:has-text("Terminar")')).toHaveCount(0);
  await expect(actions).toContainText('Área');
});

test('móvil: distancia y rumbo del siguiente tramo con los campos de la barra', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    window.editor.createLayer('Trazado', 'LineString');
    window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 17 });
  });
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').tap();
  const box = (await page.locator('map-editor #map').boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  const len = page.locator('me-edit-actions input[aria-label="Distancia del siguiente tramo (m)"]');
  await expect(len).toBeInViewport();
  await len.fill('25,5');
  await page.locator('me-edit-actions input[aria-label="Rumbo (grados desde el norte)"]').fill('180');
  await page.locator('me-edit-actions button[aria-label="Añadir vértice a esa distancia"]').tap();
  const c = await page.evaluate(() => (window.editor as unknown as { tools: Record<string, { coords: number[][] }> }).tools['draw-line']!.coords);
  expect(c).toHaveLength(2);
  const d = await page.evaluate(([a, b]) => (window.mapEditorCore as unknown as { haversine(a: number[], b: number[]): number }).haversine(a!, b!), [c[0]!, c[1]!]);
  expect(d).toBeCloseTo(25.5, 3);
});

test('móvil: añadir un servicio WMS desde el panel de capas', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const caps = readFileSync(new URL('../../../packages/core/test/fixtures/wms-130.xml', import.meta.url), 'utf8');
  await page.context().route('https://wms.ejemplo.test/**', (r) => {
    const isCaps = /GetCapabilities/i.test(r.request().url());
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': isCaps ? 'text/xml' : 'image/png' }, body: isCaps ? caps : Buffer.alloc(0) });
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMS"]').tap();
  const dlg = page.locator('me-wms-dialog');
  await expect(dlg.locator('.dialog')).toBeInViewport({ ratio: 1 });
  await dlg.locator('input[aria-label="URL del servicio WMS"]').fill('https://wms.ejemplo.test/wms');
  await dlg.locator('button:has-text("Conectar")').tap();
  await dlg.locator('input[data-layer="carreteras"]').tap();
  await dlg.locator('button:has-text("Añadir 1 capa")').tap();
  await expect(page.locator('me-layer-panel li[data-raster]')).toContainText('Carreteras');
});

test('móvil: añadir capas → servicio OGC API Features', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const B = 'https://ogc.ejemplo.test/api';
  const json = (body: unknown) => ({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await page.context().route('https://ogc.ejemplo.test/**', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api') return r.fulfill(json({ title: 'Móvil', links: [{ rel: 'data', href: `${B}/collections` }] }));
    if (p === '/api/collections') return r.fulfill(json({ collections: [{ id: 'puntos', title: 'Puntos' }] }));
    return r.fulfill(json({ type: 'FeatureCollection', features: [{ type: 'Feature', id: 1, geometry: { type: 'Point', coordinates: [-3.7, 40.4] }, properties: { a: 1 } }], links: [] }));
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await page.locator('me-layer-panel button[aria-label="Servicio OGC API Features"]').tap();
  const dlg = page.locator('me-ogc-dialog');
  await expect(dlg.locator('.dialog')).toBeInViewport({ ratio: 1 });
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill(B);
  await dlg.locator('button:has-text("Conectar")').tap();
  await dlg.locator('input[data-collection="puntos"]').tap();
  await dlg.locator('button:has-text("Cargar 1 colección")').tap();
  await expect(page.locator('me-layer-panel li').filter({ hasText: 'Puntos' })).toHaveCount(1);
});

test('móvil: con muchas colecciones el diálogo cabe en pantalla y la lista hace scroll hasta el botón de cargar', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const B = 'https://ogc.ejemplo.test/api';
  const json = (body: unknown) => ({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await page.context().route('https://ogc.ejemplo.test/**', (r) => {
    const p = new URL(r.request().url()).pathname;
    if (p === '/api') return r.fulfill(json({ title: 'Servicio grande', links: [{ rel: 'data', href: `${B}/collections` }] }));
    if (p === '/api/collections') return r.fulfill(json({ collections: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, title: `Colección ${i}`, description: 'Una descripción larga que ocupa dos líneas en la pantalla del móvil' })) }));
    return r.fulfill(json({ type: 'FeatureCollection', features: [], links: [] }));
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await page.locator('me-layer-panel button[aria-label="Servicio OGC API Features"]').tap();
  const dlg = page.locator('me-ogc-dialog');
  await dlg.locator('input[aria-label="URL del servicio OGC API Features"]').fill(B);
  await dlg.locator('button:has-text("Conectar")').tap();
  await expect(dlg.locator('input[data-collection]')).toHaveCount(40);
  await expect(dlg.locator('.dialog')).toBeInViewport({ ratio: 1 });
  await expect(dlg.locator('footer button.primary')).toBeInViewport({ ratio: 1 });
  // La última colección se alcanza desplazando la lista con el dedo
  const last = dlg.locator('input[data-collection="c39"]');
  await last.scrollIntoViewIfNeeded();
  await last.tap();
  await expect(dlg.locator('footer button.primary')).toContainText('Cargar 1 colección');
});

test('móvil: con servicios WMS, el panel de capas hace scroll hasta la última capa', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const caps = readFileSync(new URL('../../../packages/core/test/fixtures/wms-130.xml', import.meta.url), 'utf8');
  await page.context().route('https://wms.ejemplo.test/**', (r) => {
    const isCaps = /GetCapabilities/i.test(r.request().url());
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': isCaps ? 'text/xml' : 'image/png' }, body: isCaps ? caps : Buffer.alloc(0) });
  });
  await page.evaluate(() => {
    for (let i = 1; i <= 6; i++) window.editor.createLayer(`Capa ${i}`, 'Point');
  });
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await page.locator('me-layer-panel button[aria-label="Añadir servicio WMS"]').tap();
  const dlg = page.locator('me-wms-dialog');
  await dlg.locator('input[aria-label="URL del servicio WMS"]').fill('https://wms.ejemplo.test/wms');
  await dlg.locator('button:has-text("Conectar")').tap();
  await dlg.locator('input[data-layer="carreteras"]').tap();
  await dlg.locator('button:has-text("Añadir 1 capa")').tap();
  await expect(dlg).toHaveCount(0);

  // Un solo scroll para capas y servicios: con el dedo se llega a la primera capa (la de abajo) y al WMS
  const scroller = page.locator('me-layer-panel .scroll');
  const box = (await scroller.boundingBox())!;
  expect(box.height).toBeGreaterThan(150);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 3000);
  await expect(page.locator('me-layer-panel li[data-raster]')).toBeInViewport();
  await expect(page.locator('me-layer-panel li').filter({ hasText: 'Capa 1' })).toBeInViewport();
});

test('móvil: las capas cargadas se ordenan por tipo (polígonos abajo, puntos arriba)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  // Se cargan en el orden «malo»: puntos, líneas y polígonos
  for (const [sample, n] of [['hidrantes.gpkg', 1], ['red_abastecimiento.geojson', 2], ['parcelas.zip', 3]] as const) {
    await page.tap(`[data-sample="${sample}"]`);
    await page.waitForFunction((n) => window.editor.getLayers().length === n, n);
  }
  const kinds = () => page.evaluate(() => window.editor.getLayers().map((l) => l.geometryKind));
  expect(await kinds()).toEqual(['Polygon', 'LineString', 'Point']);
  // El panel las lista de arriba abajo: puntos, líneas, polígonos
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const names = (await page.locator('me-layer-panel li .name').evaluateAll((els) => els.map((e) => e.getAttribute('title') ?? ''))).map((t) => t.split(' · ')[0]);
  const order = await page.evaluate(() => window.editor.getLayers().map((l) => l.name).reverse());
  expect(names.slice(0, 3)).toEqual(order);
  // Con layer-order="load" se respeta el orden de carga
  await page.evaluate(() => {
    for (const l of window.editor.getLayers()) window.editor.removeLayer(l.id);
    document.querySelector('map-editor')!.setAttribute('layer-order', 'load');
  });
  for (const [sample, n] of [['hidrantes.gpkg', 1], ['parcelas.zip', 2]] as const) {
    await page.tap(`[data-sample="${sample}"]`);
    await page.waitForFunction((n) => window.editor.getLayers().length === n, n);
  }
  expect(await kinds()).toEqual(['Point', 'Polygon']);
});


test('móvil: buscador de lugares (CartoCiudad, NGBE, Nominatim, coordenadas y referencia catastral)', async ({ page }) => {
  const json = (body: unknown) => ({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const calls = { candidates: [] as string[], nominatim: 0 };
  await page.context().route('https://www.cartociudad.es/geocoder/api/geocoder/**', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname.endsWith('/candidates')) {
      const ngbe = u.searchParams.get('no_process') !== 'ngbe';
      calls.candidates.push(ngbe ? 'ngbe' : 'cartociudad');
      return r.fulfill(
        json(
          ngbe
            ? [{ id: '9', type: 'ngbe', address: 'Peña Mayor', muni: 'Nava', province: 'Asturias', lat: 43.3, lng: -5.5 }]
            : [
                { id: '280790529087', type: 'portal', address: 'MAYOR', tip_via: 'CALLE', portalNumber: 5, muni: 'Madrid', province: 'Madrid', poblacion: 'Madrid', postalCode: '28013', lat: 40.4155, lng: -3.7074 },
                { id: '123', type: 'callejero', address: 'CALLE MAYOR', tip_via: 'CALLE', muni: 'Alcalá de Henares', province: 'Madrid', poblacion: 'Alcalá de Henares' },
              ],
        ),
      );
    }
    return r.fulfill(json({ id: '123', type: 'callejero', geom: 'MULTILINESTRING((-3.37 40.48, -3.365 40.482, -3.36 40.483))' }));
  });
  await page.context().route('https://nominatim.openstreetmap.org/**', (r) => {
    calls.nominatim++;
    return r.fulfill(json([{ osm_type: 'way', osm_id: 1, lat: '38.71', lon: '-9.14', name: 'Rua Augusta', addresstype: 'road', display_name: 'Rua Augusta, Lisboa, Portugal', boundingbox: ['38.70', '38.72', '-9.15', '-9.13'] }]));
  });
  await page.context().route('https://ovc.catastro.meh.es/**', (r) =>
    r.fulfill({
      status: 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/xml' },
      body: `<wfs:FeatureCollection xmlns:wfs="http://www.opengis.net/wfs/2.0" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:cp="http://inspire.ec.europa.eu/schemas/cp/4.0"><wfs:member><cp:CadastralParcel>
        <cp:areaValue uom="m2">640</cp:areaValue><cp:geometry><gml:MultiSurface><gml:surfaceMember><gml:Surface><gml:patches><gml:PolygonPatch><gml:exterior><gml:LinearRing>
        <gml:posList>40.4168 -3.7038 40.4168 -3.7030 40.4174 -3.7030 40.4174 -3.7038 40.4168 -3.7038</gml:posList></gml:LinearRing></gml:exterior></gml:PolygonPatch></gml:patches></gml:Surface></gml:surfaceMember></gml:MultiSurface></cp:geometry>
        <cp:label>23</cp:label><cp:nationalCadastralReference>9872023VH5797S</cp:nationalCadastralReference></cp:CadastralParcel></wfs:member></wfs:FeatureCollection>`,
    }),
  );
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  // Capa de puntos con un campo «nombre», para añadir el lugar encontrado
  const layerId = await page.evaluate(() => window.editor.createLayer('Lugares', 'Point', { fields: [{ name: 'nombre', type: 'string' }] }).id);

  const search = page.locator('me-search');
  await search.getByRole('button', { name: 'Buscar un lugar' }).tap();
  const input = search.getByRole('searchbox');
  await expect(input).toBeFocused();
  const vp = page.viewportSize()!.width;
  const box = (await search.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp);

  // Al escribir: CartoCiudad y el NGBE, agrupados; Nominatim no (solo al pulsar Intro)
  await input.fill('calle mayor');
  await expect(search.locator('.group')).toHaveText(['CartoCiudad', 'Nomenclátor (NGBE)']);
  await expect(search.locator('li')).toHaveCount(3);
  await expect(search.locator('li').first()).toContainText('Calle Mayor 5');
  await expect(search.locator('li').first()).toContainText('Portal o punto kilométrico · 28013 Madrid');
  await expect(search).toContainText('Pulsa Intro para buscar también en OpenStreetMap.');
  expect(calls.candidates.sort()).toEqual(['cartociudad', 'ngbe']);
  expect(calls.nominatim).toBe(0);

  // Una calle: se pide su geometría, se dibuja y se encuadra
  await search.locator('li button', { hasText: 'Alcalá de Henares' }).tap();
  await expect(search.locator('.card')).toContainText('Calle Mayor');
  await expect.poll(() => page.evaluate(() => window.editor.getSearchResult()?.geometry?.type)).toBe('MultiLineString');
  await expect.poll(() => page.evaluate(() => window.editor.map.getCenter().lng)).toBeCloseTo(-3.365, 2);

  // Un portal: se añade como punto a la capa activa, con su nombre
  await input.tap();
  await search.locator('li button', { hasText: 'Calle Mayor 5' }).tap();
  await search.getByRole('button', { name: 'Añadir como punto' }).tap();
  const added = await page.evaluate((id) => window.editor.store.getFeatures(id).map((f) => ({ props: f.properties, coords: (f.geometry as GeoJSON.Point).coordinates })), layerId);
  expect(added).toEqual([{ props: { nombre: 'Calle Mayor 5' }, coords: [-3.7074, 40.4155] }]);

  // Intro: también OpenStreetMap
  await input.fill('rua augusta lisboa');
  await input.press('Enter');
  await expect(search.locator('.group', { hasText: 'OpenStreetMap' })).toBeVisible();
  expect(calls.nominatim).toBe(1);

  // Coordenadas UTM: sin consultar servicios; con un solo resultado, Intro va directamente a él
  const before = calls.candidates.length;
  await input.fill('30T 440291 4474254');
  await input.press('Enter');
  await expect(search.locator('.card')).toContainText('UTM 30T 440291 4474254');
  await expect.poll(() => page.evaluate(() => window.editor.getSearchResult()?.point?.map((v) => Math.round(v * 1000) / 1000))).toEqual([-3.704, 40.417]);
  expect(calls.candidates.length).toBe(before);

  // Referencia catastral: se dibuja la parcela y se puede añadir a la capa del Catastro
  await input.fill('9872023VH5797S');
  await input.press('Enter');
  await expect(search.locator('.card')).toContainText('9872023VH5797S');
  await expect.poll(() => page.evaluate(() => window.editor.getSearchResult()?.geometry?.type)).toBe('Polygon');
  await search.getByRole('button', { name: 'Añadir parcela' }).tap();
  await expect.poll(() => page.evaluate(() => window.editor.getLayers().find((l) => l.name === 'Parcelas del Catastro') && window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Parcelas del Catastro')!.id).length)).toBe(1);

  // Quitar del mapa y cerrar
  await search.getByRole('button', { name: 'Quitar del mapa' }).tap();
  expect(await page.evaluate(() => window.editor.getSearchResult())).toBeNull();
  await search.getByRole('button', { name: 'Cerrar el buscador' }).tap();
  await expect(search.getByRole('button', { name: 'Buscar un lugar' })).toBeVisible();
});

/** PNG de 256×256 de un solo color (para simular las teselas de relieve «terrarium») */
function solidPng(r: number, g: number, b: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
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
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // RGB
  const row = Buffer.alloc(1 + 256 * 3);
  for (let i = 0; i < 256; i++) row.set([r, g, b], 1 + i * 3);
  const raw = Buffer.concat(Array.from({ length: 256 }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('móvil: vista 3D con relieve, ajustes y vuelta al mapa plano', async ({ page }) => {
  // Relieve simulado: 650 m en todas partes (terrarium: (R·256 + G + B/256) − 32768)
  const tile = solidPng(130, 138, 0);
  await page.context().route('https://s3.amazonaws.com/elevation-tiles-prod/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: tile, headers: { 'access-control-allow-origin': '*' } }));
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);

  const view = page.locator('me-view3d');
  const toggle = view.getByRole('button', { name: '3D', exact: true });
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.waitForFunction(() => window.editor.is3DView() && window.editor.map.getPitch() > 30, undefined, { timeout: 20_000 });
  await page.waitForFunction(() => !!window.editor.map.getLayer('deck-layer-group-last'));
  const state = await page.evaluate(() => ({ terrain: window.editor.map.getTerrain(), source: !!window.editor.map.getSource('me-terrain') }));
  expect(state.terrain).toMatchObject({ source: 'me-terrain', exaggeration: 1 });
  expect(state.source).toBe(true);
  // Teselas de relieve de 256 (con 512, las texturas del terreno serían de 2048 px y agotan la GPU del móvil)
  expect(await page.evaluate(() => (window.editor.map.getSource('me-terrain') as unknown as { tileSize: number }).tileSize)).toBe(256);
  // Como mucho 2 píxeles por punto en la vista 3D (el Pixel 7 tiene 2,625)
  expect(await page.evaluate(() => window.editor.map.getPixelRatio())).toBe(2);
  // El relieve simulado llega al mapa
  await page.waitForFunction(() => {
    const c = window.editor.map.getCenter();
    const h = window.editor.map.queryTerrainElevation(c);
    return h != null && Math.abs(h - 650) < 1;
  }, undefined, { timeout: 20_000 });

  // Botones dentro de la pantalla
  const vp = page.viewportSize()!;
  const inside = async (loc: ReturnType<typeof page.locator>) => {
    const box = (await loc.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  };
  await inside(toggle);

  // Ajustes: exageración vertical, sin relieve y sin líneas verticales
  const gear = view.getByRole('button', { name: 'Ajustes de la vista 3D' });
  await gear.tap();
  const settings = view.getByRole('group', { name: 'Ajustes de la vista 3D' });
  await expect(settings).toBeVisible();
  await inside(settings);
  const exaggeration = settings.getByLabel('Exageración vertical');
  await exaggeration.fill('2');
  await exaggeration.dispatchEvent('change');
  await page.waitForFunction(() => window.editor.map.getTerrain()?.exaggeration === 2);
  expect(await page.evaluate(() => window.editor.get3DSettings().exaggeration)).toBe(2);
  await settings.getByLabel('Relieve del terreno').tap();
  await page.waitForFunction(() => !window.editor.map.getTerrain());
  await expect(settings).toContainText('la Z se mide desde la cota mínima');
  await settings.getByLabel('Líneas verticales hasta el suelo').tap();
  expect(await page.evaluate(() => window.editor.get3DSettings())).toMatchObject({ terrain: false, dropLines: false, exaggeration: 2 });

  // Volver al mapa plano
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.waitForFunction(() => !window.editor.is3DView() && window.editor.map.getPitch() === 0, undefined, { timeout: 20_000 });
  expect(await page.evaluate(() => ({ terrain: window.editor.map.getTerrain(), deck: !!window.editor.map.getLayer('deck-layer-group-last') }))).toEqual({ terrain: null, deck: false });
  await expect(gear).toBeHidden();
  expect(await page.evaluate(() => window.editor.map.getPixelRatio())).toBeCloseTo(2.625);

  // Si se pierde el contexto WebGL (sin memoria gráfica), vuelve al mapa plano y avisa
  await toggle.tap();
  await page.waitForFunction(() => window.editor.is3DView() && !!window.editor.map.getLayer('deck-layer-group-last'));
  await page.evaluate(() => window.editor.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await page.waitForFunction(() => !window.editor.is3DView());
  await expect(page.locator('map-editor')).toContainText('sin memoria gráfica');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('móvil: tabla con búsqueda, orden por columnas, filtro por la vista, seleccionar filas y calcular campo', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const fields = [
      { name: 'codigo', type: 'string' as const },
      { name: 'material', type: 'string' as const },
      { name: 'diametro', type: 'number' as const },
      { name: 'longitud', type: 'number' as const },
    ];
    const layer = window.editor.createLayer('tuberias', 'LineString', { fields });
    const rows: Array<[string, string, number, number]> = [
      ['T-10', 'PEAD', 110, 0.001],
      ['T-2', 'Fundición', 300, 0.002],
      ['T-3', 'PEAD', 90, 0.003],
      ['T-4', 'PEAD', 160, 0.004],
    ];
    window.editor.store.transact('prueba', (tx) => {
      for (const [codigo, material, diametro, d] of rows) tx.add(layer.id, { type: 'LineString', coordinates: [[-3.7, 40.2], [-3.7 + d, 40.2]] }, { codigo, material, diametro, longitud: null });
    });
  });
  await page.locator('map-editor button', { hasText: 'Tabla' }).tap();
  const table = page.locator('me-attribute-table');
  const vp = page.viewportSize()!.width;
  // Los controles de la cabecera caben en la pantalla
  for (const b of await table.locator('header button, header select, header input').all()) {
    const box = (await b.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp);
  }
  const column = (i: number) => table.locator('tbody tr').evaluateAll((trs, i) => trs.map((tr) => tr.children[i]!.textContent!.trim()), i);

  // Orden: ascendente, descendente y sin orden; el texto en orden natural (T-2 antes que T-10)
  await table.getByRole('button', { name: /^diametro/ }).tap();
  expect(await column(3)).toEqual(['90', '110', '160', '300']);
  await expect(table.locator('th[aria-sort="ascending"]')).toHaveCount(1);
  await table.getByRole('button', { name: /^diametro/ }).tap();
  expect(await column(3)).toEqual(['300', '160', '110', '90']);
  await table.getByRole('button', { name: /^diametro/ }).tap();
  await table.getByRole('button', { name: /^codigo/ }).tap();
  expect(await column(1)).toEqual(['T-2', 'T-3', 'T-4', 'T-10']);

  // Búsqueda sin acentos ni mayúsculas, y borrar la búsqueda
  const search = table.getByRole('searchbox', { name: 'Buscar en la tabla' });
  await search.fill('fundicion');
  expect(await column(1)).toEqual(['T-2']);
  await expect(table.getByRole('status')).toHaveText('1 filas');
  await table.getByRole('button', { name: 'Borrar la búsqueda' }).tap();
  await expect(table.locator('tbody tr')).toHaveCount(4);

  // Calcular la longitud en todas las filas, en un solo paso de deshacer
  await table.getByRole('button', { name: 'Calcular campo' }).tap();
  const calc = table.getByRole('group', { name: 'Dar valor a un campo en varias filas a la vez' });
  await expect(calc).toBeVisible();
  await calc.getByLabel('Campo', { exact: true }).selectOption('longitud');
  await calc.getByLabel('Valor', { exact: true }).selectOption('length');
  await calc.getByLabel('Decimales', { exact: true }).fill('0');
  await calc.getByLabel('Decimales', { exact: true }).dispatchEvent('change');
  await calc.getByLabel('En', { exact: true }).selectOption('rows');
  await calc.getByRole('button', { name: 'Aplicar a 4' }).tap();
  await expect(calc).toBeHidden();
  const lengths = () => page.evaluate(() => window.editor.store.getFeatures(window.editor.getActiveLayerId()!).map((f) => f.properties['longitud']));
  expect(await lengths()).toEqual([85, 170, 255, 340]);
  await page.evaluate(() => window.editor.undo());
  expect(await lengths()).toEqual([null, null, null, null]);

  // Buscar «PEAD», seleccionar esas filas y darles un valor fijo
  await search.fill('pead');
  await table.getByRole('button', { name: 'Seleccionar filas' }).tap();
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(3);
  await table.getByRole('button', { name: 'Calcular campo' }).tap();
  await calc.getByLabel('Campo', { exact: true }).selectOption('material');
  await calc.getByLabel('Valor', { exact: true }).selectOption('value');
  await calc.locator('label', { hasText: 'Nuevo valor' }).locator('input').fill('PE100');
  await calc.locator('label', { hasText: 'Nuevo valor' }).locator('input').dispatchEvent('change');
  await expect(calc.getByLabel('En', { exact: true })).toHaveValue('selected');
  await calc.getByRole('button', { name: 'Aplicar a 3' }).tap();
  expect(await page.evaluate(() => window.editor.store.getFeatures(window.editor.getActiveLayerId()!).map((f) => f.properties['material']))).toEqual(['PE100', 'Fundición', 'PE100', 'PE100']);

  // Filtro «En la vista del mapa»: sigue al mapa
  await table.getByRole('button', { name: 'Borrar la búsqueda' }).tap();
  await table.getByLabel('Filtro').selectOption('extent');
  await page.evaluate(() => void window.editor.map.jumpTo({ center: [2.17, 41.38], zoom: 14 }));
  await expect(table.locator('tbody tr')).toHaveCount(0);
  await page.evaluate(() => void window.editor.map.jumpTo({ center: [-3.7, 40.2], zoom: 14 }));
  await expect(table.locator('tbody tr')).toHaveCount(4);
});

test('móvil: captura en campo con el GPS (punto con sus atributos, promedio y recorrido grabado)', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 40.4, longitude: -3.7, accuracy: 4 });
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => void window.editor.createLayer('Arquetas', 'Point', { fields: [{ name: 'nombre', type: 'string' }] }));
  const gps = page.locator('me-gps');
  const actions = page.locator('me-edit-actions');
  const attrs = page.locator('me-attribute-panel');

  // Encender el GPS: el mapa se centra en la posición y la dibuja con su círculo de precisión
  await gps.getByRole('button', { name: 'GPS', exact: true }).tap();
  await expect(gps.getByRole('button', { name: 'GPS', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForFunction(() => window.editor.getGpsState().status === 'active');
  await page.waitForFunction(() => {
    const c = window.editor.map.getCenter();
    return Math.abs(c.lng + 3.7) < 1e-5 && Math.abs(c.lat - 40.4) < 1e-5 && window.editor.map.getZoom() >= 18;
  });
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-gps-point'] }).length === 1);

  // Estado y ajustes, dentro de la pantalla
  await gps.getByRole('button', { name: 'Estado y ajustes del GPS' }).tap();
  const settings = gps.locator('.settings');
  await expect(settings).toContainText('Precisión ±4 m');
  const box = (await settings.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await gps.getByRole('button', { name: 'Estado y ajustes del GPS' }).tap();

  // Punto en mi posición con la herramienta Punto: se abre su formulario y la barra deja sitio
  await expect(actions.getByRole('button', { name: 'Punto aquí' })).toHaveCount(0);
  await page.locator('me-toolbar button[aria-label="Dibujar punto"]').tap();
  await expect(actions).toContainText('±4 m');
  await actions.getByRole('button', { name: 'Punto aquí' }).tap();
  const points = () => page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers()[0]!.id).map((f) => (f.geometry as unknown as { coordinates: number[] }).coordinates));
  await expect.poll(points).toEqual([[-3.7, 40.4]]);
  await expect(attrs).toBeVisible();
  await expect(page.locator('me-edit-actions')).toHaveCount(0);
  const name = attrs.locator('input[aria-label="nombre"]');
  await expect(name).toBeInViewport();
  await name.fill('A-1');
  await name.press('Enter');
  await name.blur();
  await expect.poll(() => page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.properties['nombre'])).toBe('A-1');
  // Al cerrar el formulario vuelve la barra, sin dejar la herramienta de dibujo
  await attrs.locator('button[aria-label="Cerrar atributos"]').tap();
  await expect(attrs).toHaveCount(0);
  await expect(actions.getByRole('button', { name: 'Punto aquí' })).toBeVisible();
  expect(await page.evaluate(() => window.editor.getTool())).toBe('draw-point');

  // Con promedio: espera a reunir las lecturas y usa su media
  await page.evaluate(() => window.editor.setGpsSettings({ average: 3, askAttributes: false }));
  await actions.getByRole('button', { name: 'Punto aquí' }).tap();
  await expect(actions).toContainText('Promediando 0/3');
  for (const lng of [-3.69, -3.6902, -3.6904]) {
    await context.setGeolocation({ latitude: 40.41, longitude: lng, accuracy: 4 });
    await page.waitForFunction((x) => window.editor.getGpsState().fix?.lngLat[0] === x, lng);
  }
  await expect.poll(async () => (await points()).length).toBe(2);
  const mean = (await points())[1]!;
  expect(mean[0]).toBeCloseTo(-3.6902, 6);
  expect(mean[1]).toBeCloseTo(40.41, 6);
  await expect(attrs).toHaveCount(0);

  // Recorrido: una línea grabando un vértice cada 5 m al moverse; las lecturas con poca precisión no cuentan
  await page.evaluate(() => {
    window.editor.setGpsSettings({ average: 1, minDistance: 5, maxAccuracy: 10, askAttributes: true });
    window.editor.createLayer('Senda', 'LineString');
  });
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').tap();
  await actions.getByRole('button', { name: 'Grabar' }).tap();
  await expect(actions.getByRole('button', { name: 'Pausar' })).toHaveAttribute('aria-pressed', 'true');
  const sketch = () => page.evaluate(() => window.editor.getEditState().sketchVertices);
  await expect.poll(sketch).toBe(1);
  // ~8,5 m al este por paso (a 40,41° de latitud, 0,0001° ≈ 8,5 m); 2 m no basta; ±30 m se descarta
  const steps: Array<[number, number, number]> = [[-3.6903, 4, 2], [-3.69028, 4, 2], [-3.6902, 30, 2], [-3.6901, 30, 2], [-3.6900, 5, 3], [-3.6899, 5, 4]];
  for (const [lng, accuracy, expected] of steps) {
    await context.setGeolocation({ latitude: 40.41, longitude: lng, accuracy });
    await page.waitForFunction(([x, a]) => window.editor.getGpsState().fix?.lngLat[0] === x && window.editor.getGpsState().fix?.accuracy === a, [lng, accuracy]);
    await expect.poll(sketch).toBe(expected);
  }
  // Tramo provisional hasta la posición mientras se graba
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-gps-track'] }).length > 0);
  // Pausar: moverse ya no añade vértices, pero se puede añadir uno a mano
  await actions.getByRole('button', { name: 'Pausar' }).tap();
  await context.setGeolocation({ latitude: 40.41, longitude: -3.6897, accuracy: 4 });
  await page.waitForFunction(() => window.editor.getGpsState().fix?.lngLat[0] === -3.6897);
  expect(await sketch()).toBe(4);
  await actions.getByRole('button', { name: 'Vértice aquí' }).tap();
  await expect.poll(sketch).toBe(5);
  await actions.getByRole('button', { name: 'Grabar' }).tap();
  await actions.getByRole('button', { name: 'Terminar' }).tap();
  // Terminar deja de grabar y abre el formulario de la línea nueva
  await expect.poll(() => page.evaluate(() => window.editor.getGpsState().recording)).toBe(false);
  const line = await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().at(-1)!.id)[0]!.geometry as unknown as { coordinates: number[][] });
  expect(line.coordinates.map((c) => c[0])).toEqual([-3.6904, -3.6903, -3.69, -3.6899, -3.6897]);
  await expect(attrs).toBeVisible();

  // Apagar el GPS quita la posición del mapa
  await gps.getByRole('button', { name: 'GPS', exact: true }).tap();
  await expect.poll(() => page.evaluate(() => window.editor.getGpsState().status)).toBe('off');
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-gps-point'] }).length === 0);
  await expect(actions.getByRole('button', { name: 'Vértice aquí' })).toHaveCount(0);
});

test('móvil: fotos de una entidad (galería, visor, quitar y deshacer, exportar en ZIP y recuperar la sesión)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const layer = window.editor.createLayer('Arquetas', 'Point', { fields: [{ name: 'nombre', type: 'string' }] });
    const id = window.editor.store.transact('prueba', (tx) => tx.add(layer.id, { type: 'Point', coordinates: [-3.7, 40.4] }, { nombre: 'A-1' }));
    window.editor.setSelection([{ layerId: layer.id, featureId: id }]);
  });
  const attrs = page.locator('me-attribute-panel');
  await attrs.locator('button[aria-label="Mostrar atributos"]').tap();
  const photos = attrs.locator('me-feature-photos');
  await expect(photos).toContainText('Fotos (0)');
  await expect(photos.getByText('Cámara')).toBeInViewport();
  await expect(photos.locator('input[capture="environment"]')).toHaveCount(1);

  // Dos fotos desde la galería: se guardan en WebP con nombre de fecha y hora en el campo «fotos»
  await photos.locator('input[multiple]').setInputFiles([
    { name: 'roja.png', mimeType: 'image/png', buffer: solidPng(220, 30, 30) },
    { name: 'verde.png', mimeType: 'image/png', buffer: solidPng(30, 200, 30) },
  ]);
  await expect(photos).toContainText('Fotos (2)');
  await expect(photos.locator('.thumb img')).toHaveCount(2);
  const value = () => page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.properties['fotos'] as string | null);
  expect(await value()).toMatch(/^fotos\/IMG_\d{8}_\d{6}\.webp;fotos\/IMG_\d{8}_\d{6}_2\.webp$/);
  expect(await page.evaluate(async () => (await window.editor.getPhoto((window.editor.store.getFeatures(window.editor.getLayers()[0]!.id)[0]!.properties['fotos'] as string).split(';')[0]!))!.type)).toBe('image/webp');
  expect(await page.evaluate(() => window.editor.getLayers()[0]!.fields.map((f) => f.name))).toEqual(['nombre', 'fotos']);
  // El campo se ve como galería, no como texto
  await expect(attrs.locator('input[aria-label="fotos"]')).toHaveCount(0);

  // Visor a pantalla completa: siguiente, quitar (con confirmación) y cerrar
  await photos.locator('.thumb').first().tap();
  const viewer = photos.getByRole('dialog', { name: 'Visor de fotos' });
  await expect(viewer).toBeVisible();
  await expect(viewer).toContainText('1/2');
  const vb = (await viewer.boundingBox())!;
  expect(vb.width).toBeCloseTo(page.viewportSize()!.width, 0);
  expect(await viewer.locator('.stage img').evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBe(256);
  await viewer.getByRole('button', { name: 'Foto siguiente' }).tap();
  await expect(viewer).toContainText('2/2');
  page.once('dialog', (d) => void d.accept());
  await viewer.getByRole('button', { name: 'Quitar la foto' }).tap();
  await expect(photos).toContainText('Fotos (1)');
  await expect(viewer).toContainText('1/1');
  await viewer.getByRole('button', { name: 'Cerrar el visor' }).tap();
  await expect(viewer).toHaveCount(0);
  // Deshacer devuelve la foto quitada
  await page.evaluate(() => window.editor.undo());
  await expect(photos).toContainText('Fotos (2)');
  await expect(photos.locator('.thumb img')).toHaveCount(2);

  // Una foto grande se reduce a 2048 px de lado mayor
  const addBig = () => page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 4000;
    c.height = 3000;
    c.getContext('2d')!.fillRect(0, 0, 10, 10);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8));
    const ref = window.editor.getSelection()[0]!;
    const [path] = await window.editor.addPhotos(ref, [blob]);
    const stored = (await window.editor.getPhoto(path!))!;
    const bmp = await createImageBitmap(stored);
    return { path, type: stored.type, size: [bmp.width, bmp.height] };
  });
  expect(await addBig()).toMatchObject({ path: expect.stringMatching(/\.webp$/), type: 'image/webp', size: [2048, 1536] });
  await expect(photos).toContainText('Fotos (3)');

  // Resolución y formato a elegir (se recuerdan en el navegador)
  await photos.getByRole('button', { name: 'Resolución y formato de las fotos' }).tap();
  const settings = photos.getByRole('group', { name: 'Resolución y formato de las fotos' });
  await expect(settings).toBeInViewport();
  // Calidad: 85 % por defecto, con un texto que explica cada nivel al desplazar la barra
  const quality = settings.getByRole('slider', { name: 'Calidad' });
  await expect(quality).toHaveValue('0.85');
  await expect(settings).toContainText('85 %');
  await expect(settings.locator('.level')).toContainText('Buena');
  await quality.fill('0.6');
  await expect(settings.locator('.level')).toContainText('Baja');
  await quality.fill('1');
  await expect(settings.locator('.level')).toContainText('WebP sin pérdida');
  await quality.fill('0.92');
  await expect(settings.locator('.level')).toContainText('Alta');
  await expect(settings).toContainText('92 %');
  await settings.locator('select').first().selectOption('1024');
  await settings.locator('select').nth(1).selectOption('jpeg');
  expect(await page.evaluate(() => window.editor.getPhotoSettings())).toEqual({ maxSize: 1024, format: 'jpeg', quality: 0.92 });
  await quality.fill('1');
  await expect(settings.locator('.level')).toContainText('La mejor calidad de JPEG');
  await quality.fill('0.92');
  expect(await addBig()).toMatchObject({ path: expect.stringMatching(/\.jpg$/), type: 'image/jpeg', size: [1024, 768] });
  await expect(photos).toContainText('Fotos (4)');
  // «Original» no reduce ni convierte, y desactiva el formato
  await settings.locator('select').first().selectOption('0');
  await expect(settings.locator('select').nth(1)).toBeDisabled();
  await expect(quality).toBeDisabled();
  expect(await addBig()).toMatchObject({ path: expect.stringMatching(/\.jpg$/), size: [4000, 3000] });
  await photos.getByRole('button', { name: 'Resolución y formato de las fotos' }).tap();
  await expect(photos).toContainText('Fotos (5)');

  // Exportar con las fotos: ZIP con el GeoJSON y la carpeta fotos/
  const names = await page.evaluate(async () => {
    const res = await window.editor.exportLayer(window.editor.getLayers()[0]!.id, { format: 'geojson', photos: true });
    const text = new TextDecoder('latin1').decode(res.data);
    return { file: res.fileName, entries: [...text.matchAll(/(arquetas\.geojson|fotos\/IMG_[\d_]+\.(?:webp|jpg))/gi)].map((m) => m[1]) };
  });
  expect(names.file).toBe('Arquetas.zip');
  expect(new Set(names.entries).size).toBe(6);
  // En el diálogo de exportar aparece la opción, marcada
  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  await page.locator('me-layer-panel li button[aria-label="Descargar capa"]').first().tap();
  await expect(page.locator('me-export-dialog')).toContainText('Incluir las 5 fotos');
  await expect(page.locator('me-export-dialog #photos')).toBeChecked();
  await page.locator('me-export-dialog button', { hasText: 'Cancelar' }).tap();

  // Fotos cargadas con los datos (sueltas o en un ZIP) se ven en sus entidades
  await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const png = new Uint8Array(await (await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))).arrayBuffer());
    const gj = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-3.71, 40.41] }, properties: { fotos: 'DCIM/externa.png' } }] });
    await window.editor.loadFiles([
      { name: 'externas.geojson', data: new TextEncoder().encode(gj) },
      { name: 'DCIM/externa.png', data: png },
    ]);
    const l = window.editor.getLayers().find((x) => x.name === 'externas')!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await page.locator('me-layer-panel button[aria-label="Cerrar capas"]').tap();
  await expect(photos).toContainText('Fotos (1)');
  await expect(photos.locator('.thumb img')).toHaveCount(1);

  // Las fotos siguen en el navegador al recuperar la sesión
  await page.waitForTimeout(2500); // autoguardado (1,5 s después del último cambio)
  await page.reload();
  await page.waitForSelector('body[data-ready=true]');
  await page.locator('map-editor .banner button.primary').tap();
  await page.waitForFunction(() => window.editor.getLayers().length === 2);
  await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Arquetas')!;
    window.editor.setSelection([{ layerId: l.id, featureId: window.editor.store.getFeatures(l.id)[0]!.id }]);
  });
  await attrs.locator('button[aria-label="Mostrar atributos"]').tap();
  await expect(photos.locator('.thumb img')).toHaveCount(5);
  expect(await page.evaluate(() => window.editor.getPhotoSettings())).toEqual({ maxSize: 0, format: 'jpeg', quality: 0.92 });
});

test('móvil: visibilidad por escala de una capa y de sus etiquetas', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => window.editor.zoomToLayer(window.editor.getLayers()[0]!.id));
  await page.waitForFunction(() => !window.editor.map.isMoving());
  const drawn = (kind = 'line') =>
    page.evaluate(async (kind) => {
      await new Promise((r) => (window.editor.map.loaded() ? r(null) : window.editor.map.once('idle', r)));
      const id = `me-${window.editor.getLayers()[0]!.id}-${kind}`;
      return window.editor.map.queryRenderedFeatures({ layers: [id] }).length;
    }, kind);
  await expect.poll(() => drawn()).toBeGreaterThan(0);
  const scale = await page.evaluate(() => window.editor.getScale());
  // En el móvil la escala se ve (sin candado: el bloqueo es solo de escritorio)
  const shown = page.locator('me-scale .scale');
  await expect(shown).toBeVisible();
  await expect(shown).toHaveText(/^1:[\d.\u00a0 ]+$/);
  await expect(page.locator('me-scale button.lock')).toHaveCount(0);

  await page.locator('map-editor button[aria-label="Paneles"]').tap();
  const panel = page.locator('me-layer-panel');
  await panel.locator('button.symbol').tap();
  await panel.locator('summary', { hasText: 'Visibilidad por escala' }).tap();
  const status = panel.locator('details.scale p.status').first();
  await expect(status).toContainText('la capa se ve');

  // Más alejada: la mitad de la escala actual → la capa se oculta y la lista lo indica
  const far = panel.locator('input.minScale');
  await far.fill(`1:${Math.round(scale / 2)}`);
  await far.press('Enter');
  await expect.poll(() => page.evaluate(() => window.editor.getLayers()[0]!.style.minScale)).toBe(Math.round(scale / 2));
  await expect(status).toContainText('la capa no se ve');
  await expect.poll(() => drawn()).toBe(0);
  const badge = panel.locator('button.out-of-scale');
  await expect(badge).toBeVisible();
  // El panel no se desborda a lo ancho en el móvil
  expect(await panel.locator('.style').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  // Ir a verla: se acerca hasta su escala
  await badge.tap();
  await expect(badge).toHaveCount(0, { timeout: 5_000 });
  await expect.poll(() => drawn()).toBeGreaterThan(0);
  await expect(status).toContainText('la capa se ve');

  // Más cercana con «Actual» → se oculta al acercarse más; vacío = sin límite
  await panel.locator('details.scale button.use-current').nth(1).tap();
  const closest = await page.evaluate(() => window.editor.getLayers()[0]!.style.maxScale!);
  expect(closest).toBeGreaterThan(0);
  await page.evaluate((s) => window.editor.zoomToScale(s / 3), closest);
  await expect(badge).toBeVisible();
  await expect.poll(() => drawn()).toBe(0);
  await panel.locator('input.maxScale').fill('');
  await panel.locator('input.maxScale').press('Enter');
  await expect(badge).toHaveCount(0);
  await expect.poll(() => drawn()).toBeGreaterThan(0);
  await far.fill('');
  await far.press('Enter');
  expect(await page.evaluate(() => window.editor.getLayers()[0]!.style)).not.toHaveProperty('minScale', expect.any(Number));

  // Etiquetas solo de cerca: la capa se ve, pero las etiquetas no
  await panel.getByRole('tab', { name: 'Etiquetas' }).tap();
  await panel.locator('select[aria-label="Insertar campo…"]').selectOption('material');
  await expect.poll(() => drawn('label-line'), { timeout: 10_000 }).toBeGreaterThan(0);
  const now = await page.evaluate(() => window.editor.getScale());
  await panel.locator('summary', { hasText: 'Visibilidad de las etiquetas por escala' }).tap();
  const labelFar = panel.locator('details.scale input.minScale');
  await labelFar.fill(String(Math.round(now / 4)));
  await labelFar.press('Enter');
  await expect(panel.locator('details.scale p.status').first()).toContainText('las etiquetas no se ven');
  expect(await page.evaluate(() => window.editor.getLayers()[0]!.style.label?.minScale)).toBe(Math.round(now / 4));
  await expect.poll(() => drawn('label-line')).toBe(0);
  expect(await drawn()).toBeGreaterThan(0);
  await expect(panel.locator('button.out-of-scale')).toHaveCount(0);
  // Acercarse sobre una tubería
  await page.evaluate((s) => {
    const ed = window.editor;
    const f = ed.store.getFeatures(ed.getLayers()[0]!.id)[0]!;
    const c = (f.geometry as { coordinates: number[][] }).coordinates;
    const mid = c[Math.floor(c.length / 2)]!;
    ed.map.jumpTo({ center: [mid[0]!, mid[1]!] });
    ed.zoomToScale(s);
  }, Math.round(now / 5));
  await expect(panel.locator('details.scale p.status').first()).toContainText('las etiquetas se ven');
  await expect.poll(() => drawn('label-line'), { timeout: 10_000 }).toBeGreaterThan(0);
});

test('móvil: herramientas CAD con toques (rectángulo con ancho escrito y dibujo ortogonal) sin desbordar la barra', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    window.editor.createLayer('Lindes', 'LineString');
    window.editor.createLayer('Parcelas', 'Polygon');
    window.editor.map.fitBounds([...ll(-10, -10), ...ll(110, 110)] as [number, number, number, number], { padding: 20, animate: false });
  });
  const screen = (x: number, y: number) =>
    page.evaluate(([x, y]) => {
      const k = 1 / Math.cos((40.4 * Math.PI) / 180);
      const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
      const c = window.mapEditorCore.fromMercator([ox! + x! * k, oy! + y! * k]) as [number, number];
      const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
      const p = window.editor.map.project(c);
      return { x: rect.left + p.x, y: rect.top + p.y };
    }, [x, y]);
  const tap = async (x: number, y: number) => {
    const p = await screen(x, y);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(200);
  };
  const local = (name: string) =>
    page.evaluate((name) => {
      const k = 1 / Math.cos((40.4 * Math.PI) / 180);
      const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
      const l = window.editor.getLayers().find((x) => x.name === name)!;
      const g = window.editor.store.getFeatures(l.id)[0]?.geometry as unknown as { coordinates: unknown } | undefined;
      const flat = (g ? (name === 'Parcelas' ? (g.coordinates as number[][][])[0]! : (g.coordinates as number[][])) : []) as Array<[number, number]>;
      return flat.map((c) => {
        const [x, y] = window.mapEditorCore.toMercator(c);
        return [Math.round((x! - ox!) / k) + 0, Math.round((y! - oy!) / k) + 0];
      });
    }, name);
  const fits = () =>
    page.locator('me-edit-actions .bar').evaluate((b) => {
      const r = b.getBoundingClientRect();
      return b.scrollWidth <= b.clientWidth + 1 && r.left >= 0 && r.right <= window.innerWidth + 1;
    });

  // Rectángulo: dos vértices de un lado, ancho escrito y toque en el lado
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  await page.locator('me-geometry-menu button[data-tool="draw-rectangle"]').tap();
  await tap(0, 0);
  await tap(60, 0);
  const width = page.locator('me-edit-actions input[data-input="width"]');
  await expect(width).toBeVisible();
  expect(await fits()).toBe(true);
  await width.fill('30');
  await width.press('Enter');
  await tap(30, 20);
  await expect.poll(async () => (await local('Parcelas')).slice(0, 4)).toEqual([[0, 0], [60, 0], [60, 30], [0, 30]]);

  // Dibujo de una línea con el botón 90°
  await page.evaluate(() => window.editor.setActiveLayer(window.editor.getLayers().find((l) => l.name === 'Lindes')!.id));
  await page.locator('me-toolbar button[aria-label="Dibujar línea"]').tap();
  await tap(0, 60);
  await tap(50, 60);
  const ortho = page.locator('me-edit-actions button.ortho');
  await expect(ortho).toBeVisible();
  expect(await fits()).toBe(true);
  await ortho.tap();
  await expect(ortho).toHaveAttribute('aria-pressed', 'true');
  await tap(56, 90);
  await page.locator('me-edit-actions button', { hasText: 'Terminar' }).tap();
  await expect.poll(async () => (await local('Lindes')).length).toBe(3);
  const c = await local('Lindes');
  expect(Math.abs(c[2]![0]! - 50)).toBeLessThanOrEqual(1);
});

test('móvil: topología (pestaña de reglas sin desbordar y «Borrar vértice» quita el nodo en las dos parcelas)', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const a = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const l = window.editor.createLayer('Parcelas', 'Polygon');
    const ring = (pts: number[][]) => [pts.map(([x, y]) => ll(x!, y!))];
    const refs = window.editor.applyEdit({
      label: 'prueba',
      add: [
        { layerId: l.id, geometry: { type: 'Polygon', coordinates: ring([[0, 0], [50, 0], [50, 25], [50, 50], [0, 50], [0, 0]]) }, properties: {} },
        { layerId: l.id, geometry: { type: 'Polygon', coordinates: ring([[50, 0], [100, 0], [100, 50], [50, 50], [50, 25], [50, 0]]) }, properties: {} },
      ],
    });
    window.editor.map.fitBounds([...ll(-10, -10), ...ll(110, 110)] as [number, number, number, number], { padding: 20, animate: false });
    return refs[0]!;
  });
  const counts = () =>
    page.evaluate(() => {
      const l = window.editor.getLayers()[0]!;
      return window.editor.store.getFeatures(l.id).map((f) => (f.geometry as unknown as { coordinates: number[][][] }).coordinates[0]!.length);
    });

  // Pestaña «Topología» del diálogo de snapping
  await page.locator('me-toolbar button[aria-label="Configurar snapping"]').tap();
  const dlg = page.locator('me-snap-settings');
  await dlg.locator('button[data-tab="topology"]').tap();
  await expect(dlg.locator('#topo-en')).toBeChecked();
  await expect(dlg.locator('input[aria-label="Parcelas ↔ Parcelas"]')).toBeChecked();
  // Sin desbordar: las tablas se desplazan dentro de su recuadro, no el diálogo entero (en las dos pestañas)
  const fits = () => dlg.locator('.dialog').evaluate((d) => d.getBoundingClientRect().right <= window.innerWidth + 1 && d.scrollWidth <= d.clientWidth + 1);
  expect(await fits()).toBe(true);
  await dlg.locator('button[data-tab="snap"]').tap();
  expect(await fits()).toBe(true);
  await dlg.locator('button[aria-label="Cerrar"]').tap();

  // Tocar el vértice compartido (50, 25) y borrarlo con el botón
  await page.evaluate((r) => window.editor.setSelection([r]), a);
  await page.waitForFunction(() => window.editor.map.queryRenderedFeatures({ layers: ['me-overlay-vertex'] }).length > 0);
  const p = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const c = window.mapEditorCore.fromMercator([ox! + 50 * k, oy! + 25 * k]) as [number, number];
    const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
    const q = window.editor.map.project(c);
    return { x: rect.left + q.x, y: rect.top + q.y };
  });
  // Con «Mover juntos los vértices compartidos» desmarcado, el borrado solo afecta a la seleccionada
  const link = page.locator('me-edit-actions input[data-input="linkShared"]');
  await expect(link).toBeChecked();
  const bar = page.locator('me-edit-actions .bar');
  expect(await bar.evaluate((b) => b.getBoundingClientRect().right <= window.innerWidth + 1 && b.getBoundingClientRect().left >= -1)).toBe(true);
  // Encima del panel de atributos, sin taparlo
  const attrTop = await page.locator('me-attribute-panel').evaluate((a) => a.getBoundingClientRect().top);
  expect(await bar.evaluate((b) => b.getBoundingClientRect().bottom)).toBeLessThanOrEqual(attrTop + 1);
  await link.tap();
  await expect(link).not.toBeChecked();
  await page.touchscreen.tap(p.x, p.y);
  await page.locator('me-edit-actions button', { hasText: 'Borrar vértice' }).tap();
  await expect.poll(counts).toEqual([5, 6]);
  await page.evaluate(() => window.editor.undo());
  await expect.poll(counts).toEqual([6, 6]);

  await link.tap();
  await expect(link).toBeChecked();
  await page.touchscreen.tap(p.x, p.y);
  await page.locator('me-edit-actions button', { hasText: 'Borrar vértice' }).tap();
  await expect.poll(counts).toEqual([5, 5]);
});

test('móvil: extremo suelto de un muro contra un edificio, con el arreglo y la distancia en los ajustes sin desbordar', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(async () => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const muros = window.editor.createLayer('Muros', 'LineString');
    const edificios = window.editor.createLayer('Edificios', 'Polygon');
    window.editor.applyEdit({
      label: 'prueba',
      add: [
        { layerId: muros.id, geometry: { type: 'LineString', coordinates: [ll(-10, 5), ll(-0.5, 5)] }, properties: {} },
        { layerId: edificios.id, geometry: { type: 'Polygon', coordinates: [[ll(0, 0), ll(10, 0), ll(10, 10), ll(0, 10), ll(0, 0)]] }, properties: {} },
      ],
    });
    window.editor.setSelection([]);
    window.editor.setTopologyConfig({ rules: { [muros.id]: ['self', edificios.id] } });
    window.editor.map.fitBounds([...ll(-12, -2), ...ll(12, 12)] as [number, number, number, number], { padding: 20, animate: false });
    await window.editor.validate({ scope: 'all' });
  });
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').tap();
  const panel = page.locator('me-issues-panel');
  const item = panel.locator('section[data-rule="dangle"] li');
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('se queda a 0,5 m');
  const fix = item.locator('button:has-text("Arreglar")');
  await expect(fix).toBeInViewport();
  await fix.tap();
  await expect(panel.locator('section[data-rule="dangle"]')).toHaveCount(0);
  const end = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const l = window.editor.getLayers().find((x) => x.name === 'Muros')!;
    const c = (window.editor.store.getFeatures(l.id)[0]!.geometry as GeoJSON.LineString).coordinates[1]!;
    return Math.round(((window.mapEditorCore.toMercator(c)[0]! - ox!) / k) * 1000) / 1000 + 0;
  });
  expect(end).toBe(0);

  // La distancia de extremo suelto, en los ajustes de la validación, dentro de la pantalla
  await panel.locator('button[aria-label="Configurar la validación"]').tap();
  const dlg = page.locator('me-validation-settings');
  const input = dlg.locator('#dangleDistance');
  await input.scrollIntoViewIfNeeded();
  await expect(input).toHaveValue('1');
  await expect(input).toBeInViewport();
  const box = (await input.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('móvil: dibujar con toques un apoyo sobre el tendido crea el vértice en la línea', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  const target = await page.evaluate(() => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const tendido = window.editor.createLayer('Tendido', 'LineString');
    const apoyos = window.editor.createLayer('Apoyos', 'Point');
    window.editor.applyEdit({ label: 'prueba', add: [{ layerId: tendido.id, geometry: { type: 'LineString', coordinates: [ll(0, 50), ll(100, 50)] }, properties: {} }] });
    window.editor.setSelection([]);
    window.editor.setTopologyConfig({ rules: { [apoyos.id]: ['self', tendido.id] } });
    window.editor.setActiveLayer(apoyos.id);
    window.editor.map.fitBounds([...ll(-10, 0), ...ll(110, 100)] as [number, number, number, number], { padding: 20, animate: false });
    const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
    const q = window.editor.map.project(ll(40, 50) as [number, number]);
    return { x: rect.left + q.x, y: rect.top + q.y };
  });
  await page.locator('me-toolbar button[aria-label="Dibujar punto"]').tap();
  const nodes = page.locator('me-edit-actions input[data-input="nodeCrossings"]');
  await expect(nodes).toBeChecked();
  await expect(nodes).toBeInViewport();
  await page.touchscreen.tap(target.x, target.y + 3); // un poco al lado: el ajuste lo lleva a la línea
  const count = () =>
    page.evaluate(() => {
      const l = window.editor.getLayers().find((x) => x.name === 'Tendido')!;
      return (window.editor.store.getFeatures(l.id)[0]!.geometry as GeoJSON.LineString).coordinates.length;
    });
  await expect.poll(count).toBe(3);
});

test('móvil: menú de selección junto a «Seleccionar» (dentro de la pantalla), red conectada y añadir a la selección', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.tap('[data-sample="red_abastecimiento.geojson"]');
  await page.waitForFunction(() => window.editor.getLayers().length === 1);
  await page.evaluate(() => window.editor.setSelection([]));
  const caret = page.locator('me-toolbar button[aria-label="Opciones de selección"]');
  await expect(caret).toBeInViewport({ ratio: 1 });
  await caret.tap();
  const menu = page.locator('me-selection-menu');
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.locator('button[data-action="connected"]').tap();
  await expect(menu).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.editor.getTool())).toBe('select-network');
  // Tocar la última tubería (en el centro de su tramo) selecciona las tres
  const p = await page.evaluate(() => {
    const l = window.editor.getLayers()[0]!;
    const c = (window.editor.store.getFeatures(l.id)[2]!.geometry as GeoJSON.LineString).coordinates;
    const rect = document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect();
    const q = window.editor.map.project([(c[0]![0]! + c[1]![0]!) / 2, (c[0]![1]! + c[1]![1]!) / 2]);
    return { x: rect.left + q.x, y: rect.top + q.y };
  });
  await page.touchscreen.tap(p.x, p.y);
  await expect.poll(() => page.evaluate(() => window.editor.getSelection().length)).toBe(3);

  // «Añadir a la selección» desde el menú: el botón de la herramienta cambia de icono
  await caret.tap();
  await menu.locator('button[data-action="additive"]').tap();
  await expect.poll(() => page.evaluate(() => window.editor.isAdditiveSelection())).toBe(true);
  await caret.tap();
  await expect(menu.locator('button[data-action="additive"]')).toHaveAttribute('aria-checked', 'true');
  // Tocar el mapa cierra el menú
  const box = (await page.locator('map-editor #map').boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await expect(menu).toHaveCount(0);
});

test('móvil: un solape entre parcelas se arregla eligiendo con toques la parcela, con las opciones dentro de la pantalla', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(async () => {
    const k = 1 / Math.cos((40.4 * Math.PI) / 180);
    const [ox, oy] = window.mapEditorCore.toMercator([-3.7, 40.4]);
    const ll = (x: number, y: number) => window.mapEditorCore.fromMercator([ox! + x * k, oy! + y * k]);
    const rect = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'Polygon' as const, coordinates: [[ll(x0, y0), ll(x1, y0), ll(x1, y1), ll(x0, y1), ll(x0, y0)]] });
    const parcelas = window.editor.createLayer('Parcelas con un nombre largo de catastro', 'Polygon');
    window.editor.applyEdit({
      label: 'prueba',
      add: [
        { layerId: parcelas.id, geometry: rect(0, 0, 10, 10), properties: {} },
        { layerId: parcelas.id, geometry: rect(9, 0, 20, 10), properties: {} },
      ],
    });
    window.editor.setSelection([]);
    window.editor.map.fitBounds([...ll(-2, -2), ...ll(22, 12)] as [number, number, number, number], { padding: 20, animate: false });
    await window.editor.validate({ scope: 'all' });
  });
  await page.locator('me-toolbar button[aria-label="Validar geometrías"]').tap();
  const panel = page.locator('me-issues-panel');
  const group = panel.locator('section[data-rule="polygon-overlap"]');
  await expect(group.locator('li')).toHaveCount(1);
  await expect(group.locator('.group-head strong')).toContainText('Solape entre polígonos !');
  await group.locator('button:has-text("Arreglar…")').tap();
  const options = group.locator('.choices button');
  await expect(options).toHaveCount(2);
  const width = page.viewportSize()!.width;
  for (const o of await options.all()) {
    await o.scrollIntoViewIfNeeded();
    await expect(o).toBeInViewport();
    const box = (await o.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
  // Se la queda la primera parcela: la segunda pierde el metro que pisaba
  await options.nth(0).tap();
  await expect(group).toHaveCount(0);
  const areas = await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name.startsWith('Parcelas'))!.id).map((f) => Math.round(window.mapEditorCore.areaM2(f.geometry!))));
  expect(areas).toEqual([100, 100]);
});

test('móvil: Recortar de la imagen con toques, «Quitar zona» y el botón Aplicar', async ({ page }) => {
  // Sin teselas del mapa base: el primer toque espera a que el mapa termine de cargarlas
  await page.context().route('**/tile.openstreetmap.org/**', (r) => r.abort());
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    window.editor.createLayer('Edificios', 'Polygon');
    window.editor.map.jumpTo({ center: [-3.7, 40.4], zoom: 18 });
    // Recortador falso: cuadrado de 60 px alrededor del primer punto de dentro; lo que queda a la derecha de un punto de fuera se quita
    window.editor.setSegmenter({
      prepare: async (img) => ({
        segment: async (pts) => {
          const data = new Uint8Array(img.width * img.height);
          const c = pts.find((p) => p.positive)!;
          const cut = Math.min(...pts.filter((p) => !p.positive).map((p) => p.x), Infinity);
          for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (Math.abs(x - c.x) <= 60 && Math.abs(y - c.y) <= 60 && x < cut) data[y * img.width + x] = 1;
          return { width: img.width, height: img.height, data };
        },
      }),
    });
    return new Promise((r) => window.editor.map.once('idle', r));
  });
  const rect = await page.evaluate(() => document.querySelector('map-editor')!.shadowRoot!.querySelector('#map')!.getBoundingClientRect().toJSON() as DOMRect);
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  await page.locator('me-toolbar button[aria-label="Herramientas de geometría"]').tap();
  const item = page.locator('me-geometry-menu button[data-tool="segment"]');
  // Es la última del menú: hay que desplazarlo
  await item.scrollIntoViewIfNeeded();
  await expect(item).toBeInViewport();
  await item.tap();
  const bar = page.locator('me-edit-actions');
  await page.touchscreen.tap(cx, cy);
  // El primer toque espera a que el mapa termine de cargar (hasta 8 s si las teselas del fondo no llegan)
  await expect(bar.locator('button:has-text("Aplicar")')).toBeVisible({ timeout: 20_000 });
  // «Quitar zona» y un toque a la derecha: el contorno se acorta
  const negative = bar.locator('input[data-input="negative"]');
  await expect(negative).toBeInViewport();
  await negative.tap();
  await page.touchscreen.tap(cx + 20, cy);
  await expect.poll(() => page.evaluate(() => window.editor.getEditState().sketchVertices)).toBe(2);
  await expect(bar.locator('button:has-text("Aplicar")')).toBeVisible();
  await bar.locator('button:has-text("Aplicar")').tap();
  const width = await page.evaluate(() => {
    const l = window.editor.getLayers().find((x) => x.name === 'Edificios')!;
    const f = window.editor.store.getFeatures(l.id)[0]!;
    const xs = (f.geometry as unknown as { coordinates: number[][][] }).coordinates[0]!.map((p) => window.editor.map.project(p as [number, number]).x);
    return { min: Math.min(...xs), max: Math.max(...xs) };
  });
  // Termina antes del punto de fuera (en píxeles de pantalla, relativos al mapa)
  expect(width.max).toBeLessThan(rect.width / 2 + 21);
  expect(width.min).toBeLessThan(rect.width / 2);
});
