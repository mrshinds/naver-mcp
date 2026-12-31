# 변경 내역

## 0.8.1 (2026-12-31)

메일을 읽을 때 쓰는 라이브러리의 보안 문제를 해결했습니다. 기능과 설정은 0.8.0과 같습니다.

### 보안

- `mailparser`를 3.15.17로 올렸습니다. HTML 메일을 처리하는 `domutils`에 비정상적으로 깊게 겹친 문서를 읽을 때 CPU를 과도하게 쓰거나 처리가 중단되는 문제가 있었고, 수정된 4.1.2가 포함됐습니다.
- 설치 파일(.mcpb)로 설치했다면 0.8.1 설치 파일을 새로 받아 열어 주세요.

## 0.8.0 (2026-12-24)

집과 회사, 자주 가는 가게를 대화로 등록할 수 있습니다. 등록한 이름은 주소 대신 쓸 수 있고, 일정에 이름만 적혀 있어도 이동 시간을 계산합니다.

### 추가

- 자주 가는 곳을 등록하는 `place_save`, 목록을 보는 `place_list`, 삭제하는 `place_delete`를 추가했습니다. 네이버에서 찾은 주소만 등록하고, 삭제하기 전에는 확인을 받습니다. 이름과 주소만 컴퓨터에 저장합니다.
- 설정에 「근무 시간」을 추가했습니다. 시간을 적고 「회사」를 등록하면 근무 시간에 시작하는 일정은 회사에서 출발하는 것으로 계산합니다. 기본으로 꺼져 있습니다.

### 변경

- 일정의 장소가 「회사 3층」이나 「회사 (대회의실)」처럼 적혀 있어도 등록한 이름을 알아봅니다.
- 출발지 주소를 설정하지 않았으면 「집」으로 등록한 곳에서 출발하는 것으로 계산합니다.
- 설정 칸에 적은 「자주 가는 곳」은 그대로 쓸 수 있습니다. 이름이 같으면 대화로 등록한 주소를 씁니다.

## 0.7.0 (2026-12-24)

지도 기능을 넓혔습니다. 하루 일정의 이동 시간을 한 번에 확인하고, 길을 비교하고, 네이버 지도 창을 바로 열 수 있습니다.

### 추가

- 하루 일정을 시간순으로 이어 이동 시간과 나설 시각, 시간이 모자란 구간을 알려 주는 `plan_day`를 추가했습니다.
- 길 종류를 최대 3가지까지 시간, 거리, 통행료, 유류비로 비교하는 `map_compare_routes`를 추가했습니다.
- 네이버 지도 경로를 컴퓨터의 브라우저에 여는 `map_open`을 추가했습니다. Windows와 macOS를 지원하며, macOS는 아직 실제 기기로 확인하지 못했습니다. 쓰지 않으려면 `NAVER_MCP_OPEN_BROWSER`를 `off`로 설정합니다.
- 가게나 건물 이름으로 네이버 지도에서 찾는 링크를 만드는 `map_search_link`를 추가했습니다. 검색 결과는 네이버 지도에서만 보이고 Claude로 전달되지 않습니다.
- 설정에 「내 차 연료」, 「내 차 연비」, 「경차」를 추가했습니다. 유류비와 통행료 계산에 사용합니다.

### 변경

- 자동차 경로에 서행하거나 혼잡한 도로 이름과 길이를 함께 표시합니다.
- 길찾기 링크에 자전거와 내비 바로 시작을 추가했습니다.
- 일정의 장소를 찾지 못하면 네이버 지도에서 그 이름을 찾는 링크를 함께 반환합니다.
- 연결 점검 결과에 설치된 버전을 표시합니다.

## 0.6.0 (2026-12-24)

메일함을 정리하는 기능을 추가했습니다. 보낸 곳별로 메일을 세고, 미리 본 메일을 한꺼번에 옮기고, 편지함을 만들거나 바꿀 수 있습니다.

### 추가

- 편지함의 메일을 보낸 곳별로 집계하는 `mail_count_senders`를 추가했습니다. 주소 대신 도메인으로 묶을 수도 있습니다.
- 조건에 맞는 메일을 옮기기 전에 확인하는 `mail_move_preview`를 추가했습니다. 통 수와 기간, 보낸 곳, 예시를 반환하고 메일은 옮기지 않습니다.
- 편지함을 만드는 `mail_create_folder`, 이름을 바꾸는 `mail_rename_folder`, 비어 있는 편지함을 삭제하는 `mail_delete_folder`를 추가했습니다. 네이버 기본 편지함은 바꾸거나 삭제할 수 없습니다.
- 메일을 옮기는 도구와 편지함 도구는 「메일 정리 허용」(`NAVER_MCP_ALLOW_ORGANIZE`)을 켠 경우에만 나타납니다.

