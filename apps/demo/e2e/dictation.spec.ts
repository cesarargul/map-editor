import { devices, expect, test, type Page, type Route } from '@playwright/test';

/**
 * Dictado de atributos contra un proveedor simulado (compatible con OpenAI, en https://ai.test/v1):
 * el reconocimiento de voz del navegador y el micrófono son falsos (se inyectan antes de cargar).
 */

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

type Captured = { chat: Array<Record<string, unknown>>; transcriptions: string[] };

/** Proveedor simulado: la transcripción devuelve `heard` y el chat llama a `fill_attributes` con `values`. */
async function mockProvider(page: Page, values: Record<string, unknown>, heard = 'texto transcrito') {
  const captured: Captured = { chat: [], transcriptions: [] };
  await page.context().route('https://ai.test/v1/**', async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.url().endsWith('/audio/transcriptions')) {
      captured.transcriptions.push(req.postDataBuffer()?.toString('latin1') ?? '');
      return route.fulfill({ headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: heard }) });
    }
    captured.chat.push(req.postDataJSON() as Record<string, unknown>);
    const chunks = [
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'fill_attributes', arguments: JSON.stringify({ values }) } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ];
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    return route.fulfill({ headers: { ...cors, 'Content-Type': 'text/event-stream' }, body });
  });
  return captured;
}

/** Reconocimiento de voz falso: al empezar «oye» `window.__speech` y termina al llamar a stop(). */
function fakeSpeech() {
  class FakeRecognition {
    lang = '';
    continuous = false;
    interimResults = false;
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start() {
      (window as unknown as { __speechLang: string }).__speechLang = this.lang;
      const text = (window as unknown as { __speech?: string }).__speech ?? '';
      setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: true })] }), 50);
    }
    stop() {
      setTimeout(() => this.onend?.(), 10);
    }
    abort() {
      setTimeout(() => this.onend?.(), 10);
    }
  }
  (window as unknown as Record<string, unknown>).webkitSpeechRecognition = FakeRecognition;
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
}

/** Sin reconocimiento de voz del navegador; micrófono falso que «graba» un WAV corto. */
function fakeRecorder() {
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  const wav = () => {
    const n = 1600;
    const b = new DataView(new ArrayBuffer(44 + n * 2));
    const s = (o: number, t: string) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    s(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, 16000, true); b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, n * 2, true);
    return new Blob([b.buffer], { type: 'audio/wav' });
  };
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/wav';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: wav() });
      setTimeout(() => this.onstop?.(), 10);
    }
  }
  (window as unknown as Record<string, unknown>).MediaRecorder = FakeRecorder;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
}

/** Capa «Árboles» con un árbol seleccionado y el asistente configurado (sin pasar por el diálogo). */
async function seed(page: Page, settings: Record<string, unknown> = {}) {
  await page.addInitScript((s) => {
    localStorage.setItem('map-editor:assistant', JSON.stringify({ settings: { provider: 'custom', baseUrl: 'https://ai.test/v1', apiKey: 'clave', model: 'modelo-prueba', ...s } }));
  }, settings);
  await page.goto('/');
  await page.waitForSelector('body[data-ready=true]');
  await page.evaluate(() => {
    const layer = window.editor.createLayer('Árboles', 'Point', {
      fields: [
        { name: 'especie', type: 'string' },
        { name: 'altura', type: 'number' },
        { name: 'sano', type: 'boolean' },
      ],
    });
    let id = '';
    window.editor.store.transact('prueba', (tx) => {
      tx.add(layer.id, { type: 'Point', coordinates: [-3.7, 40.4] }, { especie: 'Encina' });
      id = tx.add(layer.id, { type: 'Point', coordinates: [-3.701, 40.4] }, {});
    });
    window.editor.setSelection([{ layerId: layer.id, featureId: id }]);
  });
}

const props = (page: Page) => page.evaluate(() => {
  const ref = window.editor.getSelection()[0]!;
  return window.editor.store.getFeature(ref.layerId, ref.featureId)!.properties;
});

