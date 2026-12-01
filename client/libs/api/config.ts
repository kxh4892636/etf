const baseUrl = import.meta.env.BASE_URL.replace(/\/$/, "");

// 开发时前端由 Vite 单独提供，接口固定指向本机后端；生产由后端托管整站，接口与页面同源。
// hc 会自行拼 /api/...，所以这里只给站点前缀，不含 /api。
export const API_BASE_URL =
  import.meta.env["VITE_API_BASE_URL"] ?? (import.meta.env.DEV ? "http://localhost:8080" : baseUrl);
