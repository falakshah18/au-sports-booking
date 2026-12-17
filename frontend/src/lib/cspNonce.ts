/**
 * The page's Content-Security-Policy nonce (#31). nginx replaces the placeholder in index.html's
 * `<meta name="csp-nonce">` with its random `$request_id` and sends the same value in the CSP's
 * `style-src`, new on every response. Google's sign-in script copies the nonce of its own
 * `<script>` tag onto the `<style>` it injects, so the button is styled without allowing inline
 * styles in general. Undefined in dev and tests, where nothing replaces the placeholder.
 */
export const CSP_NONCE_PLACEHOLDER = '__CSP_NONCE__';

export function cspNonce(): string | undefined {
  const value = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? '';
  return /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}
