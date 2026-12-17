import { readFileSync } from 'node:fs';
import { devices, expect, test, type Page, type Route } from '@playwright/test';

/**
 * Asistente IA contra un proveedor simulado (compatible con OpenAI, en https://ai.test/v1): cada
 * petición al chat recibe el siguiente turno de la lista, en streaming (SSE).
 */

/** `delay`: milisegundos que «piensa» el modelo antes de responder. */
type Turn = { text?: string; tools?: Array<{ name: string; args: Record<string, unknown> }>; delay?: number; usage?: { prompt_tokens: number; completion_tokens: number } };

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

async function mockProvider(page: Page, turns: Turn[]) {
  const requests: Array<{ messages: Array<{ role: string; content: string | null }> }> = [];
  await page.context().route('https://ai.test/v1/**', async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.url().endsWith('/models')) return route.fulfill({ headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ data: [{ id: 'modelo-prueba', supported_parameters: ['tools'] }, { id: 'otro' }] }) });
    requests.push(req.postDataJSON() as (typeof requests)[number]);
    const turn = turns.shift() ?? { text: '¿Algo más?' };
    if (turn.delay) await new Promise((r) => setTimeout(r, turn.delay));
    const chunks: unknown[] = [];
    if (turn.text) chunks.push({ choices: [{ delta: { content: turn.text } }] });
    turn.tools?.forEach((t, i) => chunks.push({ choices: [{ delta: { tool_calls: [{ index: i, id: `call_${requests.length}_${i}`, function: { name: t.name, arguments: JSON.stringify(t.args) } }] } }] }));
    chunks.push({ choices: [{ delta: {}, finish_reason: turn.tools ? 'tool_calls' : 'stop' }] });
    if (turn.usage) chunks.push({ choices: [], usage: turn.usage });
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    return route.fulfill({ headers: { ...cors, 'Content-Type': 'text/event-stream' }, body });
  });
  return requests;
}

/** Capa de prueba con tres parcelas (la tercera, grande). */
async function seed(page: Page) {
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const layer = window.editor.createLayer('Parcelas', 'Polygon', { fields: [{ name: 'uso', type: 'string' }] });
    const sq = (x: number, s: number) => ({ type: 'Polygon' as const, coordinates: [[[x, 40], [x + s, 40], [x + s, 40 + s], [x, 40 + s], [x, 40]]] });
    window.editor.store.transact('prueba', (tx) => {
      tx.add(layer.id, sq(-3.7, 0.0001), { uso: 'urbano' });
      tx.add(layer.id, sq(-3.699, 0.0001), { uso: 'urbano' });
      tx.add(layer.id, sq(-3.698, 0.001), { uso: 'rústico' });
    });
  });
}

/** Configura el proveedor simulado desde el diálogo del asistente. */
async function configure(page: Page, tap = false) {
  const click = (l: ReturnType<Page['locator']>) => (tap ? l.tap() : l.click());
  await click(page.locator('map-editor button.assistant-toggle'));
  const panel = page.locator('me-assistant');
  await expect(panel.locator('#ai-provider')).toBeVisible();
  await panel.locator('#ai-provider').selectOption('custom');
  await panel.locator('#ai-url').fill('https://ai.test/v1');
  await panel.locator('#ai-key').fill('clave-secreta');
  await click(panel.getByRole('button', { name: 'Ver modelos' }));
  await panel.locator('select#ai-model').selectOption('modelo-prueba');
  await click(panel.getByRole('button', { name: 'Guardar' }));
  await expect(panel.locator('textarea')).toBeVisible();
  // La clave se guarda en este navegador
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('map-editor:assistant')!).settings)).toMatchObject({ provider: 'custom', model: 'modelo-prueba', apiKey: 'clave-secreta' });
}

