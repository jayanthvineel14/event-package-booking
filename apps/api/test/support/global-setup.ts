import pg from 'pg';

/** Integration tests need a real PostgreSQL. Fail fast with instructions if there is none. */
export default async function globalSetup(): Promise<void> {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Run `scripts/local-postgres.sh start` from the repository root and export the URL it prints.',
    );
  }
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    const { rows } = await client.query<{ version: string }>(
      "SELECT current_setting('server_version') AS version",
    );
    if (!rows[0]?.version.startsWith('16')) {
      console.warn(
        `Integration tests target PostgreSQL 16; server reports ${rows[0]?.version ?? 'unknown'}.`,
      );
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}
