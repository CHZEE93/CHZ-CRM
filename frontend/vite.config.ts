import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';

/**
 * 빌드 결과에만 CSP meta를 넣어 "인라인 스크립트 없음"을 브라우저에서 확인한다.
 * (개발 서버는 HMR용 인라인 스크립트를 쓰므로 넣지 않는다.)
 * 운영 CSP는 F-01/배포 단계에서 HTTP 헤더로 옮기는 것을 권한다. meta로는 frame-ancestors를 지정할 수 없다.
 * img-src data: — pallet.css의 .p-input.under 돋보기 아이콘이 data URI SVG이다.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function cspMeta(): Plugin {
  return {
    name: 'chz-csp-meta',
    apply: 'build',
    transformIndexHtml() {
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }];
    },
  };
}

/**
 * 개발 서버와 preview의 HTML 응답에 `Cache-Control: no-store` — 브라우저가 화면을 뒤로 가기 캐시에 남기지 않게 한다(QA2-P6-06).
 * HTML만 고른다: 전체에 넣으면 개발 서버가 오래 두고 쓰는 의존성 파일까지 새로 고칠 때마다 다시 받는다.
 * Vite가 응답에 `no-cache`를 적은 뒤라야 하므로 헤더를 내보내는 순간(`writeHead`)에 바꾼다. 조건부 요청 머리글은 지운다 —
 * 304가 나가면 브라우저가 전에 받은 사본의 옛 헤더를 그대로 쓴다.
 */
const htmlNoStore: Connect.NextHandleFunction = (req, res, next) => {
  if (req.headers.accept?.includes('text/html')) {
    delete req.headers['if-none-match'];
    delete req.headers['if-modified-since'];
  }
  const writeHead = res.writeHead;
  res.writeHead = function (this: typeof res, ...args: Parameters<typeof writeHead>) {
    if (String(this.getHeader('content-type') ?? '').startsWith('text/html')) this.setHeader('Cache-Control', 'no-store');
    return writeHead.apply(this, args);
  } as typeof writeHead;
  next();
};

function noStoreHtml(): Plugin {
  return {
    name: 'chz-html-no-store',
    configureServer: (server) => void server.middlewares.use(htmlNoStore),
    configurePreviewServer: (server) => void server.middlewares.use(htmlNoStore),
  };
}

/**
 * 개발 서버(`npm run dev`)에서 `/api`를 백엔드로 넘긴다(FE-04) — 브라우저는 계속 같은 출처(localhost:5173)만 보므로
 * 세션 쿠키(SameSite=Lax)·CSRF·로그인 출처 확인(Origin = 요청 Host)이 그대로 동작한다.
 * 대상은 `CRM_DEV_API`(기본 http://127.0.0.1:8000 — compose의 api 게시 포트). `changeOrigin`을 켜지 않는다:
 * Host를 바꾸면 서버의 로그인 출처 확인(Origin ≠ Host)이 403 CSRF_FAILED로 막는다.
 * 쿠키는 Secure라 http://localhost에서만 저장된다(127.0.0.1·다른 호스트 이름 불가) — frontend/README.md.
 * 운영 빌드·`vite preview`에는 적용되지 않는다(preview는 아래에서 비운다).
 */
const DEV_API = process.env.CRM_DEV_API ?? 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta(), noStoreHtml()],
  server: {
    proxy: { '/api': { target: DEV_API, changeOrigin: false } },
  },
  // `vite preview`는 server.proxy를 물려받는다 — 빌드본 확인 스크립트(백엔드 없음)가 502를 받지 않게 비워 둔다
  preview: { proxy: {} },
  build: {
    // 브라우저 기본값으로 작은 에셋을 data URI로 인라인하지 않게 한다(CSP 확인을 단순하게).
    assetsInlineLimit: 0,
  },
});
