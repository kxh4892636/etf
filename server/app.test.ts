import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { apiCode } from "../shared/api.ts";
import type { DailyBarsResponse, Security, ValuationsResponse } from "../shared/market.ts";
import { createApp } from "./app.ts";
import type { MarketService } from "./market/service/market-service.ts";

const security: Security = {
  symbol: "932315.CSI",
  name: "中证红利质量",
  assetType: "index",
  exchange: "CSI",
  currency: "CNY",
  source: "hongsehuojian",
  earliestTradeDate: "2013-12-31",
};

const dailyBars: DailyBarsResponse = {
  security,
  bars: [],
  meta: {
    cacheStatus: "cache",
    requestedStartDate: "2026-05-01",
    requestedEndDate: "2026-05-29",
    earliestTradeDate: "2013-12-31",
    refreshed: false,
    rows: 0,
  },
};

const service: MarketService = {
  listSecurities: (): Security[] => [security],
  getDailyBars: async (): Promise<DailyBarsResponse> => dailyBars,
  getValuations: async (): Promise<ValuationsResponse> => ({ symbol: security.symbol, series: [] }),
};

const folders: string[] = [];
const temp = (): string => {
  const value = mkdtempSync(path.join(os.tmpdir(), "etf-app-test-"));
  folders.push(value);
  return value;
};

/** 造一份最小前端产物：首页、资源、图标。 */
const clientFolder = (options?: { withoutIndex?: boolean }): string => {
  const folder = temp();
  mkdirSync(path.join(folder, "assets"), { recursive: true });
  if (!options?.withoutIndex) writeFileSync(path.join(folder, "index.html"), "<!doctype html>ETF");
  writeFileSync(path.join(folder, "assets", "app.js"), "console.log('etf');");
  writeFileSync(path.join(folder, "favicon.svg"), "<svg />");
  return folder;
};

afterEach((): void => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("子路径与静态托管", (): void => {
  it("BASE_PATH 下静态资源、深链与接口各走各的路", async (): Promise<void> => {
    const app = createApp(service, { basePath: "/etf", clientDir: clientFolder() });
    const page = await app.request("/etf/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(await page.text()).toContain("ETF");

    const script = await app.request("/etf/assets/app.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toContain("console.log");

    const icon = await app.request("/etf/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/svg");

    const deep = await app.request("/etf/some/deep");
    expect(deep.status).toBe(200);
    expect(deep.headers.get("content-type")).toContain("text/html");
    expect(await deep.text()).toContain("ETF");

    const securities = await app.request("/etf/api/securities");
    expect(securities.status).toBe(200);
    expect(await securities.json()).toEqual({
      code: apiCode.ok,
      message: "ok",
      extra: {},
      data: { securities: [security] },
    });

    const missing = await app.request("/etf/api/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      code: apiCode.routeNotFound,
      message: "接口不存在",
      extra: { method: "GET" },
      data: null,
    });

    const bareApi = await app.request("/etf/api");
    expect(bareApi.status).toBe(404);
    expect(await bareApi.json()).toMatchObject({ code: apiCode.routeNotFound });

    // 裸前缀交给前端入口，nginx 的 301 之外由应用兜底。
    const bare = await app.request("/etf");
    expect(bare.status).toBe(301);
    expect(bare.headers.get("location")).toBe("/etf/");

    // 非 GET 与非接口路径不回落首页。
    const posted = await app.request("/etf/some/deep", { method: "POST" });
    expect(posted.status).toBe(404);
    expect(await posted.json()).toMatchObject({
      code: apiCode.routeNotFound,
      extra: { method: "POST" },
    });
    const postedBare = await app.request("/etf", { method: "POST" });
    expect(postedBare.status).toBe(404);
    expect(await postedBare.json()).toMatchObject({
      code: apiCode.routeNotFound,
      extra: { method: "POST" },
    });

    // 前缀之外的接口仍按接口 404，不会被当成前端页面。
    const outside = await app.request("/api/nope");
    expect(outside.status).toBe(404);
    expect(await outside.json()).toMatchObject({
      code: apiCode.routeNotFound,
      extra: { method: "GET" },
    });
  });

  it("站点根部署保持健康检查、静态资源与深链回落", async (): Promise<void> => {
    const app = createApp(service, { clientDir: clientFolder() });
    const health = await app.request("/");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      code: apiCode.ok,
      message: "ok",
      extra: {},
      data: { ok: true },
    });

    const script = await app.request("/assets/app.js");
    expect(script.status).toBe(200);
    expect(await script.text()).toContain("console.log");

    const deep = await app.request("/some/deep");
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("ETF");

    const missing = await app.request("/api/nope");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      code: apiCode.routeNotFound,
      extra: { method: "GET" },
    });
  });

  it("缺少 index.html 时非接口请求仍回统一 404", async (): Promise<void> => {
    vi.spyOn(console, "error").mockImplementation((): void => {});
    const app = createApp(service, {
      basePath: "/etf",
      clientDir: clientFolder({ withoutIndex: true }),
    });
    const response = await app.request("/etf/some/deep");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      code: apiCode.routeNotFound,
      message: "接口不存在",
      extra: { method: "GET" },
      data: null,
    });
  });
});

