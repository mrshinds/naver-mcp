# 바뀐 점

## 0.3.0 (2026-12-19)

사용자 눈에 닿는 글과 화면을 한 사람이 만든 제품처럼 맞췄어요. 동작은 바뀌지 않았어요.

### 바뀐 것

- 모든 안내와 오류 메시지를 해요체로 맞췄어요.
- 네이버 화면에 쓰인 이름으로 용어를 맞췄어요. 「달력」은 「캘린더」, 「열쇠」는 「인증 정보」, 「고치기」 「지우기」는 「수정」 「삭제」로 바꿨어요.
- 연결 점검 결과에서 이모지를 없애고 상태를 `정상`, `꺼짐`, `확인 필요`, `오류` 글자로 보여 줘요. 항목 이름과 상태는 열을 맞춰 보여 줘요.
- 도구 이름을 「메일 찾기」 「일정 수정하기」처럼 하는 일이 바로 읽히게 바꿨어요. 도구 키는 그대로예요.
- 설치 화면의 설명과 칸 이름을 다시 썼어요. 확장 이름은 「네이버 메일 · 캘린더 · 지도 (naver-mcp)」예요. 「일정 지우기 허용」은 「일정 삭제 허용」이 됐어요. 넣어 둔 설정값은 그대로 남아요.
- 아이콘을 새로 그렸어요.
- 글 규칙([docs/WRITING.md](docs/WRITING.md))과 그 규칙을 검사하는 시험을 넣었어요.

## 0.2.0 (2026-12-19)

첫 공개판이에요. 네이버 실서버에서 메일, 캘린더, 지도, 장소 검색, 출발 시각을 직접 써 보고 고친 것을 담았어요.

### 고친 것

- 메일 보내기: 알려 주는 `messageId`가 실제로 보낸 메일의 Message-ID와 같아졌어요.
- 대화 모아 보기(`mail_thread`): 분류 규칙으로 다른 편지함에 들어간 답장도 찾도록 모든 편지함을 찾아요. 스팸메일함과 휴지통은 `includeJunk`일 때만 찾아요.
- 편지함 보기: 메일 수가 1,000통으로 나오면 네이버 IMAP이 최근 1,000통만 보여 준다는 안내를 붙여요.
- 길찾기 링크: 링크 이름에 일정에 적힌 글 대신 찾아낸 장소 이름이나 도로명 주소를 넣어요. 적힌 글은 `input`에 남겨요.
- 자동차 앱 링크: 경유지가 6곳 이상이면 앞 5곳만 넣고 안내를 붙여요.

### 0.1.x에서 실측으로 고친 것

- 메일 찾기: 네이버 IMAP이 OR 검색에 답하지 않아 제목, 보낸 사람, 내용을 따로 찾아 합쳐요.
- 메일 로그인: 실패하면 네이버가 보낸 답을 보여 주고 LOGIN 방식으로 한 번 더 시도해요.
- 캘린더 쓰기: 네이버가 새 일정을 `UID.ics` 자리에 두고 GET에 ETag를 주지 않는 것에 맞췄어요(etag는 multiget으로 받아요).
- 일정 메모의 `<br>`을 줄바꿈으로 바꿔요.
- 주소 찾기: 우편번호, 쉼표, 층, 호수가 섞인 장소 글도 찾아요.
- 출발 시각은 분 단위로 내림해요.
- 설치 파일(.mcpb): 아이디와 비밀번호 칸을 필수로 해서 설치할 때 설정 화면이 떠요.

## English

0.3.0 rewrites every user-facing string in a consistent polite register, replaces emoji status marks with words, renames tool titles, and adds a new icon. No behavior changes.

0.2.0 was the first public release. Sent mail now reports its real Message-ID; `mail_thread` searches every folder (junk/trash opt-in); folder listing warns about Naver's apparent 1,000-message IMAP window; route links use the resolved place name; app links note the 5-waypoint limit.
