// 리눅스에서 윈도우나 macOS인 것처럼 서버를 띄운다 (node --import). 창 프로그램은 PATH나 SystemRoot에 둔 가짜를 쓴다
Object.defineProperty(process, 'platform', { value: process.env.FAKE_PLATFORM });
