<script setup lang="ts">
import { ref, shallowRef } from 'vue';
import { MapEditorView, useLayers, useSelection, type MapEditor } from '@map-editor/vue';
// MapLibre carga su worker desde un fichero aparte, y GeoPackage necesita el wasm de sql.js
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

const editor = shallowRef<MapEditor | null>(null);
const layers = useLayers(editor);
const selection = useSelection(editor);
const lastMessage = ref('');

function onReady(ed: MapEditor) {
  editor.value = ed;
  (window as unknown as { editor: MapEditor }).editor = ed;
  document.body.dataset['ready'] = 'true';
}

function createLayer() {
  editor.value?.createLayer('Puntos de inspección', 'Point', { fields: [{ name: 'estado', type: 'string' }] });
}
</script>

<template>
  <div class="page">
    <header>
      <strong>Map Editor en Vue</strong>
      <span>{{ layers.length }} capas · {{ selection.length }} seleccionadas</span>
      <button @click="createLayer">Nueva capa de puntos</button>
    </header>
    <MapEditorView class="editor" storage-key="vue-demo" :center="[-3.7, 40.42]" :zoom="12" :worker-url="workerUrl" :sql-wasm-url="sqlWasmUrl" @ready="onReady" @message="lastMessage = $event.text" />
    <footer data-testid="last-message">{{ lastMessage }}</footer>
  </div>
</template>

<style scoped>
.page { display: flex; flex-direction: column; height: 100%; }
header, footer { display: flex; gap: 12px; align-items: center; padding: 6px 12px; background: #1d2329; color: #fff; }
.editor { flex: 1; }
</style>
