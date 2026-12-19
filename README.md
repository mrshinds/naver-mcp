# naver-mcp

Claude에서 네이버 메일과 캘린더, 지도를 함께 쓰게 해 주는 MCP 서버예요. 메일을 찾아 읽고, 캘린더 일정을 보고 만들고, 일정 장소까지 몇 시에 나서야 하는지 물어볼 수 있어요.

- 인증 정보를 넣은 기능만 켜져요. 넣지 않은 기능은 도구 목록에 나오지 않아요.
- 메일 바로 보내기와 일정 삭제는 처음에 꺼져 있어요.
- 네이버가 공식으로 열어 둔 방식(IMAP, SMTP, CalDAV, 네이버 클라우드 Maps, NAVER API HUB)만 써요.
- 받은 내용을 저장하지 않아요. 로그와 오류 메시지에 비밀번호, 메일 내용, 일정 제목을 남기지 않아요. 자세한 내용은 [PRIVACY.md](PRIVACY.md)에 있어요.
- 네이버가 만든 프로그램이 아니에요. 개인이 만든 오픈소스예요.

> **English**: a local MCP server for Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps. Install the `.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases) in Claude Desktop, or run `npx naver-mcp setup`. Sending mail and deleting events are off by default, and your credentials stay on your machine. Full summary at the bottom.

## 설치

### Claude 데스크톱 (권장)

1. [Releases](https://github.com/mrshinds/naver-mcp/releases)에서 `naver-mcp-<버전>.mcpb`를 내려받아요.
2. 파일을 두 번 누르거나 Claude 데스크톱 창에 끌어다 놓고 **설치**를 눌러요.
3. 설정 화면에서 쓰려는 기능의 칸만 채워요. 비밀번호와 Client Secret은 Claude 데스크톱이 안전하게 보관해요.
4. 대화창에 「연결 점검해 줘」라고 하면 기능마다 네이버에 실제로 연결해 보고 결과를 알려 줘요.

Node.js를 따로 설치하지 않아도 돼요. Claude 데스크톱에 들어 있어요.

### 설치 마법사 (Claude Code, 다른 프로그램)

Node.js 20 이상이 필요해요.

```
npx naver-mcp setup
```

인증 정보를 차례로 묻고, 연결을 점검한 뒤, 고른 프로그램에 설정을 넣어요. 비밀번호는 입력할 때 화면에 보이지 않아요.

- **Claude Code**: `claude mcp add`로 넣어요.
- **Claude 데스크톱**: 설정 파일(`claude_desktop_config.json`)에 넣고 원래 파일은 백업해요. 이 방식은 인증 정보가 파일에 그대로 적혀서, Claude 데스크톱에서는 설치 파일을 권해요.
- **다른 프로그램**: 넣을 설정 JSON을 보여 줘요.

`npx naver-mcp check`를 실행하면 지금 환경 변수로 연결 점검만 해요.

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

## 연결 점검

설치한 뒤나 무언가 안 될 때 「연결 점검해 줘」라고 해 보세요. 이렇게 알려 줘요.

```
연결 점검 결과: 모두 정상이에요.

