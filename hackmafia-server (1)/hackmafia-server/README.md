# 해커 마피아 서버 (1차)

Node + `ws` 하나로 **정적 페이지와 WebSocket을 같은 포트에서** 내보냅니다. 서버를 따로 두 개 관리할 필요가 없습니다.

## 실행

```bash
npm install
npm start          # http://localhost:3000  (WebSocket: ws://localhost:3000/ws)
npm test           # 5명 + 탈주 시나리오를 자동으로 돌려 확인
```

환경 변수: `PORT`(기본 3000), `GRACE_MS`(끊긴 뒤 탈락까지 유예, 기본 20000), `MIN_PLAYERS`(시작 최소 인원, 기본 4).

## 배포 (가장 쉬운 방법: Render)

1. 이 폴더를 GitHub 저장소로 올립니다.
2. Render에서 New > Web Service > 저장소 선택.
3. Build Command `npm install`, Start Command `npm start`.
4. 주소가 나오면 그 주소로 접속하면 끝입니다. (Render 무료 플랜은 한동안 접속이 없으면 잠들어서 첫 접속이 느립니다.)

Vercel은 계속 연결을 유지하는 서버를 돌릴 수 없어서 이 서버에는 맞지 않습니다. 프런트만 Vercel에 두고 싶으면 클라이언트의 WebSocket 주소를 Render 주소로 바꾸면 됩니다.

## 이 단계에서 되는 것

- 방 만들기 / 암호로 입장 (암호는 scrypt 해시로만 저장)
- 대기실, 방장만 시작, 최소 인원 검사
- 낮(토론, 투표)과 밤을 서버 타이머로 진행, 밤 시간 무제한이면 모두 행동했을 때 넘어감
- 광장 채팅 (토론 시간에만), 추방자 채널
- 투표와 개표 (전원이 투표하면 일찍 개표)
- 탈주: 연결이 끊기고 `GRACE_MS` 안에 돌아오지 않으면 탈락, 게임 중에 스스로 나가면 즉시 탈락
- 재접속: `resume` 메시지와 방 이름, 토큰
- 직군 4개: 해커, 조회자, 백신, 이용자 (해커 1명 고정)
- 사람마다 다른 화면 정보: 남의 직군은 게임이 끝나기 전에는 보내지 않음

## 프로토콜 (JSON)

클라이언트가 보내는 것

| t | 필드 | 설명 |
|---|------|------|
| `create` | name, room, pw, cfg{talk,vote,night,off} | 방 만들기 |
| `join` | name, room, pw | 입장 |
| `resume` | room, token | 끊긴 뒤 이어서 입장 |
| `start` | | 방장이 시작 |
| `chat` | text, ch(`board`/`dead`) | 채팅 |
| `vote` | target(없으면 취소) | 투표 시간에만 |
| `act` | k(`hack`/`police`/`doctor`/`pass`), target | 밤 능력, 밤에 한 번 |
| `leave` | | 방 나가기 |

서버가 보내는 것

| t | 설명 |
|---|------|
| `joined` | 입장 성공, `token`을 저장해 두면 재접속에 씁니다 |
| `state` | 그 플레이어가 볼 수 있는 전체 상태 (단계, 마감 시각, 플레이어 목록, 내 직군, 득표 수) |
| `chat` | 채팅 한 줄 (`sys:true`면 시스템 안내) |
| `inbox` | 나에게만 오는 알림 (직군 안내, 조회 결과) |
| `error` | 요청이 거절된 이유 |

시간은 `deadline`(서버 시각)과 `serverNow`를 같이 보냅니다. 화면에서는 `deadline - serverNow`로 남은 시간을 계산하면 접속자 시계가 틀려도 맞습니다.

## 다음 단계

1. 브라우저 화면을 서버에 연결 (`public/index.html`의 게임 로직 호출을 WebSocket 메시지로 교체)
2. 나머지 직군을 `resolveNight`로 하나씩 옮기기 (보조 해커 직군이 들어오면 해커 팀 인원 설정도 켜짐)
3. 방화벽, 광고, 접선 같은 상태와 비밀 채널


## 전체 직군 서버 이식 (24개)
- 모든 직군 규칙은 `game.js`(순수 엔진)와 `roles.js`(직군표)에 있고, 서버는 시간·방·연결만 관리합니다.
- `act` 메시지: `{t:'act', k:<능력키>, target:<플레이어 이름 또는 방화벽/로그 등 고정 대상>}`, `k:'pass'`(이번 밤 쉬기), `k:'void'`(분탕 투표 무효).
- 방 설정(cfg): `talk, vote, night`(초, 밤 185 = 무제한), `hackers, neutrals`, `off`(끌 직군 키 배열).
- 서버가 보내는 `state`에는 본인 직군/방화벽/로그/계획/남은 횟수 등이 들어가고, 다른 사람의 직군은 게임이 끝나기 전에는 (데이터마이너 제외) 절대 포함되지 않습니다.

## 테스트
- `npm run test` : 통합 테스트(실제 서버+WebSocket, 24직군 봇 게임 포함)
- `node test-engine.js` : 직군별 엔진 테스트 + 무작위 500판

## Render 배포
1. 이 폴더를 GitHub 저장소로 올리기 (node_modules 제외, .gitignore 포함됨)
2. Render > New > Web Service > 저장소 선택 (render.yaml 자동 인식, 또는 Build `npm install` / Start `npm start`)
3. 배포된 주소를 열면 게임 화면이 나오고, 같은 주소의 `/ws`로 접속합니다.
