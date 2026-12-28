import { Module } from '@nestjs/common'

import { OwnerWrites, ownerWrites } from '../users/owner-writes'
import { WaitingRoomModule } from '../waiting-room/waiting-room.module'
import { SyncChangedController } from './sync-changed.controller'
import { SyncChangedService } from './sync-changed.service'

/**
 * 기록을 적는 화면이 묻는 `바뀐 것이 있나`. 서버가 바쁜지는 대기실과 같은 곳(ServerLoadService)에서 읽는다. SyncModule 에 두지 않은
 * 것은 WaitingRoomModule 이 SyncModule 을 가져와서, 거기에 두면 두 모듈이 서로를 가져오기 때문이다
 */
@Module({
  imports: [WaitingRoomModule],
  controllers: [SyncChangedController],
  providers: [SyncChangedService, { provide: OwnerWrites, useValue: ownerWrites }],
})
export class SyncChangedModule {}