test('Dictado: el reconocimiento del navegador rellena los campos y se deshace de una vez', async ({ page }) => {
  await page.addInitScript(fakeSpeech);
  await page.addInitScript(() => ((window as unknown as { __speech: string }).__speech = 'una encina de doce metros, sana'));
  const captured = await mockProvider(page, { especie: 'Encina', altura: '12', sano: true });
  await seed(page);
  const dictation = page.locator('me-attribute-panel me-dictation');
  await dictation.getByRole('button', { name: 'Dictar' }).click();
  await expect(dictation.locator('.live')).toHaveText('«una encina de doce metros, sana»');
  await dictation.getByRole('button', { name: 'Terminar' }).click();
  await expect(dictation).toContainText('3 campos rellenados');
  expect(await props(page)).toMatchObject({ especie: 'Encina', altura: 12, sano: true });
  expect(await page.evaluate(() => (window as unknown as { __speechLang: string }).__speechLang)).toBe('es-ES');
  // El modelo recibe lo dictado, los campos (con los valores de la capa) y debe usar la herramienta
  const req = captured.chat[0]!;
  expect(req.tool_choice).toEqual({ type: 'function', function: { name: 'fill_attributes' } });
  expect(JSON.stringify(req.messages)).toContain('una encina de doce metros, sana');
  expect(JSON.stringify(req.tools)).toContain('Existing values: \\"Encina\\"');
  // Los campos dictados se resaltan
  await expect(page.locator('me-attribute-panel label.dictated')).toHaveCount(3);
  // Deshacer quita todo el dictado
  await dictation.getByRole('button', { name: 'Deshacer' }).click();
  expect(await props(page)).toEqual({});
  await expect(dictation.getByRole('button', { name: 'Deshacer' })).toHaveCount(0);
});

test('Dictado: graba, transcribe con el proveedor y, sin conexión, espera en la cola', async ({ page, context }) => {
  await page.addInitScript(fakeRecorder);
  const captured = await mockProvider(page, { especie: 'Pino' }, 'un pino');
  await seed(page, { transcribeModel: 'whisper-prueba' });
  const dictation = page.locator('me-attribute-panel me-dictation');
  await dictation.getByRole('button', { name: 'Dictar' }).click();
  await expect(dictation).toContainText('Grabando');
  await dictation.getByRole('button', { name: 'Terminar' }).click();
  await expect(dictation).toContainText('1 campo rellenado');
  expect(await props(page)).toMatchObject({ especie: 'Pino' });
  expect(captured.transcriptions).toHaveLength(1);
  expect(captured.transcriptions[0]).toContain('whisper-prueba');
  expect(captured.transcriptions[0]).toContain('RIFF');
  expect(JSON.stringify(captured.chat[0]!.messages)).toContain('un pino');

  // Sin conexión: la grabación queda pendiente y se procesa al volver
  await page.evaluate(() => window.editor.undo());
  await context.setOffline(true);
  await dictation.getByRole('button', { name: 'Dictar' }).click();
  await dictation.getByRole('button', { name: 'Terminar' }).click();
  await expect(dictation).toContainText('Sin conexión');
  await expect(dictation).toContainText('1 dictado pendiente de conexión');
  expect(captured.transcriptions).toHaveLength(1);
  await context.setOffline(false);
  await expect(page.locator('map-editor')).toContainText('Dictado procesado en «Árboles»: especie');
  await expect(dictation).not.toContainText('pendiente');
  expect(await props(page)).toMatchObject({ especie: 'Pino' });
  expect(captured.transcriptions).toHaveLength(2);
});

test('Dictado: sin ningún camino el micrófono explica por qué', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  });
  await seed(page);
  const dictation = page.locator('me-attribute-panel me-dictation');
  await expect(dictation.locator('button.mic.disabled')).toBeVisible();
  await dictation.getByRole('button', { name: 'Dictar' }).click();
  await expect(page.locator('map-editor')).toContainText('Dictado no disponible');
  // La configuración del asistente dice lo mismo y deja elegir el modelo de transcripción
  await page.locator('map-editor button.assistant-toggle').click();
  const panel = page.locator('me-assistant');
  await panel.getByRole('button', { name: 'Configurar la IA' }).click();
  await expect(panel.locator('#ai-mic-status')).toContainText('Micrófono deshabilitado');
  await panel.locator('#ai-transcribe').fill('whisper-prueba');
  await expect(panel.locator('#ai-mic-status')).toContainText('Micrófono disponible');
});

test('Asistente: el micrófono escribe el mensaje sin enviarlo (reconocimiento del navegador)', async ({ page }) => {
  await page.addInitScript(fakeSpeech);
  await page.addInitScript(() => ((window as unknown as { __speech: string }).__speech = 'selecciona los árboles sanos'));
  const captured = await mockProvider(page, {});
  await seed(page);
  await page.locator('map-editor button.assistant-toggle').click();
  const panel = page.locator('me-assistant');
  const textarea = panel.locator('textarea');
  await textarea.fill('Hola,');
  await panel.getByRole('button', { name: 'Dictar el mensaje' }).click();
  await expect(panel.locator('.mic-line')).toContainText('Escuchando');
  // Se ve en vivo lo que se va reconociendo
  await expect(textarea).toHaveValue('Hola, selecciona los árboles sanos');
  await panel.getByRole('button', { name: 'Terminar de dictar' }).click();
  await expect(panel.locator('.mic-line')).toHaveCount(0);
  await expect(textarea).toHaveValue('Hola, selecciona los árboles sanos');
  await expect(panel.getByRole('button', { name: 'Enviar' })).toBeEnabled();
  expect(captured.chat).toHaveLength(0);

  // Cancelar deja el mensaje como estaba
  await panel.getByRole('button', { name: 'Dictar el mensaje' }).click();
  await panel.locator('.mic-line').getByRole('button', { name: 'Cancelar' }).click();
  await expect(textarea).toHaveValue('Hola, selecciona los árboles sanos');
  await expect(panel.locator('.mic-line')).toHaveCount(0);
  // Enviar con el dictado en marcha: se envía lo escrito, el mensaje queda vacío y el dictado se detiene
  await panel.getByRole('button', { name: 'Borrar el mensaje' }).click();
  await panel.getByRole('button', { name: 'Dictar el mensaje' }).click();
  await expect(textarea).toHaveValue('selecciona los árboles sanos');
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(panel.locator('.mic-line')).toHaveCount(0);
  await expect(textarea).toHaveValue('');
  await expect.poll(() => captured.chat.length).toBeGreaterThan(0);
  expect(JSON.stringify(captured.chat[0])).toContain('selecciona los árboles sanos');
  await page.waitForTimeout(300);
  await expect(textarea).toHaveValue('');
});

