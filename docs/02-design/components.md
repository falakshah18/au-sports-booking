# Core React Components (v2)

> All server data flows through **TanStack Query** hooks (`useQuery` / `useMutation`). Mutations invalidate the queries they affect (a booking invalidates the slot grid, the quota line and My bookings), and live views poll with `refetchInterval` (10–15 s). Styling uses the tokens in [design-system.md](./design-system.md); screen IDs (S…, SD…, AD…, AM…) refer to [wireframes.md](./wireframes.md), which predate the sports office's decisions of 14 Dec 2026 ([ADR-013](../05-decisions/ADR-013-sports-office-feedback-dec-2026.md)).
>
> Role-dependent UI reads one shared permission map (role → capabilities, mirroring [permissions.md](../03-architecture/permissions.md)): `rolePermissions(role)` and `can(subject, permission)` in `frontend/src/auth/permissions.ts`. Anything a role can never use is **hidden, not disabled**. The API enforces the same rules.
>
> **Removed on 14 Dec 2026:** `<ViewOnlyBanner>`, `<SpotsMeter>`, `<OnboardingStepper>`, `<DetailsForm>`, `<IdChecklist>`, `<NewHereHint>`, `<CourtEditor>`, `<ProgramsManager>`, the "Good to know" rules card and the No-show / Undo no-show actions. They are listed here only so old references can be found.

## 1. App Shell & Navigation
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<AppHeader>` | AU-red bar with the white AU logo, app name, avatar; staff also see their role tag. | `user`, `role` | All screens |
| `<StudentNav>` | Book (`calendar-plus`), My bookings (`calendar-check`), Profile (`circle-user`). Bottom tabs on mobile, top bar on desktop. | `active` | S5, S9, S12, SD1 |
| `<StaffNav>` | Role-aware nav. **Desktop sidebar:** Home, Today, ID checks, Block courts, then a "More" group (History & export, Staff & roles, Booking rules, Activity log, Sign out). **Mobile bottom tabs (both roles):** Home, Today, IDs, Block, More. Booking rules is left out for an Admin. | `role`, `active` | AD1–AD10, AM1–AM11 |
| `<RoleTag>` | Role name + icon: Super admin (`shield-check`), Admin (`user-check`). | `role` | Header, AD5, AD6 |

## 2. Student Booking
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<SportChips>` | One chip per active sport; selected chip in AU Red. Scrolls sideways on mobile. | `sports`, `selectedId` | S5, SD1 |
| `<QuotaLine>` | Daily quota in words: "You can book 2 more today" / "You've used your 2 bookings today". Refetched after every booking or cancel. | `used`, `limit` | S5, SD1 |
| `<SlotButton>` | One time slot. Shows the time and a state word with an icon: Free (`open`), Booked (`full`), You booked (`mine`), Closed (`blocked`, with the reason), Limit reached (`limit`), Over (`past`), plus `selected` (client). `last` can still come from the API and looks exactly like `open`. No capacity or spot counts. Server-authoritative IST time only (never the device clock). Styles come from `SLOT_KEY` / `SLOT_STYLES` in `components/ui/slotStatus.ts`. | `state`, `time`, `blockReason`, `selected`, `contextLabel`, `hideTime` | S5, S6, S8, SD1, SD2 |
| `<CourtCard>` | Mobile: court name and a 3-column grid of `<SlotButton>`s. Past times folded behind "Show earlier times". | `venue`, `slots` | S5, S8 |
| `<CourtsTimesBoard>` | Desktop student board: courts as columns, times as rows, each cell a `<SlotButton>`. Past rows folded. | `venues`, `slots` | SD1 |
| `<BookingRail>` | Desktop right rail: my booking today and the `<SlotLegend>`. (The "Good to know" rules card was removed; the rules live on Profile.) | `myBookings`, `settings` | SD1 |
| `<SlotLegend>` | "Colour key" card: a swatch and one line per state — "Free — tap to book the whole court", "Yours — you booked it", "Booked — someone else has it", "Closed — by the sports office (reason shown)", "Limit reached — you've used today's bookings", "Over — the time has passed". In the desktop rail and under the board on mobile. Exported from `features/booking/BookingRail.tsx`. | — | S5, SD1 |
| `<ConfirmBookingSheet>` | "Book this court?" Bottom sheet on mobile, dialog on desktop. Repeats court and time, and shows pre-computed lines (`ConfirmLines`: when it started if it already has, "Cancel free until 1:30 PM", "This uses 1 of your 2 bookings today"). One primary button, "Book the court". | `slot`, `venue`, `quota`, `settings` | S6, SD2 |
| `<SlotTakenNotice>` | Handles `409 SLOT_FULL`: "Sorry, someone just booked that court." Refetches the grid and keeps the student on the same screen — no restart. A notice "Someone booked this court" also explains when an old invite link points at a booked time. | `onRetry` | S8 |
| `<BookingSuccess>` | "You're in!" screen with court and time, `<InviteFriendsButton>`, and an `<UndoToast>` for the 3-minute grace window. | `booking` | S7 |
| `<InviteFriendsButton>` | Opens the "Invite friends" sheet: an `<InviteCardPreview>` (a figure with an `aria-label` from `inviteCardAlt`) and the buttons **Share** (only when `navigator.share` exists), **Save image** (only when the canvas picture could be drawn) and **Copy message** ("Let's play Badminton! I've booked Court 2 for Friday 11 December, 5:00 – 6:00 PM. See you there."). No link. Helpers: `inviteCard.ts` (`inviteCardModel`, `inviteMessage`, `inviteCardAlt`, `inviteFileName`, `renderInviteCard`) and `invite.ts` (`canShare`, `shareInvite`, `copyText`, `downloadFile`). | `booking`, `variant`, `size`, `fullWidth`, `className` | S7, S9 |
| `<BookingCard>` | One booking in My bookings: sport, court, time, and actions (Invite friends, Cancel booking). Upcoming / Past split by `<SegmentedControl>`. | `booking` | S9 |
| `<CancelSpotSheet>` | "Cancel your 2:00 PM booking?" Explains whether the booking is given back to today's limit. Buttons: "Yes, cancel it" / "Keep my booking"; afterwards "Your 2:00 PM booking is cancelled." Hidden when self-cancellation is turned off. (The file keeps its old name.) | `booking`, `settings` | S10 |

