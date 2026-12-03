#!/usr/bin/env node
import { createServer } from 'node:http';
import { LocalStore, parseArgs } from './config.js';
import { Connector } from './server.js';
import { VERSION } from './version.js';

const opts = parseArgs(process.argv.slice(2));
if ('help' in opts) {
  console.log(opts.help);
  process.exit(opts.help.startsWith('Opción') || opts.help.startsWith('Puerto') ? 1 : 0);
}

const showCode = (code: string) => {
  console.log(`\n  Código de emparejamiento: ${code.slice(0, 3)} ${code.slice(3)}`);
  console.log('  Escríbelo en el editor cuando lo pida (solo la primera vez en cada navegador).\n');
};

const connector = new Connector(opts, new LocalStore(opts.dataDir), showCode);
const server = createServer(connector.handler);
server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(err.code === 'EADDRINUSE' ? `El puerto ${opts.port} ya está en uso: ¿hay otro conector abierto?` : err.message);
  process.exit(1);
});
server.listen(opts.port, opts.host, () => {
  console.log(`map-editor-pg ${VERSION} · conector PostGIS para Map Editor`);
  console.log(`Escuchando en http://${opts.host === '0.0.0.0' ? '<este servidor>' : opts.host}:${opts.port} (modo ${opts.mode})`);
  console.log(`Webs permitidas: ${opts.origins.join(', ')}`);
  if (opts.mode === 'personal') showCode(connector.pairingCode);
  else console.log('Modo equipo: ponlo detrás de un proxy HTTPS para usarlo desde la web pública.');
  console.log('Deja esta ventana abierta mientras uses el editor. Ctrl+C para salir.');
});

const stop = () => {
  server.close();
  void connector.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
