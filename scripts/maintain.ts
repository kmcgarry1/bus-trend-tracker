import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import { getDatabasePool } from '../server/db/pool.ts'
import { maintainDatabase } from '../server/db/maintenance.ts'

async function main() {
  const pool = getDatabasePool()
  try {
    const connection = await pool.connect()
    try {
      await applyMigrations(connection, await loadSqlMigrations())
    } finally {
      connection.release()
    }

    const result = await maintainDatabase({ database: pool })
    console.log(JSON.stringify(result))
    if (result.warning) {
      console.warn('Database storage has reached at least 80% of its configured budget.')
    }
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown maintenance failure'
  console.error(`Database maintenance failed: ${message}`)
  process.exitCode = 1
})
