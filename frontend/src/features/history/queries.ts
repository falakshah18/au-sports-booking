import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { downloadHistoryExport, getAnalytics, getHistory } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import type { ExportFormat, HistoryParams, IsoDate } from '@/lib/api/types';

export const HISTORY_PAGE_SIZE = 25;

/** Booking history with "Show more" paging (`page` / `page_size`). */
export function useHistory(params: HistoryParams, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    enabled: options.enabled ?? true,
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
 * "Download spreadsheet" / "Download Excel": fetch the file for the current filters through the
 * shared client (cookie, session events: a 401 signs the user out) and save it through a temporary
 * link with the server's filename.
 */
export async function downloadHistory(params: HistoryParams, format: ExportFormat): Promise<void> {
  const { blob, filename } = await downloadHistoryExport(params, format);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