test('Asistente: el micrófono graba y transcribe con el proveedor', async ({ page }) => {
  await page.addInitScript(fakeRecorder);
  const captured = await mockProvider(page, {}, 'oculta la capa de árboles');
  await seed(page, { transcribeModel: 'whisper-prueba' });
  await page.locator('map-editor button.assistant-toggle').click();
  const panel = page.locator('me-assistant');
  await panel.getByRole('button', { name: 'Dictar el mensaje' }).click();
  await expect(panel.locator('.mic-line')).toContainText('Grabando');
  await panel.getByRole('button', { name: 'Terminar de dictar' }).click();
  await expect(panel.locator('textarea')).toHaveValue('oculta la capa de árboles');
  expect(captured.transcriptions).toHaveLength(1);
  expect(captured.transcriptions[0]).toContain('whisper-prueba');
  expect(captured.chat).toHaveLength(0);
});

test('Asistente: sin camino el micrófono avisa del motivo; desactivado, no aparece', async ({ page }) => {
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  });
  await seed(page);
  await page.locator('map-editor button.assistant-toggle').click();
  const panel = page.locator('me-assistant');
  const mic = panel.locator('form.input button.mic');
  await expect(mic).toHaveClass(/disabled/);
  await mic.click();
  await expect(page.locator('map-editor')).toContainText('Dictado no disponible');
  // Dictado desactivado en la configuración: sin botón
  await panel.getByRole('button', { name: 'Configurar la IA' }).click();
  await panel.locator('#ai-dictation').selectOption('off');
  await panel.getByRole('button', { name: 'Guardar' }).click();
  await expect(panel.locator('textarea')).toBeVisible();
  await expect(mic).toHaveCount(0);
});

test.describe('Dictado en el móvil', () => {
  const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7']!;
  test.use(pixel);
  test('el botón cabe y funciona en el formulario de atributos', async ({ page }) => {
    await page.addInitScript(fakeSpeech);
    await page.addInitScript(() => ((window as unknown as { __speech: string }).__speech = 'pino de cinco metros'));
    await mockProvider(page, { especie: 'Pino', altura: 5 });
    await seed(page);
    // En el móvil el formulario aparece plegado
    await page.locator('me-attribute-panel').getByRole('button', { name: 'Mostrar atributos' }).tap();
    const dictation = page.locator('me-attribute-panel me-dictation');
    await dictation.getByRole('button', { name: 'Dictar' }).tap();
    await dictation.getByRole('button', { name: 'Terminar' }).tap();
    await expect(dictation).toContainText('2 campos rellenados');
    const box = (await dictation.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect(await props(page)).toMatchObject({ especie: 'Pino', altura: 5 });
  });

  test('el micrófono del asistente cabe junto a Enviar', async ({ page }) => {
    await page.addInitScript(fakeSpeech);
    await page.addInitScript(() => ((window as unknown as { __speech: string }).__speech = 'muestra todas las capas'));
    await mockProvider(page, {});
    await seed(page);
    await page.locator('map-editor button.assistant-toggle').tap();
    const panel = page.locator('me-assistant');
    const mic = panel.getByRole('button', { name: 'Dictar el mensaje' });
    await mic.tap();
    await panel.getByRole('button', { name: 'Terminar de dictar' }).tap();
    await expect(panel.locator('textarea')).toHaveValue('muestra todas las capas');
    const width = page.viewportSize()!.width;
    for (const b of [await mic.boundingBox(), await panel.getByRole('button', { name: 'Enviar' }).boundingBox(), await panel.locator('textarea').boundingBox()]) {
      expect(b!.x).toBeGreaterThanOrEqual(0);
      expect(b!.x + b!.width).toBeLessThanOrEqual(width + 1);
    }
    expect((await panel.locator('textarea').boundingBox())!.width).toBeGreaterThan(150);
  });
});