### 변경

- `mail_move`가 미리 보기에서 받은 `planId`로 50통이 넘는 메일도 옮깁니다. 미리 본 메일만 옮기고, 1시간 이내에는 `undoPlanId`로 한 번에 되돌릴 수 있습니다.

## 0.5.1 (2026-12-24)

메일에 첨부할 파일을 파일 선택 창에서 직접 고를 수 있습니다.

### 추가

- 첨부할 파일을 고르는 `mail_pick_files`를 추가했습니다. naver-mcp를 설치한 컴퓨터에 파일 선택 창이 열리고, 어느 폴더에서든 여러 개를 고를 수 있습니다. 고른 파일만 첨부합니다. Windows와 macOS를 지원하며, macOS는 아직 실제 기기로 확인하지 못했습니다.
- 파일 선택 창을 쓰지 않으려면 `NAVER_MCP_FILE_PICKER`를 `off`로 설정합니다.

### 변경

- 「첨부할 파일 폴더」를 정하지 않아도 파일을 첨부할 수 있습니다. 폴더를 정해 두면 휴대폰에서 사용할 때처럼 창에서 고를 수 없는 경우에도 이름으로 첨부할 수 있습니다.

## 0.5.0 (2026-12-23)

주소가 없는 일정의 출발 시각 계산, 파일 첨부, 메일 정리, 반복 일정과 알림을 추가했습니다.

### 추가

- 출발 시각을 물을 때 도착지 주소를 따로 줄 수 있습니다(`plan_departure`의 `destination`). 일정에 가게 이름만 있어도 주소를 알려 주면 계산합니다.
- 회사나 학원처럼 자주 가는 곳을 이름으로 등록할 수 있습니다(`NAVER_MCP_PLACES`).
- 메일을 임시저장하거나 발송할 때 파일을 첨부할 수 있습니다. 설정한 폴더(`NAVER_MCP_ATTACH_DIR`)에 있는 파일만 첨부합니다.
- 메일을 다른 편지함으로 옮기는 `mail_move`와 읽음, 별표를 바꾸는 `mail_mark`를 추가했습니다. 「메일 정리 허용」(`NAVER_MCP_ALLOW_ORGANIZE`)을 켠 경우에만 나타납니다.
- 일정을 등록할 때 반복과 알림을 넣을 수 있고, 등록한 일정의 알림을 바꿀 수 있습니다.
- GitHub에 오류 신고와 기능 제안 양식을 추가했습니다.

### 변경

- `mail_thread`가 제목이 바뀐 답장도 찾습니다. 찾지 못한 앞 메일은 개수와 함께 고유 번호(`missingIds`)를 반환합니다.
- 답장할 때 원래 메일의 고유 번호를 소문자로 바꿔 넣던 문제를 고쳤습니다. 일부 메일 프로그램에서 답장이 다른 대화로 나뉠 수 있었습니다.
- 연결 점검에 파일 첨부, 메일 정리, 자주 가는 곳을 추가했습니다.
- README에 웹과 휴대폰에서 쓰는 조건을 추가했습니다.

## 0.4.1 (2026-12-22)

출발 시각의 1분 차이를 고치고, 대화 모아 보기에서 빠진 앞 메일을 알려 줍니다.

### 변경

- 자동차로 걸리는 시간을 분 단위로 올림합니다. 이전에는 「약 22분, 여유 10분」이라고 안내하면서 출발 시각은 33분 전으로 계산하는 경우가 있었습니다.
- `mail_thread`가 대화에서 찾지 못한 앞 메일의 수(`missingEarlier`)와 안내 문구를 함께 돌려줍니다. 네이버 IMAP에 보이지 않는 오래된 메일이 대화에 있을 때 알 수 있습니다.
- README에 데모 화면을 추가했습니다.

## 0.4.0 (2026-12-22)

네이버 검색 API 이용약관에 맞춰 장소 검색을 제거했습니다.

### 제거

- `place_search` 도구와 장소 검색 설정(`NAVER_API_HUB_CLIENT_ID`, `NAVER_API_HUB_CLIENT_SECRET`)을 제거했습니다. NAVER API HUB 이용약관은 2026년 9월 20일부터 검색 API 결과를 AI에 입력하는 것을 금지합니다. 이전 버전에서 이 설정을 넣었다면 0.4.0으로 올리기를 권장합니다. 기존 설정값이 남아 있어도 사용하지 않습니다.

### 변경

- 출발 시각 계산과 길찾기는 주소와 좌표만 받습니다. 상호명이나 건물명만 적힌 일정은 도로명 주소를 적어 달라고 안내합니다.
- README에 자주 묻는 질문을 추가했습니다.

