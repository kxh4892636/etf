import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import { apiOk } from "../../../shared/api.ts";
import { tradeDate } from "../../utils/dates.ts";
import type { MarketService } from "../service/market-service.ts";

/** 证券代码：上游是「数字 + 交易所后缀」，长度与字符集都收紧到能出现的范围。 */
const symbol = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[0-9A-Za-z.]{1,20}$/);

export const dailyBarsRequest = z
  .object({
    symbol,
    adjType: z
      .string()
      .trim()
      .transform((value: string): string => value || "qfq")
      .pipe(z.literal("qfq"))
      .default("qfq"),
    startDate: tradeDate.optional(),
    endDate: tradeDate.optional(),
  })
  .refine(
    (value): boolean => !value.startDate || !value.endDate || value.startDate <= value.endDate,
    "起点不能晚于终点",
  );

export const valuationsRequest = z.object({ symbol });

export const createMarketHandler = (service: MarketService) =>
  new Hono()
    .get("/securities", (c) => c.json(apiOk({ securities: service.listSecurities() }), 200))
    .get(
      "/daily-bars",
      validator("query", (value) => dailyBarsRequest.parse(value)),
      async (c) =>
        c.json(apiOk(await service.getDailyBars(c.req.valid("query"), c.req.raw.signal)), 200),
    )
    .get(
      "/valuations",
      validator("query", (value) => valuationsRequest.parse(value)),
      async (c) =>
        c.json(apiOk(await service.getValuations(c.req.valid("query"), c.req.raw.signal)), 200),
    );
