import { StyleProvider } from "@ant-design/cssinjs";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { App as AntdApp, ConfigProvider } from "antd";
import type { FC, ReactElement } from "react";
import { routeTree } from "./router";

const reportQueryError = (error: Error): void => {
  console.error("ETF query failed", error);
};

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: reportQueryError }),
  defaultOptions: {
    queries: {
      // 行情按日更新：5 分钟内复用缓存，切标签页不再重下 1.8 MB 历史。
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: false,
    },
  },
});

// 构建基路径来自 Vite 的 BASE_URL（/ 或 /etf/）；去掉尾斜杠后为空串即站点根。
const router = createRouter({ routeTree, basepath: import.meta.env.BASE_URL.replace(/\/$/, "") });

export const AppProviders: FC = (): ReactElement => (
  <StyleProvider layer>
    <ConfigProvider>
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AntdApp>
    </ConfigProvider>
  </StyleProvider>
);
