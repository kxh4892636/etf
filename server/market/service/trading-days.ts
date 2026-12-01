import type { DailyBar, Security } from "../../../shared/market.ts";
import { dateRange, isWeekday } from "../../../shared/utils/trade-date.ts";
import type { TradingDay } from "../repository/market-repository.ts";

/**
 * 区间内的工作日按是否有日线标记开市/闭市；周末不入表。
 * 只有上游已经发布到这一天（最新 bar 日期不早于该日）才敢记闭市：
 * 上游暂缺的交易日若记成闭市，日历会永久挡住后面的补拉。
 */
export const buildTradingDays = (
  security: Security,
  bars: DailyBar[],
  start: string,
  end: string,
): TradingDay[] => {
  const open = new Set(
    bars
      .filter((bar: DailyBar): boolean => bar.tradeDate >= start && bar.tradeDate <= end)
      .map((bar: DailyBar): string => bar.tradeDate),
  );
  let latest = "";
  for (const bar of bars) if (bar.tradeDate > latest) latest = bar.tradeDate;
  const days: TradingDay[] = [];
  for (const date of dateRange(start, end)) {
    if (!isWeekday(date)) continue;
    if (open.has(date)) days.push({ exchange: security.exchange, tradeDate: date, isOpen: 1 });
    else if (latest >= date)
      days.push({ exchange: security.exchange, tradeDate: date, isOpen: 0 });
  }
  return days;
};
