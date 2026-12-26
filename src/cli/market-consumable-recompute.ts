/**
 * 소비 시세를 거래권으로 다시 내기. `node dist/cli/market-consumable-recompute.js`
 *
 * 소비 시세를 월드마다 재다가 거래권마다로 바꾼 배포 바로 뒤에 한 번 돌린다. 소비 아이템의 지난 기준가를 모두 지우고 2026-12-17 부터
 * 낸 날의 소비 기준가를 다시 내며, MASPI 바스켓의 월드 줄을 거래권 한 줄로 합치고, 마지막 날의 앱 응답을 다시 만든다. 장비와, 고르면
 * 장비가 나오는 상자의 기준가 · 판정 · 이미 낸 MASPI 종가는 그대로다. 다시 돌려도 결과가 같다.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import * as schema from '../database/schema'
import { MarketDailyRepository } from '../modules/drop-market/market-daily.repository'
import { MarketPublishService } from '../modules/drop-market/market-publish.service'

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (url === undefined || url === '') throw new Error('DATABASE_URL 이 없다')
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 5_000 })
  try {
    const service = new MarketPublishService(new MarketDailyRepository(drizzle(pool, { schema })))
    const days = await service.recomputeConsumables()
    console.log(`소비 시세를 ${days}일 다시 냈다`)
  } finally {
    await pool.end()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
