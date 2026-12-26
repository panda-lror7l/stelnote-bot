// 응답 보안 헤더 — 모든 응답에 공통으로 붙이고, 공개 조회 응답에만 CORS 를 엽니다.

export const SECURITY_HEADERS = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export const JSON_CSP = "default-src 'none'; frame-ancestors 'none'";

// HTML 페이지(/ · /guide)용 — 인라인 스타일·스크립트와 가이드 로고 이미지만 허용합니다.
export const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src https://raw.githubusercontent.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const PUBLIC_CORS_HEADERS = { "access-control-allow-origin": "*" };

/** JSON 응답 헤더. public 이면 누구나 읽을 수 있게 CORS 를 엽니다(공개 조회 전용). */
export function jsonHeaders({ public: isPublic = false, ...extra } = {}) {
  return {
    ...SECURITY_HEADERS,
    "content-security-policy": JSON_CSP,
    ...(isPublic ? PUBLIC_CORS_HEADERS : {}),
    ...extra,
  };
}

/** HTML 페이지 응답 헤더. */
export function htmlHeaders(extra = {}) {
  return {
    ...SECURITY_HEADERS,
    "content-security-policy": HTML_CSP,
    ...extra,
  };
}