test('Asistente: configura un proveedor, ejecuta herramientas y responde', async ({ page }) => {
  const requests = await mockProvider(page, [
    { tools: [{ name: 'get_map_state', args: {} }], usage: { prompt_tokens: 3000, completion_tokens: 20 } },
    { text: 'Selecciono las grandes.', tools: [{ name: 'select_features', args: { layer: 'Parcelas', where: [{ field: '$area', op: '>', value: '5000' }] } }], usage: { prompt_tokens: 3400, completion_tokens: 60 } },
    { text: 'He seleccionado 1 parcela.', usage: { prompt_tokens: 3500, completion_tokens: 12 } },
  ]);
  await seed(page);
  await configure(page);
  const panel = page.locator('me-assistant');
  await panel.locator('textarea').fill('Selecciona las parcelas de más de media hectárea');
  await panel.locator('textarea').press('Enter');
  await expect(panel.locator('.msg.assistant').last()).toHaveText('He seleccionado 1 parcela.');
  await expect(panel.locator('.tool.done')).toHaveCount(2);
  await expect(panel.locator('.tool[data-tool=select_features] .summary')).toContainText('1 seleccionada');
  expect(await page.evaluate(() => window.editor.getSelection().length)).toBe(1);
  // Al terminar: tiempo, tokens sumados de las tres llamadas y número de llamadas
  await expect(panel.locator('.usage')).toHaveText(/^\d+(,\d)? s · 9992 tokens \(9900 de entrada, 92 de salida\) · 3 llamadas al modelo$/);
  expect((requests[0] as unknown as { stream_options?: unknown }).stream_options).toEqual({ include_usage: true });
  // El modelo recibe el resultado de cada herramienta y su clave
  expect(requests).toHaveLength(3);
  const toolMsg = requests[1]!.messages.find((m) => m.role === 'tool')!;
  expect(JSON.parse(toolMsg.content!).layers[0].name).toBe('Parcelas');
  expect(requests[0]!.messages[0]!.role).toBe('system');

  // Cerrar y abrir conserva la conversación
  await panel.getByRole('button', { name: 'Cerrar' }).click();
  await expect(panel).toBeHidden();
  await page.locator('map-editor button.assistant-toggle').click();
  await expect(panel.locator('.msg.user')).toHaveText('Selecciona las parcelas de más de media hectárea');
  // Conversación nueva
  await panel.getByRole('button', { name: 'Conversación nueva' }).click();
  await expect(panel.locator('.msg')).toHaveCount(0);
});

test('Asistente: los borrados piden confirmación y se deshacen', async ({ page }) => {
  await mockProvider(page, [
    { tools: [{ name: 'delete_features', args: { layer: 'Parcelas', where: [{ field: 'uso', op: '=', value: 'urbano' }] } }] },
    { text: 'Cancelado, no borro nada.' },
    { tools: [{ name: 'delete_features', args: { layer: 'Parcelas', where: [{ field: 'uso', op: '=', value: 'urbano' }] } }] },
    { text: 'Borradas.' },
  ]);
  await seed(page);
  await configure(page);
  const panel = page.locator('me-assistant');
  const count = () => page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers()[0]!.id).filter((f) => f.status !== 'deleted').length);
  await panel.locator('textarea').fill('Borra las urbanas');
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(panel.locator('.tool.pending')).toContainText('Va a borrar 2 entidades de «Parcelas»');
  await panel.locator('.tool.pending').getByRole('button', { name: 'Cancelar' }).click();
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Cancelado, no borro nada.');
  expect(await count()).toBe(3);

  await panel.locator('textarea').fill('Sí, bórralas');
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await panel.locator('.tool.pending').getByRole('button', { name: 'Aplicar' }).click();
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Borradas.');
  expect(await count()).toBe(1);
  await page.evaluate(() => window.editor.undo());
  expect(await count()).toBe(3);
});

test('Asistente: cambia el estilo y las etiquetas, valida y arregla', async ({ page }) => {
  await mockProvider(page, [
    { tools: [{ name: 'style_layer', args: { layer: 'Parcelas', style: { color: '#ff0000' }, labels: { text: '{uso}' } } }] },
    { tools: [{ name: 'validation', args: { action: 'run', scope: 'all' } }] },
    { tools: [{ name: 'validation', args: { action: 'fix', rule: 'duplicate-vertex' } }] },
    { text: 'Hecho.' },
  ]);
  await seed(page);
  // Una parcela con un vértice repetido
  await page.evaluate(() => {
    const id = window.editor.getLayers()[0]!.id;
    window.editor.store.transact('prueba', (tx) => tx.add(id, { type: 'Polygon', coordinates: [[[-3.69, 40], [-3.6899, 40], [-3.6899, 40], [-3.6899, 40.0001], [-3.69, 40.0001], [-3.69, 40]]] }, { uso: 'urbano' }));
  });
  await configure(page);
  const panel = page.locator('me-assistant');
  await panel.locator('textarea').fill('Pinta las parcelas de rojo con su uso como etiqueta, valida y arregla');
  await panel.locator('textarea').press('Enter');
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Hecho.');
  await expect(panel.locator('.tool.done')).toHaveCount(3);
  const style = await page.evaluate(() => window.editor.getLayers()[0]!.style);
  expect(style.color).toBe('#ff0000');
  expect(style.label?.text).toBe('{uso}');
  await expect(panel.locator('.tool[data-tool=validation] .summary').last()).toContainText('1 error arreglado');
  expect(await page.evaluate(() => window.editor.getIssues().filter((i) => i.rule === 'duplicate-vertex').length)).toBe(0);
});

