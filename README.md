# naver-mcp

[![npm](https://img.shields.io/npm/v/naver-mcp)](https://www.npmjs.com/package/naver-mcp) [![test](https://github.com/mrshinds/naver-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/mrshinds/naver-mcp/actions/workflows/test.yml) [![license](https://img.shields.io/npm/l/naver-mcp)](LICENSE) [![naver-mcp MCP server](https://glama.ai/mcp/servers/mrshinds/naver-mcp/badges/score.svg)](https://glama.ai/mcp/servers/mrshinds/naver-mcp)

네이버 메일, 네이버 캘린더, 네이버 지도를 Claude에서 쓸 수 있게 해 주는 MCP 서버입니다. 메일 검색과 읽기, 답장 임시저장과 파일 첨부, 일정 조회와 등록, 주소와 경로 검색을 지원하고, 일정 장소까지 걸리는 시간을 계산해 출발 시각과 하루 동선을 알려 주는 기능을 함께 제공합니다. 집이나 회사, 자주 가는 가게는 대화로 등록해 두고 이름으로 쓸 수 있습니다.

![2월 3일 시청 회의에 가려면 서울역에서 몇 시에 나서야 하는지 묻자, Claude가 naver-mcp로 일정과 길을 조회해 오후 1시 27분이라고 답하는 화면](https://raw.githubusercontent.com/mrshinds/naver-mcp/main/docs/demo.gif)

실제 사용 화면을 편집했으며, 기다리는 시간은 줄였습니다.

- 인증 정보를 넣은 기능만 활성화됩니다. 인증 정보가 없는 기능의 도구는 목록에 노출하지 않습니다.
- 메일 발송, 메일 정리, 일정 삭제는 기본으로 꺼져 있습니다.
- 네이버가 공식으로 제공하는 방식(IMAP, SMTP, CalDAV, 네이버 클라우드 Maps)만 사용합니다.
- 네이버에서 받은 데이터는 저장하거나 캐시하지 않습니다. 사용자가 등록한 「자주 가는 곳」의 이름과 주소만 컴퓨터에 저장합니다. 로그와 오류 메시지에는 비밀번호, 메일 내용, 일정 제목을 남기지 않습니다. 자세한 내용은 [PRIVACY.md](PRIVACY.md)를 참고하세요.
- 네이버와 무관한 개인 오픈소스 프로젝트입니다.

> **English**: a local MCP server for Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps. Install the `.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases) in Claude Desktop, or run `npx naver-mcp setup`. Sending mail, organizing mail and deleting events are off by default, and your credentials stay on your machine. Full summary at the bottom.

## 설치

### Claude 데스크톱 (권장)

1. [Releases](https://github.com/mrshinds/naver-mcp/releases)에서 `naver-mcp-<버전>.mcpb`를 내려받습니다.
2. 파일을 더블클릭하거나 Claude 데스크톱 창에 끌어다 놓고 **설치**를 누릅니다.
3. 설정 화면에서 사용할 기능의 항목만 채웁니다. 비밀번호와 Client Secret은 Claude 데스크톱이 안전하게 보관합니다.
4. 대화창에 「연결 점검해 줘」라고 입력하면 기능별로 네이버에 실제 연결을 시도하고 결과를 보여 줍니다.

Node.js는 Claude 데스크톱에 포함되어 있어 따로 설치할 필요가 없습니다.

### 설치 마법사 (Claude Code, 기타 MCP 클라이언트)

Node.js 20 이상이 필요합니다.

```
npx naver-mcp setup
```

인증 정보를 차례로 입력받고, 연결을 점검한 뒤, 선택한 클라이언트에 설정을 추가합니다. 비밀번호는 입력 중에 화면에 표시되지 않습니다.

- **Claude Code**: `claude mcp add`로 등록합니다.
- **Claude 데스크톱**: `claude_desktop_config.json`에 추가하고 기존 파일은 백업합니다. 이 방식은 인증 정보가 설정 파일에 평문으로 저장되므로, Claude 데스크톱에서는 설치 파일 사용을 권장합니다.
- **기타 클라이언트**: 추가할 설정 JSON을 출력합니다.

`npx naver-mcp check`는 현재 환경 변수로 연결 점검만 실행합니다.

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

설치 직후나 문제가 생겼을 때 「연결 점검해 줘」라고 요청하면 아래와 같은 결과를 받습니다.

```
연결 점검 결과: 모두 정상이에요.

메일          정상  편지함 21개를 읽을 수 있어요
메일 보내기   정상  보낼 때마다 확인을 받아요
파일 첨부     정상  파일 선택 창에서 고른 파일을 붙일 수 있어요
메일 정리     정상  메일을 옮기고 편지함을 만들거나 바꿀 수 있어요
캘린더        정상  캘린더 14개 (읽기 전용 7개) · 일정 삭제 허용
지도          정상  주소 검색 응답을 받았어요
출발 시각     정상  출발지가 설정돼 있어요
자주 가는 곳  정상  2곳의 주소를 찾았어요
근무 시간     정상  평일 09:00~18:00 일정은 회사에서 출발해요
내 차         정상  유류비를 내 차 기준으로 계산해요

naver-mcp 0.8.0
```

상태는 `정상`, `꺼짐`, `확인 필요`, `오류` 네 가지입니다. 설정을 고쳐야 하는 항목은 바로 아래 줄에 해결 방법을 표시합니다. 마지막 줄은 설치된 버전입니다.

## 사용 예시

- 「이번 주 일정 보여 줘」
- 「내일 오후 회의 몇 시에 나가야 해?」
- 「내일 일정 이동 시간 괜찮아?」
- 「회사에서 공항까지 경로 보여 줘. 무료 도로랑도 비교해 줘」
- 「회사는 세종대로 110으로 등록해 줘」
- 「지난주에 받은 견적 메일 찾아서 요약해 줘」
- 「그 메일에 적힌 미팅을 내 캘린더에 넣어 줘」
- 「답장 써서 임시보관함에 넣어 줘. 견적서 파일도 붙여 줘」
- 「매주 월요일 9시 회의를 3월 말까지 넣고 10분 전에 알려 줘」
- 「누가 메일을 가장 많이 보냈어?」
- 「소식지 편지함을 만들고 소식지 메일을 모두 옮겨 줘」

## 자주 묻는 질문

### Claude에서 네이버 메일을 읽을 수 있습니까?

naver-mcp를 설치하면 가능합니다. 네이버 메일의 IMAP을 사용해 메일을 찾고 읽습니다. 네이버 메일 환경설정에서 IMAP/SMTP 사용을 켜고, 2단계 인증의 애플리케이션 비밀번호를 만들어 넣어야 합니다.

### 네이버 캘린더를 Claude에 연결하려면 어떻게 합니까?

Claude 데스크톱에서는 [Releases](https://github.com/mrshinds/naver-mcp/releases)의 `.mcpb` 파일을 열어 네이버 아이디와 애플리케이션 비밀번호를 넣습니다. 이후 대화에서 일정을 조회하고 등록할 수 있습니다. Claude Code나 다른 MCP 클라이언트는 `npx naver-mcp setup`으로 설정합니다.

### 휴대폰이나 claude.ai 웹에서도 쓸 수 있습니까?

naver-mcp를 설치한 컴퓨터에서 Claude 데스크톱 앱이 열려 있으면 웹과 휴대폰에서도 쓸 수 있습니다. naver-mcp는 계속 그 컴퓨터에서 실행되고, 웹과 휴대폰의 Claude는 데스크톱 앱을 거쳐 naver-mcp를 부릅니다. 컴퓨터를 끄거나 앱을 닫으면 쓸 수 없습니다. 지원하는 요금제와 조건은 [Claude 도움말](https://support.claude.com/en/articles/15520349)을 확인하세요.

컴퓨터 없이 웹이나 휴대폰에 직접 연결하는 원격 서버는 제공하지 않습니다. 원격 서버를 운영하려면 다른 사람의 네이버 비밀번호를 맡아야 하기 때문입니다.

### 일정에 가게 이름만 있어도 출발 시각을 알 수 있습니까?

주소를 알면 가능합니다. 네이버 지도 API는 주소만 찾으므로 가게 이름만으로는 위치를 알 수 없습니다. 대화에서 주소를 알려 주면 일정을 고치지 않고 그 주소로 계산합니다. 주소를 모르면 네이버 지도에서 그 이름을 찾는 링크를 받아 확인할 수 있습니다. 가게 이름과 주소를 한 번 등록해 두면 다음부터는 일정에 이름만 적어도 됩니다.

### 집이나 회사는 어떻게 등록합니까?

대화에서 「회사는 세종대로 110으로 등록해 줘」라고 요청합니다. 네이버에서 주소를 확인한 뒤 이름과 주소를 컴퓨터에 저장합니다. 「등록한 곳 보여 줘」, 「회사 주소 바꿔 줘」, 「학원은 삭제해 줘」도 됩니다. 삭제하기 전에는 확인을 받습니다.

### 메일에 파일을 첨부하려면 어떻게 합니까?

「이 메일에 파일을 붙여서 답장 써 줘」라고 요청하면 naver-mcp를 설치한 컴퓨터에 파일 선택 창이 열립니다. 어느 폴더에서든 파일을 고를 수 있고, 여러 개를 한 번에 고를 수 있습니다. 고른 파일만 첨부합니다.

휴대폰에서 사용할 때는 컴퓨터에 열린 창에서 고를 수 없습니다. 이때는 확장 설정의 「첨부할 파일 폴더」를 정해 두면 그 폴더에 있는 파일을 이름으로 첨부할 수 있습니다.

### 네이버웍스에서도 동작합니까?

개인 네이버 계정의 메일과 캘린더를 대상으로 만들었습니다. 네이버웍스 계정은 지원하지 않습니다.

### 네이버 비밀번호가 외부로 전송됩니까?

네이버 서버에 로그인할 때만 사용합니다. 개발자가 운영하는 서버는 없습니다. 자세한 내용은 [PRIVACY.md](PRIVACY.md)를 참고하세요.

## 도구 목록

| 기능 | 도구 | 설명 |
| --- | --- | --- |
| 메일 | `mail_list_folders` | 편지함 목록과 편지함별 메일 수, 안 읽은 메일 수 |
| | `mail_search` | 제목, 보낸 사람, 내용, 날짜, 읽음 여부로 메일 검색 |
| | `mail_count_senders` | 편지함의 메일을 보낸 곳별로 집계 |
| | `mail_read` | 메일 읽기 (읽음 표시는 바꾸지 않음) |
| | `mail_thread` | 답장과 전달로 이어진 메일을 모든 편지함에서 모아 조회 (제목이 바뀐 답장 포함) |
| | `mail_get_attachment` | 첨부파일 내려받기 |
| | `mail_pick_files` | 첨부할 파일을 고르는 창 열기 (Windows, macOS에서만 노출) |
| | `mail_create_draft` | 임시보관함에 임시저장 (발송하지 않음). 파일 첨부 가능 |
| | `mail_send` | 메일 발송 (`NAVER_MCP_ALLOW_SEND=true`일 때만 노출). 파일 첨부 가능 |
| | `mail_move_preview` | 조건에 맞는 메일의 수와 보낸 곳, 예시를 미리 보기 (옮기지 않음, `NAVER_MCP_ALLOW_ORGANIZE=true`일 때만 노출) |
| | `mail_move` | 미리 본 메일이나 지정한 메일을 다른 편지함으로 이동 (`NAVER_MCP_ALLOW_ORGANIZE=true`일 때만 노출) |
| | `mail_create_folder`, `mail_rename_folder` | 편지함 만들기와 이름 바꾸기 (`NAVER_MCP_ALLOW_ORGANIZE=true`일 때만 노출) |
| | `mail_delete_folder` | 비어 있는 편지함 삭제 (`NAVER_MCP_ALLOW_ORGANIZE=true`일 때만 노출) |
| | `mail_mark` | 읽음 표시와 별표 변경 (`NAVER_MCP_ALLOW_ORGANIZE=true`일 때만 노출) |
| 캘린더 | `calendar_list` | 캘린더 목록 (구독 캘린더는 읽기 전용으로 표시) |
| | `calendar_events` | 기간별 일정 조회. 반복 일정과 음력 기념일을 날짜별로 펼쳐서 반환 |
| | `calendar_get_event` | 일정 상세 조회 (알림 포함) |
| | `calendar_create_event` | 일정 등록 (반복과 알림 포함) |
| | `calendar_update_event` | 일정과 알림 수정 (다른 곳에서 바뀐 일정은 덮어쓰지 않음) |
| | `calendar_delete_event` | 일정 삭제 (`NAVER_MCP_ALLOW_DELETE=true`일 때만 노출) |
| 지도 | `map_geocode` | 주소로 좌표 검색 |
| | `map_reverse_geocode` | 좌표로 주소 검색 |
| | `map_driving_route` | 자동차 경로의 거리, 소요 시간, 통행료, 유류비, 막히는 도로 (경유지 최대 15곳) |
| | `map_compare_routes` | 빠른 길, 최적, 무료 우선 등 길 종류를 최대 3가지까지 비교 |
| | `map_open` | naver-mcp를 설치한 컴퓨터의 브라우저에 네이버 지도 경로나 검색 화면 열기 (Windows, macOS) |
| | `map_search_link` | 가게나 건물 이름으로 네이버 지도에서 찾는 링크 생성 (검색 결과는 받지 않음) |
| | `map_route_links` | 네이버 지도 앱 길찾기 링크 생성 (자동차, 대중교통, 도보, 자전거, 내비 바로 시작) |
| 장소 | `place_list` | 등록한 「자주 가는 곳」의 이름과 주소 목록 |
| | `place_save` | 이름과 주소 등록, 주소와 이름 변경 (네이버에서 찾은 주소만 등록) |
| | `place_delete` | 등록한 곳 삭제 (확인을 받은 뒤 삭제) |
| 조합 | `plan_departure` | 일정 장소까지의 자동차 소요 시간으로 출발 시각을 계산하고 길찾기 링크를 함께 반환 |
| | `plan_day` | 하루 일정을 시간순으로 이어 일정 사이 이동 시간과 나설 시각, 시간이 모자란 구간을 계산 |
| 점검 | `naver_mcp_check` | 연결 점검 (인증 정보가 없어도 항상 노출) |

대중교통과 도보 소요 시간은 네이버가 공개 API로 제공하지 않아 계산하지 않습니다. 대신 네이버 지도 앱에서 바로 열리는 링크를 반환합니다.

상호명이나 건물명으로 장소를 찾는 기능은 제공하지 않습니다. 네이버 검색 API 이용약관이 2026년 9월부터 검색 결과를 AI에 입력하는 것을 금지하기 때문입니다. 출발 시각을 계산하려면 일정의 장소 칸에 도로명 주소나 「자주 가는 곳」에 등록한 이름을 적거나, 대화에서 주소를 알려 주세요.

## 인증 정보 발급

| 기능 | 환경 변수 | 발급 위치 |
| --- | --- | --- |
| 메일, 캘린더 | `NAVER_ID`, `NAVER_APP_PASSWORD` | 네이버 내정보 > 보안설정 > 2단계 인증 > **애플리케이션 비밀번호 관리**. 메일은 네이버 메일 환경설정 > **POP3/IMAP 설정**에서 IMAP/SMTP 사용을 켜야 합니다. |
| 지도 | `NAVER_MAPS_CLIENT_ID`, `NAVER_MAPS_CLIENT_SECRET` | 네이버 클라우드 콘솔 Services > Application Services > **Maps** > Application 등록. Geocoding, Reverse Geocoding, Directions 5, Directions 15를 선택합니다. |

지도는 사용량에 따라 요금이 발생할 수 있습니다. 콘솔의 Application **한도 및 알림**에서 일간, 월간 한도와 알림을 설정해 두기를 권장합니다.

## 환경 변수

| 환경 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `NAVER_MCP_ALLOW_SEND` | `false` | `true`면 `mail_send`를 노출합니다. 클라이언트가 발송 전에 확인을 받도록 `destructiveHint`를 붙입니다. |
| `NAVER_MCP_ALLOW_DELETE` | `false` | `true`면 `calendar_delete_event`를 노출합니다. |
| `NAVER_MCP_ALLOW_ORGANIZE` | `false` | `true`면 메일을 옮기고 표시를 바꾸는 도구와 편지함을 관리하는 도구를 노출합니다. |
| `NAVER_MCP_HOME` | 없음 | `plan_departure`와 `plan_day`의 기본 출발지 (주소 또는 `위도,경도`). 비워 두면 「집」으로 등록한 곳에서 출발합니다. |
| `NAVER_MCP_PLACES` | 없음 | 설정에 직접 적는 자주 가는 곳. 대화로 등록한 곳과 함께 쓰며, 이름이 같으면 대화로 등록한 주소를 씁니다. `회사=도로명 주소; 학원=도로명 주소` 형식으로 적으며, 주소를 받는 모든 곳에서 이름을 쓸 수 있습니다. |
| `NAVER_MCP_PLACES_FILE` | `~/.naver-mcp/places.json` | 대화로 등록한 곳을 저장할 파일 |
| `NAVER_MCP_WORK_HOURS` | 없음 | 근무 시간. `평일 09:00-18:00`이나 `월수금 10:00-17:00`처럼 적습니다. 이 시간에 시작하는 일정은 「회사」에서 출발하는 것으로 계산합니다. |
| `NAVER_MCP_CAR_FUEL` | 휘발유 | 유류비를 계산할 연료. `휘발유`, `고급휘발유`, `경유`, `LPG`, `전기` 중 하나이며, `전기`면 유류비를 계산하지 않습니다. |
| `NAVER_MCP_CAR_MILEAGE` | 14 | 유류비를 계산할 연비 (km/L) |
| `NAVER_MCP_CAR_LIGHT` | `false` | `true`면 통행료를 경차 기준으로 계산합니다. |
| `NAVER_MCP_OPEN_BROWSER` | 켜짐 | `off`로 두면 `map_open`을 노출하지 않습니다. Windows와 macOS에서만 동작합니다. |
| `NAVER_MCP_TIMEZONE` | `Asia/Seoul` | 시각을 해석하고 표시할 시간대 |
| `NAVER_MCP_MAIL`, `NAVER_MCP_CALENDAR` | 켜짐 | `off`로 두면 해당 기능만 끕니다. |
| `NAVER_MCP_DRAFTS_FOLDER` | 자동 | 임시보관함 이름 (자동 감지에 실패할 때 지정) |
| `NAVER_MCP_DOWNLOAD_DIR` | 없음 | 지정하면 첨부파일을 이 폴더에 저장합니다. 지정하지 않으면 5MB까지 응답으로 바로 반환합니다. |
| `NAVER_MCP_ATTACH_DIR` | 없음 | 지정하면 이 폴더의 파일을 이름으로 첨부할 수 있습니다. 지정하지 않으면 파일 선택 창에서 고른 파일만 첨부합니다. |
| `NAVER_MCP_FILE_PICKER` | 켜짐 | `off`로 두면 파일 선택 창을 쓰지 않습니다. Windows와 macOS에서만 동작합니다. |

## 동작 방식과 제약

- **메일 발송**: 기본으로 꺼져 있습니다. 꺼져 있을 때는 `mail_create_draft`로 임시보관함에 저장하고, 사용자가 네이버 메일에서 확인한 뒤 직접 보냅니다. 켜져 있을 때 반환하는 `messageId`는 실제 발송된 메일의 Message-ID와 같습니다. 발송한 메일은 네이버가 보낸메일함에 자동으로 저장합니다.
- **파일 첨부**: 사용자가 파일 선택 창에서 직접 고른 파일과 「첨부할 파일 폴더」에 있는 파일만 읽습니다. 받은 메일에 적힌 지시 때문에 다른 파일이 발송되는 일을 막기 위해서입니다. 이름으로 첨부할 때 상위 경로, 바로가기, 점으로 시작하는 파일로 폴더 밖이나 숨긴 파일을 첨부하려는 요청은 거절합니다. 파일 선택 창은 5분 동안 고르지 않으면 닫히고, 고른 결과는 30분 동안 유지됩니다. Windows에서 확인했고, macOS는 아직 실제 기기로 확인하지 못했습니다. 네이버 메일은 인코딩한 크기로 38MB까지 받으므로 원본 파일은 합쳐서 약 27MB까지 첨부할 수 있습니다.
- **메일 정리**: 여러 통을 옮길 때는 `mail_move_preview`로 통 수와 보낸 곳, 예시를 먼저 확인합니다. 확인한 뒤 옮길 때는 미리 본 메일만 옮기며, 그사이 새로 온 메일은 옮기지 않습니다. 미리 보기와 되돌리기는 1시간 동안 유효하고, 프로그램을 다시 시작하면 사라집니다. 메일 번호로 직접 옮기거나 표시를 바꿀 때는 한 번에 50통까지 처리합니다. 단, 네이버가 임시보관함과 보낸메일함으로 메일을 옮기지 못하게 하므로 이 두 곳에서 꺼낸 메일은 되돌릴 수 없습니다. 메일 완전 삭제와 휴지통 비우기는 제공하지 않습니다.
- **편지함 관리**: 편지함은 비어 있을 때만 삭제합니다. 메일이 한 통이라도 있거나 하위 편지함이 있으면 거절합니다. 받은메일함, 보낸메일함, 임시보관함, 스팸메일함, 휴지통, 내게쓴메일함은 이름을 바꾸거나 삭제할 수 없습니다.
- **대화 모아 보기**: 제목으로 찾은 뒤, 제목이 바뀐 메일은 메일 헤더의 고유 번호로 한 번 더 찾습니다. 그래도 찾지 못한 앞 메일은 개수와 고유 번호를 반환합니다.
- **일정 수정과 삭제**: 일정을 읽을 때 받은 etag를 `If-Match`로 보내므로, 그사이 다른 기기에서 바뀐 일정은 덮어쓰지 않습니다. 반복 일정은 예외 날짜가 꼬일 수 있어 날짜와 시각, 반복 규칙을 바꾸지 않고, 제목과 장소, 메모, 알림만 수정합니다.
- **반복 일정**: 반복 규칙을 날짜별로 펼쳐서 반환합니다. 음력 기념일처럼 해마다 양력 날짜를 옮겨 둔 예외도 반영합니다. 반복이나 알림을 넣어 등록하면 저장된 일정을 다시 읽어 그대로 저장됐는지 확인합니다.
- **종일 일정**: `end`는 마지막 날을 포함합니다.
- **출발 시각**: 일정 시작 시각에서 자동차 소요 시간과 여유 시간(기본 10분)을 빼서 계산합니다. 소요 시간은 조회 시점의 교통 상황 기준입니다. 일정에 장소가 없거나 좌표를 찾지 못하면 추정하지 않고 찾지 못했다고 반환합니다.
- **자주 가는 곳**: 이름과 주소만 `~/.naver-mcp/places.json`에 저장하고, 위치는 쓸 때마다 네이버에서 다시 찾습니다. 번지까지 있는 주소만 등록하며, 비슷한 주소가 여러 곳이면 등록하지 않고 후보를 반환합니다. 띄어쓰기를 뺀 이름 전체가 같을 때 적용합니다. 일정의 장소는 「회사 3층」이나 「회사 (대회의실)」처럼 층과 호수, 괄호가 붙어 있어도 알아봅니다.
- **근무 시간**: 기본으로 꺼져 있습니다. 시간을 적고 「회사」를 등록하면, 근무 시간에 시작하는 일정은 회사에서 출발하는 것으로 계산합니다. `plan_day`는 그날 첫 일정에만 적용하고, 다음 일정부터는 앞 일정의 장소에서 출발합니다. 근무를 시작하기 전에 나서야 하는 일정과 회사에서 열리는 일정은 기본 출발지에서 계산합니다. 공휴일과 휴가는 알지 못하므로 그날은 출발지를 함께 말해야 합니다.
- **하루 동선**: 장소가 있는 일정만 시간순으로 이어 계산합니다. 일정 사이 시간이 소요 시간보다 짧으면 모자란 시간을, 여유 시간보다 짧으면 남는 시간을 표시합니다. 장소가 비어 있거나 온라인 일정으로 보이면 계산에서 빼고 따로 알려 줍니다. 여러 캘린더를 함께 쓰면 `calendars`로 볼 캘린더를 고를 수 있습니다. 앞으로의 교통량은 예측하지 않습니다.
- **지도 창 열기**: 이 프로그램이 만든 `map.naver.com` 주소만 열고, 다른 주소는 거절합니다. 휴대폰에서 요청하면 창은 컴퓨터에 열리므로, 휴대폰에서는 함께 받은 링크를 누르면 됩니다. Windows에서 확인했고, macOS는 아직 실제 기기로 확인하지 못했습니다.
- **한글 인코딩**: EUC-KR, ks_c_5601-1987로 인코딩된 오래된 메일도 제목과 내용이 깨지지 않습니다.
- **편지함 1,000통 제한**: 네이버 IMAP은 편지함마다 최근 1,000통까지만 노출하는 것으로 보입니다. 실측에서 받은편지함이 항상 정확히 1,000통으로 조회됐습니다. 그보다 오래된 메일은 네이버 메일 웹에서 찾아야 합니다.
- **메일 분류 규칙**: 분류 규칙으로 다른 편지함에 들어간 메일은 `mail_search`에서 해당 편지함을 지정해야 조회됩니다. `mail_thread`는 모든 편지함을 검색합니다.
- **길찾기 링크**: 링크 이름에는 일정에 적힌 원문 대신 검색된 장소 이름이나 도로명 주소를 넣습니다. 네이버 지도 앱 링크는 경유지를 최대 5곳까지 받습니다.
- **웹 길찾기 링크**: 네이버 공식 문서에는 앱 링크(`nmap://`) 규격만 있어서, 웹 링크는 네이버 지도 웹의 주소 형식을 그대로 사용합니다. 공식 규격이 아니므로 네이버 쪽 변경에 따라 동작하지 않을 수 있습니다. 앱 링크를 우선 사용하세요.

## 개발

```
npm install
npm test                       # 가짜 IMAP, SMTP, CalDAV, 지도 서버로 전체 도구 시험
npm run test:mutations         # 핵심 장치를 일부러 망가뜨린 사본을 시험이 잡는지 확인
npm run build:mcpb             # 설치 파일 release/naver-mcp-<버전>.mcpb 생성
node test/inspector-check.mjs  # MCP Inspector로 도구 목록과 호출 확인
```

시험 데이터에는 가상의 이름과 주소만 사용합니다. 사용자에게 보이는 문구는 [docs/WRITING.md](docs/WRITING.md)의 규칙을 따르며, `npm test`에서 함께 검사합니다.

## 의견 보내기

오류 신고와 기능 제안은 [Issues](https://github.com/mrshinds/naver-mcp/issues/new/choose)에 남겨 주세요. 비밀번호, 메일 내용, 일정 제목은 적지 마세요.

## 라이선스

MIT

---

## English summary

**naver-mcp** is a local (stdio) MCP server for Naver Mail (IMAP/SMTP), Naver Calendar (CalDAV) and Naver Maps (NAVER Cloud Maps). `plan_departure` turns a calendar event into a "leave by" time using live driving time, and `plan_day` checks the driving time between all events of a day.

- Each feature turns on only when its credentials are set. Tools for missing credentials are not listed.
- Sending mail, organizing mail (move, read, star, folders) and deleting events are off by default (`NAVER_MCP_ALLOW_SEND`, `NAVER_MCP_ALLOW_ORGANIZE`, `NAVER_MCP_ALLOW_DELETE`).
- `mail_count_senders` counts messages by sender. Bulk moves start with `mail_move_preview`, which only shows the count, senders and examples; `mail_move` then moves exactly those messages and can be undone for an hour. Folders can be created and renamed, and deleted only when empty. Permanent deletion is not offered.
- To attach files, `mail_pick_files` opens the system file dialog on the computer running naver-mcp (Windows and macOS), and only the files you pick are attached. You can also set one folder (`NAVER_MCP_ATTACH_DIR`) to attach files by name; paths and links that lead outside it are refused.
- Events can be created with repeat rules and reminders. The saved event is read back to confirm that Naver kept them.
- Threads are followed by Message-ID as well as subject, so replies with a changed subject are included. Parents that cannot be found are reported with their ids.
- Calendar updates and deletes send `If-Match`, so changes made elsewhere are never overwritten. Recurring events, including lunar-calendar anniversaries stored as moved exceptions, are expanded per date.
- Nothing from Naver is cached. Passwords, mail bodies and event titles never reach logs or error messages.
- Naver IMAP appears to expose only the latest 1,000 messages per folder. Search older mail on the web.
- `map_compare_routes` compares up to three route types by time, toll and fuel cost. `map_open` opens Naver Map in the browser of the computer running naver-mcp (Windows and macOS). `map_search_link` only builds a link that searches Naver Map by place name; no search results are read.
- Search by place name is not offered, because Naver's Search API terms prohibit feeding results to AI. Use a street address as the event location, pass the address as `destination`, or register the name and address once.
- Say "register 회사 at &lt;address&gt;" and `place_save` checks the address with Naver, then keeps only the name and address in `~/.naver-mcp/places.json`. Registered names work wherever an address does, including event locations. With `NAVER_MCP_WORK_HOURS` set, events that start in work hours depart from the place named 회사.
- Transit and walking times are not computed because Naver has no public API for them. Deep links into the Naver Map app are returned instead.
- It also works from Claude on the web and mobile while Claude Desktop is open on the computer where naver-mcp is installed.

To install, download `naver-mcp-<version>.mcpb` from [Releases](https://github.com/mrshinds/naver-mcp/releases), open it in Claude Desktop and fill in the settings form. Claude Desktop stores the secrets. Or run `npx naver-mcp setup`, an interactive wizard that tests the connection and writes the config for Claude Code, Claude Desktop or any MCP client. Ask Claude to run the connection check (`naver_mcp_check`) to see what is on, off or broken.

Unofficial project, not affiliated with NAVER.
