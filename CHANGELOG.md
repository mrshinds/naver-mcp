# Changelog

## 0.2.0 — 2026-12-19

첫 공개판입니다. 네이버 실서버에서 메일 · 달력 · 지도 · 장소 검색 · 출발 시각을 직접 써 보고 고친 것을 담았습니다.

### 고친 것

- 메일 보내기: 돌려주는 `messageId`가 실제로 보낸 메일의 Message-ID와 같아졌습니다.
- 대화 묶음(`mail_thread`): 분류 규칙으로 다른 편지함에 들어간 답장도 찾도록 모든 편지함을 봅니다. 스팸 · 지운 편지함은 `includeJunk`일 때만 봅니다.
- 편지함 목록: 메일 수가 1000통으로 나오면 네이버 IMAP이 최근 1000통만 보여 준다는 안내를 붙입니다.
- 길찾기 링크: 링크 이름에 일정 원문 대신 찾아낸 장소 이름이나 도로명 주소를 씁니다. 원문은 `input`에 남깁니다.
- 자동차 앱 링크: 경유지가 6곳 이상이면 앞 5곳만 넣고 안내를 붙입니다.

### 0.1.x에서 실측으로 고친 것

- 메일 찾기: 네이버 IMAP이 OR 검색에 답하지 않아 제목 · 보낸 사람 · 내용을 따로 찾아 합칩니다.
- 메일 로그인: 실패하면 네이버의 답 문구를 보여 주고 LOGIN 방식으로 한 번 더 시도합니다.
- 달력 쓰기: 네이버가 새 일정을 `UID.ics` 자리에 두고 GET에 ETag를 주지 않는 것에 맞췄습니다(etag는 multiget으로).
- 일정 메모의 `<br>`을 줄바꿈으로 바꿉니다.
- 주소 찾기: 우편번호 · 쉼표 · 층 · 호수가 섞인 장소 글도 찾습니다.
- 출발 시각은 분 단위로 내림합니다.
- 설치 파일(.mcpb): 아이디 · 비밀번호 칸을 필수로 해 설치할 때 설정 화면이 뜹니다.

### English

First public release. Sent mail now reports its real Message-ID; `mail_thread` searches every folder (junk/trash opt-in); folder listing warns about Naver's apparent 1,000-message IMAP window; route links use the resolved place name; app links note the 5-waypoint limit.
