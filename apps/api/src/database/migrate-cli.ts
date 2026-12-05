import pg from 'pg';
import { migrate } from './migrator.js';

const connectionString = process.env['DATABASE_URL'];
if (!connectionString) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString, max: 1 });
try {
  const { applied } = await migrate(pool);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Schema is up to date');
} finally {
  await pool.end();
}
