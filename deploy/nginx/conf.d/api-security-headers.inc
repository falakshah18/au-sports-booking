# Security headers for the JSON errors nginx answers itself (429, 413, 503 in default.conf): they
# never reach FastAPI, whose SecurityHeadersMiddleware sends the same set on every /api response
# (app/middleware/security_headers.py; tests/unit/test_nginx_security_headers.py keeps them equal).
add_header Content-Security-Policy "default-src 'none'; frame-ancestors 'none'" always;
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "no-referrer" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
add_header Cache-Control "no-store" always;
