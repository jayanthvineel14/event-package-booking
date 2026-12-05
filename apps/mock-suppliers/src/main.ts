import { createMockSuppliers } from './server.js';

const port = Number(process.env['PORT'] ?? 4010);
const holdTtlSeconds = Number(process.env['HOLD_TTL_SECONDS'] ?? 900);
const controlEnabled = (process.env['CONTROL_ENABLED'] ?? 'true') === 'true';

const { server } = createMockSuppliers({ holdTtlSeconds, controlEnabled });
server.listen(port, '0.0.0.0', () => {
  console.log(
    `Mock suppliers listening on ${port} (control endpoints ${controlEnabled ? 'on' : 'off'})`,
  );
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
