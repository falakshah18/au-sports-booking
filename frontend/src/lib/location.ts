import { ApiError } from './api/client';

/** What `POST /bookings` takes for the campus check (ADR-021). Never stored by the server. */
export interface PositionReading {
  latitude: number;
  longitude: number;
  accuracy_m: number;
}

const BLOCKED =
  'Location is blocked for this site. Allow location in your browser settings, then try again.';
const UNAVAILABLE =
  "We couldn't find your location. Move to an open spot, wait a moment and try again.";

let checkingLocation = false;
const locationListeners = new Set<() => void>();

function setCheckingLocation(next: boolean): void {
  if (checkingLocation === next) return;
  checkingLocation = next;
  for (const listener of locationListeners) listener();
}

/** `useSyncExternalStore`: true while `readPosition` is waiting for the device. */
export function subscribeLocationCheck(listener: () => void): () => void {
  locationListeners.add(listener);
  return () => {
    locationListeners.delete(listener);
  };
}

export function isCheckingLocation(): boolean {
  return checkingLocation;
}

/**
 * One position reading from the device, or an `ApiError` the confirm sheet shows as it is:
 * `LOCATION_BLOCKED` when the person said no (or the browser blocks it), `LOCATION_UNAVAILABLE`
 * when there is no fix in time or no geolocation at all. Asked for only when the server says the
 * campus check applies (`LOCATION_REQUIRED`), so staff and a switched-off check never see a prompt.
 */
export function readPosition(): Promise<PositionReading> {
  setCheckingLocation(true);
  return new Promise((resolve, reject) => {
    const done = () => setCheckingLocation(false);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      done();
      reject(new ApiError(0, 'LOCATION_UNAVAILABLE', UNAVAILABLE));
      return;
    }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          done();
          if (
            !Number.isFinite(coords.latitude) ||
            !Number.isFinite(coords.longitude) ||
            !Number.isFinite(coords.accuracy)
          ) {
            reject(new ApiError(0, 'LOCATION_UNAVAILABLE', UNAVAILABLE));
            return;
          }
          resolve({
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy_m: coords.accuracy,
          });
        },
        (failure) => {
          done();
          reject(
            failure.code === failure.PERMISSION_DENIED
              ? new ApiError(0, 'LOCATION_BLOCKED', BLOCKED)
              : new ApiError(0, 'LOCATION_UNAVAILABLE', UNAVAILABLE),
          );
        },
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
      );
    } catch {
      // Some browsers throw SecurityError instead of calling the failure callback.
      done();
      reject(new ApiError(0, 'LOCATION_BLOCKED', BLOCKED));
    }
  });
}
