# ADR-004: Google Sign-In via a Plain GCP OAuth Client (No Firebase)
- **Status:** Accepted (2026-12-11)
- **Context:** Only `@ahduni.edu.in` Google accounts may sign in, and users already live in PostgreSQL. Firebase Auth would add an extra SDK, a second user store to keep in sync, and quotas, without adding anything V1 needs (no phone OTP or email/password).
- **Decision:** Create a GCP project inside AU's Google Workspace organization with an OAuth Client ID and an **Internal** consent screen. The frontend uses `@react-oauth/google`; the backend verifies the ID token with `google-auth`, re-checks the domain/`hd` claim, and issues its own session cookie.
- **Consequences:** Google itself blocks non-AU accounts; no Firebase project, billing, or lock-in. Adding other sign-in methods later would need a new decision.
