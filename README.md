# maple-routine-server

메이플 루틴 앱의 서버. NestJS MVC 에 Fastify 어댑터, DB 는 Drizzle 로 PostgreSQL.

설계 문서는 앱 저장소 `docs/foundation/server.md` 와 `ADR-016` 이다.

```
src/
  main.ts · app.module.ts · app.controller.ts(/healthz)
  config/      env 스키마와 ConfigModule
  common/      검증 파이프 · 예외 필터 · 로거
  database/    Drizzle 스키마(Model) · 마이그레이션 · 모듈
  clients/     넥슨 Open API · 넥슨 Open ID · 넥슨 버킷 · FCM
  modules/     기능. 모듈마다 controller · service · repository · job · dto
```

```
npm ci
npm run start:dev        # nest start --watch
npm test                 # jest. Nest 12 가 ESM 전용이라 --experimental-vm-modules 가 붙어 있다
npm run test:db          # 리포지토리 스펙까지. TEST_DATABASE_URL 이 가리키는 Postgres 에 마이그레이션을 돌리고 표를 비운다
npm run typecheck
npm run lint
npm run format
npm run db:generate      # schema.ts 변경 → migrations/ 에 SQL
npm run db:migrate       # DATABASE_URL 에 적용
npm run build && npm start
```

리포지토리 스펙은 진짜 Postgres 가 있어야 돈다. 없으면 건너뛴다. 맥에서는 colima 로 띄운다.

```
colima start
docker run -d --name mr-test-pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test -p 15432:5432 postgres:16-alpine
TEST_DATABASE_URL=postgres://test:test@127.0.0.1:15432/test npm run test:db
```

## 배포와 운영

