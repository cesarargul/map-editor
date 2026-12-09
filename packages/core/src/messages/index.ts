import { registerMessages, t, type MessageParams } from '../i18n.js';
import { en } from './en.js';
import { es } from './es.js';

/**
 * Textos que genera el núcleo (avisos, errores, motivos, etiquetas del historial…). Se registran al
 * cargar el módulo; `tr` traduce con comprobación de claves en TypeScript.
 */
registerMessages('es', es);
registerMessages('en', en);

export type CoreKey = keyof typeof es;
export const coreMessages = { es, en } as const;

export const tr = (key: CoreKey, params?: MessageParams): string => t(key, params);
