import { Module } from '@nestjs/common'

import { SyncModule } from '../sync/sync.module'
import { ServerLoadService } from './server-load.service'
import { WaitingRoomController } from './waiting-room.controller'
import { WaitingRoomService } from './waiting-room.service'

/** 서버가 바쁠 때 앱과 웹을 막는 대기실의 대기열. DB 연결 풀은 전역 DatabaseModule 이, 올리기 · 받기의 자리는 SyncModule 이 준다 */
@Module({
  imports: [SyncModule],
  controllers: [WaitingRoomController],
  providers: [ServerLoadService, WaitingRoomService],
  exports: [ServerLoadService],
})
export class WaitingRoomModule {}
