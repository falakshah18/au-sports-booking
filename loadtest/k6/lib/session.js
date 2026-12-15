// Sessions without Google: tokens.json comes from backend/scripts/loadtest_seed.py (#102).
// Every request carries the session and CSRF cookies, X-CSRF-Token and an allowed Origin.
import { SharedArray } from 'k6/data';
import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const ORIGIN = __ENV.ORIGIN || BASE_URL; // the app's real origin, e.g. https://<APP_HOST>

// Safety: this tool only ever targets a local stack unless the operator opts in explicitly.
const host = BASE_URL.replace(/^https?:\/\//, '').split(/[:/]/)[0];
if (!['localhost', '127.0.0.1', 'host.docker.internal'].includes(host) && __ENV.ALLOW_NON_LOCAL !== '1') {
  fail(`BASE_URL host "${host}" is not local; set ALLOW_NON_LOCAL=1 only for the agreed test VM (#102)`);
}

const data = new SharedArray('tokens', () => [JSON.parse(open(__ENV.TOKENS || '../../tokens.json'))]);
export const sportId = data[0].sport_id;
export const students = data[0].users.filter((u) => u.role === 'student');
export const staff = data[0].users.filter((u) => u.role !== 'student');

export const status5xx = new Counter('http_5xx');
export const status429 = new Counter('http_429');

// 201 and 409 are expected answers of POST /bookings; everything else counts as a failure.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 409));

export function call(user, method, path, name, body, expected = [200]) {
  const params = {
    tags: { name }, // fixed name so ids in URLs do not split the metrics
    headers: { Origin: ORIGIN, 'X-CSRF-Token': user.csrf, 'Content-Type': 'application/json' },
    cookies: { au_session: user.token, csrf_token: user.csrf },
  };
  const res = http.request(method, `${BASE_URL}${path}`, body ? JSON.stringify(body) : null, params);
  if (res.status >= 500) status5xx.add(1, { name });
  if (res.status === 429) status429.add(1, { name });
  check(res, { [`${name} status`]: (r) => expected.includes(r.status) });
  return res;
}