test('Asistente: busca en el catálogo y añade una capa WMS', async ({ page }) => {
  const caps = readFileSync(new URL('../../../packages/core/test/fixtures/wms-130.xml', import.meta.url), 'utf8');
  await page.context().route('https://wms.ejemplo.test/**', (r) => {
    const isCaps = /GetCapabilities/i.test(r.request().url());
    return r.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': isCaps ? 'text/xml' : 'image/png' }, body: isCaps ? caps : Buffer.alloc(0) });
  });
  await page.route('**/catalog.json', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ version: 1, services: [{ id: 'wms.ejemplo.test/wms', kind: 'wms', url: 'https://wms.ejemplo.test/wms', title: 'Servicio de prueba', organism: 'Organismo', layers: [{ name: 'carreteras', title: 'Carreteras' }] }] }),
    }),
  );
  const requests = await mockProvider(page, [
    { tools: [{ name: 'search_catalog', args: { query: 'carreteras' } }] },
    { tools: [{ name: 'add_service', args: { kind: 'wms', url: 'https://wms.ejemplo.test/wms', layers: ['carreteras'] } }] },
    { text: 'Añadida.' },
  ]);
  await seed(page);
  await configure(page);
  const panel = page.locator('me-assistant');
  await panel.locator('textarea').fill('Añade las carreteras');
  await panel.locator('textarea').press('Enter');
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Añadida.');
  const found = JSON.parse(requests[1]!.messages.find((m) => m.role === 'tool')!.content!);
  expect(found.results[0]).toMatchObject({ kind: 'wms', url: 'https://wms.ejemplo.test/wms', layer: 'carreteras' });
  expect(await page.evaluate(() => window.editor.getRasterLayers().map((r) => r.title))).toContain('Carreteras');
});

/** Posición en pantalla (coordenadas de la página) de un punto del mapa. */
async function screenOf(page: Page, lngLat: [number, number]) {
  return page.evaluate((ll) => {
    const p = window.editor.map.project(ll);
    const r = window.editor.map.getCanvas().getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  }, lngLat);
}

test('Asistente: pide un punto del mapa, dibuja una forma y se deshace en un paso', async ({ page }) => {
  const requests = await mockProvider(page, [
    { tools: [{ name: 'pick_point', args: { prompt: 'Toca la esquina de la parcela' } }] },
    { tools: [{ name: 'create_shape', args: { layer: 'Parcelas', shape: 'circle', lng: -3.6995, lat: 40.0005, radius: 10, properties: { uso: 'pozo' } } }] },
    { text: 'He dibujado el círculo.' },
  ]);
  await seed(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.6995, 40.0003], zoom: 17 }));
  await configure(page);
  const panel = page.locator('me-assistant');
  await panel.locator('textarea').fill('Dibuja un pozo de 10 m de radio aquí');
  await panel.locator('textarea').press('Enter');
  // Aviso con el texto del asistente; el toque va al punto y no a la herramienta (no selecciona)
  const pick = page.locator('map-editor .pick');
  await expect(pick).toContainText('Toca la esquina de la parcela');
  const corner = await screenOf(page, [-3.6989, 40.0001]);
  await page.mouse.click(corner.x + 3, corner.y + 2);
  await expect(pick).toHaveCount(0);
  await expect(panel.locator('.msg.assistant').last()).toHaveText('He dibujado el círculo.');
  // El modelo recibe el punto ajustado al vértice de la parcela
  const picked = JSON.parse(requests[1]!.messages.filter((m) => m.role === 'tool').at(-1)!.content!);
  expect(picked.lng).toBeCloseTo(-3.6989, 7);
  expect(picked.lat).toBeCloseTo(40.0001, 7);
  expect(picked.snapped).toMatchObject({ layer: 'Parcelas', to: 'vertex' });
  const after = await page.evaluate(() => {
    const id = window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id;
    const feats = window.editor.store.getFeatures(id);
    const sel = window.editor.getSelection();
    return { count: feats.length, uso: feats.at(-1)!.properties['uso'], ring: (feats.at(-1)!.geometry as { coordinates: number[][][] }).coordinates[0]!.length, sel: sel.length };
  });
  expect(after).toEqual({ count: 4, uso: 'pozo', ring: 65, sel: 1 });
  await page.evaluate(() => window.editor.undo());
  expect(await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id).filter((f) => f.status !== 'deleted').length)).toBe(3);
});

