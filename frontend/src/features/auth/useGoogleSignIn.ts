import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/client';
import { signInWithGoogle } from '@/lib/api/endpoints';
import { queryKeys } from '@/lib/api/queryKeys';
import { env } from '@/lib/env';

/**
 * Gets a Google ID token for `POST /auth/google`.
 *
 * M7: @react-oauth/google — wrap the app in `<GoogleOAuthProvider clientId={…}>` and take the
 * `credential` (ID token) from `<GoogleLogin hosted_domain="ahduni.edu.in" onSuccess={…} />`
 * (or `useGoogleLogin` with a custom button) instead of this function. The server still checks
 * the `hd` claim / email domain and answers 403 DOMAIN_RESTRICTED for non-AU accounts.
 *
 * In mock mode any token works: MSW signs in as the current mock persona.
 */
function getGoogleIdToken(): Promise<string> {
  if (env.useMocks) return Promise.resolve('mock-google-id-token');
  return Promise.reject(
    new ApiError(
      0,
      'GOOGLE_NOT_CONFIGURED',
      "Google sign-in isn't set up on this server yet. Please try again later.",
    ),
  );
}

/**
 * "Continue with AU Google account": Google ID token → `POST /auth/google` → session cookies.
 * The returned `Me` goes straight into the session cache, so /login's guard moves the user on
 * (back to the page that sent them here, or their home page).
 */
export function useGoogleSignIn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => signInWithGoogle(await getGoogleIdToken()),
    onSuccess: (me) => {
      queryClient.setQueryData(queryKeys.me, me);
    },
  });
}
