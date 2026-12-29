import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { SyncModule } from '../sync/sync.module'
import { ServerLoadService } from './server-load.service'
import { WaitingRoomController } from './waiting-room.controller'
import { WaitingRoomService } from './waiting-room.service'

/**
 * 서버가 바쁠 때 앱과 웹을 막는 대기실의 대기열. DB 연결 풀은 전역 DatabaseModule 이, 올리기 · 받기의 자리는 SyncModule 이, 저장의
 * 자리는 ManualSaveModule 이 준다
 */
@Module({
  imports: [SyncModule, ManualSaveModule],
  controllers: [WaitingRoomController],
  providers: [ServerLoadService, WaitingRoomService],
  exports: [ServerLoadService],
})
export class WaitingRoomModule {}
