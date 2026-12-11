# ADR-007: Live Views Poll Every 10–15 s via TanStack Query (No WebSockets)
- **Status:** Accepted (2026-12-11)
- **Context:** The slot grid, admin floor view, and pending-approvals count need to stay current. WebSockets/SSE would add connection management and infrastructure for little V1 benefit.
- **Decision:** Use TanStack Query for all server state; live views use `refetchInterval` (≈15 s for `/book`, ≈10 s for `/admin/today`) and mutations invalidate dependent queries. On `409 SLOT_FULL` ("Sorry, that spot just went.") or `409 SLOT_UNAVAILABLE` ("This time is closed now.") the grid refetches immediately and the student stays on the same screen.
- **Consequences:** Simple and cheap; a slot can look free for up to ~15 s, which the atomic booking transaction and `409` handling already cover.