메일         정상  편지함 21개를 읽을 수 있어요
메일 보내기  정상  보낼 때마다 확인을 받아요
캘린더       정상  캘린더 14개 (읽기 전용 7개) · 일정 삭제 허용
지도         정상  주소 검색 응답을 받았어요
장소 검색    정상  장소 검색 응답을 받았어요
출발 시각    정상  출발지가 설정돼 있어요
```

상태는 `정상`, `꺼짐`, `확인 필요`, `오류` 중 하나예요. `꺼짐`이나 `오류`면 바로 아래 줄에 고치는 방법이 나와요.

## 이렇게 물어보세요

- 「이번 주 일정 보여 줘」
- 「내일 오후 회의 몇 시에 나가야 해?」
- 「지난주에 받은 견적 메일 찾아서 요약해 줘」
- 「그 메일에 적힌 미팅을 내 캘린더에 넣어 줘」
- 「답장 써서 임시보관함에 넣어 줘」

## 할 수 있는 일

| 기능 | 도구 | 하는 일 |
| --- | --- | --- |
| 메일 | `mail_list_folders` | 편지함 보기: 편지함마다 메일 수와 안 읽은 메일 수 |
| | `mail_search` | 메일 찾기: 제목, 보낸 사람, 내용, 날짜, 안 읽음으로 |
| | `mail_read` | 메일 읽기 (읽어도 「읽음」 표시는 바뀌지 않아요) |
| | `mail_thread` | 대화 모아 보기: 답장과 전달로 이어진 메일을 모든 편지함에서 |
| | `mail_get_attachment` | 첨부파일 받기 |
| | `mail_create_draft` | 임시저장하기 (보내지 않아요) |
| | `mail_send` | 메일 보내기 (「메일 바로 보내기 허용」을 켰을 때만) |
| 캘린더 | `calendar_list` | 캘린더 보기 (구독 캘린더는 읽기 전용으로 표시) |
| | `calendar_events` | 일정 보기: 반복 일정과 음력 기념일을 날짜마다 펼쳐서 |
| | `calendar_get_event` | 일정 자세히 보기 |
| | `calendar_create_event` | 일정 만들기 |
| | `calendar_update_event` | 일정 수정하기 (그사이 바뀐 일정은 덮어쓰지 않아요) |
| | `calendar_delete_event` | 일정 삭제하기 (「일정 삭제 허용」을 켰을 때만) |
| 지도 | `map_geocode` | 주소로 위치 찾기 |
| | `map_reverse_geocode` | 위치로 주소 찾기 |
| | `map_driving_route` | 자동차 길찾기: 거리, 걸리는 시간, 통행료 (경유지 15곳까지) |
| | `place_search` | 장소 찾기: 가게나 건물 이름으로 |
| | `map_route_links` | 길찾기 링크 만들기: 네이버 지도 앱의 자동차, 대중교통, 도보 길찾기 |
| 함께 쓰기 | `plan_departure` | 출발 시각 알아보기: 일정 장소까지 자동차로 걸리는 시간을 구해 나설 시각과 길찾기 링크를 알려 줘요 |
| 점검 | `naver_mcp_check` | 연결 점검하기 (인증 정보가 없어도 늘 나와요) |

대중교통과 도보로 걸리는 시간은 네이버가 공개 API로 열어 두지 않아 계산하지 않아요. 대신 네이버 지도 앱에서 바로 열리는 링크를 만들어 줘요.

## 인증 정보 받기

| 기능 | 환경 변수 | 받는 곳 |
| --- | --- | --- |
| 메일, 캘린더 | `NAVER_ID`, `NAVER_APP_PASSWORD` | 네이버 내정보 > 보안설정 > 2단계 인증 > **애플리케이션 비밀번호 관리**. 메일을 쓰려면 네이버 메일 환경설정 > **POP3/IMAP 설정**에서 IMAP/SMTP 사용도 켜 주세요. |
| 지도 | `NAVER_MAPS_CLIENT_ID`, `NAVER_MAPS_CLIENT_SECRET` | 네이버 클라우드 콘솔 Services > Application Services > **Maps** > Application 등록. Geocoding, Reverse Geocoding, Directions 5, Directions 15를 선택해 주세요. |
| 장소 검색 | `NAVER_API_HUB_CLIENT_ID`, `NAVER_API_HUB_CLIENT_SECRET` | 네이버 클라우드 콘솔 Application Services > **NAVER API HUB** > Application 등록 |

지도와 장소 검색은 쓴 만큼 요금이 나올 수 있어요. 콘솔의 Application **한도 및 알림**에서 하루, 한 달 한도와 알림을 정해 두세요.

## 설정

| 환경 변수 | 기본값 | 내용 |
| --- | --- | --- |
| `NAVER_MCP_ALLOW_SEND` | `false` | `true`면 메일 보내기 도구가 나와요. 보낼 때마다 확인을 받도록 표시해 둬요. |
| `NAVER_MCP_ALLOW_DELETE` | `false` | `true`면 일정 삭제 도구가 나와요. |
| `NAVER_MCP_HOME` | 없음 | 출발 시각을 알아볼 때 쓰는 출발지 (주소나 `위도,경도`) |
| `NAVER_MCP_TIMEZONE` | `Asia/Seoul` | 시각을 읽고 보여 줄 시간대 |
| `NAVER_MCP_MAIL`, `NAVER_MCP_CALENDAR` | 켜짐 | `off`면 그 기능만 꺼요. |
| `NAVER_MCP_DRAFTS_FOLDER` | 자동 | 임시보관함 이름 (자동으로 찾지 못할 때) |
| `NAVER_MCP_DOWNLOAD_DIR` | 없음 | 정해 두면 첨부파일을 이 폴더에 저장해요. 없으면 5MB까지 대화로 바로 받아요. |

## 알아 두면 좋은 점

- **메일 보내기**: 처음에 꺼져 있어요. 꺼져 있으면 보낼 메일을 임시보관함에 임시저장하고, 네이버 메일에서 확인한 뒤 직접 보내면 돼요. 켜면 보낸 메일의 Message-ID를 알려 주고, 네이버가 보낸메일함에 저절로 남겨요.
- **일정 수정과 삭제**: 일정을 읽을 때 받은 etag를 함께 보내서, 그사이 다른 기기에서 바뀐 일정은 덮어쓰지 않아요. 반복 일정의 날짜와 시각은 바꾸지 않아요. 예외 날짜가 꼬일 수 있어서예요. 제목과 장소, 메모는 수정할 수 있어요.
- **반복 일정**: 날짜마다 펼쳐서 보여 줘요. 음력 기념일처럼 해마다 양력 날짜를 옮긴 일정도 맞게 보여 줘요.
- **종일 일정**: `end`는 마지막 날이에요(그날 포함).
- **출발 시각**: 일정 시작 시각에서 자동차로 걸리는 시간과 여유 시간(기본 10분)을 빼서 구해요. 걸리는 시간은 조회한 때의 교통 상황 기준이에요. 일정에 장소가 없거나 위치를 찾지 못하면 짐작하지 않고 찾지 못했다고 알려 줘요.
- **한글 메일**: EUC-KR이나 ks_c_5601-1987로 온 오래된 메일도 제목과 내용이 깨지지 않아요.
- **편지함 1,000통**: 네이버 IMAP은 편지함마다 최근 1,000통까지만 보여 주는 것으로 보여요. 받은편지함이 늘 정확히 1,000통으로 나왔어요. 그보다 오래된 메일은 네이버 메일 웹에서 찾아 주세요.
- **메일 분류 규칙**: 분류 규칙으로 다른 편지함에 들어간 메일은 `mail_search`에서 그 편지함을 골라야 보여요. 대화 모아 보기는 모든 편지함을 찾아요.
- **길찾기 링크**: 링크에는 일정에 적힌 글 대신 찾아낸 장소 이름이나 도로명 주소를 넣어요. 네이버 지도 앱 링크에는 경유지가 5곳까지 들어가요.
- **웹 길찾기 링크**: 네이버 공식 안내에는 앱 링크(`nmap://`)만 있어서, 웹 링크는 네이버 지도 웹 주소 꼴을 그대로 써요. 공식 꼴이 아니라 네이버가 바꿀 수 있어요. 앱 링크를 먼저 써 주세요.