/** Píxel de la captura del asistente donde cae un punto (la imagen es la vista a escala `width / ancho del lienzo`). */
async function pixelOf(page: Page, lngLat: [number, number], scale = 1) {
  return page.evaluate(
    ([ll, k]) => {
      const p = window.editor.map.project(ll);
      return [Math.round(p.x * k * 10) / 10, Math.round(p.y * k * 10) / 10];
    },
    [lngLat, scale] as const,
  );
}

test('Asistente: mira el mapa y dibuja lo que ve, escuadrado y pegado a los vértices cercanos', async ({ page }) => {
  const turns: Turn[] = [{ tools: [{ name: 'look_at_map', args: {} }] }];
  const requests = await mockProvider(page, turns);
  await seed(page);
  await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.6988, 40.0002], zoom: 19 }));
  await configure(page);
  // Un edificio junto a la segunda parcela: una esquina a medio metro de su vértice superior derecho
  const corners: Array<[number, number]> = [[-3.698895, 40.000104], [-3.6987, 40.0001], [-3.6987, 40.0003], [-3.6989, 40.0003]];
  const px = [];
  for (const c of corners) px.push(await pixelOf(page, c));
  turns.push({ tools: [{ name: 'draw_from_image', args: { layer: 'Parcelas', features: [{ geometry: { type: 'Polygon', coordinates: [[...px, px[0]]] }, properties: { uso: 'edificio' } }] } }] }, { text: 'He dibujado el edificio.' });
  const panel = page.locator('me-assistant');
  await panel.locator('textarea').fill('Dibuja el edificio que se ve');
  await panel.locator('textarea').press('Enter');
  await expect(panel.locator('.msg.assistant').last()).toHaveText('He dibujado el edificio.');
  // El modelo recibió la imagen detrás del resultado de la captura
  const sent = requests[1]!.messages as unknown as Array<{ role: string; content: unknown }>;
  const img = sent.find((m) => m.role === 'user' && Array.isArray(m.content) && JSON.stringify(m.content).includes('image_url'));
  expect(JSON.stringify(img!.content)).toContain('data:image/jpeg;base64,');
  const captured = JSON.parse(sent.filter((m) => m.role === 'tool').at(-1)!.content as string);
  expect(captured).toMatchObject({ capture_id: expect.any(Number), grid_step: expect.any(Number), coordinates: { units: 'pixels' } });
  expect(captured.metres_per_pixel).toBeLessThan(0.5);
  // Miniatura en la tarjeta de la herramienta; al tocarla se amplía
  const thumb = panel.locator('.tool[data-tool="look_at_map"] button.capture');
  await expect(thumb).toBeVisible();
  const small = (await thumb.boundingBox())!;
  await thumb.click();
  await expect(thumb).toHaveClass(/big/);
  expect((await thumb.boundingBox())!.width).toBeGreaterThan(small.width);
  const after = await page.evaluate(() => {
    const id = window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id;
    const feats = window.editor.store.getFeatures(id);
    return { count: feats.length, uso: feats.at(-1)!.properties['uso'], ring: (feats.at(-1)!.geometry as { coordinates: number[][][] }).coordinates[0]!, sel: window.editor.getSelection().length };
  });
  expect(after).toMatchObject({ count: 4, uso: 'edificio', sel: 1 });
  // La esquina cercana queda en el vértice de la parcela; las demás, donde estaban
  expect(after.ring[0]![0]).toBeCloseTo(-3.6989, 9);
  expect(after.ring[0]![1]).toBeCloseTo(40.0001, 9);
  expect(after.ring[2]![0]).toBeCloseTo(-3.6987, 6);
  expect(after.ring[2]![1]).toBeCloseTo(40.0003, 6);
  await page.evaluate(() => window.editor.undo());
  expect(await page.evaluate(() => window.editor.store.getFeatures(window.editor.getLayers().find((l) => l.name === 'Parcelas')!.id).filter((f) => f.status !== 'deleted').length)).toBe(3);
});

