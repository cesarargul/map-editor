import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { EditorEvents, FeatureRef, LayerInfo, MapEditor } from '@map-editor/web-component';

/** Escucha un evento del editor mientras el componente esté montado (con la función más reciente). */
export function useEditorEvent<K extends keyof EditorEvents>(editor: MapEditor | null | undefined, type: K, handler: (payload: EditorEvents[K]) => void): void {
  const fn = useRef(handler);
  fn.current = handler;
  useEffect(() => (editor ? editor.on(type, (p) => fn.current(p)) : undefined), [editor, type]);
}

/** Valor del editor que se vuelve a leer cuando ocurre alguno de los eventos indicados. */
function useEditorValue<T>(editor: MapEditor | null | undefined, events: ReadonlyArray<keyof EditorEvents>, read: (editor: MapEditor) => T, empty: T): T {
  const cache = useRef<{ editor: MapEditor | null | undefined; value: T } | null>(null);
  const key = events.join(' ');
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor) return () => {};
      const offs = key.split(' ').map((t) =>
        editor.on(t as keyof EditorEvents, () => {
          cache.current = null;
          notify();
        }),
      );
      return () => offs.forEach((off) => off());
    },
    [editor, key],
  );
  const get = () => {
    if (!editor) return empty;
    if (cache.current?.editor !== editor) cache.current = { editor, value: read(editor) };
    return cache.current.value;
  };
  return useSyncExternalStore(subscribe, get, () => empty);
}

const NO_LAYERS: LayerInfo[] = [];
const NO_SELECTION: FeatureRef[] = [];

/** Capas del editor, actualizadas al cambiar. */
export function useLayers(editor: MapEditor | null | undefined): LayerInfo[] {
  return useEditorValue(editor, ['layers-changed'], (e) => e.getLayers(), NO_LAYERS);
}

/** Entidades seleccionadas, actualizadas al cambiar. */
export function useSelection(editor: MapEditor | null | undefined): FeatureRef[] {
  return useEditorValue(editor, ['selection-changed'], (e) => e.getSelection(), NO_SELECTION);
}
