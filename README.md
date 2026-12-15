# 🔔 스텔노트 알림 · StelNote Bot

<img src="assets/logo-192.png" width="96" height="96" alt="스텔노트 로고">

스텔노트(StelNote) 팬 커뮤니티 도구의 **비공식 디스코드 알림 봇**입니다.
카페에 새 글이 올라오면 디스코드로 알려 주고, 슬래시 커맨드로 지금 켜진 방송과 오늘 일정 공지를 한 번에 볼 수 있어요.

**▶ 봇 초대 — <https://discord.com/oauth2/authorize?client_id=1581669770468524074&permissions=536890368&scope=bot+applications.commands>**

> ⚠️ 스텔노트(StelNote) 팬 커뮤니티 도구에서 만든 비공식 봇이며, 공식 서비스와 관련이 없습니다.
> 공지·방송 정보의 원문과 모든 권리는 각 원저작자에게 있습니다.

---

## ✨ 무엇을 하나요

| 명령어 | 설명 |
| --- | --- |
| `/공지 설정 채널 [멤버] [중요만]` | 고른 채널에 **웹훅을 자동으로 만들어** 새 카페 글이 올라올 때마다 알림 |
| `/공지 보기 [멤버] [중요만]` | 지금 올라온 최신 카페 공지를 바로 확인 |
| `/공지 해제 채널` | 그 채널의 알림 끄기 |
| `/공지 목록` | 이 서버에 걸린 알림과 대상 멤버 확인 |
| `/상태 [멤버]` | 지금 켜진 방송 · 오늘 방종한 멤버 · 휴방/시간변경 공지 · 아직 소식 없는 멤버 |
| `/대시보드` | 봇이 지금 잘 돌고 있는지 한 장으로 — 감시·알림 채널·마지막 확인·저장소 상태 |
| `/제보 [내용] [유형]` | 버그·건의·문의를 비공개 제보 표와 운영자 채널에 함께 남김 |

- **채널 고르기**: `/공지 설정` 은 지정한 채널에 `스텔노트 알림` 이라는 이름의 웹훅을 봇이 직접 만들고, 그 웹훅으로만 메시지를 보냅니다. 봇이 채팅을 읽지 않고, 다른 채널에는 아무것도 보내지 않습니다.
- **멤버 좁히기**: `멤버` 를 비우면 14명 전체, 고르면 그 멤버 글만 알립니다.
- **중요만**: 제목에 `휴방` `결방` `시간변경` `지각` `조기종료` `합방` `뱅온` `일정` `공지` 같은 표시가 붙은 글만 받습니다. 끄면 새 글 전부를 받습니다.
- **확인 주기**: 1분마다 새 글과 새 생방송을 확인합니다(Cloudflare Cron). 같은 글은 두 번 알리지 않고, 설정한 직후 지난 글들이 한꺼번에 오지 않도록 첫 확인은 조용히 넘어갑니다.

## 📮 제보 (`/제보`)

누구나 `/제보` 로 버그·건의·문의를 보낼 수 있어요. 보낸 사람에게만 보이는 답으로 접수 여부를 알려 주고, 내용은 비공개 노션 제보 표에 한 줄로 쌓이며 운영자 채널에도 카드로 도착합니다.

- 유형은 `버그` · `건의·아이디어` · `기타`(기본값) 세 가지이고, 내용은 5자 이상 1,000자까지입니다.
- 같은 사람은 1분에 한 번만 보낼 수 있어요.
- 표와 채널 주소는 공개 코드에 없고 Worker 시크릿·변수에만 둡니다: `NOTION_TOKEN`, `NOTION_FEEDBACK_TABLE_ID`, `REPORT_WEBHOOK_URL`.
- 노션이 잠시 막혀도 카드가 갔으면 접수로 보고, 둘 다 실패했을 때만 다시 보내 달라고 안내합니다.

## 🩺 대시보드 (`/대시보드`)

이 봇이 지금 제대로 돌고 있는지 한 장으로 보여 줍니다. 저장소(KV)를 실제로 읽어 보고, 스텔노트 API 에 생방 상태와 카페 공지를 물어보고, 크론이 마지막으로 확인한 시각을 함께 적습니다.

- 모두 정상이면 `🟢 스텔노트 알림 봇은 건강해요!`
- 하나라도 늦거나 막히면 `⚠️ 일부 상태 확인에 지연이 있어요` 로 바뀌고, 무엇이 걸렸는지 적은 뒤 `📩 개발자에게 제보하기` 버튼을 답니다. 버튼을 누르면 입력 창이 열리고, 보낸 내용은 `/제보` 와 같은 곳으로 갑니다.

