"""Root APIRouter for /api/v1 endpoints."""

from fastapi import APIRouter

from app.api.v1 import (
    admin_analytics,
    admin_audit_logs,
    admin_blocks,
    admin_bookings,
    admin_email_outbox,
    admin_home,
    admin_id_photos,
    admin_programs,
    admin_settings,
    admin_sports,
    admin_staff,
    admin_terms,
    admin_users,
    auth,
    bookings,
    health,
    me,
    me_bookings,
    programs,
    slots,
    terms,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(me.router)
api_router.include_router(me_bookings.router)
api_router.include_router(programs.router)
api_router.include_router(terms.router)
api_router.include_router(slots.router)
api_router.include_router(bookings.router)
api_router.include_router(admin_home.router)
api_router.include_router(admin_analytics.router)
api_router.include_router(admin_users.router)
api_router.include_router(admin_id_photos.router)
api_router.include_router(admin_id_photos.delete_router)
api_router.include_router(admin_staff.router)
api_router.include_router(admin_audit_logs.router)
api_router.include_router(admin_blocks.router)
api_router.include_router(admin_bookings.router)
api_router.include_router(admin_email_outbox.router)
api_router.include_router(admin_programs.router)
api_router.include_router(admin_settings.router)
api_router.include_router(admin_sports.router)
api_router.include_router(admin_terms.router)
