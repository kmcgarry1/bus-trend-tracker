export interface SqlMigration {
  version: string
  contents: string
}

export interface MigrationConnection {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>
}

export async function applyMigrations(
  connection: MigrationConnection,
  migrations: SqlMigration[],
) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)

  const sortedMigrations = [...migrations].sort((left, right) =>
    left.version.localeCompare(right.version),
  )
  const versions = new Set<string>()
  for (const migration of sortedMigrations) {
    if (!/^\d{3}_[a-z0-9_-]+$/.test(migration.version)) {
      throw new Error(`Invalid migration version: ${migration.version}`)
    }
    if (versions.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`)
    }
    versions.add(migration.version)
  }

  const appliedVersions: string[] = []

  for (const migration of sortedMigrations) {
    await connection.query('BEGIN')
    try {
      await connection.query('SELECT pg_advisory_xact_lock(541245778)')
      const result = await connection.query(
        'SELECT version FROM schema_migrations WHERE version = $1',
        [migration.version],
      )
      if (result.rows.length === 0) {
        const statements = migration.contents
          .split(';')
          .map((statement) => statement.trim())
          .filter(Boolean)
        if (statements.length === 0) {
          throw new Error(`Migration ${migration.version} has no SQL statements`)
        }
        for (const statement of statements) {
          await connection.query(statement)
        }
        await connection.query('INSERT INTO schema_migrations (version) VALUES ($1)', [
          migration.version,
        ])
        appliedVersions.push(migration.version)
      }
      await connection.query('COMMIT')
    } catch (error) {
      await connection.query('ROLLBACK')
      throw error
    }
  }

  return appliedVersions
}