## 3. Feedback & Overlays
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<BottomSheet>` | Mobile modal sheet: title, close button (`x`, with `aria-label`), focus trap, Esc to close, returns focus. Desktop renders the same content as a dialog. | `open`, `title`, `onClose` | S6, S10, AM3, AM5 |
| `<ConfirmDialog>` | Confirmation **only for impactful actions that affect students** (cancel a booking, block & cancel, reject one or several IDs, grant Super admin). The destructive button names the outcome ("Block & cancel 5 bookings"); the safe button is equally easy to reach. | `title`, `body`, `confirmLabel`, `cancelLabel`, `tone` | AD4, AD6, AM9, S10 |
| `<UndoToast>` | For frequent, reversible actions instead of a confirmation: the student's 3-minute self-cancel grace window after booking. Message + "Undo" (`undo-2`). Announced politely to screen readers. | `message`, `onUndo`, `expiresAt` | S7 |
| `<Banner>` | Page-level message with icon + text. Tones: info, success, warning, danger. E.g. "Waiting for approval", "Your ID check runs out on 30 June". | `tone`, `title`, `children`, `action` | S4, S5, S11, S13, AD8 |
| `<StatusBadge>` | Small tag with icon + word ("Approved", "Waiting", "Rejected", "Expired", "Ends in 12 days"). | `tone`, `label`, `icon` | Lists |
| `<EmptyState>` | Says what's happening and what to do next ("No IDs waiting — you're all caught up"). Icon, one sentence, optional button. | `icon`, `title`, `action` | S9, AD3, AM4, AD2 |

## 4. Onboarding, Terms & Account Status (student)
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<PhotoTips>` | Shown before the upload tiles: all 4 corners visible, text readable, no glare. | — | S3, S11 |
| `<IdPhotoTile>` | Front / back tile (`camera`). States: empty, uploading, done (`circle-check`), error (with reason). Client-side HEIC→JPEG (`heic2any`) and compression (`browser-image-compression`); JPEG / PNG / WebP / HEIC / HEIF up to 5 MB each. If client-side conversion fails, the HEIC/HEIF photo is uploaded as it is and the server converts it (`pillow-heif` fallback), so iPhone users are never blocked. | `side`, `file`, `status` | S3, S11, S13 |
| `<ConsentCheckbox>` | Required: "I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students." The onboarding input is only `{ consent, front_image, back_image }`. | `checked` | S3 |
| `<TermsPage>` | `/terms` (`features/terms/TermsPage.tsx`, in the onboarding layout): "Before you book", the terms text from `settings.terms_text` split into paragraphs (`termsParagraphs`), the checkbox "I have read and agree to the terms and conditions" and **Accept and continue** (`POST /me/terms/accept`, then a session refresh). | `me` | (no wireframe) |
| `<StatusTimeline>` | Waiting screen: Sent → Sports office checks (usually within 1 working day) → You can book, plus "We'll email you". | `status` | S4 |
| `<RejectedNotice>` | Quotes the staff reason, gives fix tips, and one button back to the photos step. | `reason` | S11 |
| `<ReverifyNotice>` | "Time to re-check your ID": expiry date, that everyone renews their ID check every N months (`verification_validity_months` from `GET /me` settings, 6 by default; "every 1 month" for one; 6 if the value is missing or not a whole number from 1 to 60 — [ADR-012](../05-decisions/ADR-012-six-month-renewal.md)), what happened to future bookings, and a button to `/onboarding/photos`. | `verifiedUntil`, `cancelledCount` | S13 |