/** 造一份带诱饵的产物目录：.env 与 data/etf.sqlite 就在托管目录里，守卫失效就会真的下发。 */
const clientFolderWithDecoys = (): string => {
  const root = temp();
  const client = path.join(root, "client");
  mkdirSync(path.join(client, "assets"), { recursive: true });
  writeFileSync(path.join(client, "index.html"), "<!doctype html>ETF");
  writeFileSync(path.join(client, ".env"), "DATABASE_DSN=secret.sqlite");
  mkdirSync(path.join(client, "data"), { recursive: true });
  writeFileSync(path.join(client, "data", "etf.sqlite"), "SQLite format 3");
  writeFileSync(path.join(root, "package.json"), '{"name":"secret-package"}');
  return client;
};

describe("敏感路径与跨域", (): void => {
  it.each(["/etf/.env", "/etf/data/etf.sqlite"])("%s 被静态层挡住", async (url): Promise<void> => {
    const app = createApp(service, { basePath: "/etf", clientDir: clientFolderWithDecoys() });
    const response = await app.request(url);
    expect(response.status).toBe(404);
    const body = await response.text();
    expect(body).not.toContain("secret.sqlite");
    expect(body).not.toContain("SQLite format 3");
    expect(JSON.parse(body)).toEqual({
      code: apiCode.notFound,
      message: "资源不存在",
      extra: { method: "GET" },
      data: null,
    });
  });

  it("编码后的穿越段与点文件一起被挡住", async (): Promise<void> => {
    const app = createApp(service, { basePath: "/etf", clientDir: clientFolderWithDecoys() });
    // %2e 与 %2f 不会被 URL 规范化吃掉，必须解码后再判定首段。
    for (const url of ["/etf/%2eenv", "/etf/..%2fpackage.json"]) {
      const response = await app.request(url);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("secret");
    }
    // 普通 .. 会被 URL 规范化成 /package.json：最多回首页，不能回文件内容。
    const plain = await app.request("/etf/../package.json");
    expect(await plain.text()).not.toContain("secret-package");
  });

  it("只给本机来源回 Access-Control-Allow-Origin", async (): Promise<void> => {
    const app = createApp(service, { clientDir: clientFolder() });
    for (const origin of ["http://localhost:5173", "http://127.0.0.1:15173"]) {
      const allowed = await app.request("/api/securities", { headers: { origin } });
      expect(allowed.headers.get("access-control-allow-origin")).toBe(origin);
    }
    for (const origin of ["http://123.57.92.26", "http://localhost", "https://localhost:5173"]) {
      const blocked = await app.request("/api/securities", { headers: { origin } });
      expect(blocked.headers.get("access-control-allow-origin")).toBeNull();
    }
    const sameOrigin = await app.request("/api/securities");
    expect(sameOrigin.headers.get("access-control-allow-origin")).toBeNull();
  });
});

