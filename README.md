# naver-mcp

네이버 **메일 · 달력 · 지도**를 하나로 묶은 MCP 서버입니다. Claude 데스크톱 · Claude Code에서 네이버 메일을 찾아 읽고, 네이버 캘린더 일정을 보고 고치고, 일정 장소까지 몇 시에 나서야 하는지까지 한 번에 물어볼 수 있습니다.

- 열쇠가 있는 기능만 켜집니다. 열쇠가 없는 기능의 도구는 목록에 나오지 않습니다.
- 메일 **보내기**와 일정 **지우기**는 기본값이 꺼져 있습니다.
- 네이버가 공식으로 여는 방식(IMAP · SMTP · CalDAV · 네이버 클라우드 Maps · NAVER API HUB)만 씁니다. 다른 회사 API는 쓰지 않습니다.
- 받은 내용을 저장하거나 캐시하지 않고, 로그 · 오류문에 비밀번호 · 메일 내용 · 일정 제목을 남기지 않습니다. 자세한 내용은 [PRIVACY.md](PRIVACY.md).
- 네이버와 관계없는 비공식 프로젝트입니다.

> **English**: a local MCP server for Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps. Install the `.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases) in Claude Desktop, or run `npx naver-mcp setup`. Sending mail and deleting events are off by default; keys stay on your machine. Full summary at the bottom.

## 할 수 있는 일

| 묶음 | 도구 | 하는 일 |
| --- | --- | --- |
| 메일 | `mail_list_folders` | 편지함 목록 · 메일 수 · 안 읽은 수 |
| | `mail_search` | 제목 · 보낸 사람 · 내용 · 날짜 · 안 읽음으로 찾기 |
| | `mail_read` | 메일 한 통 읽기 (읽음 표시는 바뀌지 않음) |
| | `mail_thread` | 답장 · 전달로 이어진 대화를 모든 편지함에서 모아 보기 (스팸 · 지운 편지함은 고를 때만) |
| | `mail_get_attachment` | 첨부 받기 |
| | `mail_create_draft` | 임시보관함에 초안 저장 (보내지 않음) |
| | `mail_send` | 보내기 — `NAVER_MCP_ALLOW_SEND=true`일 때만 나옴 |
| 달력 | `calendar_list` | 캘린더 목록 (구독 캘린더 등은 읽기 전용 표시) |
| | `calendar_events` | 기간별 일정 — 반복 일정 · 음력 기념일을 날짜별로 펼침 |
| | `calendar_get_event` | 일정 하나 · etag |
| | `calendar_create_event` | 일정 만들기 |
| | `calendar_update_event` | 일정 고치기 — 그사이 바뀐 일정은 덮지 않음 |
| | `calendar_delete_event` | 지우기 — `NAVER_MCP_ALLOW_DELETE=true`일 때만 나옴 |
| 지도 | `map_geocode` · `map_reverse_geocode` | 주소 ↔ 좌표 |
| | `map_driving_route` | 자동차 거리 · 소요 시간 · 통행료 (경유지 15곳까지) |
| | `place_search` | 가게 · 기관 이름으로 장소 찾기 |
| | `map_route_links` | 네이버 지도 앱 길찾기 링크 (자동차 · 대중교통 · 도보) |
| 점검 | `naver_mcp_check` | 연결 점검 — 켜진 기능 · 꺼진 기능 · 고칠 곳 (열쇠가 없어도 늘 나옴) |
| 묶음 | `plan_departure` | **일정 → 이동 시간 → 출발 시각**: 일정 장소까지 자동차로 몇 분인지 구해 「몇 시에 나서야 하는지」와 길찾기 링크를 줌 |

대중교통 · 도보 소요 시간은 네이버가 공개 API로 열지 않아 계산하지 않고, 네이버 지도 앱에서 바로 여는 링크만 줍니다.

### 이렇게 물어보세요

- 「이번 주 일정 보여 줘」
- 「내일 오후 회의 몇 시에 나가야 해?」 → `plan_departure`
- 「지난주에 받은 견적 메일 찾아서 요약해 줘」
- 「그 메일에 적힌 미팅을 내 캘린더에 넣어 줘」 → Claude가 `mail_read`로 읽고 `calendar_create_event`로 넣습니다
- 「답장 초안 써서 임시보관함에 넣어 줘」 → `mail_create_draft`

## 설치

### Claude 데스크톱 — 설치 파일로 (권장)

1. [Releases](https://github.com/mrshinds/naver-mcp/releases)에서 `naver-mcp-<판>.mcpb`를 내려받습니다.
2. 파일을 두 번 누르거나 Claude 데스크톱 창으로 끌어다 놓고 **설치**를 누릅니다.
3. 설정 화면에서 쓰려는 기능의 칸만 채웁니다. 비밀번호 · Secret 칸은 Claude 데스크톱이 안전하게 보관합니다.
4. 대화창에 「**연결 점검해 줘**」라고 하면 기능마다 실제로 붙어 보고, 안 되는 곳과 고칠 곳을 알려 줍니다.

Node.js를 따로 설치하지 않아도 됩니다(Claude 데스크톱에 들어 있음).

### 설치 마법사 — Claude Code · 다른 프로그램

Node.js 20 이상이 필요합니다.

```
npx naver-mcp setup
```

열쇠를 차례로 묻고(비밀번호는 화면에 보이지 않음), 바로 연결 점검을 한 뒤 고른 곳에 설정을 넣습니다.

- **Claude Code**: `claude mcp add`로 넣습니다.
- **Claude 데스크톱**: 설정 파일(`claude_desktop_config.json`)에 넣고 기존 파일은 백업합니다. 열쇠가 파일에 그대로 적히므로 데스크톱에는 설치 파일을 권합니다.
- **다른 프로그램**: 넣을 설정 JSON을 보여 줍니다.

`npx naver-mcp check`는 지금 환경 변수로 연결 점검만 합니다.

### 직접 설정

```json
{
  "mcpServers": {
    "naver": {
      "command": "npx",
      "args": ["-y", "naver-mcp"],
      "env": {
        "NAVER_ID": "네이버 아이디",
        "NAVER_APP_PASSWORD": "애플리케이션 비밀번호",
        "NAVER_MCP_HOME": "서울특별시 중구 세종대로 110"
      }
    }
  }
}
```

## 열쇠 만들기

| 기능 | 환경 변수 | 받는 곳 |
| --- | --- | --- |
| 메일 · 달력 | `NAVER_ID` · `NAVER_APP_PASSWORD` | 네이버 → 내정보 → 보안설정 → 2단계 인증 → **애플리케이션 비밀번호 관리**. 메일은 네이버 메일 → 환경설정 → **POP3/IMAP 설정**에서 IMAP/SMTP 사용을 켭니다 |
| 지도 | `NAVER_MAPS_CLIENT_ID` · `NAVER_MAPS_CLIENT_SECRET` | 네이버 클라우드 콘솔 → Services → Application Services → **Maps** → Application 등록 (Geocoding · Reverse Geocoding · Directions 5 · Directions 15 선택) |
| 장소 검색 | `NAVER_API_HUB_CLIENT_ID` · `NAVER_API_HUB_CLIENT_SECRET` | 네이버 클라우드 콘솔 → Application Services → **NAVER API HUB** → Application 등록 |

지도 · 장소 검색은 쓴 만큼 요금이 붙을 수 있습니다. 콘솔의 Application **[한도 및 알림]**에서 하루 · 한 달 한도와 알림을 걸어 두기를 권합니다.

## 설정

| 환경 변수 | 기본값 | 내용 |
| --- | --- | --- |
| `NAVER_MCP_ALLOW_SEND` | `false` | `true`면 `mail_send`가 나옴. 켜도 클라이언트가 확인 창을 띄우도록 `destructiveHint`가 달림 |
| `NAVER_MCP_ALLOW_DELETE` | `false` | `true`면 `calendar_delete_event`가 나옴 |
| `NAVER_MCP_HOME` | 없음 | `plan_departure`의 기본 출발지 (주소 또는 `위도,경도`) |
| `NAVER_MCP_TIMEZONE` | `Asia/Seoul` | 시각을 읽고 보여 줄 시간대 |
| `NAVER_MCP_MAIL` · `NAVER_MCP_CALENDAR` | 켜짐 | `off`면 그 기능만 끔 |
| `NAVER_MCP_DRAFTS_FOLDER` | 자동 | 임시보관함 편지함 이름 (자동으로 못 찾을 때) |
| `NAVER_MCP_DOWNLOAD_DIR` | 없음 | 정하면 첨부를 이 폴더에 저장 (없으면 5MB까지 응답으로 돌려줌) |

## 동작 규칙

- **보내기**: 기본값 꺼짐. 꺼져 있으면 `mail_create_draft`로 임시보관함에 넣고, 사용자가 네이버 메일에서 확인한 뒤 직접 보냅니다.
- **고치기 · 지우기**: 일정을 읽을 때 받은 etag를 `If-Match`로 붙여, 그사이 다른 기기에서 바뀐 일정은 덮지 않습니다. 반복 일정의 날짜 · 시각은 바꾸지 않습니다(예외 날짜가 꼬일 수 있어서). 제목 · 장소 · 메모는 고칩니다.
- **반복 일정**: 규칙을 날짜별로 펼칩니다. 음력 기념일처럼 해마다 양력 날짜를 옮긴 예외도 반영합니다.
- **종일 일정**: `end`는 마지막 날(포함)입니다.
- **출발 시각**: 일정 시작 − 자동차 소요 시간 − 여유 시간(기본 10분). 소요 시간은 조회 시점의 교통 상황 기준입니다. 장소가 비었거나 좌표를 못 찾으면 추측하지 않고 「장소를 찾지 못했어」로 답합니다.
- **한글 인코딩**: `EUC-KR` · `ks_c_5601-1987`로 온 옛 메일도 제목 · 내용이 깨지지 않습니다.
- **보낸 메일 번호**: `mail_send`가 돌려주는 `messageId`는 실제로 보낸 메일의 Message-ID와 같습니다. 네이버는 보낸 메일을 보낸메일함에 저절로 남깁니다.
- **편지함 1000통**: 네이버 IMAP은 편지함마다 최근 1000통까지만 보여 주는 것으로 보입니다(실측: 받은편지함이 늘 정확히 1000통). 그보다 오래된 메일은 찾을 수 없어서 네이버 메일 웹에서 찾아야 합니다. `mail_list_folders`가 이럴 때 안내를 붙입니다.
- **분류 규칙**: 네이버 메일의 분류 규칙으로 다른 편지함에 들어간 메일은 `mail_search`에서 그 편지함을 골라야 보입니다. `mail_thread`는 모든 편지함을 찾습니다.
- **길찾기 링크 이름**: 링크에는 일정 원문 대신 찾아낸 장소 이름이나 도로명 주소를 씁니다. 원문은 결과의 `input`에 남습니다.
- **앱 링크 경유지**: 네이버 지도 앱 링크는 경유지를 5곳까지 받습니다. 6곳 이상이면 앞 5곳만 넣고 안내를 붙입니다. 소요 시간(`map_driving_route`)은 15곳까지 계산합니다.
- **웹 길찾기 링크**: 네이버 공식 안내에는 앱 링크(`nmap://`)만 있어서, 웹 링크는 네이버 지도 웹 주소 형식을 씁니다. 공식 형식이 아니라 네이버가 바꿀 수 있고, 아직 실제로 열어 확인하지 못했습니다. 앱 링크를 먼저 쓰세요.

