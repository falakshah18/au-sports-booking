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
- Students reserve sports venues (Badminton, Table Tennis, Basketball, Football, Futsal, etc.) within configurable operating hours (default **8:00 AM – 9:00 PM IST**). One student books the whole court for their group and can share an invite card with friends.
- Fair-usage limits (default **1 hour per sport per student per day**, configurable via `system_settings`) are enforced automatically.
- Users are verified digitally by reception/admin staff from their Ahmedabad University ID card, and verification expires every 6 months (renewed by sending new ID photos in the app, or extended by staff at the desk) so graduates lose access within 6 months at most. Students accept the terms and conditions every time they send ID photos, renewals included.
- Sports staff work in two roles — **Super admin** (everything, including the booking rules, the terms and conditions, and the sports and their number of courts) and **Admin** (everything else: ID checks, day-to-day bookings, court blocking for WSP/team training/maintenance, staff, history and the activity log) — decided by the sports office on 14 Dec 2026 and 18 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)).

## Target Users
1. **Students** — Currently enrolled Ahmedabad University students (`@ahduni.edu.in`) booking sports facilities for same-day play.
2. **Sports Staff** — Sports department staff in one of two roles: the sports office manager (**Super admin**) and front desk / sports staff who verify students from their University ID card and handle the day's bookings (**Admin**).

## Success Metrics
- **Zero** paper-register entries for routine daily student bookings post-launch.
- **Under 30 seconds** to complete a repeat booking on desktop or mobile.
- **100%** automated enforcement of configured daily student sport limits (default 1 hour/sport/day).
- **100%** real-time visibility of admin training blocks and monthly utilization metrics.
