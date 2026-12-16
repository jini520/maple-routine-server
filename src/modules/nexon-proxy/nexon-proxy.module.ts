import { Module } from '@nestjs/common'

import { ClientsModule } from '../../clients/clients.module'
import { AuthModule } from '../auth/auth.module'
import { NexonProxyController } from './nexon-proxy.controller'
import { NexonProxyService } from './nexon-proxy.service'

/** 웹의 넥슨 로그인 사용자 대신 우리 키로 넥슨을 부르는 길. 표가 없고 세션은 AuthModule 것을 쓴다. */
@Module({
  imports: [AuthModule, ClientsModule],
  controllers: [NexonProxyController],
  providers: [NexonProxyService],
})
export class NexonProxyModule {}
