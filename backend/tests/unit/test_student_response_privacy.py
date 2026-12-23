"""Student-facing response models never carry another student's personal data (#60, DATA-1).

Co-players are counts only. The models of ``GET /sports``, ``GET /slots`` and ``POST /bookings``
are walked field by field, so adding a name, email or other person-shaped field to one of them
fails here and needs a conscious change to this list.
"""

from pydantic import BaseModel

from app.schemas.booking import BookingOut, SlotGridOut, SlotOut, SportOut, VenueOut, VenueSlotsOut

PERSON_WORDS = ("name", "email", "student", "player", "booker", "member", "phone", "roll")
# Not a person: the court's, sport's and venue's own names.
ALLOWED = {
    ("VenueOut", "name"),
    ("SportOut", "name"),
    ("VenueSlotsOut", "name"),
    ("BookingOut", "venue_name"),
    ("BookingOut", "sport_name"),
    # Aggregate party size (1 + companions) on the caller's own booking (#348).
    ("BookingOut", "player_count"),
}


def _models() -> list[type[BaseModel]]:
    return [SportOut, VenueOut, SlotGridOut, VenueSlotsOut, SlotOut, BookingOut]


def test_no_student_facing_field_names_a_person() -> None:
    offending = [
        f"{model.__name__}.{field}"
        for model in _models()
        for field in model.model_fields
        if (model.__name__, field) not in ALLOWED and any(w in field for w in PERSON_WORDS)
    ]
    assert offending == []


def test_the_only_person_id_in_a_student_response_is_the_callers_own_booking_user() -> None:
    with_user_id = [m.__name__ for m in _models() if "user_id" in m.model_fields]
    assert with_user_id == ["BookingOut"]
    assert "my_booking_id" in SlotOut.model_fields
    assert {"booked_count", "spots_left"} <= set(SlotOut.model_fields)