## 개발

```
npm install
npm test                 # 가짜 IMAP · SMTP · CalDAV · 지도 서버로 모든 도구 시험
npm run test:mutations   # 보내기 허용 · If-Match · 음력 예외를 망가뜨린 사본을 시험이 잡는지
npm run build:mcpb       # 설치 파일 release/naver-mcp-<판>.mcpb 만들기
node test/inspector-check.mjs   # MCP Inspector로 도구 목록 · 호출 확인
```

시험 자료에는 지어낸 이름 · 주소만 씁니다.

## License

MIT

---

## English summary

**naver-mcp** is a local (stdio) MCP server that puts Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps (NAVER Cloud Maps + NAVER API HUB local search) behind one set of tools, plus a combined `plan_departure` tool that turns a calendar event into "leave by HH:MM" using live driving time.

- Each feature turns on only when its keys are set; tools for missing keys are not listed.
- `mail_send` and `calendar_delete_event` are off by default (`NAVER_MCP_ALLOW_SEND`, `NAVER_MCP_ALLOW_DELETE`).
- Calendar updates and deletes use `If-Match`, so changes made elsewhere are never overwritten. Recurring events, including lunar-calendar anniversaries stored as moved exceptions, are expanded per date.
- Nothing is cached; passwords, mail bodies and event titles never go to logs or error messages.
- Naver IMAP appears to expose only the latest 1,000 messages per folder; older mail must be searched on the web.
- Transit and walking times are not computed (no public Naver API); deep links into the Naver Map app are returned instead.

Install: download `naver-mcp-<version>.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases) and double-click it in Claude Desktop and fill in the settings form (secrets are stored by Claude Desktop), or run `npx naver-mcp setup` for an interactive wizard that tests the connection and writes the config for Claude Code, Claude Desktop or any MCP client. Ask "run the connection check" (`naver_mcp_check`) to see what is on, off, or broken.

Unofficial project, not affiliated with NAVER.
