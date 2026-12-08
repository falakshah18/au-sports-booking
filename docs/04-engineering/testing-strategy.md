# Testing Strategy (`pytest`)
- **Rule Tests:** Same-sport multi-court blocking, cross-sport allowance, 15-minute mid-slot cutoff boundary, and 30-minute WSP partial slot trimming.
- **Concurrency Tests:** 10 parallel `asyncio.gather` requests for the same slot verifying 1 success (`201`) and 9 conflicts (`409`).
- **Preemption Tests:** Admin block overlapping an active booking auto-cancels the booking and restores the student's daily sport quota.
