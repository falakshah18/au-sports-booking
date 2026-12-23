# Security headers for SPA responses (#31); `include` this in every location that serves the SPA
# (add_header in a location replaces the inherited ones). /api/ is excluded on purpose: FastAPI
# sets its own stricter headers and nginx would add a second, conflicting CSP.
# An empty add_header value is skipped, so HSTS is omitted over plain HTTP.
# The style nonce is nginx's random $request_id (never $req_id, which a client can choose); the
# /index.html location writes the same value into the page for Google's sign-in script.
# Why each source is allowed: docs/04-engineering/security.md ("Security headers").
add_header Content-Security-Policy "default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' 'nonce-$request_id' https://accounts.google.com/gsi/style; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'$csp_upgrade" always;
add_header Strict-Transport-Security $hsts_value always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "DENY" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "camera=(self), microphone=(), geolocation=(self), payment=(), usb=()" always;
add_header Cross-Origin-Opener-Policy "same-origin-allow-popups" always;