test.describe('móvil', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);

  test('Asistente: hoja inferior que cabe en la pantalla, botón bajo «Procesos», Markdown y borrar el mensaje', async ({ page }) => {
    await mockProvider(page, [{ text: 'Hola, **puedo**:\n\n- seleccionar\n- `editar`\n\n| capa | n |\n|---|--:|\n| Parcelas | 3 |' }, { text: 'Hecho.' }]);
    await seed(page);
    const vp = page.viewportSize()!;
    // El botón, en la columna de botones del mapa justo debajo de «Procesos»
    const btn = (await page.locator('map-editor button.assistant-toggle').boundingBox())!;
    const proc = (await page.locator('map-editor .map-buttons button.processing').boundingBox())!;
    expect(Math.abs(btn.x - proc.x)).toBeLessThan(2);
    expect(btn.y).toBeGreaterThan(proc.y + proc.height);
    expect(btn.y - (proc.y + proc.height)).toBeLessThan(20);
    // Ubicación y escala, abajo a la derecha encima de las atribuciones
    const gps = (await page.locator('map-editor .map-buttons.bottom me-gps').boundingBox())!;
    const scale = (await page.locator('map-editor .map-buttons.bottom me-scale').boundingBox())!;
    const attrib = (await page.locator('map-editor .maplibregl-ctrl-attrib').boundingBox())!;
    expect(scale.y).toBeGreaterThan(gps.y);
    expect(scale.y + scale.height).toBeLessThanOrEqual(attrib.y);
    expect(attrib.y - (scale.y + scale.height)).toBeLessThan(24);
    expect(gps.x + gps.width).toBeLessThanOrEqual(vp.width);

    await configure(page, true);
    const panel = page.locator('me-assistant');
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    // Ya no hay botón de plegar: la X cierra y conserva la conversación
    await expect(panel.getByRole('button', { name: 'Plegar' })).toHaveCount(0);

    // La X del mensaje lo borra
    const clear = panel.getByRole('button', { name: 'Borrar el mensaje' });
    await expect(clear).toHaveCount(0);
    await panel.locator('textarea').fill('texto equivocado');
    await clear.tap();
    await expect(panel.locator('textarea')).toHaveValue('');
    await expect(clear).toHaveCount(0);

    await panel.locator('textarea').fill('hola');
    await panel.getByRole('button', { name: 'Enviar' }).tap();
    // La respuesta en Markdown se ve con formato
    const reply = panel.locator('.msg.assistant').last();
    await expect(reply.locator('strong')).toHaveText('puedo');
    await expect(reply.locator('li')).toHaveText(['seleccionar', 'editar']);
    await expect(reply.locator('li code')).toHaveText('editar');
    await expect(reply.locator('td')).toHaveText(['Parcelas', '3']);
    expect((await reply.boundingBox())!.width).toBeLessThanOrEqual(box.width);
    const send = (await panel.getByRole('button', { name: 'Enviar' }).boundingBox())!;
    expect(send.x + send.width).toBeLessThanOrEqual(vp.width);

    await panel.getByRole('button', { name: 'Cerrar' }).tap();
    await expect(panel).toBeHidden();
    await page.locator('map-editor button.assistant-toggle').tap();
    await expect(panel.locator('.msg.user')).toHaveText('hola');
  });

  test('Asistente: prepara una exportación y el usuario la descarga con el botón', async ({ page }) => {
    await mockProvider(page, [{ tools: [{ name: 'export', args: { layer: 'Parcelas', format: 'geojson', file_name: 'parcelas' } }] }, { text: 'Pulsa Descargar.' }]);
    await seed(page);
    await configure(page, true);
    const panel = page.locator('me-assistant');
    await panel.locator('textarea').fill('Exporta las parcelas a GeoJSON');
    await panel.getByRole('button', { name: 'Enviar' }).tap();
    await expect(panel.locator('.msg.assistant').last()).toHaveText('Pulsa Descargar.');
    const button = panel.locator('.tool[data-tool=export] .download button');
    await expect(button).toBeInViewport({ ratio: 1 });
    const download = page.waitForEvent('download');
    await button.tap();
    expect((await download).suggestedFilename()).toBe('parcelas.geojson');
  });
});

