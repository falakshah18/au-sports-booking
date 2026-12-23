"""Campus geofence (#347): the polygons, the buffer, and the student-only booking check."""

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from app.core.config import AppConfig
from app.core.errors import ApiError
from app.core.geofence import (
    DEFAULT_GEOFENCE_PATH,
    distance_to_campus_m,
    get_campus,
    is_on_campus,
    load_campus,
)
from app.models.enums import Role
from app.models.user import User
from app.services.geofence import enforce_campus

BUFFER = 30.0
METRES_PER_DEGREE_LAT = 111_195.0

# Real positions (latitude, longitude).
TENNIS_COURT = (23.0371, 72.5530)  # inside the main campus polygon
HL_COLLEGE_GROUNDS = (23.0378, 72.5555)  # inside the HL College grounds polygon
AG_SCHOOL_GROUNDS = (23.0395, 72.5517)  # inside the school grounds polygon
# The computer-studies institute building. Part of it lies outside the three outlines drawn from
# OpenStreetMap, so it is a polygon of its own (up to 59 m of it was refused at a 30 m buffer).
HL_INSTITUTE_BUILDING = (23.039576, 72.553008)
# University Road (OpenStreetMap way 167449499) runs along the campus's northern edge.
UNIVERSITY_ROAD_BESIDE_CAMPUS = (23.0389177, 72.5508561)  # 5.8 m from the campus
UNIVERSITY_ROAD_FURTHER_ALONG = (23.0388991, 72.5501545)  # 61.6 m from the campus
UNIVERSITY_ROAD_FAR_WEST = (23.0389184, 72.549338)  # 144.6 m from the campus
FAR_AWAY = (23.0225, 72.5714)  # Lal Darwaja, about 2.5 km away


def test_bundled_file_holds_only_the_four_campus_polygons() -> None:
    data = json.loads(DEFAULT_GEOFENCE_PATH.read_text(encoding="utf-8"))
    assert {f["properties"]["kind"] for f in data["features"]} == {"campus"}
    assert len(get_campus().rings) == 4


def test_load_campus_ignores_buildings_and_pitches(tmp_path: Path) -> None:
    square = [[72.0, 23.0], [72.0, 23.001], [72.001, 23.001], [72.001, 23.0], [72.0, 23.0]]
    pitch = [[72.5, 23.5], [72.5, 23.501], [72.501, 23.501], [72.501, 23.5], [72.5, 23.5]]

    def feature(kind: str, ring: list[list[float]]) -> dict[str, Any]:
        return {
            "type": "Feature",
            "properties": {"kind": kind},
            "geometry": {"type": "Polygon", "coordinates": [ring]},
        }

    path = tmp_path / "fence.geojson"
    path.write_text(
        json.dumps(
            {
                "type": "FeatureCollection",
                "features": [feature("campus", square), feature("pitch", pitch)],
            }
        ),
        encoding="utf-8",
    )
    campus = load_campus(path)
    assert len(campus.rings) == 1
    assert is_on_campus(23.0005, 72.0005, buffer_m=0, campus=campus)
    assert not is_on_campus(23.5005, 72.5005, buffer_m=0, campus=campus)


def test_load_campus_without_a_campus_polygon_fails(tmp_path: Path) -> None:
    path = tmp_path / "empty.geojson"
    path.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
    with pytest.raises(ValueError, match="no campus polygons"):
        load_campus(path)


@pytest.mark.parametrize(
    "point", [TENNIS_COURT, HL_COLLEGE_GROUNDS, AG_SCHOOL_GROUNDS, HL_INSTITUTE_BUILDING]
)
def test_a_point_inside_any_of_the_four_polygons_is_on_campus(point: tuple[float, float]) -> None:
    assert distance_to_campus_m(get_campus(), *point) == 0.0
    assert is_on_campus(*point, buffer_m=0)


@pytest.mark.parametrize("point", [FAR_AWAY, UNIVERSITY_ROAD_FAR_WEST])
def test_a_point_far_outside_is_not_on_campus(point: tuple[float, float]) -> None:
    assert not is_on_campus(*point, buffer_m=BUFFER)


def _southernmost_vertex() -> tuple[float, float]:
    lon, lat = min((p for ring in get_campus().rings for p in ring), key=lambda p: p[1])
    return lat, lon


def _south_of(point: tuple[float, float], metres: float) -> tuple[float, float]:
    return point[0] - metres / METRES_PER_DEGREE_LAT, point[1]


@pytest.mark.parametrize(
    ("metres", "allowed"),
    [(10.0, True), (29.0, True), (31.0, False), (60.0, False)],
)
def test_near_the_edge_the_buffer_decides(metres: float, allowed: bool) -> None:
    # Nothing of the campus lies south of its southernmost vertex, so the distance is `metres`.
    point = _south_of(_southernmost_vertex(), metres)
    assert distance_to_campus_m(get_campus(), *point) == pytest.approx(metres, abs=0.5)
    assert is_on_campus(*point, buffer_m=BUFFER) is allowed


