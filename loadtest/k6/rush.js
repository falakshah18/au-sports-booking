// 8 AM booking rush (#102). Scenarios: browse, rush, staff. See loadtest/README.md.
//
// Knobs (env): BROWSERS (500) BOOKERS (200) RAMP (60s) HOLD (5m) RUSH_WINDOW (60 s; 5 = worst case)
//   QUOTA=0   skip GET /me/quota/today (#53; on by default)
//   CANCEL=0  skip the 10 % of bookers who cancel (#52; on by default)
import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { BASE_URL, call, sportId, staff, students } from './lib/session.js';

const BROWSERS = Number(__ENV.BROWSERS || 500);
const BOOKERS = Math.min(Number(__ENV.BOOKERS || 200), students.length);
const RAMP = __ENV.RAMP || '60s';
const HOLD = __ENV.HOLD || '5m';
const RUSH_WINDOW = Number(__ENV.RUSH_WINDOW || 60);
const QUOTA = __ENV.QUOTA !== '0';
const CANCEL = __ENV.CANCEL !== '0';
const secs = (s) => (s.endsWith('m') ? parseInt(s) * 60 : parseInt(s));
const TARGET_HOURS = [16, 17, 18, 19]; // IST starts: 4 hours x 5 courts = 20 spots

const created = new Counter('bookings_created'); // 201
const cancelled = new Counter('bookings_cancelled'); // successful cancels
const slotFull = new Counter('bookings_slot_full'); // 409 SLOT_FULL
const alreadyOrQuota = new Counter('bookings_quota_or_duplicate'); // 409 QUOTA_EXCEEDED / ALREADY_BOOKED_THIS_SLOT

// Every endpoint gets its own p95 < 500 ms threshold (an empty tag set passes).
const NAMES = ['page /', 'static js', 'GET /me', 'GET /sports', 'GET /me/quota/today', 'GET /slots',
  'POST /bookings', 'POST /bookings/{id}/cancel', 'GET /admin/bookings/today', 'GET /admin/home'];
const thresholds = {
  http_5xx: ['count==0'],
  http_429: ['count==0'],
  checks: ['rate==1'],
  // A run that books nothing tested no booking: started too late, or the courts were still full.
  bookings_created: ['count>0'],
};
for (const n of NAMES) thresholds[`http_req_duration{name:${n}}`] = ['p(95)<500'];

export const options = {
  scenarios: {
    browse: {
      executor: 'ramping-vus', exec: 'browse', gracefulRampDown: '5s', gracefulStop: '10s',
      stages: [{ duration: RAMP, target: BROWSERS }, { duration: HOLD, target: BROWSERS }],
    },
    rush: {
      executor: 'per-vu-iterations', exec: 'rush', vus: BOOKERS, iterations: 1,
      startTime: RAMP, maxDuration: '5m',
    },
    staff: { executor: 'constant-vus', exec: 'staffPoll', vus: staff.length, duration: `${secs(RAMP) + secs(HOLD)}s` },
  },
  thresholds,
};

function slotsOf(user) {
  const res = call(user, 'GET', `/api/v1/slots?sport_id=${sportId}`, 'GET /slots');
  const grid = res.status === 200 ? res.json() : { venues: [] };
  const out = [];
  for (const v of grid.venues) for (const s of v.slots) out.push({ venue_id: v.venue_id, ...s });
  return out;
}

let loaded = false; // per-VU: first iteration loads the app like a fresh page open
export function browse() {
  const user = students[(__VU - 1) % students.length];
  if (!loaded) {
    loaded = true;
    const page = http.get(`${BASE_URL}/`, { tags: { name: 'page /' } });
    const asset = /\/assets\/[^"']+\.js/.exec(page.body || '');
    if (asset) http.get(`${BASE_URL}${asset[0]}`, { tags: { name: 'static js' } });
    call(user, 'GET', '/api/v1/me', 'GET /me');
    call(user, 'GET', '/api/v1/sports', 'GET /sports');
    if (QUOTA) call(user, 'GET', '/api/v1/me/quota/today', 'GET /me/quota/today');
  }
  slotsOf(user);
  sleep(15 + (Math.random() * 4 - 2)); // ADR-007: poll about every 15 s
}

export function rush() {
  const user = students[(__VU - 1) % students.length];
  sleep(Math.random() * RUSH_WINDOW);
  let slots = slotsOf(user);
  for (let attempt = 0; attempt < 3; attempt++) {
    const open = slots.filter((s) => (s.state === 'open' || s.state === 'last')
      && TARGET_HOURS.includes(Number(/T(\d\d):/.exec(s.start)[1])));
    if (open.length === 0) return;
    const t = open[Math.floor(Math.random() * open.length)];
    const res = call(user, 'POST', '/api/v1/bookings', 'POST /bookings',
      { venue_id: t.venue_id, start_time: t.start, end_time: t.end, companions: 0 }, [201, 409]);
    if (res.status === 201) {
      created.add(1);
      if (CANCEL && Math.random() < 0.1) {
        sleep(20 + Math.random() * 40); // inside the 3-minute grace window
        const c = call(user, 'POST', `/api/v1/bookings/${res.json('id')}/cancel`,
          'POST /bookings/{id}/cancel', {}, [200, 204]);
        if (c.status === 200 || c.status === 204) cancelled.add(1);
      }
      return;
    }
    const code = res.json('error_code');
    if (code === 'SLOT_FULL' || code === 'SLOT_UNAVAILABLE') {
      slotFull.add(1);
      slots = slotsOf(user);
    } else {
      alreadyOrQuota.add(1); // QUOTA_EXCEEDED / ALREADY_BOOKED_THIS_SLOT: stop
      return;
    }
  }
}

export function staffPoll() {
  const user = staff[(__VU - 1) % staff.length];
  const tick = Math.floor(Date.now() / 5000);
  if (tick % 2 === 0) call(user, 'GET', '/api/v1/admin/bookings/today', 'GET /admin/bookings/today');
  if (tick % 3 === 0) call(user, 'GET', '/api/v1/admin/home', 'GET /admin/home');
  sleep(5);
}

// Counters for invariant 6 (201s minus successful cancels) and the full summary; no tokens inside.
export function handleSummary(data) {
  const v = (m) => (data.metrics[m] ? data.metrics[m].values.count || 0 : 0);
  const counters = {
    created: v('bookings_created'), cancelled: v('bookings_cancelled'),
    expected_confirmed: v('bookings_created') - v('bookings_cancelled'),
    slot_full: v('bookings_slot_full'), quota_or_duplicate: v('bookings_quota_or_duplicate'),
    http_5xx: v('http_5xx'), http_429: v('http_429'),
  };
  const rows = Object.entries(data.metrics).filter(([k, m]) => k.startsWith('http_req_duration{name:') && m.values.med !== undefined && m.values['p(95)'] > 0)
    .map(([k, m]) => `${k.slice(23, -1).padEnd(28)} p50=${m.values.med.toFixed(0)} p95=${m.values['p(95)'].toFixed(0)} ms`);
  return {
    'results/summary.json': JSON.stringify(data),
    'results/counters.json': JSON.stringify(counters, null, 2),
    stdout: `\n${rows.join('\n')}\n${JSON.stringify(counters)}\n`,
  };
}
