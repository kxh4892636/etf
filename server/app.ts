import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { ApplyGlobalResponse } from "hono/client";
import { cors } from "hono/cors";
import { apiCode, apiFail, apiOk, type ApiResponse } from "../shared/api.ts";
import { handleError } from "./market/handler/errors.ts";
import { createMarketHandler } from "./market/handler/routes.ts";
import type { MarketService } from "./market/service/market-service.ts";

export interface AppOptions<BasePath extends string = string> {
  /** 反向代理挂载的子路径，例如 /etf；空串表示站点根。 */
  basePath?: BasePath;
  /** 前端构建产物目录，静态资源与 SPA 回落都从这里读。 */
  clientDir?: string | undefined;
}

/** 去掉部署前缀后的请求路径；前缀为空或不属于本站时原样返回。 */
const relativePath = (basePath: string, path: string): string =>
  path === basePath || path.startsWith(`${basePath}/`)
    ? path.slice(basePath.length) || "/"
    : path;

const isApiPath = (path: string): boolean => path === "/api" || path.startsWith("/api/");

/** 静态层只托管前端产物：隐藏文件与这些目录一律 404，否则 .env 与 SQLite 能被直接下载。 */
const reservedStaticSegments = new Set(["data", "migrations", "node_modules"]);

/** 判断（已去掉部署前缀的）路径首段是否属于不能托管的内容；解码失败按不可托管处理。 */
const isReservedStaticPath = (path: string): boolean => {
  const [first] = path.split("/").filter(Boolean);
  if (first === undefined) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(first);
  } catch {
    return true;
  }
  const [head] = decoded.split(/[\\/]+/).filter(Boolean);
  return head !== undefined && (head.startsWith(".") || reservedStaticSegments.has(head));
};

/** 生产整站同源、不需要跨域；只放行本机开发与 E2E 的 Vite 来源。 */
const localOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{1,5}$/;

export const createApp = <BasePath extends string = "">(
  service: MarketService,
  options: AppOptions<BasePath> = {},
) => {
  const basePath = options.basePath ?? ("" as BasePath);
  const clientDir = options.clientDir ?? "./dist/client";
  return new Hono()
    .basePath(basePath)
    .use("*", async (c, next) => {
      try {
        await next();
      } catch (error) {
        return handleError(error, c);
      }
      return undefined;
    })
    .use("*", async (c, next) => {
      // 隐藏文件与数据目录在 rewrite 与 SPA 回落之前就断掉，不能回首页冒充成功。
      if (isReservedStaticPath(relativePath(basePath, c.req.path)))
        return c.json(apiFail(apiCode.notFound, "资源不存在", { method: c.req.method }), 404);
      await next();
      return undefined;
    })
    .use(
      "*",
      cors({
        origin: (origin: string): string | undefined =>
          localOrigin.test(origin) ? origin : undefined,
      }),
    )
    .get("/", (c) =>
      // 子路径部署时裸前缀跳到带尾斜杠的入口；nginx 漏配 redirect 也能正确访问。
      basePath ? c.redirect(`${basePath}/`, 301) : c.json(apiOk({ ok: true }), 200),
    )
    .route("/api", createMarketHandler(service))
    .get(
      "*",
      serveStatic({ root: clientDir, rewriteRequestPath: (path) => relativePath(basePath, path) }),
    )
    .onError(handleError)
    .notFound((c) => {
      const path = relativePath(basePath, c.req.path);
      // 非接口的 GET 交给前端路由，深链刷新不会 404。
      if (c.req.method === "GET" && !isApiPath(path)) {
        try {
          return c.html(readFileSync(join(clientDir, "index.html"), "utf8"), 200);
        } catch (error) {
          console.error("ETF 静态页面缺失", error);
        }
      }
      // 只回显方法：请求路径可能带探测载荷，不写进响应体。
      return c.json(apiFail(apiCode.routeNotFound, "接口不存在", { method: c.req.method }), 404);
    });
};

type ApiErrorStatus = 400 | 404 | 408 | 500 | 502 | 504;

// 前端 hc 的类型取自无前缀实例：路由字面量不随部署前缀变化，接口契约保持稳定。
export type AppType = ApplyGlobalResponse<
  ReturnType<typeof createApp<"">>,
  { [S in ApiErrorStatus]: { json: ApiResponse<null> } }
>;
