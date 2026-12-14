import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { parseErrorResponse } from '@/lib/api/client';
import { getAnalytics, getHistory, historyExportUrl } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { ExportFormat, HistoryParams, IsoDate } from '@/lib/api/types';

export const HISTORY_PAGE_SIZE = 25;

/** Booking history with "Show more" paging (`page` / `page_size`). */
export function useHistory(params: HistoryParams) {
  return useInfiniteQuery({
    queryKey: queryKeys.admin.history(params),
    queryFn: ({ pageParam, signal }) =>
      getHistory({ ...params, page: pageParam, page_size: HISTORY_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.page * last.page_size < last.total ? last.page + 1 : undefined,
    staleTime: 30_000,
    // The current rows stay on screen while a changed filter loads.
    placeholderData: keepPreviousData,
  });
}

/** Monthly numbers (`GET /admin/analytics`). */
export function useAnalytics(range: { from_date: IsoDate; to_date: IsoDate }) {
  return useQuery({
    queryKey: [...queryKeys.admin.all, 'analytics', range] as const,
    queryFn: ({ signal }) => getAnalytics(range, { signal }),
    staleTime: 5 * 60_000,
  });
}

/**
 * "Download spreadsheet" / "Download Excel": fetch the file with the same filters (cookie + same origin, so it works
 * with the mock backend too) and save it through a temporary link.
 */
export async function downloadHistory(params: HistoryParams, format: ExportFormat): Promise<void> {
  const response = await fetch(historyExportUrl(params, format), {
    credentials: 'include',
  });
  if (!response.ok) throw await parseErrorResponse(response);
  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? `au-sports-history.${format}`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
