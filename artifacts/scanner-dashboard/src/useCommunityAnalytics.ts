import { useState } from "react";
import {
  useGetCommunityTradingAnalytics,
  useGetDashboardCommunities,
  type CommunityAnalyticsRange,
  type DashboardCommunity,
} from "@workspace/api-client-react";

export function communityKey(community: DashboardCommunity) {
  return `${community.platform}:${community.communityId}`;
}

export function useCommunityAnalytics(account: string) {
  const [choice, setSelectedKey] = useState("");
  const [range, setRange] = useState<CommunityAnalyticsRange>("30d");
  const list = useGetDashboardCommunities({
    query: {
      queryKey: ["communities", account],
      retry: false,
      gcTime: 0,
    },
  });
  const communities = list.isError ? [] : (list.data?.communities ?? []);
  const selected =
    communities.find((item) => communityKey(item) === choice) ?? communities[0];
  const selectedKey = selected ? communityKey(selected) : "";
  const params = {
    platform: selected?.platform ?? "discord",
    communityId: selected?.communityId ?? "",
    range,
  } as const;
  const analytics = useGetCommunityTradingAnalytics(params, {
    query: {
      queryKey: ["community-analytics", account, params],
      enabled: !!selected,
      retry: false,
      gcTime: 0,
    },
  });
  const error = list.error ?? analytics.error;
  return {
    communities,
    selected,
    selectedKey,
    setSelectedKey,
    range,
    setRange,
    data: selected && !analytics.isError ? analytics.data : undefined,
    loading: list.isPending || (!!selected && analytics.isPending),
    refreshing: analytics.isFetching,
    refresh: () => (selected ? analytics.refetch() : list.refetch()),
    error:
      error instanceof Error
        ? error.message
        : error
          ? "Could not load community data."
          : null,
  };
}
