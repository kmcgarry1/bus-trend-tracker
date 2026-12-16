import { collectCorkSnapshot } from '../server/collector/collect.ts'
import { loadSqlMigrations } from '../server/db/load-migrations.ts'
import { applyMigrations } from '../server/db/migrations.ts'
import { getDatabasePool } from '../server/db/pool.ts'

async function main() {
  const pool = getDatabasePool()
  try {
    const connection = await pool.connect()
    try {
      await applyMigrations(connection, await loadSqlMigrations())
    } finally {
      connection.release()
    }

    const result = await collectCorkSnapshot({ database: pool })
    console.log(
      JSON.stringify({
        runId: result.runId,
        status: result.status,
        vehicleCount: result.vehicleCount,
        stopArrivalCount: result.stopArrivalCount,
        alertCount: result.alertCount,
      }),
    )
    if (result.status === 'failed') process.exitCode = 1
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown collection failure'
  console.error(`Cork bus collection failed: ${message}`)
  process.exitCode = 1
})
