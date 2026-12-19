// 설정은 환경 변수로만 받는다. 인증 정보가 있는 기능만 켜진다.

export interface Config {
  timeZone: string;
  mail: null | {
    user: string;
    password: string;
    imap: { host: string; port: number; secure: boolean };
    smtp: { host: string; port: number; secure: boolean };
    allowSend: boolean;
    draftsFolder: string | null;
    downloadDir: string | null;
  };
  calendar: null | {
    user: string;
    password: string;
    url: string;
    allowDelete: boolean;
  };
  maps: null | { keyId: string; key: string; base: string };
  search: null | { clientId: string; clientSecret: string; base: string };
  home: string | null;
}

const on = (v: string | undefined) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());
const off = (v: string | undefined) => /^(0|false|no|off)$/i.test(String(v ?? '').trim());
// 설치형(.mcpb)에서 비워 둔 칸은 「${user_config.…}」 글자 그대로 넘어올 수 있어 빈 값으로 본다
const UNFILLED = /^\$\{[^}]+\}$/;
const val = (v: string | undefined) => {
  const s = String(v ?? '').trim();
  return s && !UNFILLED.test(s) ? s : null;
};
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const user = val(env.NAVER_ID);
  const password = val(env.NAVER_APP_PASSWORD);
  const naver = user && password ? { user, password } : null;

  const mapsId = val(env.NAVER_MAPS_CLIENT_ID);
  const mapsKey = val(env.NAVER_MAPS_CLIENT_SECRET);
  const hubId = val(env.NAVER_API_HUB_CLIENT_ID);
  const hubKey = val(env.NAVER_API_HUB_CLIENT_SECRET);

  return {
    timeZone: val(env.NAVER_MCP_TIMEZONE) ?? 'Asia/Seoul',
    mail: naver && !off(env.NAVER_MCP_MAIL)
      ? {
          ...naver,
          imap: {
            host: val(env.NAVER_MCP_IMAP_HOST) ?? 'imap.naver.com',
            port: num(env.NAVER_MCP_IMAP_PORT, 993),
            secure: !off(env.NAVER_MCP_IMAP_SECURE),
          },
          smtp: {
            host: val(env.NAVER_MCP_SMTP_HOST) ?? 'smtp.naver.com',
            port: num(env.NAVER_MCP_SMTP_PORT, 465),
            secure: !off(env.NAVER_MCP_SMTP_SECURE),
          },
          allowSend: on(env.NAVER_MCP_ALLOW_SEND),
          draftsFolder: val(env.NAVER_MCP_DRAFTS_FOLDER),
          downloadDir: val(env.NAVER_MCP_DOWNLOAD_DIR),
        }
      : null,
    calendar: naver && !off(env.NAVER_MCP_CALENDAR)
      ? {
          ...naver,
          url: val(env.NAVER_MCP_CALDAV_URL) ?? 'https://caldav.calendar.naver.com',
          allowDelete: on(env.NAVER_MCP_ALLOW_DELETE),
        }
      : null,
    maps: mapsId && mapsKey
      ? { keyId: mapsId, key: mapsKey, base: val(env.NAVER_MCP_MAPS_BASE) ?? 'https://maps.apigw.ntruss.com' }
      : null,
    search: hubId && hubKey
      ? { clientId: hubId, clientSecret: hubKey, base: val(env.NAVER_MCP_API_HUB_BASE) ?? 'https://naverapihub.apigw.ntruss.com' }
      : null,
    home: val(env.NAVER_MCP_HOME),
  };
}
