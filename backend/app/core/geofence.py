"""Campus geofence (#347): is a reported position on the Ahmedabad University campus?

The campus is the union of the polygons in ``app/data/au-geofence.geojson`` (only features with
``properties.kind == "campus"``). A point is inside when it lies in any polygon or within a buffer
of one (default 30 m, to allow for GPS error). GeoJSON coordinates are ``[longitude, latitude]``.

Plain geometry, no dependency: each check projects the polygons onto a flat plane in metres
centred on the point (an equirectangular projection, accurate to a few centimetres over the few
hundred metres this campus spans), then tests containment and the distance to the nearest edge.
"""

import json
import math
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Final

DEFAULT_GEOFENCE_PATH: Final = Path(__file__).resolve().parents[1] / "data" / "au-geofence.geojson"
CAMPUS_KIND: Final = "campus"
_EARTH_RADIUS_M: Final = 6_371_008.8

Ring = tuple[tuple[float, float], ...]
"""One polygon's outer ring as ``(longitude, latitude)`` pairs."""


@dataclass(frozen=True)
class Campus:
    """The campus polygons (outer rings only; none of them has a hole)."""

    rings: tuple[Ring, ...]


def load_campus(path: Path = DEFAULT_GEOFENCE_PATH) -> Campus:
    """Read the ``campus`` polygons from a GeoJSON file; anything else in it is ignored."""
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    rings: list[Ring] = []
    for feature in data["features"]:
        if feature["properties"].get("kind") != CAMPUS_KIND:
            continue
        geometry = feature["geometry"]
        if geometry["type"] != "Polygon":
            raise ValueError(f"campus feature is a {geometry['type']}, expected a Polygon")
        outer = geometry["coordinates"][0]
        rings.append(tuple((float(lon), float(lat)) for lon, lat in outer))
    if not rings:
        raise ValueError(f"no campus polygons in {path}")
    return Campus(rings=tuple(rings))


@lru_cache(maxsize=1)
def get_campus() -> Campus:
    """The bundled campus, read once per process."""
    return load_campus()


def _project(ring: Ring, latitude: float, longitude: float) -> list[tuple[float, float]]:
    """The ring in metres east and north of the point (the point becomes the origin)."""
    metres_per_degree = math.pi * _EARTH_RADIUS_M / 180
    east = metres_per_degree * math.cos(math.radians(latitude))
    return [((lon - longitude) * east, (lat - latitude) * metres_per_degree) for lon, lat in ring]


def _contains_origin(points: Sequence[tuple[float, float]]) -> bool:
    """Ray casting: is the origin inside the polygon (a closed or open ring)?"""
    inside = False
    for (x1, y1), (x2, y2) in zip(points, [*points[1:], points[0]], strict=True):
        if (y1 > 0) != (y2 > 0) and (x2 - x1) * (0 - y1) / (y2 - y1) + x1 > 0:
            inside = not inside
    return inside


def _distance_to_origin(points: Sequence[tuple[float, float]]) -> float:
    """Metres from the origin to the nearest edge of the ring."""
    nearest = math.inf
    for (x1, y1), (x2, y2) in zip(points, [*points[1:], points[0]], strict=True):
        dx, dy = x2 - x1, y2 - y1
        length_sq = dx * dx + dy * dy
        t = 0.0 if length_sq == 0 else max(0.0, min(1.0, -(x1 * dx + y1 * dy) / length_sq))
        nearest = min(nearest, math.hypot(x1 + t * dx, y1 + t * dy))
    return nearest


def distance_to_campus_m(campus: Campus, latitude: float, longitude: float) -> float:
    """``0.0`` inside any campus polygon, else metres to the nearest polygon edge."""
    nearest = math.inf
    for ring in campus.rings:
        points = _project(ring, latitude, longitude)
        if _contains_origin(points):
            return 0.0
        nearest = min(nearest, _distance_to_origin(points))
    return nearest


def is_on_campus(
    latitude: float, longitude: float, *, buffer_m: float, campus: Campus | None = None
) -> bool:
    """True inside the campus or within ``buffer_m`` metres of it."""
    return distance_to_campus_m(campus or get_campus(), latitude, longitude) <= buffer_m
