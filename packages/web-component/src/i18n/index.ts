import { registerMessages, t as translate, type MessageParams } from '@map-editor/core';
import { en } from './en.js';
import { es } from './es.js';

registerMessages('es', es);
registerMessages('en', en);

export type UiKey = keyof typeof es;

/** Texto de la interfaz en el idioma activo (las claves se comprueban al compilar). */
export const t = (key: UiKey, params?: MessageParams): string => translate(key, params);
