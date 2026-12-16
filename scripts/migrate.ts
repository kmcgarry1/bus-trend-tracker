import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import { getDatabasePool } from '../server/db/pool.ts'

async function main() {
  const pool = getDatabasePool()
  const connection = await pool.connect()
  try {
    const applied = await applyMigrations(connection, await loadSqlMigrations())
    if (applied.length === 0) {
      console.log('Database schema is already up to date.')
    } else {
      console.log(`Applied database migration(s): ${applied.join(', ')}`)
    }
  } finally {
    connection.release()
    await pool.end()
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown migration failure'
  console.error(`Database migration failed: ${message}`)
  process.exitCode = 1
})