def test_a_larger_buffer_lets_more_in() -> None:
    point = _south_of(_southernmost_vertex(), 60.0)
    assert not is_on_campus(*point, buffer_m=30)
    assert is_on_campus(*point, buffer_m=75)


def test_university_road_passes_where_it_runs_beside_the_campus() -> None:
    assert distance_to_campus_m(get_campus(), *UNIVERSITY_ROAD_BESIDE_CAMPUS) < BUFFER
    assert is_on_campus(*UNIVERSITY_ROAD_BESIDE_CAMPUS, buffer_m=BUFFER)


def test_university_road_is_refused_where_it_leaves_the_campus() -> None:
    assert is_on_campus(*UNIVERSITY_ROAD_FURTHER_ALONG, buffer_m=BUFFER) is False
    assert is_on_campus(*UNIVERSITY_ROAD_FAR_WEST, buffer_m=BUFFER) is False


def test_longitude_comes_first_in_the_file_not_in_the_api() -> None:
    # Swapping latitude and longitude must not land on campus (guards the GeoJSON order).
    assert not is_on_campus(TENNIS_COURT[1], TENNIS_COURT[0], buffer_m=BUFFER)


# --- The booking check (students only) ---------------------------------------------------------


def _config(**overrides: Any) -> AppConfig:
    return SimpleNamespace(
        GEOFENCE_ENABLED=True, GEOFENCE_BUFFER_M=30.0, GEOFENCE_MAX_ACCURACY_M=100.0, **overrides
    )  # type: ignore[return-value]


def _user(role: Role) -> User:
    return SimpleNamespace(role=role)  # type: ignore[return-value]


def _check(
    role: Role = Role.STUDENT,
    *,
    point: tuple[float, float] | None = TENNIS_COURT,
    accuracy: float | None = 20.0,
    config: AppConfig | None = None,
) -> None:
    lat, lon = point if point else (None, None)
    enforce_campus(
        _user(role), config or _config(), latitude=lat, longitude=lon, accuracy_m=accuracy
    )


def test_a_student_on_campus_may_book() -> None:
    _check()


def test_a_student_outside_gets_outside_campus() -> None:
    with pytest.raises(ApiError) as caught:
        _check(point=FAR_AWAY)
    assert (caught.value.status_code, caught.value.error_code) == (403, "OUTSIDE_CAMPUS")


def test_a_student_without_a_reading_is_asked_for_it() -> None:
    with pytest.raises(ApiError) as caught:
        _check(point=None, accuracy=None)
    assert (caught.value.status_code, caught.value.error_code) == (400, "LOCATION_REQUIRED")


def test_a_partial_reading_counts_as_missing() -> None:
    with pytest.raises(ApiError) as caught:
        _check(accuracy=None)
    assert caught.value.error_code == "LOCATION_REQUIRED"


@pytest.mark.parametrize(("accuracy", "refused"), [(100.0, False), (100.1, True), (5000.0, True)])
def test_accuracy_worse_than_100_m_is_refused_with_a_retry(accuracy: float, refused: bool) -> None:
    if not refused:
        _check(accuracy=accuracy)
        return
    with pytest.raises(ApiError) as caught:
        _check(accuracy=accuracy)
    assert (caught.value.status_code, caught.value.error_code) == (400, "LOCATION_TOO_INACCURATE")


def test_a_poor_reading_is_asked_to_retry_even_when_it_would_be_outside() -> None:
    with pytest.raises(ApiError) as caught:
        _check(point=FAR_AWAY, accuracy=500.0)
    assert caught.value.error_code == "LOCATION_TOO_INACCURATE"


def test_the_buffer_applies_to_a_students_booking() -> None:
    ten_m_out = _south_of(_southernmost_vertex(), 10.0)
    sixty_m_out = _south_of(_southernmost_vertex(), 60.0)
    _check(point=ten_m_out)
    with pytest.raises(ApiError) as caught:
        _check(point=sixty_m_out)
    assert caught.value.error_code == "OUTSIDE_CAMPUS"


@pytest.mark.parametrize("role", [Role.ADMIN, Role.SUPER_ADMIN])
def test_staff_are_never_checked(role: Role) -> None:
    _check(role, point=FAR_AWAY)
    _check(role, point=None, accuracy=None)


def test_nothing_is_checked_while_the_geofence_is_off() -> None:
    off = _config()
    off.GEOFENCE_ENABLED = False
    _check(point=FAR_AWAY, config=off)
    _check(point=None, accuracy=None, config=off)


def test_the_real_config_defaults_to_off_with_a_30_m_buffer() -> None:
    fields = AppConfig.model_fields
    assert fields["GEOFENCE_ENABLED"].default is False
    assert fields["GEOFENCE_BUFFER_M"].default == 30
    assert fields["GEOFENCE_MAX_ACCURACY_M"].default == 100
