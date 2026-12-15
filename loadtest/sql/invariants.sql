-- Over-booking invariants after a load-test run (#102). Every query must return 0 rows.
-- Run: psql -v expected=<created - cancelled from results/counters.json> -f invariants.sql
-- Scope: the "Load test" sport; the target slots are the 16:00-19:00 IST starts of today (IST).
\echo 1. more CONFIRMED bookings than capacity in a slot
SELECT b.venue_id, b.start_time, count(*) AS confirmed, v.capacity
FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
WHERE s.name = 'Load test' AND b.status = 'CONFIRMED'
GROUP BY b.venue_id, b.start_time, v.capacity HAVING count(*) > v.capacity;

\echo 2. CONFIRMED spot_no outside 1..capacity
SELECT b.id, b.spot_no, v.capacity
FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
WHERE s.name = 'Load test' AND b.status = 'CONFIRMED' AND (b.spot_no < 1 OR b.spot_no > v.capacity);

\echo 3. spot used twice among CONFIRMED
SELECT b.venue_id, b.start_time, b.spot_no, count(*)
FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
WHERE s.name = 'Load test' AND b.status = 'CONFIRMED'
GROUP BY b.venue_id, b.start_time, b.spot_no HAVING count(*) > 1;

\echo 4. student with two CONFIRMED bookings in one slot
SELECT b.user_id, b.venue_id, b.start_time, count(*)
FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
WHERE s.name = 'Load test' AND b.status = 'CONFIRMED'
GROUP BY b.user_id, b.venue_id, b.start_time HAVING count(*) > 1;

\echo 5. student over the daily quota (CONFIRMED + NO_SHOW per sport per day > 1)
SELECT b.user_id, b.booking_date, count(*)
FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
WHERE s.name = 'Load test' AND b.status IN ('CONFIRMED', 'NO_SHOW')
GROUP BY b.user_id, b.booking_date, b.sport_id HAVING count(*) > 1;

\echo 6. CONFIRMED rows in the 20 target slots differ from k6 (201s - cancels) or exceed 20
SELECT c.confirmed, :expected AS k6_expected
FROM (
  SELECT count(*) AS confirmed
  FROM bookings b JOIN venues v ON v.id = b.venue_id JOIN sports s ON s.id = v.sport_id
  WHERE s.name = 'Load test' AND b.status = 'CONFIRMED'
    AND b.booking_date = (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND extract(hour FROM b.start_time AT TIME ZONE 'Asia/Kolkata') BETWEEN 16 AND 19
) c
WHERE c.confirmed <> :expected OR c.confirmed > 20;