## 5. Staff: Home & Today
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<TaskCard>` | "Needs you now" card with icon, count, one plain sentence and **one button** (e.g. "Check 4 IDs", "See games starting soon", "Review upcoming blocks"). | `icon`, `title`, `count`, `actionLabel`, `to` | AD1, AD10, AM1 |
| `<StatTile>` | One number with a label and a plain-language subtitle. Home shows "Courts in use", "Bookings today" and "Free times". | `value`, `label`, `subtitle` | AD1, AD10, AM1 |
| `<CourtsHoursBoard>` | Desktop Today board: courts as rows (grouped by sport), hours as columns, current hour labelled "Now". A booked cell shows the booker's short name ("Aisha V."); a free cell "Free"; a blocked cell the block reason. No counts or bars. `<BoardKey>` explains the colours. Clicking a cell opens the roster panel. Polls ~10 s. | `venues`, `hours`, `selectedCell` | AD2 |
| `<GameList>` + `<HourTabs>` | Mobile Today: Now / Next / Later tabs, then one row per booked court for that hour. Tap opens the roster sheet. | `hour`, `games` | AM2 |
| `<RosterPanel>` / `<RosterView>` | Who booked: **Booked by** one person (avatar initials, name, email) and **Cancel this booking…**, which needs a reason and emails the student (`<CancelBookingSheet>`). No status, programme or year, and no No-show buttons. Side panel on desktop, bottom sheet on mobile. | `court`, `slot`, `canManage`, `actions` | AD2, AM3 |

## 6. Staff: ID Checks
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<IdPhotoViewer>` | Front and back photos side by side (desktop) or Front / Back tabs (mobile), with zoom. Images stream from the staff-only ID card endpoint. | `userId`, `side`, `zoom` | AD3, AM4 |
| `<IdDecisionBar>` | "Approve ID" (green) and "Reject…" — kept apart on mobile, big buttons, no swipe-to-approve. Desktop shortcuts **A** / **R** / **→**. After approve, the next student opens automatically. | `onApprove`, `onReject`, `onNext` | AD3, AM4 |
| `<ExpiryLine>` | "If approved, access lasts until 13 Jun 2027 (6 months from today)" with **Change**, which opens a date field for a one-off last day ("you picked this"; from today to 10 years ahead, otherwise the field shows "Pick an expiry date from today to 10 years ahead." and gets focus). The date is always worked out (approval date + `verification_validity_months`, [ADR-012](../05-decisions/ADR-012-six-month-renewal.md)). "N months from today" is shown only when the date is exactly that many months after the server's today (end-of-month clamp); otherwise, and before the server date is known, it says "the usual renewal". | `student`, `value`, `editing` | AD3, AM4 |
| `<RejectSheet>` | 4 one-tap reasons: blurry/dark photo; not an AU ID card; name doesn't match; other (+ short message). Shows a **preview of exactly what the student will read**. For one student the button names the outcome ("Reject and tell Aarav"). With `count` it rejects several at once: "Reject 4 students", "Message for the students", "Each student will see". | `studentName`, `count`, `reason`, `message` | AD3, AM5 |
| `<BulkDecisionPanel>` | "Select several" mode with photo thumbnails, checkboxes and **Select all**. **Approve N** shows the date everyone approved can book until ("Everyone you approve can book until 13 Jun 2027 (6 months from today)"); **Reject N…** opens `<RejectSheet>` with `count`. One-off dates are set one student at a time. If the server skips some students, the rest still go ahead: a student who sent new photos after being looked at (`PHOTOS_CHANGED`) is named and stays ticked; any other skip is silent and the student drops out of the refreshed list. An error keeps every tick. Uses `POST /admin/users/bulk-approve` and `POST /admin/users/bulk-reject`. | `students`, `selectedIds` | AM6, AD3 |

