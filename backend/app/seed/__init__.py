"""Idempotent database seed (#20): ``seed_base`` for every environment, then ``seed_au_sports``
(AU's real sports and courts, only into a database with no sports) or, for local development,
``seed_dev``. ``python -m app.seed [--dev]`` runs them (``app/seed/cli.py``)."""
