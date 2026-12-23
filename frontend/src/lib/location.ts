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

/**
 * One position reading from the device, or an `ApiError` the confirm sheet shows as it is:
 * `LOCATION_BLOCKED` when the person said no (or the browser blocks it), `LOCATION_UNAVAILABLE`
 * when there is no fix in time or no geolocation at all. Asked for only when the server says the
 * campus check applies (`LOCATION_REQUIRED`), so staff and a switched-off check never see a prompt.
 */
export function readPosition(): Promise<PositionReading> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new ApiError(0, 'LOCATION_UNAVAILABLE', UNAVAILABLE));
      return;
    }
    try {
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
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
        (failure) =>
          reject(
            failure.code === failure.PERMISSION_DENIED
              ? new ApiError(0, 'LOCATION_BLOCKED', BLOCKED)
              : new ApiError(0, 'LOCATION_UNAVAILABLE', UNAVAILABLE),
          ),
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
      );
    } catch {
      // Some browsers throw SecurityError instead of calling the failure callback.
      reject(new ApiError(0, 'LOCATION_BLOCKED', BLOCKED));
    }
  });
}