## 🔑 필요한 권한

초대 링크에 들어 있는 권한은 네 가지뿐입니다.

| 권한 | 쓰는 곳 |
| --- | --- |
| 웹훅 관리 | `/공지 설정` 에서 채널 웹훅을 만들고 지울 때 |
| 채널 보기 | 알림을 걸 채널 확인 |
| 메시지 보내기 | `/상태`·`/공지 보기` 응답 |
| 링크 임베드 | 카페 글·치지직 링크를 카드로 보여 줄 때 |

권한이 모자라면 `/공지 설정` 이 그 자리에서 안내합니다(서버 설정 → 역할에서 **웹훅 관리**를 켜 주세요).

## 🧩 어떻게 동작하나요

```
카페 게시판 ─┐
             ├─▶ 스텔노트 팬 API ─▶ stelnote-bot(Cloudflare Worker) ─▶ 디스코드 웹훅
치지직 생방송 ┘                        ├ 슬래시 커맨드 (Ed25519 서명 검증)
                                      ├ POST /api/broadcast (개인 봇의 /모든서버공지)
                                      └ KV: 알림 구독 목록 + 최근 확인 스냅샷
```

- 알림 설정은 서버별·채널별로 KV 에 저장되고, 웹훅이 지워지거나 채널이 사라지면 다음 확인 때 자동으로 정리됩니다.
- 무료 한도(KV 하루 쓰기 1,000회·목록 조회 1,000회) 안에서 돌도록, 바뀐 게 없으면 KV 에 쓰지 않고 구독 목록은 색인(`subs:all`) 한 번 읽기로 가져옵니다.

## 📢 모든 서버 공지 (`POST /api/broadcast`)

개인 봇(`panda#5158`)의 `/모든서버공지` 가 이 Worker 를 불러, **알림을 걸어 둔 모든 채널**에 같은 공지 임베드를 보냅니다.

```
POST /api/broadcast
x-broadcast-secret: <BROADCAST_SECRET 과 같은 값>
{ "title": "업데이트 안내", "content": "본문 (마크다운)", "authorName": "운영", "color": "#a9e5ff", "dryRun": false }
-> { "ok": true, "total": 3, "guilds": 2, "sent": 3, "failed": 0 }
```

- `BROADCAST_SECRET` 시크릿이 없으면 503, 헤더가 틀리면 401 입니다(실수로 열린 문을 만들지 않습니다).
- 웹훅은 **순서대로 50ms 간격**으로 보내고, 한 채널이 실패해도 나머지는 그대로 보낸 뒤 `failed` 에 세어 돌려줍니다. 같은 웹훅이 두 번 들어 있어도 한 번만 보냅니다.
- `dryRun: true` 는 몇 곳에 갈지 세기만 하고 아무 데도 보내지 않습니다.
- 개인 봇 쪽은 `STELNOTE_BOT` 서비스 바인딩으로 부릅니다(같은 계정의 workers.dev 주소를 직접 부르면 Cloudflare 가 1042 로 막습니다).

## 📡 데이터

- 카페 공지와 생방송 상태: [스텔노트 팬 API](https://stelnote-api.stelnote.workers.dev) (`/api/notices`, `/api/status`)
- 원문: 멤버별 네이버 카페 게시판, 치지직 공개 채널 API

## 🛠 직접 돌려 보기

```bash
npm install
npm test                # node:test, 67개

npx wrangler kv namespace create STELNOTE_KV   # 나온 id 를 wrangler.toml 에
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APP_ID
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put BROADCAST_SECRET       # 개인 봇 /모든서버공지 가 쓸 공유 시크릿
npx wrangler secret put NOTION_TOKEN          # /제보 를 남길 노션 통합 토큰
npx wrangler secret put NOTION_FEEDBACK_TABLE_ID   # 제보 표 블록 ID
npx wrangler secret put REPORT_WEBHOOK_URL    # /제보 카드를 받을 운영자 채널 웹훅
npx wrangler deploy

DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... node scripts/register-commands.mjs
```

배포한 주소의 `/interactions` 를 디스코드 개발자 포털의 **Interactions Endpoint URL** 에 넣으면 끝입니다.
`STELNOTE_API` 서비스 바인딩은 같은 Cloudflare 계정의 `stelnote-api` Worker 를 부를 때만 쓰고, 다른 계정이면 `wrangler.toml` 에서 그 블록을 지우면 공개 주소로 호출합니다.

## 📄 라이선스

[LICENSE](LICENSE) 참고.
