"""The campus check for a student's booking (#347).

Only a student booking is checked. Staff are exempt, and the sports office's desk booking never
reaches this (it has its own route). Browsing courts and slots is open to everyone. The server
decides from the position the browser sends; nothing about the position is stored or logged.
"""

import math
from typing import Final

from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.core.geofence import is_on_campus
from app.models.enums import Role
from app.models.user import User

LOCATION_REQUIRED_MESSAGE: Final = (
    "To book a court we need to know you're on campus. Please allow location access and try again."
)
LOCATION_TOO_INACCURATE_MESSAGE: Final = (
    "Your location isn't precise enough. Move to an open spot, wait a moment and try again."
)
OUTSIDE_CAMPUS_MESSAGE: Final = "You can only book a court from inside the university campus."


def enforce_campus(
    user: User,
    config: AppConfig,
    *,
    latitude: float | None,
    longitude: float | None,
    accuracy_m: float | None,
) -> None:
    """Raise unless a student is on campus. Does nothing for staff or when the check is off.

    ``400 LOCATION_REQUIRED`` without a reading, ``400 LOCATION_TOO_INACCURATE`` when the reading
    is worse than ``GEOFENCE_MAX_ACCURACY_M`` (the student retries), ``403 OUTSIDE_CAMPUS`` when
    it is further than ``GEOFENCE_BUFFER_M`` from every campus polygon.
    """
    if not config.GEOFENCE_ENABLED or user.role != Role.STUDENT:
        return
    if latitude is None or longitude is None or accuracy_m is None:
        raise ApiError(400, ErrorCode.LOCATION_REQUIRED, LOCATION_REQUIRED_MESSAGE)
    if not (math.isfinite(latitude) and math.isfinite(longitude) and math.isfinite(accuracy_m)):
        raise ApiError(400, ErrorCode.LOCATION_REQUIRED, LOCATION_REQUIRED_MESSAGE)
    if accuracy_m > config.GEOFENCE_MAX_ACCURACY_M:
        raise ApiError(400, ErrorCode.LOCATION_TOO_INACCURATE, LOCATION_TOO_INACCURATE_MESSAGE)
    if not is_on_campus(latitude, longitude, buffer_m=config.GEOFENCE_BUFFER_M):
        raise ApiError(403, ErrorCode.OUTSIDE_CAMPUS, OUTSIDE_CAMPUS_MESSAGE)
