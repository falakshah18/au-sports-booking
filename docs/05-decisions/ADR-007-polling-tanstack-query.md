# ADR-007: Live Views Poll Every 10–15 s via TanStack Query (No WebSockets)

- **Status:** Accepted (2026-12-11)
- **Context:** The slot grid, admin floor view, and pending-approvals count need to stay current. WebSockets/SSE would add connection management and infrastructure for little V1 benefit.
- **Decision:** Use TanStack Query for all server state; live views use `refetchInterval` (≈15 s for `/book`, ≈10 s for `/admin/today`) and mutations invalidate dependent queries. On `409 SLOT_FULL` ("Sorry, that spot just went.") or `409 SLOT_UNAVAILABLE` ("This time is closed now.") the grid refetches immediately and the student stays on the same screen.
- **Consequences:** Simple and cheap; a slot can look available for up to ~15 s, which the atomic booking transaction and `409` handling already cover.
- **Amended 22 Dec 2026 (cost work, [ADR-016](./ADR-016-scale-to-zero-scheduler-tick.md)):** every poll is a billed Cloud Run request, so only what is on screen polls, and no faster than the page needs. No query polls in a hidden tab (`refetchIntervalInBackground: false` for every query, `frontend/src/lib/queryClient.ts`). The intervals are now (`frontend/src/lib/constants.ts` unless named):

  | What                                                                            | Interval                                           |
  | ------------------------------------------------------------------------------- | -------------------------------------------------- |
  | Book a court: the selected sport's board (`GET /slots`)                         | 15 s (unchanged)                                   |
  | Book a court: the available counts under the sport tiles (`GET /slots/summary`) | not polled; cached 60 s, refetched on a day change |
  | Staff Today board                                                               | 15 s (was 10 s; a game lasts an hour)              |
  | Staff Home summary and the "ID checks" count in the staff navigation            | 30 s (was 15 s)                                    |
  | ID checks waiting queue                                                         | 30 s, only while the Waiting list is shown         |
  | Student waiting page (`GET /me`, to move on once approved)                      | 30 s                                               |
  | Email problems on the Activity log                                              | 60 s                                               |
  | Service worker update check                                                     | 30 min                                             |

  An available slot can therefore look available for up to 15 s on the Book page and a booking can take up to 15 s to show on Today; the atomic booking transaction and the `409` handling above still cover it. See [performance-budget.md](../07-operations/performance-budget.md#performance-and-cost-22-dec-2026).

- **Amended 23 Dec 2026 (review of #354): no polling while offline.** The query client sends every request at once, online or not (`networkMode: 'always'`), so a polled query used to fire, fail and retry every interval while the device was offline. Every `refetchInterval` now goes through `pollWhileOnline` / `usePollWhileOnline` (`frontend/src/lib/polling.ts`): the intervals above apply only while the device is online. `refetchOnReconnect: true` is set again in `queryClient.ts` (`networkMode: 'always'` had turned it off), so when the device is back online a query whose data has gone stale refetches, then polling picks up again. Book a court says "You're offline — showing times from {time}. They update when you're back online." while offline, instead of "Couldn't refresh".
- **Amended 25 Dec 2026: a failing query is polled four times less often.** While the API answered errors, each interval sent the poll and its retry, about twice the normal load on an API already in trouble. `pollWhileOnline` now returns four times the interval while the query's last answer was an error, and the normal one again after the first success (Today says "updates every 60 seconds" meanwhile). Without a focus, a reconnect or Try again, a screen can take up to four intervals to notice recovery.