## 0.3.0 (2026-12-19)

사용자에게 보이는 문구와 화면을 정리했습니다. 기능 동작은 바뀌지 않았습니다.

### 변경

- 안내 문구와 오류 메시지를 해요체로 통일했습니다.
- 용어를 네이버 서비스 화면 기준으로 맞췄습니다. 「달력」은 「캘린더」로, 「열쇠」는 「인증 정보」로, 「고치기」 「지우기」는 「수정」 「삭제」로 바꿨습니다.
- 연결 점검 결과에서 이모지를 제거하고 상태를 `정상`, `꺼짐`, `확인 필요`, `오류`로 표시합니다. 항목 이름과 상태는 열을 맞춰 출력합니다.
- 도구 표시 이름을 동작이 바로 드러나도록 바꿨습니다(예: 「메일 찾기」, 「일정 수정하기」). 도구 키는 그대로입니다.
- 설치 화면의 설명과 설정 항목 이름을 다시 작성했습니다. 「일정 지우기 허용」은 「일정 삭제 허용」으로 바뀌었고, 기존에 입력한 설정값은 유지됩니다. 확장 이름은 「네이버 메일 · 캘린더 · 지도 (naver-mcp)」입니다.
- 아이콘을 새로 그렸습니다.
- 문구 규칙([docs/WRITING.md](docs/WRITING.md))과 이를 검사하는 시험을 추가했습니다.

## 0.2.0 (2026-12-19)

첫 공개 버전입니다. 네이버 실서버에서 메일, 캘린더, 지도, 장소 검색, 출발 시각 계산을 직접 검증하며 고친 내용을 담았습니다.

### 수정

- 메일 발송: 반환하는 `messageId`가 실제 발송된 메일의 Message-ID와 일치하도록 수정했습니다.
- 대화 모아 보기(`mail_thread`): 분류 규칙으로 다른 편지함에 들어간 답장도 찾도록 모든 편지함을 검색합니다. 스팸메일함과 휴지통은 `includeJunk`를 켰을 때만 검색합니다.
- 편지함 목록: 메일 수가 1,000통으로 조회되면 네이버 IMAP이 최근 1,000통만 노출한다는 안내를 붙입니다.
- 길찾기 링크: 링크 이름에 일정 원문 대신 검색된 장소 이름이나 도로명 주소를 넣습니다. 원문은 `input` 필드에 남깁니다.
- 자동차 앱 링크: 경유지가 6곳 이상이면 앞 5곳만 넣고 안내를 붙입니다.

### 0.1.x 실측 수정

- 메일 검색: 네이버 IMAP이 OR 검색을 지원하지 않아 제목, 보낸 사람, 내용을 각각 검색한 뒤 합칩니다.
- 메일 로그인: 실패하면 네이버 서버의 응답 문구를 보여 주고 LOGIN 방식으로 한 번 더 시도합니다.
- 캘린더 쓰기: 네이버가 새 일정을 `UID.ics` 경로에 저장하고 GET 응답에 ETag를 주지 않는 동작에 맞췄습니다. etag는 multiget으로 받습니다.
- 일정 메모의 `<br>`을 줄바꿈으로 변환합니다.
- 주소 검색: 우편번호, 쉼표, 층, 호수가 섞인 주소도 찾습니다.
- 출발 시각은 분 단위로 내림합니다.
- 설치 파일(.mcpb): 아이디와 비밀번호를 필수 항목으로 지정해 설치 시 설정 화면이 열리도록 했습니다.

## English

0.7.0 extends the map tools: `plan_day` checks driving time between the events of a day, `map_compare_routes` compares up to three route types, `map_open` opens Naver Map in the computer's browser, and `map_search_link` builds a place-name search link without reading any results. The connection check now shows the installed version.

0.6.0 adds mailbox tidying: `mail_count_senders`, bulk moves with a preview and one-step undo (`mail_move_preview`, `mail_move`), and folder create, rename and delete (empty folders only).

0.4.1 rounds driving time up so the minutes shown always match the departure time, and `mail_thread` now reports how many earlier messages it could not find (`missingEarlier`).

0.4.0 removes `place_search` and its NAVER API HUB settings, because Naver's Search API terms prohibit feeding results to AI (effective 2026-09-20). Departure times and routes now take addresses or coordinates only.

0.3.0 rewrites every user-facing string in a consistent polite register, replaces emoji status marks with words, renames tool titles and adds a new icon. No behavior changes.

0.2.0 was the first public release: the sent Message-ID now matches the real message, `mail_thread` searches every folder (junk and trash opt-in), folder listing warns about Naver's apparent 1,000-message IMAP window, route links use the resolved place name, and app links note the 5-waypoint limit.
