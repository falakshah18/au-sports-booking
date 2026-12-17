import { afterEach, describe, expect, it } from 'vitest';
import { CSP_NONCE_PLACEHOLDER, cspNonce } from './cspNonce';

function setMeta(content: string | null) {
  document.head.querySelectorAll('meta[name="csp-nonce"]').forEach((m) => m.remove());
  if (content === null) return;
  const meta = document.createElement('meta');
  meta.name = 'csp-nonce';
  meta.content = content;
  document.head.append(meta);
}

describe('cspNonce', () => {
  afterEach(() => setMeta(null));

  it('reads the per-response nonce nginx wrote into index.html', () => {
    setMeta('0123456789abcdef0123456789abcdef');
    expect(cspNonce()).toBe('0123456789abcdef0123456789abcdef');
  });

  it('is undefined in dev and tests, where nothing replaces the placeholder', () => {
    setMeta(CSP_NONCE_PLACEHOLDER);
    expect(cspNonce()).toBeUndefined();
    setMeta(null);
    expect(cspNonce()).toBeUndefined();
  });

  it('never passes on anything but nginx $request_id (32 hex characters)', () => {
    for (const bad of [
      '',
      'abc',
      '0123456789ABCDEF0123456789ABCDEF',
      '"><script>',
      'a'.repeat(33),
    ]) {
      setMeta(bad);
      expect(cspNonce()).toBeUndefined();
    }
  });

  it('matches the placeholder in index.html, which nginx substitutes', async () => {
    const { default: html } = await import('../../index.html?raw');
    expect(html).toContain(`<meta name="csp-nonce" content="${CSP_NONCE_PLACEHOLDER}" />`);
  });
});
