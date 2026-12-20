import { createContext, useContext } from 'react';

/**
 * Which look the shared pieces (Banner, EmptyState, Skeleton) take. The student shell provides
 * 'native' (AU Native, handoff of 19 Dec 2026: 2px corners, thin rules, no tinted boxes); staff
 * pages keep 'default'. A component's own `variant` prop wins over the context.
 */
export type Surface = 'default' | 'native';

export const SurfaceContext = createContext<Surface>('default');

/** The surface for a component: its own `variant` if given, else the nearest provider's. */
export function useSurface(variant?: Surface): Surface {
  const fromContext = useContext(SurfaceContext);
  return variant ?? fromContext;
}