## 7. Staff: Block Courts
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<BlockWizard>` | Three plain questions: **which courts**, **when** (start/end time, first day, repeat on weekdays until a date — at most `max_block_series_days`, ~6 months), **reason students will see**. One form on desktop; 3 steps on mobile (courts → when → reason & check). | `step`, `draft` | AD4, AM7, AM8, AM9 |
| `<WeekdayPicker>` | Mon–Sun toggle buttons for repeats. | `value` | AD4, AM8 |
| `<ClashSummary>` | Clash check before saving: how many bookings and students will be cancelled and emailed. The save button repeats the impact ("Block & cancel 5 bookings"); with no clashes it just says "Block courts". If the block overlaps another block on the same court (`block_conflicts` in the preview), the summary names that block — "This overlaps another block on the same court. Change the time or edit that block." — and the save button is disabled (`can_create` / `can_update` is `false`). | `affectedBookings`, `affectedStudents`, `blockConflicts`, `canSave` | AD4, AM9 |

## 8. Staff: Settings & Management
| Component | Purpose | Key props / states | Used in |
| :--- | :--- | :--- | :--- |
| `<SettingSentenceRow>` + `<ValuePill>` | Booking rules written as sentences with the value in a pill: "Each student can book up to [2 times] a day", "Approved access lasts [6 months]". Every rule has a value. | `setting`, `value` | AD8 |
| Terms and conditions editor | A section of Booking rules (Super admin only) with a text box for `terms_text`: up to 20 000 characters, can't be blank. Students see the saved text the next time they accept (after their next approval or renewal); saving doesn't ask everyone again. | `value` | AD8 |
| `<StickySaveBar>` | Appears only when something has changed: "2 changes" + "Save changes" / "Discard". | `dirtyCount`, `onSave`, `onDiscard` | AD8 |
| `<Stepper>` | Number input with − / + buttons (48 px), min/max, unit ("10 minutes"). | `value`, `min`, `max`, `unit` | AD8 |
| `<SegmentedControl>` | 2–3 mutually exclusive options. E.g. "Upcoming / Past", "Now / Next / Later". | `options`, `value` | S9, AM2 |
| `<RoleCards>` | Radio cards (role name, "Best for …", "Can …", "Can't …") for Super admin and Admin. The button repeats the choice ("Add as Admin"). Choosing Super admin asks once more (`<SuperAdminConfirm>`), naming what they will be able to change. An Admin sees no picker: "They join as an Admin…". `<RoleMatrix>` shows what each role can do (cells "can" / "no"). | `value` | AD6 |
| `<StaffList>` | Staff members with role tag, change role, remove. The last Super admin can't be removed or demoted. For an Admin: no role changes ("Only a Super admin can change someone's role.") and no Remove on Super admins. | `staff`, `currentUserId` | AD5 |
| `<HistoryTable>` + `<ExportButton>` | Filterable, paginated booking history with per-student summaries; "Download spreadsheet" (CSV / Excel). `<MonthNumbers>` (three tiles) and monthly usage charts (Recharts) sit above the table. No no-show status, no programme line. | `filters`, `page` | AD9 |
| `<AuditLogTable>` | Searchable activity log: who, what, when, before/after. Filters: who and a date range (no "What" filter). | `filters`, `page` | Activity log page |