기계 둘이다. **앱 박스**(Oracle `10.0.0.55`, `ubuntu@158.179.175.230`)가 nginx 와 이 서버(systemd)를 돌리고, **DB 박스**
(`10.0.0.192`, `ubuntu@152.69.225.126`)가 PostgreSQL 16 을 돌린다. DB 는 사설망에서만 받는다. 설계는 앱 저장소 `ADR-016` 결정 3 이다.
1.1.0 전환(2026-12-17)에서 서버를 도커 컨테이너에서 systemd 로 옮기고 앱 박스의 Docker 를 걷었다. 인스턴스 사양에 비해 Docker 가
무거웠기 때문이다(2026-11-21 사용자 지정, 이슈 #1176 · #1109).

```
앱 박스
  /srv/maple-routine-server/releases/<커밋>/   dist · node_modules · package.json · 마이그레이션. current 가 지금 판을 가리킨다. 최근 셋만 남는다
  /etc/maple-routine-server/env                값 전부(root:mapleroutine 640, 값은 큰따옴표). 이름 목록은 .env.example 과 src/config/env.schema.ts. 서비스와 마이그레이션이 같이 읽는다
  /etc/maple-routine-server/fcm-key.json       FCM 서비스 계정 키(root:mapleroutine 640). 유닛이 ProtectHome 이라 홈에 두면 못 읽는다
  /etc/systemd/system/maple-routine-server.service   deploy/maple-routine-server.service. 사용자 mapleroutine, 127.0.0.1:4000, 메모리 상한 400MB
  /usr/local/lib/nodejs/node-v22.*/            Node 22. /usr/bin/node 가 가리킨다(apt nodejs 18 의 파일은 dpkg-divert 로 /usr/bin/node.nodejs18)
  /etc/nginx/sites-available/mapleroutine      주소 넷(mapleroutine.store · api · admin · info)의 server 블록. 루트 · api 는 아래 서버 경로 snippet 을, 루트는 웹 snippet 도 include 하고, admin 은 모든 경로를 upstream maple_api 로 넘기며 auth_basic 을 건다
  /etc/nginx/sites-available/maple-routine-local   deploy/nginx/app-box-local.conf. 127.0.0.1:8080 에서 그림 · OTA 파일은 디스크에서 내고 나머지는 서버로
  /etc/nginx/snippets/mapleroutine-api-upstream.conf  deploy/nginx/app-box-api.conf. 루트 · api 의 서버 경로 · 점검 잠금 · 속도 제한
  /etc/nginx/conf.d/maple-api-upstream.conf    deploy/nginx/app-box-upstream.conf. upstream maple_api = 127.0.0.1:8080
  /etc/sysctl.d/60-maple-conntrack.conf        deploy/app-box-conntrack.sysctl.conf. 연결 추적 표 상한(아래 연결 추적 표)
  /etc/modules-load.d/maple-conntrack.conf     deploy/app-box-conntrack.modules.conf. 부팅 때 위 값이 들어가도록 모듈을 먼저 올린다
  /etc/nginx/conf.d/maple-web-origins.conf     deploy/nginx/app-box-web-origins.conf. nginx 가 답하는 응답에 CORS 를 허락하는 웹 주소. env 의 WEB_ORIGINS 와 같게 둔다
  /etc/nginx/snippets/mapleroutine-web.conf    앱 저장소 apps/web/deploy/mapleroutine-web.conf. 루트의 웹(/var/www/mapleroutine-web). 웹에 없는 주소는 안내 사이트 폴더에서 낸다
  /etc/nginx/snippets/mapleroutine-site.conf   info 가 include 하는 안내 사이트(/var/www/mapleroutine)
  /etc/nginx/nginx.conf                        gzip 설정. JSON 을 줄인다(아래 nginx 압축)
  /srv/maple-routine-assets/                   그림 파일(<sha256>.<확장자>). 서버(mapleroutine)가 쓴다
  /srv/maple-routine-ota/                      OTA 매니페스트 · latest · releases.json 과 files/(번들 · 에셋). 앱 저장소의 발행 스크립트가 올리고 서버는 읽기만 한다. 주인은 ubuntu
  /srv/maple-routine-maintenance/              점검 파일. 루트 주소는 maintenance.json, api 주소는 api/maintenance.json(아래 점검 잠금). 있으면 그 주소가 점검 중이다. 서버는 읽지 않고 nginx 만 읽는다. 주인은 ubuntu
DB 박스
  PostgreSQL 16 의 maple_routine(운영, 역할 maple_routine). pg_hba 는 앱 박스(10.0.0.55/32)만 scram 으로 받는다. max_connections 20
  /etc/postgresql/16/main/conf.d/maple-routine.conf      설정(shared_buffers 32MB · effective_cache_size 256MB · max_connections 20 · jit off). 앱 저장소 ADR-016 결정 3. listen_addresses · shared_buffers · max_connections 는 재시작해야 걸리고, 나머지는 select pg_reload_conf() 로 다시 읽는다
  1.1.0 전환 전의 운영 DB(maple_routine_1014)를 2027-01-17 무렵까지 남겨 둔다. 이 박스는 PostgreSQL 만 돌린다. 심사 때 쓴 사본 DB 와
  심사용 서버, 그 서버가 쓰던 nginx · Node 22 · 사용자 mapleroutine 은 지웠다
```

```
# 맥에서. 배포는 main 에서만 한다(아래 배포 규칙). main 의 체크아웃이나 워크트리에서 돌린다
git switch main && git pull --ff-only
deploy/deploy.sh ubuntu@158.179.175.230     # 맥에서 빌드해 올리고, 마이그레이션 · 판 바꾸기 · 재시작 · /healthz 확인까지 한다

# 앱 박스에서. 한 번 돌리는 명령(dist/cli)은 서비스와 같은 사용자 · 환경 파일로 돌린다
sudo systemd-run --quiet --wait --pipe --uid=mapleroutine --gid=mapleroutine \
  --property=EnvironmentFile=/etc/maple-routine-server/env --working-directory=/srv/maple-routine-server/current \
  /usr/bin/node dist/cli/<명령>.js

# 앱 박스에서. 로그와 상태
sudo journalctl -u maple-routine-server --since -10min --no-pager -o cat
systemctl show maple-routine-server -p MemoryCurrent -p NRestarts

# 되돌릴 때. 앞 판으로 current 를 돌리고 다시 켠다. 마이그레이션은 되돌리지 않는다
sudo ln -sfn /srv/maple-routine-server/releases/<앞 커밋> /srv/maple-routine-server/current && sudo systemctl restart maple-routine-server

# DB 를 직접 볼 때. DB 박스에서
sudo -u postgres psql maple_routine
```

- **배포는 main 에서만 한다**(2026-11-09 사용자 지정, 앱 저장소 `ADR-188` 결정 9). main 은 운영 박스에 배포된 것만 담는다. develop 의
  작업은 develop 을 head, main 을 base 로 PR 해 merge commit 으로 머지한 뒤 배포한다. develop 에 지금 앱과 호환되지 않는 변경이
  있는 동안에는 develop 을 main 에 머지하지 않고, main 에서 딴 hotfix 만 머지해 배포한다(앱 저장소 `ADR-188` 결정 9). `deploy.sh` 는
  서 있는 체크아웃의 커밋을 빌드하므로, develop 에 선 채로 돌리면 검토하지 않은 작업이 박스에 올라간다.
- **올리기는 `deploy/deploy.sh` 다.** 맥에서 빌드하고 `npm ci --omit=dev` 로 받은 `node_modules` 를 함께 올린다. 운영 의존성 가운데
  그림을 자르는 `sharp` 만 네이티브 파일이 플랫폼마다 달라, 박스의 플랫폼(linux · x64 · glibc)을 `npm ci` 에 주어 받는다(앱 저장소
  `ADR-020` 결정 19). 마이그레이션을 서비스와 같은 사용자 · 환경 파일로 돌린 뒤 판을 바꾸고 다시 켠다. 박스의 메모리가 952MB 라
  박스에서는 빌드하지 않는다.
- **env 의 값**(`/etc/maple-routine-server/env`). 1.1.0 전환 때 옛 운영 `.env` 의 값에 `HOST=127.0.0.1` · `ASSETS_DIR` · `OTA_DIR` ·
  `WEB_ORIGINS` 를 더하고, `PUBLIC_BASE_URL` 을 api 주소로, `FCM_KEY` 를 `/etc` 의 키로 바꿨다. `DATABASE_POOL_MAX` 는 기본 12 이고
  처음 올리기의 동시 상한 `SYNC_IMPORT_MAX_RUNS`(기본 2) · 받기와 올리기의 동시 상한 `SYNC_PUSH_PULL_MAX_RUNS`(기본 7) · 손으로 적는
  저장의 동시 상한 `MANUAL_SAVE_MAX_RUNS`(기본 2)를 더한 수보다 커야 서버가 뜬다. 세션 조회와 다른 경로에 연결이 남아야 하기
  때문이다. DB 박스의 `max_connections` 는 20 이고 관리자 몫이 3 이라, 운영 서버와 다른 서버의 풀을 합쳐 17 을 넘기지 않는다.
  심사용 서버처럼 풀을 줄여 띄우는 서버는 세 상한도 함께 줄인다. 저장의 상한이 기본값 2 로 더해져서, 풀만 줄인 옛 env 로는 서버가
  뜨지 않는다. 2026-12-29 운영 env 에는 넷 다 없어 기본값을 쓴다. 값을 고치면
  `sudo systemctl restart maple-routine-server` 다.
  - `HTTP_LISTENERS`(기본 32)는 서버가 포트 4000 에 여는 듣는 소켓 수다(앱 저장소 `ADR-016` 결정 19). 운영 env 에는 없어 기본값을
    쓴다. 열린 수는 `ss -ltnH 'sport = :4000' | wc -l` 로 본다. 소켓을 여럿 열려고 포트를 `reusePort` 로 열기 때문에, 서버를 손으로
    한 번 더 띄우면 포트가 겹친다는 에러 없이 둘 다 떠서 요청을 나눠 받는다. 서버는 유닛으로만 띄운다.
  - **`TOKEN_ENC_KEY_V1` 은 바꾸지 않는다**(앱 저장소 `ADR-099` 결정 43). 서버는 세션마다 넥슨 토큰을 이 키로 봉해 DB 에 두고 넥슨을
    부를 때마다 연다. 키가 바뀌면 모든 세션의 토큰을 열지 못해 넥슨 로그인 사용자 모두가 다시 로그인해야 한다. 1.1.0 전환에서도
    옛 운영 값을 그대로 옮겼다. 2026-11-24 키가 다른 서버에서 운영 DB 사본의 세션으로 재현했다.
  - 넥슨 로그인 값(`NEXON_IOS_CLIENT_ID` · `NEXON_IOS_CLIENT_SECRET` · `NEXON_ANDROID_CLIENT_ID` · `NEXON_ANDROID_CLIENT_SECRET` ·
    `NEXON_OPENID_SCOPES`)은 넥슨 애플리케이션 둘(iOS · 안드로이드)의 값이다. api 콜백(`https://api.mapleroutine.store/v1/auth/nexon/callback`)은
    2026-11-24 넥슨이 승인했다. `PUBLIC_BASE_URL` 이 api 주소여야 그 콜백이 인가 주소에 실린다. 값을 다시 넣을 때는 원본을 백업하고
    `sudoedit` 로 큰따옴표를 붙여 넣은 뒤 다시 켜고, `POST /v1/auth/nexon/login` 이 api 콜백이 든 인가 주소를 돌려주는지 본다.
  - `WEB_ORIGINS` 는 웹 주소와 웹 개발 서버 둘(`https://mapleroutine.store,http://localhost:3000`)이고, `WEB_RETURN_URL` 은
    `https://mapleroutine.store/auth/nexon` 이다(2026-12-17 웹을 낸 날 바꿨다, 아래 웹 넥슨 로그인). `WEB_ORIGINS` 를 고치면 nginx 의
    `conf.d/maple-web-origins.conf` 도 같게 고친다. 점검 상태는 nginx 가 답해서 그 목록으로 허락 헤더를 단다.
- **1.1.0 전환에서 옛 DB 를 옮긴 순서**(2026-12-17, 앱 저장소 `ADR-099` 결정 43 · 64 · 65). 두 주소를 점검으로 잠그고 옛 컨테이너를
  세운 뒤 `pg_dump` 로 백업했다. 옛 DB 를 `maple_routine_1014` 로 이름을 바꾸고 같은 이름의 빈 `maple_routine` 에 마이그레이션을 돌렸다.
  새 관리 화면에서 맞춘 크롭이 남도록 사본(`maple_routine_next`)의 `assets` · `image_crops` 를 먼저 넣고, `sudo -u postgres` 로 옮겼다.
  옛 DB 를 읽어야 해서 슈퍼유저로 돌린다.

  ```
  sudo -u postgres env OLD_DATABASE_URL='postgresql:///maple_routine_1014?host=/var/run/postgresql' \
    DATABASE_URL='postgresql:///maple_routine?host=/var/run/postgresql' \
    node /srv/maple-routine-server/current/dist/cli/move-old-db.js
  sudo -u postgres env DATABASE_URL='postgresql:///maple_routine?host=/var/run/postgresql' \
    node /srv/maple-routine-server/current/dist/cli/market-responses.js
  ```

  같은 운영 사본으로 연습하면 옮기기는 3분쯤 걸렸다(운영 2,011명 · 사용 로그 27만 줄).

- **처음 한 번 박스를 꾸미는 순서**: Node 22 를 nodejs.org 의 linux-x64 묶음(SHASUMS256 확인)으로 `/usr/local/lib/nodejs` 에 두고
  `/usr/bin/node` 를 잇는다(apt 의 nodejs 가 있으면 `dpkg-divert --local --rename` 으로 비킨다). `apt install nginx rsync`(rsync 는
  `deploy.sh` 가 쓴다). 시스템 사용자 `mapleroutine`, 위 폴더들, 환경 파일 · FCM 키, 유닛 · nginx 사이트 셋, 첫 `deploy.sh` 다.
  DB 박스의 pg_hba 는 앱 박스(10.0.0.55/32)의 접속만 scram 으로 받는다.

- **배포 규칙. 빌드는 맥에서 하고, 배포가 필요한 고침은 머지되면 묻지 않고 바로 배포한다**(2026-11-06 · 2026-12-08 사용자 지정,
  앱 저장소 `ADR-188` 결정 20). 배포하는 동안 사용자가 기능을 못 쓸 수 있어서, 끊긴 시간(재시작부터 `/healthz` 가 다시 답할
  때까지)과 그동안의 502 · 500 수를 보고에 적는다.
  - `systemctl restart` 뒤 `/healthz` 가 다시 답하기까지 10초 남짓이고, 그동안의 요청은 502 로 떨어진다(2026-12-17 배포 셋에서 0 · 1 ·
    2건). 앱은 서버 없이도 돌지만 그 사이 보낸 사용 로그 묶음은 사라지고 로그인 · 프렌즈 조회가 실패한다. 그래도 시각을 고르지 않고
    바로 하는 것은 머지된 고침을 사용자가 기다리지 않게 하려는 것이다. 사용자가 시각을 정해 주면 그 시각에 한다.
  - 서버는 내릴 때 새 연결을 받지 않고, 처리 중이던 요청에 답한 뒤에 끝난다(앱 저장소 `ADR-016` 결정 20). 끝나는 데 걸리는 시간은
    그때 가장 오래 걸리는 요청만큼이고 위의 10초에 더해진다. 20초(유닛의 `TimeoutStopSec`)를 넘기면 systemd 가 끝낸다. 걸린 시간은
    `sudo journalctl -u maple-routine-server | grep -E "Stopping|Stopped|timed out"` 로 본다.
  - 무중단 전환(새 서버를 옆에 띄우고 nginx 를 넘기는 것)은 아직 안 한다. 공지 폴러 같은 예약 작업이 두 서버에서 함께 돌면 알림이
    두 번 나간다. 예약 작업을 한쪽에서만 돌게 막은 뒤에야 할 수 있다.
- **그림은 `/images` 에서 올린다**(앱 저장소 `ADR-103`). 파일은 `/srv/maple-routine-assets/` 에 내용 해시 이름으로 쌓이고,
  표 `assets` 의 한 줄이 분류(`category`) · 파일 이름(`file_name`) · 확장자(`extension`)와 해시를 잇는다(앱 저장소 `ADR-099` 결정 61).
  옛 해시 파일은 지우지 않는다. 옛 목록을 받은 앱이 아직 받는 중일 수 있다. 16KB 이하의 그림을 이은 묶음(`<sha256>.pack`)도
  서버가 게임 데이터 응답을 다시 만들 때 이 디렉터리에 쓴다. 앱이 처음 켤 때 작은 그림을 이 파일 하나로 받는다(앱 저장소
  `ADR-020` 결정 18). 크롭으로 잘라 쓰는 큰 그림을 쓰는 곳 크기로 자른 그림(`<sha256>.webp`)도 같은 때 쓴다(앱 저장소 `ADR-020`
  결정 19). 웹 타일 모양으로 자른 그림은 웹만 쓰므로 응답의 `assets.webFiles` 에 싣고 묶음에는 넣지 않는다. 옛 묶음 · 자른 그림도 지우지 않는다. 서버는 자른 그림과 묶음의 줄을 이 디렉터리의 기록 파일 `image-cuts.json` ·
  `asset-pack.json` 에 적어 두고, 다시 켜면 그 기록으로 다시 자르거나 묶지 않는다. 기록 파일은 지워도 된다. 지우면 다음에 켤
  때 다시 자르고 묶어서, 켠 뒤 응답을 만드는 데 십수 초가 걸린다(1.1.0 심사 때 DB 박스에서 14초). 게임 데이터 표의 그림 칸은 그림 표의 `id` 를 FK 로
  가리킨다(앱 저장소 `ADR-187` 결정 3). 그래서 쓰이는 그림은 지울 수 없다. 관리 API 는 그림 id 를 받는다. 크롭은 종류와 그림
  id 로 가리키고 폭 · 가로 · 세로 위치를 숫자(%)로 받는다(앱 저장소 `ADR-099` 결정 61 · 65). 그림 여러 장을 한 번에 올릴 때는 맥에서
  `npm run build && ADMIN_AUTH=아이디:비밀번호 node dist/cli/seed-assets.js https://admin.mapleroutine.store <그림 폴더>` 이다. 관리 화면은
  admin 주소에서만 열리므로(앱 저장소 `ADR-016` 결정 14) 루트 주소를 주면 404 다. 폴더 안의
  `<폴더>/<이름>.<확장자>`(`bosses/bellona.webp`)를 분류로 읽고, 이미 있는 그림은 건너뛴다. 로컬 nginx(`deploy/nginx/app-box-local.conf`)는 이렇게 둔다.

  ```
  location /assets/ {
      alias /srv/maple-routine-assets/;
      add_header Cache-Control "public, max-age=31536000, immutable";
      try_files $uri =404;
  }
  ```

  디렉터리는 `sudo install -d -o mapleroutine -g mapleroutine -m 755 /srv/maple-routine-assets` 로 만든다. 홈 디렉터리 아래에 두면
  nginx(www-data)가 못 읽고, 다른 사용자가 주인이면 서버가 못 쓴다. 밤 백업은 아직 없다(2026-12-16 확인, 앱 저장소 `ADR-020`). 두 박스 모두 cron 과 systemd 타이머에 백업 작업이 없고,
  DB 는 마이그레이션이 든 배포 전에 손으로 `pg_dump` 를 받는다. 박스가 회수되면 이 디렉터리도 함께 사라진다.

- **OTA 는 앱 저장소의 `node scripts/publish-rn-ota.mjs` 가 올린다**(앱 저장소 `ADR-011` 결정 1 · 13). 스크립트가 맥에서 rsync 로
  `/srv/maple-routine-ota/` 에 쓰고, 서버는 `GET /v1/ota/manifest` · `GET /v1/ota/latest` 로 매니페스트만 읽어 준다. 번들과 에셋은
  nginx 가 `files/` 를 바로 낸다. 번들은 옆에 둔 `.gz` 를 `gzip_static` 이 그대로 내준다. 최근 세 번의 발행이 쓰지 않는 파일은
  스크립트가 지운다. 로컬 nginx(`deploy/nginx/app-box-local.conf`)는 이렇게 둔다.

  ```
  location /ota/files/ {
      alias /srv/maple-routine-ota/files/;
      gzip_static on;
      gzip_vary on;
      add_header Cache-Control "public, max-age=31536000, immutable";
      try_files $uri =404;
  }
  ```

  디렉터리는 `sudo install -d -o ubuntu -g ubuntu -m 755 /srv/maple-routine-ota /srv/maple-routine-ota/files` 로 만든다. 서버는 읽기만
  하므로 주인이 ubuntu 여도 된다. `/v1/` 의 속도 제한은 매니페스트에만 걸리고 `/ota/files/` 에는 안 걸린다.
  - 루트(1.0.14 까지)와 api(1.1.0 부터) 두 주소가 같은 목록을 읽는다. 1.1.0 전환 때 DB 박스에 있던 1.1.0 의 목록을 이 박스로
    옮기고 1.0.14 의 지문을 뺐다(앱 저장소 `ADR-099` 결정 43 · 64). 그래서 1.0.14 바이너리는 스토어 업데이트 모달을 본다.

- **웹 넥슨 로그인은 api 주소로 받는다**(2026-12-01 사용자 선택, 앱 저장소 #1330). 넥슨 웹 애플리케이션에는 api 콜백
  (`https://api.mapleroutine.store/v1/auth/nexon/callback`)만 등록되어 있다. 1.1.0 전환 전에는 api 주소가 DB 박스의 서버 develop 으로
  갔고, 전환 뒤에는 이 서버가 받는다.
  - env(`/etc/maple-routine-server/env`): `NEXON_WEB_CLIENT_ID` · `NEXON_WEB_CLIENT_SECRET`(콘솔의 웹 애플리케이션 값),
    `WEB_RETURN_URL`(로그인이 끝나고 receipt 를 실어 돌아갈 웹 주소). 운영 웹의 `https://mapleroutine.store/auth/nexon` 이다. 값이 하나라서
    웹 개발 서버(`localhost:3000`)에서 시작한 넥슨 로그인도 운영 웹으로 돌아가고, 짝이 시작한 탭에만 있어 마무리하지 못한다. 개발
    서버에서는 API 키 로그인이나 이미 받은 세션으로 본다. `WEB_RETURN_URL` 이 없으면 웹 로그인 시작이 500 이다. `WEB_REDIRECT_URI` 는
    비워 둔다. 비면 `PUBLIC_BASE_URL` 에 콜백 경로를 붙인 위 api 콜백이다.
  - 웹은 넥슨에 가기 전에 `/v1/auth/nexon/web` 을 거치고, 서버가 거기서 10분짜리 쿠키를 남긴다. 넥슨 동의 화면의 `취소` 는 state 없이
    오므로 콜백이 이 쿠키로 웹인지 가려 웹 주소로 돌려보낸다. 두 주소의 쿼리에는 state 가 들어서 nginx 둘과 서버 로그가 쿼리를 남기지
    않는다.

- **연결 추적 표(`nf_conntrack`)의 상한은 65,536 이다.** 앱 박스의 방화벽이 연결마다 이 표에 한 줄을 두고, 표가 차면 커널이 새 연결의
  패킷을 버린다. 닫힌 연결도 120초 남는다. 기본 상한은 메모리로 정해져 7,680 이었다. 2026-12-18 10:01 ~ 10:06 KST 에 넥슨 공지 알림을 받고
  앱을 연 기기들이 그림을 함께 받아 한 분에 15,339건이 오자 표가 찼고, 동기화와 사용 로그 76건이 504 로 실패했다(앱 저장소 #1677).
  - 2026-12-19 평소에 재면 닫힌 연결의 열에 아홉이 박스 안의 nginx 둘과 서버 사이의 것이었다. 그래서 두 구간(주소 nginx → 8080, 8080 →
    4000)이 연결을 다시 쓴다(`deploy/nginx/app-box-upstream.conf` · `app-box-local.conf` 의 `keepalive`).
  - 표가 가득 차면 커널 메모리를 20MB 안팎 쓸 것으로 어림했다(한 줄 320바이트).
  - 적용은 파일 둘을 위 목록의 자리에 root 로 두고 `sudo modprobe nf_conntrack && sudo sysctl --system` 이다. nginx 는 파일을 바꾸고
    `sudo nginx -t && sudo systemctl reload nginx` 다. 서버는 다시 켜지 않는다.
  - 찼는지는 `sudo journalctl -k | grep "table full"` 로, 지금 쓰는 줄 수는 `sysctl net.netfilter.nf_conntrack_count` 로 본다.
- **nginx 압축. JSON 응답은 nginx 가 gzip 으로 줄인다**(2026-11-20 사용자 지정, 앱 저장소 `ADR-016` 결정 3). `game-data` 전체 받기가
  1,018KB 에서 241KB 로, 앱을 열 때마다 두 번 받는 소식 목록이 23KB 에서 8KB 로 준다. `/etc/nginx/nginx.conf` 의 `http` 블록은 이렇다.

  ```
  gzip on;
  gzip_vary on;
  gzip_proxied any;
  gzip_comp_level 5;
  gzip_min_length 1024;
  gzip_types application/json;
  ```

  - 줄이는 곳은 안쪽 nginx(`deploy/nginx/app-box-local.conf`, 127.0.0.1:8080)다. 주소 nginx 는 이미 줄인 응답을 그대로 넘긴다.
  - `location /v1/ota/` 블록에는 `gzip off;` 가 있지만 매니페스트는 gzip 으로 나간다(2026-12-27 운영에서 11,424바이트가 3,310바이트).
    그 블록은 주소 nginx 의 것이고, 안쪽 nginx 가 먼저 줄이기 때문이다. 앱은 계속 그렇게 받아 왔으므로 그대로 둔다.
  - 프렌즈 스트림 블록은 이미 `gzip off;` 다. 서버가 NDJSON 을 줄여 보낸다.
  - 공지 목록(`GET /v1/notices`)과 게임 데이터(`GET /v1/game-data`)는 서버가 줄인 몸을 담아 두었다가 `Content-Encoding: gzip` 으로
    낸다. nginx 는 이미 줄인 응답을 다시 줄이지 않는다. 요청마다 nginx 가 1.2MB 를 줄이지 않게 하려는 것이다(앱 저장소 `ADR-016`
    결정 18).
  - nginx 는 줄이며 ETag 앞에 `W/` 를 붙인다. 서버가 줄여 보낸 응답에는 붙이지 않는다. 그래서 앱이 가진 ETag 는 `W/` 가 붙은 것과 안
    붙은 것이 섞인다. `game-data` · 시세의 `If-None-Match` 비교는 `W/` 를 떼고 본다. 이 비교를 바꾸면 304 가 사라진다.

- **기록을 적는 화면은 10초마다 바뀐 것이 있는지 묻는다**(앱 저장소 `ADR-575`). 앱과 웹은 그 화면이 보이는 동안
  `POST /v1/sync/changed` 에 받기와 같은 번호(`cursors`)를 보내고, 서버는 그 번호 뒤에 쓴 주인이 있는지(`changed`)와 다시 물을
  초(`nextSeconds`)를 답한다. 바뀐 것이 있을 때만 기기가 받기를 보낸다.
  - 답할 때 DB 를 읽지 않는다. 주인의 쓰기 잠금을 쥘 때(`lockOwners`) 변경 번호를 하나 받아 주인마다 마지막 쓰기로 메모리에
    적어 두고(`OwnerWrites`), 그것과 견준다. **기록 표에 쓰는 곳을 더할 때 이 잠금을 빠뜨리면 그 쓰기가 다른 기기에 알려지지
    않는다.** 부계정 등록 줄은 기록 표가 아니라 잠금을 쥐지 않으므로, 등록 · 해제가 줄을 바꿨을 때 따로 적는다
    (`NexonAccountsRepository`).
  - 장부는 서버 메모리에 있고 재시작하면 빈다. 띄울 때의 순번을 읽어 두고, 적힌 것이 없는 주인은 보낸 번호가 그 순번보다 작을
    때만 바뀐 것으로 답한다. 그래서 재시작 뒤에는 기록 화면을 연 기기가 한 번씩 받는다. **서버 프로세스를 둘 이상 띄우면 장부가
    갈라져 다른 프로세스의 쓰기를 알지 못한다.**
  - 신원을 찾지 않는다. 답은 보낸 주인 id 에 대한 것이고, 그 id 는 그 사람의 기기만 안다.
  - 다시 물을 초는 `SYNC_CHANGED_POLL_S`(기본 10)이고, 서버가 바쁜 동안에는 `SYNC_CHANGED_BUSY_POLL_S`(기본 30)다. 바쁜 기준은
    아래 대기실과 같다(`ServerLoadService` 의 `busy`).

- **손으로 적는 저장은 기능마다의 경로로 받는다**(앱 저장소 `ADR-579`). 사용자가 눌러서 하는 저장은 `POST /v1/<기능>/<동작>` 으로
  오고, 서버가 받은 뒤에야 기기가 저장을 마친다. 기능은 열셋(`cashbook` · `item-drop` · `boss-profit` · `boss-scheduler` ·
  `content-scheduler` · `inventory` · `mvp-grade` · `settings` · `character` · `today` · `stats` · `utility` ·
  `party-appointments`)이고, 모듈마다 컨트롤러가 경로와 그 경로가 받는 표만 갖는다. 적는 일은 `manual-save` 모듈의
  `ManualSaveRepository.save` 하나다.
  - 본문은 올리기와 같은 `{ records: [{ table, action, row }] }` 이고, 표마다의 쓰기 규칙도 올리기와 같은 것(`TABLE_WRITERS`)이다.
    올리기와 달리 **한 요청의 기록을 한 트랜잭션에 적는다.** 하나라도 거절되면 아무것도 남지 않는다. 받으면 200 과 기록마다 남은
    줄의 id(`results`, 보낸 차례), 그 경로가 받지 않는 표나 틀린 모양은 400, 쓰기 규칙이 거절하면 409 와 거절된 기록 · 코드다.
    같은 요청을 다시 받아도 답이 같아서, 기기는 답을 못 받으면 같은 요청을 한 번 더 보낸다. 답이 달라지는 경우가 하나 있다.
    앞 요청이 적은 줄을 서버가 그 자리에서 다른 줄로 합치며 지웠을 때다(다른 기기의 처치한 수익 건이 있는 묶음에 처치 전 수익
    건과 드롭을 적은 저장, 다른 기기가 같은 내용으로 먼저 적은 줄과 같아지게 고친 저장). 다시 받은 요청은 지운 줄의 수정이라
    `record_deleted` 로 거절한다. 앞 요청이 적은 것은 남아 있고, 기기는 닫고 받아서 그것을 본다. 지운 줄을 받아 주지 않는 것은
    그러면 기기에만 남는 줄이 생기기 때문이다.
  - 저장 한 번은 도착해서 답할 때까지 `MANUAL_SAVE_TIME_LIMIT_MS`(기본 8000)밀리초를 쓴다. 자리를 기다린 시간도 든다. 넘기면
    적던 것을 되돌리고 503 으로 답한다. 기록 사이마다 시각을 보고, 문장 하나가 남은 시간을 넘기지 못하게 그 트랜잭션의
    `statement_timeout` 을 남은 시간으로 둔다(다른 쓰기가 쥔 주인 잠금을 기다리는 시간). 한도가 없으면 기기가 10초 뒤에 실패로
    알린 저장을 서버가 그 뒤에 적고, 느린 저장 하나가 둘뿐인 자리를 오래 쥔다. 값은 기기와 nginx 의 10초보다 짧아야 한다.
  - 주인의 쓰기 잠금은 적기 전에 모아서 한 번에 쥔다(`lockOwners` 한 번). 기록마다 따로 쥐면 주인이 다른 기록을 반대 차례로 실은
    두 저장이 서로를 기다려 Postgres 가 하나를 끊는다.
  - 앞 기록이 유일 기준이 같은 줄로 합쳐지면, 뒤 기록의 칸 가운데 그 id 를 담은 것을 남은 줄의 id 로 바꿔 적는다.
  - 자리는 올리기 · 받기와 따로 둔다(`ManualSaveSlots`, `MANUAL_SAVE_MAX_RUNS` 기본 2). 함께 쓰면 누른 저장이 묶음 올리기 뒤에
    줄을 선다. 자리가 없으면 `SYNC_PUSH_PULL_WAIT_MS` 동안 기다리고, 그래도 없으면 503 과 `Retry-After` 다. `서버 상태` 로그의
    `saveActive` · `saveWaiting` 이 도는 저장과 자리를 기다리는 저장의 수다.
  - **저장 동작을 더할 때는 그 기능의 컨트롤러에 `@SaveRoute('<동작>')` 과 받는 표를 더한다.** 새 기능이면 모듈을 만들어
    `ManualSaveModule` 을 가져오고 `app.module.ts` 에 넣는다. 경로와 받는 표의 목록은 `save-routes.spec.ts` 가 견준다. 받는 표는
    기기의 경로 표(앱 저장소 `packages/core/features/manual-save/routes.ts`)와 같아야 한다. 기기가 싣는 표를 서버가 받지 않으면
    그 저장은 늘 400 이다.
  - 본문 상한은 저장 경로만 1MB 다(`SAVE_BODY_LIMIT_BYTES`). `@SaveRoute` 가 경로 설정에 표식을 남기고, `registerSaveBody` 가
    경로를 등록할 때 그 표식이 있는 경로의 상한만 올린다. 나머지 경로는 앱 전체의 256KB 그대로다. 추적 방식을 수동으로 바꾸는
    저장이 가장 크다. 추적하는 캐릭터 모두의 추적 항목을 한 요청에 실어, 캐릭터 49개에 항목이 46개씩이면 2,254건 · 600KB
    남짓이다. 운영 nginx 의 api 블록은 `client_max_body_size` 를 두지 않아 기본 1MB 이고, 서버의 상한을 그보다 올리려면 nginx 도
    함께 올려야 한다. 한 저장이 싣는 기록은 3,000건까지다(`MANUAL_SAVE_RECORD_LIMIT`).
  - 한 트랜잭션 안에서 같은 캐릭터 줄 · 메이플 ID 줄 · 대상 줄은 한 번만 찾는다(`oncePerTx`). 기록마다 다시 찾으면 2,254건의
    저장이 질의 만 삼천여 번이 되고, 앱 박스와 DB 박스 사이 왕복(0.5ms 남짓)만으로 기기가 기다리는 10초에 닿는다. 한 번만 찾으면
    기록마다 질의 하나다. 맥의 테스트 DB 에서 2,254건이 4.2초에서 0.9초로 줄었다.
  - nginx 는 이 경로들을 `/v1/` 의 10초로 읽는다. 기기도 첫 요청을 10초 기다려서 nginx 의 504 가 먼저 올 수 있고, 기기는 502 ·
    504 를 답을 못 받은 것으로 읽어 같은 요청을 한 번 더 보낸다.

- **거절한 기록은 요청마다 로그 한 줄로 남긴다**(앱 저장소 `ADR-099` 결정 18). 올리기는 `올리기 거절`, 처음 올리기는
  `처음 올리기 거절`, 손으로 적는 저장은 `저장 거절` 이다. 그 요청의 거절을 표 · 코드 · 사유로 묶어 세고, `rejected` 에
  `table` · `code` · `reason` · `count` 로 싣는다. 거절이 없는 요청은 남기지 않는다. 거절은 응답에만 실려서, 이 로그가 없으면
  기기가 `duplicate_record` · `record_deleted` 를 받고 제 줄을 지운 일을 운영에서 세지 못한다.
  - 사유는 `: ` 앞의 문장만 싣는다. 뒤에 붙는 값이 줄 id 와 메이플 ID 해시다. 누구의 요청인지도 싣지 않는다.
  - 기록의 겉(`table` · `action` · `row`)이 틀려 표를 모르는 거절은 `table` 이 `null` 이다.
  - `sudo journalctl -u maple-routine-server --since -1day --no-pager -o cat | grep 거절` 로 본다.

- **서버 대기실은 몰림을 앱을 여는 때에 펼친다**(앱 저장소 `ADR-548`). 앱과 웹은 켤 때와 30분 넘게 나갔다 돌아올 때
  `GET /v1/waiting-room` 으로 묻고, 기다리라는 답이면 쓰던 화면 위에 대기실을 덮고 우리 서버로 가는 요청을 멈춘다. 서버는 초당
  `WAITING_ROOM_ADMIT_PER_S`(기본 3)대를 들이고, 쌓인 몫으로 한꺼번에 `WAITING_ROOM_BURST`(기본 10)대까지 바로 들인다. 그보다 빨리
  오면 줄을 세운다. 서버가 바쁜 동안에는 몫을 채우지 않는다. 바쁜 것은 셋 가운데 하나다. DB 연결을 기다리는 요청이 있거나
  (`pool.waitingCount > 0`), 받기 · 올리기가 서버 안에서 자리를 기다리거나(`SyncRunSlots` 의 `waiting > 0`), 가장 최근 1초의
  이벤트 루프 평균 지연이 `WAITING_ROOM_BUSY_LOOP_DELAY_MS`(기본 100)를 넘는 것이다. 세 상한의 합(11)이 연결 풀(12)보다 작아
  연결만 보면 몰려도 바쁜 줄 모른다. 앞의 둘은 DB 쪽의 줄이라 Node 가 밀려도 비어 있다. 이벤트 루프 지연은 Node 가 할 일을 제때
  돌리지 못해 밀린 시간이고, 조용한 서버에서는 10ms 아래다.
  - 기본값은 2026-12-24 에 운영 DB 사본을 맥에 띄우고 12-22 공지 몰림을 흉내 내 재서 정했다. 지연 기준 100 은 2026-12-27 에
    12-26 공지 몰림을 재생해 정했다. 재는 법과 잰 값은 앱 저장소 `ADR-548` 결정 10 에 있다. 몰림 때 `대기열` · `서버 상태` 로그와
    504 를 보고 env 로 고친다. 지연 기준은 맥에서 잰 값이라, 운영 박스에서 지연이 그 값을 넘을 때의 응답 시간을 `서버 상태` 로그와
    요청 로그로 맞춰 보고 고친다.
  - 운영 env 는 2026-12-29 부터 `WAITING_ROOM_ADMIT_PER_S` 5 · `WAITING_ROOM_BURST` 15 다(사용자 지정, 앱 저장소 `ADR-548` 결정
    10). 코드의 기본값은 3 · 10 그대로다. 듣는 소켓을 늘린 서버에서 재어 기기가 차례 없이 들어가지 않는 것을 본 값이 여기까지다.
    다음 몰림 때 대기열이 선 동안의 `서버 상태` 로그와 대기실 요청의 499 를 보고 기본값을 정한다.
  - 기다리는 기기는 `WAITING_ROOM_POLL_S`(기본 3)초마다 다시 묻는다. 그 세 배 동안 묻지 않으면 줄에서 빼고, 번호는
    `WAITING_ROOM_REMEMBER_S`(기본 1800)초 기억한다. 그 안에 다시 물으면 차례가 지났으면 바로 들이고, 아니면 원래 차례로 넣는다.
  - 대기열은 서버 메모리에 있다. DB 를 쓰지 않아 몰린 때도 바로 답한다. 재시작하면 비고, 기다리던 기기는 다음 물음에 새로 줄을 선다.
  - 줄이 있는 동안 10초마다 `대기열` 로그가 한 줄 남는다. `waiting` 은 지금 기다리는 수, `admitted` 는 지난 줄 뒤에 들인 수다.
    `sudo journalctl -u maple-routine-server --since -30min --no-pager -o cat | grep 대기열` 로 본다.
  - 서버는 10초마다 `서버 상태` 로그를 한 줄 남긴다(`ServerLoadService`). 몰린 순간에 서버가 얼마나 밀렸는지를 지난 뒤에도 볼 수
    있게 한다. `loopDelayMeanMs` · `loopDelayMaxMs` 는 그 10초의 이벤트 루프 지연(1초 평균들의 평균과 가장 긴 지연)이다.
    `cpuPercent` 는 서버 프로세스가 쓴 CPU 이고 코어 하나를 다 쓰면 100 이다. `dbConnections` · `dbIdle` · `dbWaiting` 은 연결 풀의
    연결 수 · 쉬는 수 · 연결을 기다리는 요청 수다. `syncActive` · `syncWaiting` 은 받기 · 올리기가 도는 수와 자리를 기다리는 수이고,
    `saveActive` · `saveWaiting` 은 손으로 적는 저장의 같은 수다.
    `rssMb` · `heapUsedMb` 는 메모리다. `sudo journalctl -u maple-routine-server --since -30min --no-pager -o cat | grep '서버 상태'`
    로 본다.
  - 대기실을 모르는 옛 앱은 켜자마자 받기 · 올리기를 부른다. 그 둘이 연결 풀을 다 잡지 않게 합친 동시 상한
    (`SYNC_PUSH_PULL_MAX_RUNS`)을 둔다. 넘친 요청은 신원을 찾기 전에 `SYNC_PUSH_PULL_WAIT_MS`(기본 5000)밀리초 동안 자리를 기다리고,
    그래도 없으면 503 과 `Retry-After`(2~10초)로 답한다. 돌려준 자리는 먼저 온 요청부터 받는다. 대기실로 들인 새 앱도 받기가 겹치면
    상한에 닿아, 바로 거절하면 처음 동기화 중인 기기에 실패 화면이 뜨기 때문이다. 처음 올리기의 상한은 기다리지 않는다. 한 요청이
    몇 초씩 걸려 기다려도 자리가 나지 않는다. 두 상한의 자리는 나눠 둔다. 함께 쓰면 줄을 서는 받기 · 올리기가 난 자리를 먼저 가져가
    처음 올리기가 밀렸다.
  - 앱은 받기 · 올리기 · 처음 올리기 · 요약을 20초까지 기다린다. nginx 는 `/v1/sync/` 만 `/v1/` 에서 떼어 25초까지 읽고(`deploy/nginx/app-box-api.conf`),
    다른 `/v1/` 은 10초에 끊는다. 앱의 제한이 먼저 걸리게 5초 길게 둔다. 앱이 끊어도 서버는 그 요청을 끝까지 처리해, 짧게 끊으면
    느린 때 같은 일을 두 번 한다. 이 파일을 고치면 snippet 자리에 두고 `sudo nginx -t && sudo systemctl reload nginx` 다. 20초 앱을
    내기 전에 nginx 를 먼저 바꾼다.
  - nginx 의 속도 제한(`notice_api`, IP 마다 초당 10건 · 몰아서 20건)도 이 경로에 걸린다. 걸리면 503 이고 앱은 모름으로 읽어, 기다리던
    기기는 두 번 잇달아 모르면 연다. 3초마다 묻는 기기가 한 IP 뒤에 30대 넘게 있어야 닿는다. 2026-12-20 ~ 22 에 걸린 요청 321건 가운데
    274건이 한 IP 였고, 걸린 IP 는 모두 9개였다.

- **점검 잠금은 맥에서 `npm run maintenance` 로 켜고 끈다**(앱 저장소 `ADR-261`). 앱 전체를 점검 화면으로 막는다. 서버의 표를 옮길
  때처럼 앱이 서버에 쓰면 안 되는 작업에만 쓴다. 재시작만 하는 배포에는 켜지 않는다.

  ```
  npm run build
  npm run maintenance -- on --target api --until "2026-12-02 06:00"   # 켠다. 대상은 api · root · both 가운데 꼭 적는다. 시각은 한국 시각이고 안 적어도 된다
  npm run maintenance -- status                                       # 두 주소에 앱이 묻는 그대로 물어 본다. --target 으로 하나만 볼 수 있다
  npm run maintenance -- off --target api                             # 끈다
  ```

  점검 상태는 주소마다 앱 박스의 파일 하나다(앱 저장소 `ADR-261` 결정 3). 파일이 있으면 그 주소가 점검 중이다. 스크립트가 SSH 로
  파일을 쓰고 지운다. 서버가 아니라 nginx 가 읽는 것은 서버를 내린 동안에도 앱이 점검 중인 것을 알아야 하기 때문이다.

  | 대상   | 묻는 앱     | 파일                                                  | 스크립트가 묻는 주소                            |
  | ------ | ----------- | ----------------------------------------------------- | ----------------------------------------------- |
  | `root` | 1.0.14 까지 | `/srv/maple-routine-maintenance/maintenance.json`     | `https://mapleroutine.store/v1/maintenance`     |
  | `api`  | 1.1.0 부터  | `/srv/maple-routine-maintenance/api/maintenance.json` | `https://api.mapleroutine.store/v1/maintenance` |
  - 주소마다 나눈 것은 1.1.0 으로 전환할 때 api 를 먼저 잠그고 루트는 1.1.0 이 스토어에 나온 뒤에 잠그기 때문이다(앱 저장소
    `ADR-099` 결정 43 · 64). 파일이 하나면 api 를 잠그는 순간 1.0.14 사용자도 업데이트가 나오기 전부터 잠긴다.
  - `on` · `off` 는 대상을 꼭 받는다. 기본값이 있으면 대상을 빠뜨렸을 때 1.0.14 사용자를 잘못 잠글 수 있다. 끝나면 두 주소의 상태를
    찍고, 대상 주소가 켰는데 200 이 아니거나 껐는데 204 가 아니면 실패로 끝난다. nginx 가 읽지 않는 자리에 파일을 쓰면 아무 일도
    일어나지 않기 때문이다.
  - 앱은 `GET /v1/maintenance` 로 묻는다. 파일이 있으면 그 내용이 200 으로, 없으면 204 가 간다. 앱은 켜자마자, 돌아올 때, 쓰는
    동안 5분마다, 잠긴 동안 30초마다 묻는다. 그래서 켠 뒤 5분이 지나면 켜져 있던 앱도 잠기고, 끈 뒤 30초 안에 풀린다.
  - 점검 중에는 nginx 가 `/v1/` 요청을 서버로 넘기지 않고 503 으로 답한다. 잠금 코드가 없는 옛 번들도 서버의 값을 바꾸지 못하게
    하려는 것이다. `/v1/maintenance` 와 OTA 확인(`/v1/ota/`)만 예외다. 관리 화면(admin 주소)은 막지 않는다.
  - 503 으로 점검을 알리지 않는 것은 nginx 가 속도 제한에 걸린 요청에도 503 을 내기 때문이다.

  루트와 api 는 같은 서버 경로 snippet(`/etc/nginx/snippets/mapleroutine-api-upstream.conf`, 이 저장소의 `deploy/nginx/app-box-api.conf`)을
  include 한다(앱 저장소 `ADR-016` 결정 14). 그 snippet 은 점검 디렉터리를 변수 `$maintenance_dir` 로 받고, include 하는 server 블록이
  먼저 `set` 한다. `/v1/` 과 `/v1/friends/stream` 두 블록에는 맨 위에 `if`
  를 넣고, 나머지 줄은 그대로 둔다.

  ```
  server {
      server_name api.mapleroutine.store;
      ...
      set $maintenance_dir /srv/maple-routine-maintenance/api;   # 루트 server 블록은 /srv/maple-routine-maintenance
      include snippets/mapleroutine-api-upstream.conf;
  }

  # 점검 상태. 이 주소의 파일이 있으면 점검 중이다. 웹이 다른 주소에서 읽으므로 웹 주소에 CORS 를 허락한다.
  location = /v1/maintenance {
      root $maintenance_dir;
      add_header Cache-Control "no-store" always;
      add_header Access-Control-Allow-Origin $maple_web_origin always;
      add_header Vary Origin always;
      try_files /maintenance.json =204;
  }

  # OTA 확인은 점검 중에도 서버로 넘긴다. 나머지 줄은 /v1/ 블록과 같다.
  location /v1/ota/ {
      limit_req zone=notice_api burst=20 nodelay;
      proxy_pass http://maple_api;
      ...
  }

  location /v1/ {
      if (-f $maintenance_dir/maintenance.json) {
          return 503;
      }
      ...
  }
  ```

  디렉터리는 `sudo install -d -o ubuntu -g ubuntu -m 755 /srv/maple-routine-maintenance /srv/maple-routine-maintenance/api` 로 만든다.
  설정을 고치면 `sudo nginx -t && sudo nginx -s reload` 다. 이 설정은 운영과 같은 nginx 1.18 컨테이너에서 켜기 전 · 켠 뒤 · 끈 뒤의
  응답을 확인했다(2026-11-20). 주소마다 나눈 설정은 같은 컨테이너에 두 server 블록을 띄워, 루트만 · api 만 · 둘 다 켰을 때 켠 쪽만
  `/v1/` 이 503 이고 `/v1/ota/` 는 200 인 것을 확인했다(2026-11-24). 어느 server 블록에도 `set` 이 없으면 `nginx -t` 가 멈추지만,
  한 블록에만 있으면 다른 블록은 빈 값으로 통과해 그 주소에 점검이 걸리지 않는다. 그래서 스크립트가 켠 뒤 다시 물어 본다.

- **마이그레이션은 `node dist/cli/migrate.js` 다.** 박스의 `node_modules` 에 drizzle-kit 이 없다. 같은 SQL 을 drizzle-orm 의
  migrator 가 적용하고 이미 적용된 것은 건너뛴다.
- **1.1.0 의 새 DB 는 마이그레이션을 처음부터 적용한 DB 에 옛 DB 의 줄을 옮겨 만들었다**(앱 저장소 `ADR-099` 결정 43 · 65).
  `OLD_DATABASE_URL=<옛 DB> DATABASE_URL=<새 DB> node dist/cli/move-old-db.js` 다. 옛 DB 는 읽기만 하고, 옛 표는
  `src/database/old-schema.ts` 로 읽는다. 줄 id 는 그대로 옮긴다. 새 DB 의 옮길 표는 먼저 비우고 다시 채운다. 크롭만은 새 DB 에 줄이 있으면 운영 값으로 덮지 않고 그 줄을 남긴다. 새 서버 관리 화면에서 카드 모양별로 다시 맞춘 값이다(앱 저장소 `ADR-099` 결정 65). 옛 마이그레이션 0041
  이 빈 DB 에도 아이템 묶음 줄을 넣기 때문이고, 다시 돌려도 같은 줄이 두 번 들어가지 않는다. 옛 DB 와 새 DB 를 바꿔 넣지 않게
  옛 DB 에 `assets.path`, 새 DB 에 `assets.category` 가 있는지 먼저 본다. 지금은 그림 · 보스 · 난이도와 아이템 묶음 · 아이템 · 거래권
  · 월드 · 월드 기간 · 헥사 매트릭스 표 · 보스가 쓰는 기준 표 · 컨텐츠 표 · 가계부 기준 표 · 지출 목록 · 심볼 표 · 사냥터 표 · 강화 비용 표 · MVP 등급 표 · 게임 규칙 · 칸의 갱신 시각 · 크롭 · 공지 · FAQ · 계정 · 로그인 표 · 시세 표 · 로그 표 · 앱 그림 · 드롭 판매가를 옮긴다. 드롭 판매가는 가격을 적은 줄만 드롭 id 를 줄 id 로 옮기고, 같은 드롭 id 의 줄 둘은 나중에 올라온 줄을, 반지 줄은 그 레벨의 아이템 줄을 남긴다. 운영에 줄이 없는 옛 강화 합계 · 처치 · 가계부 표는 옮기지 않고, 줄이 있으면 멈춘다. 옮긴 뒤 트랜잭션을 닫기 전에 새 DB 의 표마다 줄 수를 세어, 옛 DB 에서 결정들의 규칙대로 센 수와 다르면 그 표와 두 수를 알리고 멈춘다. 옮기다 줄을 잃은 채 새 서버를 띄우지 않게 하려는 것이다. 그리고 반지 레벨 줄 · 상자 연마석 줄 · 직업 줄을 만든다. 상자
  내용물 가운데 연마석을 가리키던 줄은 상자 연마석 줄을 가리키게 바꾸고, 드롭 표의 고정 보상 개수는 글자 끝의 `개` 를 떼고
  정수로 옮긴다. 컨텐츠의 완료 조건(`check_type`)은 지금 앱이 컨텐츠 key 와 분류로 가르던 것을 적고, 최대 횟수는 횟수로 세는
  줄에만 남긴다. 지출 타일의 그림 두 칸은 한 칸으로 합치고 지출 항목의 줄인 이름은 옮기지 않는다. 시세의 반지 레벨 줄은 그 레벨의 아이템 줄로 옮긴다. 시세의 앱 응답 저장 줄은
  옮기지 않는다. 반지 레벨이 든 옛 열쇠와 옛 몸이라 1.1.0 앱이 쓸 수 없다. 옮긴 뒤 `node dist/cli/market-responses.js` 로 마지막
  날의 응답을 다시 만든다. 안 하면 다음 하루 작업 전까지 앱이 시세를 받지 못한다. 2026-12-17 전환에서 한 번 돌렸다. 옛 DB
  (`maple_routine_1014`)는 전환 전의 표 그대로 남아 있어 `move-old-db.ts` · `old-schema.ts` 는 더 고치지 않는다.
- **기록 표의 변경 번호(`change_seq`)는 트리거가 적는다**(앱 저장소 `ADR-099` 결정 9). 순번 `record_change_seq` 은 서버 전체에서
  하나이고, 줄을 넣거나 고칠 때마다 트리거 `bump_change_seq` 가 다음 값을 적는다. 쓰는 코드가 적은 값은 무시한다. 고친 줄이 옛
  번호를 들고 있으면 다른 기기가 그 줄을 받지 못하기 때문이다. drizzle 은 트리거를 모르므로, 새 기록 표를 만드는 마이그레이션은
  그 표에 `<표 이름>_change_seq` 트리거를 손으로 건다. 빠뜨리면 `record-tables.spec.ts` 가 실패한다.
- **인벤토리의 유일 기준은 트리거가 지킨다**(앱 저장소 `ADR-099` 결정 46 · 48). 장비가 아닌 아이템은 메이플 ID · 월드 · 아이템마다
  한 줄이고 장비는 하나씩 따로다. 종류가 다른 표(`cashbook_item_types`)에 있어 색인의 조건으로 쓸 수 없어서, 트리거
  `inventory_items_unique` 가 살아 있는 장비가 아닌 줄끼리 견주고 유일 위반으로 거절한다.
- **보스 표는 `/bosses` 에서 고친다.** 위는 보스 규칙 셋, 왼쪽은 보스 목록, 오른쪽은 고른 보스의 줄인 이름 · 유효 기간과
  난이도 줄(레벨 · 유효 기간 · 지우기)이다. 새 보스와 새 난이도는 작은 창에서 더한다. 시즌 보스 표시와 난이도의 주기는 보스와
  난이도 줄을 더할 때 정한다. 보스와 마지막 난이도는 못 지운다. 보스 하나씩 고르면 난이도 표를 따로 두어 보스 이름이 56번
  반복되지도 않고, 한 화면에 들어온다(앱 저장소 `ADR-016` 결정 15). 바꾸면 앱이 다음에 켤 때 받아 간다(앱 저장소 `ADR-020` 결정 13).
  앱에는 번들 사본이 없다. 처음 켜면 이 서버에서 다 받기 전까지 잠근다(같은 ADR 결정 12).
- **게임 데이터 표는 `GET /v1/game-data` 하나로 나간다**(앱 저장소 `ADR-020` 결정 2). 칸 하나가 표 하나이고 칸마다 `updatedAt` 을
  든다. 서버는 응답을 메모리에 담아 두고, 칸 시각이 바뀌거나 담은 지 5분이 지나면 다시 만든다(앱 저장소 `ADR-020` 결정 2). 요청마다 만들면
  304 로 끝나도 요청 하나가 CPU 를 0.7초 써서 푸시 직후 서버가 막혔다(2026-11-20). 칸은 `bosses` · `gameRules` · `bossDrops` · `dropBoxes` · `crystalPrices` · `worlds` · `spendCatalog` · `cashbookCategories` · `symbolCosts` · `contents` · `enhancementCosts` · `mvpGrades` · `huntingGrounds` · `huntLoot` · `hexaMatrix` · `faqs` · `assets` · `imageCrops` · `appImages` · `items` 스물이다(`game-data/sections.ts` 의 `SECTION_KEYS` 와 `bosses` · `gameRules`). 게임 규칙은 한 줄이라 그 줄의 `updated_at` 을 칸 시각으로 낸다. 아이템(드롭 아이템 · 강화 장비 · 사냥 전리품의 이름 · 분류 · 그림 · 고가 · 착용 레벨 · 역할)은
  `/items` 에서 고친다(앱 저장소 `ADR-187` 결정 6. 묶음 · 역할로 거르고 20줄씩 넘기며 칸에서 바로 고친다. 역할은 붙이기만 한다. 묶음은 `/items/groups`). 드롭 묶음의 관리 화면은
  `/drop-boxes` · `/boss-drops` · `/crystal-prices` 다. 월드는 `/worlds` 다. 지출 카탈로그는 `/spend-catalog` 다
  (묶음의 열림 스위치가 앱에서 고를 수 있는지를 정하고, 항목은 지우지 않고 `validUntil` 로 닫는다). 심볼 비용은 `/symbol-costs` 다. 컨텐츠는 `/contents` 다(
  분류 표 8줄은 ENUM 과 일대일이라 글자 · 태그 · 주간 최대 횟수 · 차례만 고치고, 컨텐츠는 같은 주기의 맨 끝에 더하며 API 이름은 공백을 지워도 다른 줄과 달라야 한다. 완료 조건이 횟수인 줄만 최대 횟수를 든다. 지우지 않고 validUntil 로 닫는다). 강화 비용은 `/enhancement-costs`(잠재능력) · `/enhancement-costs/starforce` · `/enhancement-costs/superior`, MVP 등급은 `/mvp-grades` 다(비용 표는 기간 줄 없이 지금 값 하나다. 강화 기록은 서버에 안 두고 앱이 합계로 저장하므로 고친 값은 다음 수집분부터 쓰인다. 잠재 구간은 등급 넷을 한 번에 더하고 1 구간은 못 지우며, 스타포스 단계는 끝 성수만 더하고 지운다). 사냥터는 `/hunting-grounds` 다(사냥터 key 는 지역 key 로 시작하고 이름은 전역 유일이며 몬스터 레벨은 줄 표다. 지우지 않는다. 지역에서 떨어지는 어센틱코어 `hunting_regions.core_item_id` 는 `/items` 에서 전리품 종류 `코어` 와 지역을 골라 붙이고, 기록이 그 아이템을 가리켜 바꾸거나 빼지 않는다. 앱 저장소 `ADR-049` 결정 18). 헥사 매트릭스는 `/hexa-matrix` 다(앱 저장소 `ADR-137`. 직업 · 코어 종류 · 레벨 비용 · 직업별 코어 · 헥사 스탯 다섯 표를 한 칸으로 낸다. 표에 없는 코어는 그 API 타입의 기본 종류로 보므로 기본 종류는 API 타입마다 하나다. 비용은 기간 줄 없이 레벨 0 부터 만렙 - 1 까지 한 번에 갈아 끼운다). FAQ 는 `/faqs` 다(앱 저장소 `ADR-150`. 앱 화면의 물음표가 여는 시트 문구다. 묶음 목록이 코드가 아니라 표의 줄이라 새 페이지는 같은 key 의 묶음 하나만 더하면 된다. key 는 소문자 · 숫자 · 붙임표이고 못 바꾼다. 화면 위에서 묶음을 고르면 그 묶음의 제목과 문항을 고친다(`/faqs/sheets/<key>` 는 그 묶음을 고른 채로 연다). 답은 빈 줄로 문단을 나눈 글 그대로 저장한다. 묶음을 지우면 문항도 지워진다). 결정석의 새 가격은 지금 줄을 닫고 새 줄을 연다. 시작은 그
  보스의 기간 경계(주간 · 시즌 목요일, 월간 1일)여야 한다. 심볼의 새 비용도 같다. 시작은 KST 날짜이고 지금 줄의 시작보다 뒤면 된다. 새 심볼은 1 부터 아는 레벨까지 사이를 비우지 않고 넣고, 뒤 레벨은 알려지면 채운다.
- **드롭 아이템 · 강화 장비 · 사냥 전리품 · 반지 레벨은 아이템 표(`items`) 하나를 나눠 쓴다**(앱 저장소 `ADR-187` 결정 1 · `ADR-099`
  결정 28 · 30 · 65). key 가 같으면 한 줄이고 `is_drop` · `is_equipment` 와 사냥 전리품 줄(`hunt_loot_items.item_id`)이 역할을
  가른다. 게임 데이터는 `items` 칸 하나에 아이템 전부와 묶음 · 반지 레벨(`ring_level_items`) · 같은 물건 연결(`same_item_links`)을
  싣는다. 반지 레벨 줄과 같은 물건의 따로 둔 줄은 원래 아이템을 고치면 같은 저장에서 따라 바뀌고, 관리 화면에서 직접 고치지
  못한다. 이름을 NFC 로 맞추고 공백을 지웠을 때 다른 key 의 아이템과 같으면 더하거나 고칠 수 없다. 한 물건이 두 key 로 서면
  기록이 갈려서다. 같은 물건의 따로 둔 줄은 원래 줄과 이름이 같아 이 검사에서 뺀다. 같은 물건 연결은 한 번만 잇는다. 원래 줄이
  다른 줄의 따로 둔 줄이 되거나 따로 둔 줄이 다른 줄의 원래 줄이 되면 트리거 `same_item_links_one_hop` 가 거절한다. 시세와 게임
  데이터는 연결을 한 번만 따라간다. 시세는 거래권(`trade_groups`)마다 재고, 소비 묶음 아이템은
  2026-12-17 거래부터 센다. 묶음은 소비지만 고르면 장비가 나오는 상자(선택 상자 · 에테르넬 방어구 상자)는 장비로 재서
  그 앞의 거래도 세고, 시세 목록의 장비에 보인다(앱 저장소 `ADR-071` 결정 1).
- **헥사 코어는 직업 줄(`jobs`)과 종류 줄(`hexa_core_types`)을 가리킨다**(앱 저장소 `ADR-099` 결정 35 · 65). 모든 직업이 함께 쓰는
  코어(솔 야누스 · 솔 헤카테)는 `전직업` 줄(`jobs.is_all_jobs`)을 가리킨다. 한 직업의 코어 목록은 그 직업과 전직업의 코어를
  종류의 차례, 같은 종류 안에서는 코어의 차례로 섞어 만든다. 그래서 코어의 차례(`hexa_cores.sort_order`)는 같은 직업 · 같은 종류
  안의 차례다. 관리 화면은 `/hexa-matrix` 이고, 직업은 더하고 이름만 고친다.
- **게임 데이터의 그림 칸은 그림 표의 id 를 낸다**(앱 저장소 `ADR-187` 결정 4). `assets` 칸의 줄은 `id` 와 디스크 파일 이름
  `file` 을 들고, 그림 칸은 `portraitAssetId` · `iconAssetId` 같은 id 칸이다. 크롭 줄은 `assetId` 를 든다. 옛 앱이 읽던 글자 칸
  (`iconFile` · `emblem` · `backgroundMap` · 크롭의 `slug` 등)은 표를 새 표로 바꾸는 묶음마다 걷어 이제 없다(앱 저장소 `ADR-099`
  결정 43 · 65).
- **앱 코드가 쓰는 그림도 표에 붙어 있다**(앱 저장소 `ADR-187` 결정 8). MVP 명패는 `mvp_grades.plate_asset_id`, 컨텐츠 카드의
  지역 아이콘은 `contents.region_icon_asset_id`, 붙일 표가 없는 72장(결정석 칩 · 강화 다섯 · 메소 주머니 · 포스 · 드롭 연출
  프레임 등)은 `app_images`(key 와 그림 id)이고 게임 데이터 칸 `appImages` 로 나간다. key 는 앱 코드가 그림을 찾는 이름이다.
  `app_images` 는 `/app-images` 에서 바꾼다. 왼쪽은 key 의 머리로 묶은 묶음(결정석 · 강화 줄 · 드롭 연출 단계 등)이고, 오른쪽의
  그림 칸을 눌러 고른 뒤 저장 막대로 보낸다.
- **운영자 공지는 예약한 시각에 올라간다**(앱 저장소 `ADR-057` 결정 14). 예약하면 게시 시각이 그 시각이 되고, 앱이 받는 목록 ·
  상세는 게시 시각이 지나지 않은 공지를 뺀다. 켠 알림은 1분마다 도는 폴러가 그 시각에 보낸다. 관리 화면의 `지금 올리기` 는 게시
  시각을 당기고 켠 알림을 바로 보낸다.
- **관리 화면 주소에는 `/admin` 접두가 없다**(앱 저장소 `ADR-016` 결정 14). `admin.mapleroutine.store/notices` 처럼 선다.
  관리 경로는 `/assets/` · `/ota/files/` · `/v1/` 로 시작하지 않는다. 앞의 둘은 nginx 가 디스크에서 내므로 서버에 닿지 않고,
  `/v1/` 은 api 주소가 인증 없이 넘기므로 누구나 부를 수 있다. 그래서 그림 화면은 `/images`, 시세 차트 파일은
  `/drop-market/lightweight-charts.js` 다. 경로와 화면의 링크 · 호출은 `admin/admin-paths.spec.ts` 가 본다. 앱 박스 nginx 의 admin
  블록은 모든 경로를 upstream `maple_api` 로 넘기고 `auth_basic` 을 건다. 서버에는 관리 경로를 가리는 장치가 없어서 이것이 유일한
  문이다.
- **관리 화면은 하는 일마다 화면을 나누고, 한 화면에 들어오게 하며, 값은 칸에서 바로 고친다**(앱 저장소 `ADR-016` 결정 15).
  한 메뉴를 나눈 화면은 위 전환 막대(`subNav`)로 오간다. 칸 편집 · 저장 막대 · 새로 넣는 작은 창은 `views/edit-kit.ts` 하나가
  든다. 바뀐 칸은 key 마다 요청 하나로 모아 보내고, 실패한 칸은 바뀐 표시를 남긴다. 목록이 긴 화면은 왼쪽에서 고르거나(`pickList`)
  위에서 고르고(`segButtons`), 더 긴 목록은 쪽으로 넘긴다(`pager`). 드롭 가격 · 드롭 시세(목록 · 아이템)는 쪽으로 나누지 않고,
  목록을 화면 아래 끝까지 채운 칸(`fillToBottom`) 안에서 스크롤한다(사용자 지정 2026-11-21). 드롭 가격의 기록은 칸 끝까지
  내리면 다음 줄을 이어 읽는다. 쌓이기만 하는 공지 목록과 보스 직접 완료의 이력도 같은 칸 안에서 스크롤한다.
- **시각은 timestamptz 로 저장하고, 사람이 보는 글자는 전부 KST `YYYY-MM-DD HH:mm:ss` 다**(앱 저장소 `ADR-016` 결정 5). 관리 화면은
  `layout.ts` 의 `when()` 으로만 시각을 그리고 `datetime-local` 입력도 KST 로 읽는다. CLI 는 `common/kst.ts` 의 `formatKst` 다. 브라우저와
  서버의 시간대에 기대지 않는다.
- **운영자 공지는 `/notices` 다.** CLI(`npm run notice -- send|list|push`)는 SSH 로 급히 쓸 때만이다.
- **관리 화면의 생김새는 `src/modules/admin/views/layout.ts` 하나가 정한다**(2026-10-15 사용자 선택, 시안 셋 중 B).
  왼쪽 사이드바 메뉴, 차가운 중립 회색에 코발트 강조, 글꼴은 Google Fonts 의 IBM Plex Sans KR(못 받으면 시스템 글꼴).
  각 화면은 부품 클래스(`panel` · `sheet` · `field` · `btn` · `tag`)와 `edit-kit.ts` 의 칸을 조립만 하고 색이나 둥글기를 직접 적지 않는다.
  그래야 다음에 모양을 바꿀 때 한 파일만 고친다.
  테두리와 구분선은 쓰지 않는다(앱 저장소 `ADR-016` 결정 13). 면은 바탕색 · 간격 · 그림자로 가르고, 뷰 파일의 굵기 있는
  `border` 선언은 `views/borderless.spec.ts` 가 막는다. 차트 눈금선과 키보드 초점 표시는 선이 아니라 표시라 남긴다.
- **사용자 · 사용 로그는 `로그` 묶음의 대시보드 두 장이다**(`/users` · `/usage`, 앱 저장소 `ADR-158` 결정 4 ~ 8 · 11).
  기간은 한국 시각 오늘까지 세고(오늘 값은 새로고침할 때마다 늘어난다), 일별 막대 아래에 그 날 보낸 앱 공지 · 게임 알림 수를 둔다. 화면 ·
  동작 · 튜토리얼의 한글 이름은 `views/screen-names.ts` 에 있고, 앱에 더하면 여기에도 더한다. 없으면 앱이 보낸 영어 이름이 그대로 보인다.
  한 화면에 다 쌓으면 1440×900 을 넘어, 사용자는 지표 칸 아래를 방문자 · 요일과 시간대 · 새 사용자와 구성으로, 사용 로그는 지표 ·
  화면별 · 튜토리얼로 나눠 위 전환 막대로 오간다. 화면 목록은 10줄씩 넘긴다. 부계정의 사람은 그 계정을 등록한 로그인의 사람과
  한 명으로 세고, 로그인 방식은 사건이 아니라 그 사람에게 로그인한 넥슨 계정이 있는지로 가른다.
- **옛 서버의 공지 151줄은 2026-10-15 에 한 번 옮겼다.** 칸이 1:1 이라 `pg_dump --data-only --column-inserts -t notices`
  를 그대로 psql 에 넣었다. 다시 할 일은 없다.
- **FCM 키 파일은 서비스 사용자가 읽을 수 있어야 한다.** `/etc/maple-routine-server/fcm-key.json` 을 root:mapleroutine 640 으로 둔다.
  못 읽으면 운영자 공지와 넥슨 공지 알림이 전부 `EACCES` 로 실패한다. 저장은 발송보다 먼저라 공지는 남고 알림만 빠진다(2026-10-15
  도커 시절 하루 동안 알림 4건이 그렇게 빠졌다). 재시작은 필요 없다. firebase 가 보낼 때마다 키를 읽는다.
- **FCM 키를 가진 서버는 하나만 둔다.** 두 서버가 같은 넥슨 공지를 보고 각자 알림을 쏘면 사용자가 두 번 받는다. 시험용 서버를 띄울
  때는 `FCM_KEY` 를 비운다.
