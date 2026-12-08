# Authentication Flow
1. Frontend obtains Google OAuth `id_token` via `@react-oauth/google`.
2. `POST /api/v1/auth/google` verifies the token signature via `google-auth` and strictly rejects any email not ending in `@ahduni.edu.in`.
3. FastAPI sets a signed JWT in an `HttpOnly; Secure; SameSite=Lax` cookie.
