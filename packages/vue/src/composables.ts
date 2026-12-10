import { onScopeDispose, shallowRef, watch, type Ref, type ShallowRef } from 'vue';
import type { EditorEvents, FeatureRef, LayerInfo, MapEditor } from '@map-editor/web-component';

type MaybeEditor = Ref<MapEditor | null | undefined> | ShallowRef<MapEditor | null | undefined>;

/** Escucha un evento del editor mientras dure el componente (o el ámbito) que lo llama. */
export function useEditorEvent<K extends keyof EditorEvents>(editor: MaybeEditor, type: K, handler: (payload: EditorEvents[K]) => void): void {
  let off: (() => void) | undefined;
  watch(
    editor,
    (ed) => {
      off?.();
      off = ed?.on(type, handler);
    },
    { immediate: true },
  );
  onScopeDispose(() => off?.());
}

/** Capas del editor, actualizadas al cambiar. */
export function useLayers(editor: MaybeEditor): ShallowRef<LayerInfo[]> {
  const layers = shallowRef<LayerInfo[]>([]);
  watch(editor, (ed) => (layers.value = ed?.getLayers() ?? []), { immediate: true });
  useEditorEvent(editor, 'layers-changed', () => (layers.value = editor.value?.getLayers() ?? []));
  return layers;
}

/** Entidades seleccionadas, actualizadas al cambiar. */
export function useSelection(editor: MaybeEditor): ShallowRef<FeatureRef[]> {
  const selection = shallowRef<FeatureRef[]>([]);
  watch(editor, (ed) => (selection.value = ed?.getSelection() ?? []), { immediate: true });
  useEditorEvent(editor, 'selection-changed', () => (selection.value = editor.value?.getSelection() ?? []));
  return selection;
}
