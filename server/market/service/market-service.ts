import type {
  DailyBar,
  DailyBarsMeta,
  DailyBarsResponse,
  Security,
} from "../../../shared/market.ts";
import { addDays, dateRange, isWeekday } from "../../../shared/utils/trade-date.ts";
import { shanghaiDate } from "../../utils/dates.ts";
import type { MarketRepository, TradingDay } from "../repository/market-repository.ts";
import { buildTradingDays } from "./trading-days.ts";
import { MarketError } from "./errors.ts";
import {
  createValuationService,
  type RemoteValuationFetcher,
  type ValuationService,
} from "./valuation-service.ts";

export type RemoteFetcher = (
  symbol: string,
  adjType: string,
  signal?: AbortSignal,
) => Promise<DailyBar[]>;

export interface DailyBarsInput {
  symbol: string;
  adjType: string;
  startDate?: string | undefined;
  endDate?: string | undefined;
}

export interface MarketService extends ValuationService {
  listSecurities: () => Security[];
  getDailyBars: (input: DailyBarsInput, signal?: AbortSignal) => Promise<DailyBarsResponse>;
}

export interface MarketServiceDependencies {
  repository: MarketRepository;
  fetcher: RemoteFetcher;
  valuationFetcher: RemoteValuationFetcher;
  now?: () => Date;
}

/** 补拉冷却：与估值同型的 60 秒节流，缓存落后时也不每次请求都重下全历史。 */
const REFRESH_COOLDOWN_MS = 60_000;

export const createMarketService = (deps: MarketServiceDependencies): MarketService => {
  const repository = deps.repository;
  const fetcher = deps.fetcher;
  const now = deps.now ?? ((): Date => new Date());
  /** 按「证券 + 复权方式」记录最近一次补拉成功的时间。 */
  const refreshedAt = new Map<string, number>();
  /** 同一标的的并发请求共用一次补拉，避免同时打开多个全历史下载。 */
  const inFlight = new Map<string, Promise<void>>();
  const refreshOnce = (key: string, task: () => Promise<void>): Promise<void> => {
    const running = inFlight.get(key);
    if (running) return running;
    const started = task().finally((): void => {
      inFlight.delete(key);
    });
    inFlight.set(key, started);
    return started;
  };
  const valuations = createValuationService({
    repository,
    fetcher: deps.valuationFetcher,
    now,
  });
  return {
    listSecurities: (): Security[] => repository.listSecurities(),
    getValuations: valuations.getValuations,
    getDailyBars: async (
      input: DailyBarsInput,
      signal?: AbortSignal,
    ): Promise<DailyBarsResponse> => {
      const security = repository.findSecurity(input.symbol);
      if (!security) throw new MarketError("not_found", "证券不存在");
      const completed = addDays(shanghaiDate(now()), -1);
      const requestedStartDate = input.startDate ?? security.earliestTradeDate;
      const requestedEndDate = input.endDate ?? completed;
      const start =
        requestedStartDate > security.earliestTradeDate
          ? requestedStartDate
          : security.earliestTradeDate;
      const end = requestedEndDate < completed ? requestedEndDate : completed;
      const before = repository.latestDate(input.symbol, input.adjType);
      const meta: DailyBarsMeta = {
        cacheStatus: "invalid",
        requestedStartDate,
        requestedEndDate,
        earliestTradeDate: security.earliestTradeDate,
        latestCachedTradeDate: before,
        refreshed: false,
        rows: 0,
      };
      if (start > end)
        return { security: { ...security, latestCachedTradeDate: before }, bars: [], meta };
      const closed = new Set(
        repository
          .tradingDays(security.exchange, start, end)
          .filter((day: TradingDay): boolean => day.isOpen === 0)
          .map((day: TradingDay): string => day.tradeDate),
      );
      const required = dateRange(start, end)
        .filter((date: string): boolean => isWeekday(date) && !closed.has(date))
        .at(-1);
      const key = [input.symbol, input.adjType].join("|");
      const lastRefresh = refreshedAt.get(key);
      const cooling =
        lastRefresh !== undefined && now().getTime() - lastRefresh < REFRESH_COOLDOWN_MS;
      // 是否补拉沿用原来的「缓存够不够」判断；冷却与单飞只决定这一次要不要真的去拉。
      const refreshed =
        required !== undefined && (before === undefined || before < required) && !cooling;
      if (refreshed)
        await refreshOnce(key, async (): Promise<void> => {
          await refresh(repository, fetcher, input, security, completed, before, start, signal);
          refreshedAt.set(key, now().getTime());
        });
      const bars = repository.listBars(input.symbol, input.adjType, start, end);
      const latest = repository.latestDate(input.symbol, input.adjType);
      return {
        security: { ...security, latestCachedTradeDate: latest },
        bars,
        meta: {
          ...meta,
          cacheStatus: refreshed ? "refreshed" : "cache",
          effectiveStartDate: start,
          effectiveEndDate: end,
          latestCachedTradeDate: latest,
          refreshed,
          rows: bars.length,
        },
      };
    },
  };
};

const refresh = async (
  repository: MarketRepository,
  fetcher: RemoteFetcher,
  request: DailyBarsInput,
  security: Security,
  completed: string,
  before: string | undefined,
  start: string,
  signal?: AbortSignal,
): Promise<void> => {
  const remote = await fetcher(request.symbol, request.adjType, signal);
  signal?.throwIfAborted();
  const bars = remote.filter((bar: DailyBar): boolean => bar.tradeDate <= completed);
  // 日线只写增量窗口（缓存最后日期的次日之后）；首次抓取才写全量历史。
  const windowStart = before === undefined ? undefined : addDays(before, 1);
  const incremental =
    windowStart === undefined
      ? bars
      : bars.filter((bar: DailyBar): boolean => bar.tradeDate >= windowStart);
  // 行情与交易日历作为一次刷新原子提交，失败不能留下部分缓存。
  repository.saveRefresh(
    incremental,
    buildTradingDays(security, bars, windowStart ?? start, completed),
  );
};
