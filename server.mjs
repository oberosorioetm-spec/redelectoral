import { createApp } from './lib/app.mjs';

const app = createApp();
const port = Number(process.env.PORT || 4174);
const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');

app.server.listen(port, host, () => {
  console.log(`Red Electoral disponible en http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log('Para cerrar el servidor, presiona Ctrl+C.');
});

const shutdown = () => {
  app.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