## 개발

```
npm install
npm test                       # 가짜 IMAP, SMTP, CalDAV, 지도 서버로 모든 도구 시험
npm run test:mutations         # 일부러 망가뜨린 사본을 시험이 잡는지 확인
npm run build:mcpb             # 설치 파일 release/naver-mcp-<버전>.mcpb 만들기
node test/inspector-check.mjs  # MCP Inspector로 도구 목록과 호출 확인
```

시험 자료에는 지어낸 이름과 주소만 써요. 사용자 눈에 닿는 글은 [docs/WRITING.md](docs/WRITING.md)의 규칙을 따르고, `npm test`가 그 규칙을 검사해요.

## 라이선스

MIT

---

## English summary

**naver-mcp** is a local (stdio) MCP server for Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps (NAVER Cloud Maps and NAVER API HUB local search). A combined `plan_departure` tool turns a calendar event into a "leave by" time using live driving time.

- Each feature turns on only when its credentials are set. Tools for missing credentials are not listed.
- Sending mail and deleting events are off by default (`NAVER_MCP_ALLOW_SEND`, `NAVER_MCP_ALLOW_DELETE`).
- Calendar updates and deletes send `If-Match`, so changes made elsewhere are never overwritten. Recurring events, including lunar-calendar anniversaries stored as moved exceptions, are expanded per date.
- Nothing is cached. Passwords, mail bodies and event titles never reach logs or error messages.
- Naver IMAP appears to expose only the latest 1,000 messages per folder. Search older mail on the web.
- Transit and walking times are not computed because Naver has no public API for them. Deep links into the Naver Map app are returned instead.

To install, download `naver-mcp-<version>.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases), open it in Claude Desktop and fill in the settings form. Claude Desktop stores the secrets. Or run `npx naver-mcp setup`, an interactive wizard that tests the connection and writes the config for Claude Code, Claude Desktop or any MCP client. Ask Claude to run the connection check (`naver_mcp_check`) to see what is on, off or broken.

Unofficial project, not affiliated with NAVER.
