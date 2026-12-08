# Security Controls
- Strict `@ahduni.edu.in` domain validation on OAuth login.
- `HttpOnly; Secure; SameSite=Lax` JWT session cookies and restricted CORS origin.
- Parameterized SQLAlchemy queries and database-backed `require_admin` dependency checks.
- Secrets managed exclusively via `.env`.
