import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const settings = z.object({
  PORT: z.coerce.number().int().min(1).max(65535),
  DATABASE_DSN: z.string().trim().min(1),
  BASE_PATH: z.string(),
  CLIENT_DIR: z.string().trim().min(1),
});

const allowedKeys = ["PORT", "DATABASE_DSN", "BASE_PATH", "CLIENT_DIR"];

/** 不能当产物目录的位置：一旦托管它们，SQLite 与迁移脚本就会被直接下载。 */
const reservedDirs = new Set(["data", "migrations", "node_modules"]);

export interface Config {
  port: number;
  databaseDsn: string;
  /** 部署子路径，例如 /etf；空串表示站点根。 */
  basePath: string;
  /** 前端构建产物目录，用于静态资源与 SPA 回落；缺省表示只提供接口。 */
  clientDir?: string;
}

/** 子路径只允许普通路径段：拒绝 `.`、`..` 与非法字符，避免部署前缀变成穿越路径。 */
const basePathPattern = /^(\/[A-Za-z0-9._-]+)*$/;

/** 去掉尾斜杠并补齐前导斜杠；根路径统一折成空串，避免子路径逻辑多一条分支。 */
const normalizeBasePath = (value: string): string => {
  const trimmed = value.trim().replace(/\/+$/, "");
  const normalized = !trimmed ? "" : trimmed.startsWith("/") ? trimmed : "/" + trimmed;
  const dotSegment = normalized
    .split("/")
    .some((segment: string): boolean => segment === "." || segment === "..");
  if (!basePathPattern.test(normalized) || dotSegment)
    throw new Error(`无效 .env 配置：BASE_PATH=${value}`);
  return normalized;
};

/** 路径层面校验：产物目录只能是普通目录，不能靠 .. 逃出部署目录。 */
const assertClientDirPath = (dir: string): string => {
  const segments = dir.split(/[\\/]+/).filter(Boolean);
  if (segments.includes("..")) throw new Error(`CLIENT_DIR 不能包含 ..：${dir}`);
  const last = segments.at(-1);
  if (last !== undefined && reservedDirs.has(last.toLowerCase()))
    throw new Error(`CLIENT_DIR 不能指向 ${last} 目录`);
  return dir;
};

/** 启动校验：产物目录必须真的是一份构建结果，否则静态托管与 SPA 回落会静默失效。 */
export const assertClientDir = (dir: string): string => {
  assertClientDirPath(dir);
  if (!existsSync(join(dir, "index.html"))) throw new Error(`CLIENT_DIR 缺少 index.html：${dir}`);
  return dir;
};

export const loadConfig = (file: string, environment: NodeJS.ProcessEnv = process.env): Config => {
  const values: Record<string, string> = {};
  let contents = "";
  try {
    contents = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim(),
      value = trimmed.slice(index + 1).trim();
    if (index < 1 || !value) throw new Error("无效 .env 配置");
    // 未知键只提示不抛错：部署时多写一行不该让整站起不来。
    if (!allowedKeys.includes(key)) {
      console.warn(`忽略未知配置项：${key}`);
      continue;
    }
    if (values[key] === undefined) values[key] = value;
  }
  const parsed = settings.parse({
    PORT: environment["PORT"]?.trim() || values["PORT"] || "8080",
    DATABASE_DSN:
      environment["DATABASE_DSN"]?.trim() || values["DATABASE_DSN"] || "./data/etf.sqlite",
    BASE_PATH: environment["BASE_PATH"]?.trim() || values["BASE_PATH"] || "",
    CLIENT_DIR: environment["CLIENT_DIR"]?.trim() || values["CLIENT_DIR"] || "./dist/client",
  });
  return {
    port: parsed.PORT,
    databaseDsn: parsed.DATABASE_DSN,
    basePath: normalizeBasePath(parsed.BASE_PATH),
    clientDir: assertClientDirPath(parsed.CLIENT_DIR),
  };
};
