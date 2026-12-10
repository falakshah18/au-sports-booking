# Product Vision

## Vision Statement
To provide a seamless, 100% digital, same-day sports facility booking experience for currently enrolled Ahmedabad University students—eliminating physical registration desk visits and paper registers while ensuring fair venue access and accurate historical records.

## Problem Statement
Currently, students must visit the sports registration desk in person to reserve facilities. This process is:
- Time-consuming and inconvenient for students
- Manual, repetitive, and paper-based for administrators
- Lacking in data visibility (no searchable history or monthly utilization statistics)
- Inefficient for communicating real-time court availability and team training blocks

## Solution
A web-based BookMyShow-style booking system where:
- Students reserve sports venues (Badminton, Table Tennis, Basketball, Football, Hockey, etc.) within configurable operating hours (default **8:00 AM – 8:00 PM IST**).
- Fair-usage limits (default **1 hour per sport per student per day**, configurable via `system_settings`) are enforced automatically.
- Users are verified digitally by reception/admin staff from their AU ID card, and verification expires (periodic re-verification and/or course end) so only currently enrolled students can book — never graduates.
- Administrators have full control over slot blocking (for WSP sessions, Sonia ma'am's team training, and maintenance), no-show releases, booking history, and usage analytics.

## Target Users
1. **Students** — Currently enrolled Ahmedabad University students (`@ahduni.edu.in`) booking sports facilities for same-day play.
2. **Reception / Admin Staff** — Sports department staff who verify students from their AU ID card (and re-verify when verification expires), manage training/maintenance blocks, and monitor facility utilization.

## Success Metrics
- **Zero** paper-register entries for routine daily student bookings post-launch.
- **Under 30 seconds** to complete a repeat booking on desktop or mobile.
- **100%** automated enforcement of configured daily student sport limits (default 1 hour/sport/day).
- **100%** real-time visibility of admin training blocks and monthly utilization metrics.
