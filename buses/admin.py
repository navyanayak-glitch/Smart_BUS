from django.contrib import admin
from .models import Announcement, BusService, BusStop, Feedback, ServiceStopTiming


@admin.register(BusService)
class BusServiceAdmin(admin.ModelAdmin):
    list_display = ("service_id", "service_name", "route")
    search_fields = ("service_id", "service_name", "route")
    list_filter = ("route",)


@admin.register(BusStop)
class BusStopAdmin(admin.ModelAdmin):
    list_display = ("stop_id", "stop_name", "latitude", "longitude")
    search_fields = ("stop_id", "stop_name")


@admin.register(ServiceStopTiming)
class ServiceStopTimingAdmin(admin.ModelAdmin):
    list_display = (
        "service_stop_key",
        "service",
        "stop",
        "stop_sequence",
        "arrival_time",
        "departure_time",
    )
    list_filter = ("stop", "service__route")
    search_fields = ("service_stop_key", "service__service_id", "service__service_name", "stop__stop_name")
    ordering = ("service", "stop_sequence")


@admin.register(Announcement)
class AnnouncementAdmin(admin.ModelAdmin):
    list_display = (
        "title", "announcement_type", "service", "stop", "published_at", "expires_at", "is_published", "created_by"
    )
    list_filter = ("announcement_type", "is_published", "published_at")
    search_fields = ("title", "description", "service__service_id", "service__service_name", "stop__stop_name")
    autocomplete_fields = ("service", "stop")
    readonly_fields = ("created_by", "updated_by", "created_at", "updated_at")
    fieldsets = (
        (None, {"fields": ("title", "description", "announcement_type", "service", "stop", "is_published")}),
        ("Kannada Translation (Optional)", {"fields": ("title_kn", "description_kn"), "classes": ("collapse",)}),
        ("Publication", {"fields": ("published_at", "expires_at")}),
        ("Audit", {"fields": ("created_by", "updated_by", "created_at", "updated_at"), "classes": ("collapse",)}),
    )
    ordering = ("-published_at", "-created_at")

    def get_changeform_initial_data(self, request):
        initial = super().get_changeform_initial_data(request)
        initial.setdefault("is_published", True)
        return initial

    def save_model(self, request, obj, form, change):
        if not change:
            obj.created_by = request.user
        obj.updated_by = request.user
        super().save_model(request, obj, form, change)


@admin.register(Feedback)
class FeedbackAdmin(admin.ModelAdmin):
    list_display = ("name", "email", "short_message", "status", "user", "created_at")
    list_filter = ("status", "created_at")
    search_fields = ("name", "email", "message", "admin_notes", "user__username")
    readonly_fields = ("user", "created_at", "updated_at")
    ordering = ("-created_at", "-id")
    actions = ("mark_as_reviewed", "mark_as_resolved")

    @admin.display(description="Message")
    def short_message(self, obj):
        text = obj.message.strip()
        return text if len(text) <= 80 else f"{text[:77]}..."

    @admin.action(description="Mark selected feedback as Reviewed")
    def mark_as_reviewed(self, request, queryset):
        queryset.update(status=Feedback.STATUS_REVIEWED)

    @admin.action(description="Mark selected feedback as Resolved")
    def mark_as_resolved(self, request, queryset):
        queryset.update(status=Feedback.STATUS_RESOLVED)