test('Asistente: indica lo que hace mientras trabaja y avisa en el botón al terminar con el panel cerrado', async ({ page }) => {
  await mockProvider(page, [
    { text: 'Miro el mapa.', tools: [{ name: 'get_map_state', args: {} }], delay: 1500 },
    { text: 'Hay una capa.', delay: 4000 },
    { text: 'Ya está.', delay: 1500 },
  ]);
  await seed(page);
  await configure(page);
  const panel = page.locator('me-assistant');
  const toggle = page.locator('map-editor button.assistant-toggle');
  await panel.locator('textarea').fill('¿Qué hay en el mapa?');
  await panel.locator('textarea').press('Enter');
  // Mientras espera al modelo: animación y fase, siempre visibles
  await expect(panel.locator('.activity')).toContainText('Pensando…');
  await expect(panel.locator('.activity .dots i')).toHaveCount(3);
  await expect(panel.locator('header .icon-wrap.busy')).toHaveCount(1);
  // Con el panel cerrado, el botón late mientras trabaja
  await page.locator('map-editor').evaluate((el: HTMLElement & { toggleAssistant(o: boolean): void }) => el.toggleAssistant(false));
  await expect(toggle.locator('.badge.busy')).toBeVisible();
  await toggle.click();
  // Tras la herramienta, vuelve a pensar; pasados unos segundos se ve el tiempo transcurrido
  await expect(panel.locator('.tool.done')).toHaveCount(1);
  await expect(panel.locator('.activity')).toContainText('Pensando…');
  await expect(panel.locator('.activity .elapsed')).toContainText(/\d+ s/);
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Hay una capa.');
  await expect(panel.locator('.activity')).toHaveCount(0);
  await expect(panel.locator('header .icon-wrap.busy')).toHaveCount(0);
  // Termina con el panel cerrado: aviso fijo en el botón hasta abrirlo
  await panel.locator('textarea').fill('Gracias');
  await panel.locator('textarea').press('Enter');
  await page.locator('map-editor').evaluate((el: HTMLElement & { toggleAssistant(o: boolean): void }) => el.toggleAssistant(false));
  await expect(toggle.locator('.badge:not(.busy)')).toBeVisible({ timeout: 10000 });
  await expect(toggle).toHaveAttribute('title', 'El asistente ha terminado');
  await toggle.click();
  await expect(panel.locator('.msg.assistant').last()).toHaveText('Ya está.');
  await page.locator('map-editor').evaluate((el: HTMLElement & { toggleAssistant(o: boolean): void }) => el.toggleAssistant(false));
  await expect(toggle.locator('.badge')).toHaveCount(0);
});

test.describe('móvil: mirar el mapa', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);

  test('Asistente en el móvil: la miniatura de la captura cabe y se amplía al tocarla', async ({ page }) => {
    await mockProvider(page, [{ tools: [{ name: 'look_at_map', args: {} }] }, { text: 'Veo tres parcelas.' }]);
    await seed(page);
    await page.evaluate(() => window.editor.map.jumpTo({ center: [-3.6988, 40.0002], zoom: 18 }));
    await configure(page, true);
    const panel = page.locator('me-assistant');
    await panel.locator('textarea').fill('¿Qué ves?');
    await panel.getByRole('button', { name: 'Enviar' }).tap();
    await expect(panel.locator('.msg.assistant').last()).toHaveText('Veo tres parcelas.');
    const thumb = panel.locator('.tool[data-tool="look_at_map"] button.capture');
    await thumb.scrollIntoViewIfNeeded();
    await thumb.tap();
    await expect(thumb).toHaveClass(/big/);
    const box = (await thumb.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(box.width).toBeGreaterThan(200);
  });
});

test.describe('móvil: pedir un punto', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);

  test('Asistente en el móvil: el chat se aparta mientras se pide el punto y se puede cancelar', async ({ page }) => {
    const requests = await mockProvider(page, [{ tools: [{ name: 'pick_point', args: { prompt: 'Toca el pozo' } }] }, { text: 'Vale, sin punto.' }]);
    await seed(page);
    await configure(page, true);
    const panel = page.locator('me-assistant');
    await panel.locator('textarea').fill('Un círculo aquí');
    await panel.getByRole('button', { name: 'Enviar' }).tap();
    const pick = page.locator('map-editor .pick');
    await expect(pick).toContainText('Toca el pozo');
    await expect(panel).toBeHidden();
    // El aviso cabe en la pantalla, bajo la barra de herramientas
    const box = (await pick.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await pick.getByRole('button', { name: 'Cancelar' }).tap();
    await expect(pick).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel.locator('.msg.assistant').last()).toHaveText('Vale, sin punto.');
    expect(JSON.parse(requests[1]!.messages.filter((m) => m.role === 'tool').at(-1)!.content!)).toEqual({ cancelled: true });
  });
});
