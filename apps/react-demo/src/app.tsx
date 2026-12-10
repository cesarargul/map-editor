import { useState } from 'react';
import { MapEditorView, useLayers, useSelection, type MapEditor } from '@map-editor/react';
// MapLibre carga su worker desde un fichero aparte, y GeoPackage necesita el wasm de sql.js
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

const bar = { display: 'flex', gap: 12, alignItems: 'center', padding: '6px 12px', background: '#1d2329', color: '#fff' } as const;

export function App() {
  const [editor, setEditor] = useState<MapEditor | null>(null);
  const [lastMessage, setLastMessage] = useState('');
  const layers = useLayers(editor);
  const selection = useSelection(editor);

  const onReady = (ed: MapEditor) => {
    setEditor(ed);
    (window as unknown as { editor: MapEditor }).editor = ed;
    document.body.dataset['ready'] = 'true';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <header style={bar}>
        <strong>Map Editor en React</strong>
        <span>
          {layers.length} capas · {selection.length} seleccionadas
        </span>
        <button onClick={() => editor?.createLayer('Puntos de inspección', 'Point', { fields: [{ name: 'estado', type: 'string' }] })}>Nueva capa de puntos</button>
      </header>
      <MapEditorView style={{ flex: 1 }} storageKey="react-demo" center={[-3.7, 40.42]} zoom={12} workerUrl={workerUrl} sqlWasmUrl={sqlWasmUrl} onReady={onReady} onMessage={(m) => setLastMessage(m.text)} />
      <footer style={bar} data-testid="last-message">
        {lastMessage}
      </footer>
    </div>
  );
}
