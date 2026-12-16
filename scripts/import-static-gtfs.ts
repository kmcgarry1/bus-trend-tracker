import {
  createCorkStaticSubset,
  fetchStaticGtfsArchive,
} from '../server/nta/cork-static.ts'
import { publishCorkStaticSubset } from '../server/db/static-gtfs.ts'
import { getDatabasePool } from '../server/db/pool.ts'

async function main() {
  const { buffer, sourceUrl } = await fetchStaticGtfsArchive()
  const subset = await createCorkStaticSubset(buffer, sourceUrl)
  const pool = getDatabasePool()
  try {
    const result = await publishCorkStaticSubset(pool, subset)
    console.log(
      JSON.stringify({
        status: 'published',
        sourceUrl,
        versionId: result.versionId,
        ...result.counts,
      }),
    )
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown static GTFS import failure'
  console.error(`Static GTFS import failed: ${message}`)
  process.exitCode = 1
})
