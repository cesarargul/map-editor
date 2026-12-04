import Anthropic from '@anthropic-ai/sdk';
import type { CatalogSource } from './harvest.js';

/** Servicio propuesto por la IA (sin verificar: se comprueba después con su GetCapabilities). */
export interface ProposedService {
  url: string;
  tipo: 'wms' | 'wmts';
  organismo: string;
  temas: string[];
}

const PROPOSE_TOOL: Anthropic.Beta.BetaTool = {
  name: 'proponer_servicios',
  description: 'Entrega la lista final de servicios WMS y WMTS públicos encontrados. Llámala una sola vez, al terminar la búsqueda.',
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['servicios'],
    properties: {
      servicios: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['url', 'tipo', 'organismo', 'temas'],
          properties: {
            url: { type: 'string', description: 'URL base del servicio, sin parámetros SERVICE/REQUEST' },
            tipo: { type: 'string', enum: ['wms', 'wmts'] },
            organismo: { type: 'string', description: 'Organismo público que lo publica' },
            temas: { type: 'array', items: { type: 'string' }, description: 'De 1 a 4 temas en español (p. ej. «ortofoto», «geología»)' },
          },
        },
      },
    },
  },
};

const SYSTEM = `Mantienes el catálogo de servicios de mapas de un editor web de código abierto.
Buscas servicios WMS y WMTS públicos y gratuitos de organismos públicos españoles (Administración General del Estado, comunidades autónomas, diputaciones y ayuntamientos grandes).
Solo interesan URL de servicios OGC que respondan a GetCapabilities: no visores, ni páginas de descarga, ni servicios que requieran registro o clave.
No inventes URL: propón solo las que aparezcan en páginas oficiales (catálogos IDE, directorios de servicios de la IDEE, geoportales autonómicos).
Cada URL se verificará automáticamente pidiendo su GetCapabilities; las que no respondan se descartan.`;

/**
 * Pide a Claude, con búsqueda web, servicios que aún no están en el catálogo.
 * Devuelve candidatos sin verificar.
 */
export async function discoverServices(known: CatalogSource[], opts: { client?: Anthropic; max?: number } = {}): Promise<ProposedService[]> {
  const client = opts.client ?? new Anthropic();
  const max = opts.max ?? 15;
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: 'user',
      content: `Estos servicios ya están en el catálogo (no los repitas):\n${known.map((s) => `- ${s.kind.toUpperCase()} ${s.url} (${s.organism})`).join('\n')}\n\nBusca hasta ${max} servicios WMS o WMTS nuevos y útiles para editar cartografía en España (catastro, ortofotos, planeamiento urbanístico, medio ambiente, hidrografía, geología, riesgos, transportes…), dando prioridad a los geoportales autonómicos que aún no aparecen. Cuando termines, llama a proponer_servicios con la lista.`,
    },
  ];
  let nudged = false;
  for (let turn = 0; turn < 8; turn++) {
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'high' },
      system: SYSTEM,
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 20 }, PROPOSE_TOOL],
      messages,
    });
    if (response.stop_reason === 'refusal') throw new Error('La API ha rechazado la búsqueda de servicios.');
    const call = response.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use' && b.name === PROPOSE_TOOL.name);
    if (call) {
      if (response.stop_reason === 'max_tokens') throw new Error('La lista de servicios ha quedado cortada (max_tokens).');
      const input = call.input as { servicios?: ProposedService[] };
      return (input.servicios ?? []).slice(0, max);
    }
    messages.push({ role: 'assistant', content: response.content });
    // Turno de búsqueda en pausa: se reenvía para que continúe
    if (response.stop_reason === 'pause_turn') continue;
    if (nudged) break;
    nudged = true;
    messages.push({ role: 'user', content: 'Llama ahora a proponer_servicios con los servicios que hayas encontrado (puede ser una lista vacía).' });
  }
  throw new Error('La búsqueda de servicios no ha terminado con una lista.');
}
