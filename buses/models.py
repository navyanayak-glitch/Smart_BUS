from django.db import models
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator
from django.db.models import Q
from django.utils import timezone


class BusService(models.Model):
    """Private bus service imported from 1_Bus_Services.xlsx."""

    service_id = models.CharField(max_length=20, primary_key=True)
    service_name = models.CharField(max_length=120)
    route = models.CharField(max_length=160)

    class Meta:
        db_table = "bus_services"
        ordering = ["service_id"]
        verbose_name = "Bus Service"
        verbose_name_plural = "Bus Services"

    def __str__(self):
        return f"{self.service_id} - {self.service_name} ({self.route})"


class BusStop(models.Model):
    """Bus stop with coordinates imported from 2_Bus_Stops.xlsx."""

    stop_id = models.CharField(max_length=20, primary_key=True)
    stop_name = models.CharField(max_length=150)
    latitude = models.FloatField(null=True, blank=True)
    longitude = models.FloatField(null=True, blank=True)

    class Meta:
        db_table = "bus_stops"
        ordering = ["stop_id"]
        verbose_name = "Bus Stop"
        verbose_name_plural = "Bus Stops"

    def __str__(self):
        return f"{self.stop_id} - {self.stop_name}"


class ServiceStopTiming(models.Model):
    """Ordered stop timing entry for a bus service from 3_Service_Stop_Timings_Updated_Verified.xlsx."""

    service_stop_key = models.CharField(max_length=50, primary_key=True)
    service = models.ForeignKey(
        BusService,
        on_delete=models.CASCADE,
        related_name="timings",
        db_column="service_id",
    )
    stop = models.ForeignKey(
        BusStop,
        on_delete=models.CASCADE,
        related_name="service_timings",
        db_column="stop_id",
    )
    stop_sequence = models.PositiveIntegerField()
    arrival_time = models.TimeField(null=True, blank=True)
    departure_time = models.TimeField(null=True, blank=True)

    class Meta:
        db_table = "service_stop_timings"
        ordering = ["service", "stop_sequence"]
        verbose_name = "Service Stop Timing"
        verbose_name_plural = "Service Stop Timings"
        constraints = [
            models.UniqueConstraint(
                fields=["service", "stop_sequence"],
                name="uniq_service_stop_sequence",
            ),
            models.UniqueConstraint(
                fields=["service", "stop"],
                name="uniq_service_stop",
            ),
        ]

    def __str__(self):
        return f"{self.service_id} #{self.stop_sequence} -> {self.stop_id}"


class FavoriteRoute(models.Model):
    """A passenger's saved service segment between two scheduled stops."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="favorite_routes",
    )
    service = models.ForeignKey(
        BusService,
        on_delete=models.CASCADE,
        related_name="favorite_routes",
        db_column="service_id",
    )
    source_stop = models.ForeignKey(
        BusStop,
        on_delete=models.CASCADE,
        related_name="favorite_route_origins",
        db_column="source_stop_id",
    )
    destination_stop = models.ForeignKey(
        BusStop,
        on_delete=models.CASCADE,
        related_name="favorite_route_destinations",
        db_column="destination_stop_id",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "favorite_routes"
        ordering = ["-created_at", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["user", "service", "source_stop", "destination_stop"],
                name="uniq_user_favorite_service_segment",
            ),
        ]

    def __str__(self):
        return f"{self.user_id}: {self.service_id} {self.source_stop_id} -> {self.destination_stop_id}"


class FareInfo(models.Model):
    OFFICIAL = "official"
    ESTIMATED = "estimated"
    FARE_TYPE_CHOICES = [
        (OFFICIAL, "Official / confirmed"),
        (ESTIMATED, "Estimated"),
    ]

    service = models.ForeignKey(
        BusService,
        on_delete=models.CASCADE,
        related_name="fare_records",
        db_column="service_id",
    )
    source_stop = models.ForeignKey(
        BusStop,
        on_delete=models.CASCADE,
        related_name="fare_origins",
        db_column="source_stop_id",
    )
    destination_stop = models.ForeignKey(
        BusStop,
        on_delete=models.CASCADE,
        related_name="fare_destinations",
        db_column="destination_stop_id",
    )
    amount = models.DecimalField(
        max_digits=8,
        decimal_places=2,
        validators=[MinValueValidator(0)],
        help_text="Enter only a fare supported by a reliable source.",
    )
    fare_type = models.CharField(
        max_length=12,
        choices=FARE_TYPE_CHOICES,
        default=ESTIMATED,
        help_text="Use Official / confirmed only when the operator or fare authority confirms the amount.",
    )
    source_note = models.CharField(
        max_length=255,
        help_text="Record the tariff reference or source used to verify this fare.",
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "service_fares"
        ordering = ["service_id", "source_stop_id", "destination_stop_id"]
        constraints = [
            models.UniqueConstraint(
                fields=["service", "source_stop", "destination_stop"],
                name="uniq_service_fare_segment",
            ),
            models.CheckConstraint(
                condition=Q(amount__gte=0),
                name="service_fare_non_negative",
            ),
        ]

    def clean(self):
        errors = {}
        if self.source_stop_id and self.destination_stop_id and self.source_stop_id == self.destination_stop_id:
            errors["destination_stop"] = "Source and destination must be different stops."
        if self.service_id and self.source_stop_id and self.destination_stop_id:
            source_sequence = self.service.timings.filter(stop_id=self.source_stop_id).values_list(
                "stop_sequence", flat=True
            ).first()
            destination_sequence = self.service.timings.filter(stop_id=self.destination_stop_id).values_list(
                "stop_sequence", flat=True
            ).first()
            if source_sequence is None or destination_sequence is None or source_sequence >= destination_sequence:
                errors["destination_stop"] = "Choose stops served by this service in forward sequence."
        if errors:
            raise ValidationError(errors)

    def __str__(self):
        return f"{self.service_id}: {self.source_stop} to {self.destination_stop} ({self.amount})"


class Announcement(models.Model):
    GENERAL_NOTICE = "general_notice"
    BUS_CANCELLATION = "bus_cancellation"
    TIMING_CHANGE = "timing_change"
    ROUTE_DIVERSION = "route_diversion"
    BUS_STOP_CLOSURE = "bus_stop_closure"
    IMPORTANT_ALERT = "important_alert"
    TYPE_CHOICES = [
        (GENERAL_NOTICE, "General Notice"),
        (BUS_CANCELLATION, "Bus Cancellation"),
        (TIMING_CHANGE, "Timing Change"),
        (ROUTE_DIVERSION, "Route Diversion"),
        (BUS_STOP_CLOSURE, "Bus Stop Closure"),
        (IMPORTANT_ALERT, "Important Alert"),
    ]

    title = models.CharField(max_length=180)
    description = models.TextField()
    title_kn = models.CharField(max_length=180, blank=True, default="", verbose_name="Title (Kannada)")
    description_kn = models.TextField(blank=True, default="", verbose_name="Description (Kannada)")
    announcement_type = models.CharField(max_length=24, choices=TYPE_CHOICES, default=GENERAL_NOTICE)
    service = models.ForeignKey(
        BusService, null=True, blank=True, on_delete=models.SET_NULL, related_name="announcements"
    )
    stop = models.ForeignKey(
        BusStop, null=True, blank=True, on_delete=models.SET_NULL, related_name="announcements"
    )
    published_at = models.DateTimeField(default=timezone.now)
    expires_at = models.DateTimeField(null=True, blank=True)
    is_published = models.BooleanField(default=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="created_smartbus_announcements",
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL,
        related_name="updated_smartbus_announcements",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "smartbus_announcements"
        ordering = ["-published_at", "-created_at"]
        verbose_name = "Announcement"
        verbose_name_plural = "Announcements"

    def clean(self):
        super().clean()
        if self.expires_at and self.published_at and self.expires_at <= self.published_at:
            raise ValidationError({"expires_at": "Expiry must be later than the publication date."})

    def __str__(self):
        return self.title


class Feedback(models.Model):
    STATUS_NEW = "new"
    STATUS_REVIEWED = "reviewed"
    STATUS_RESOLVED = "resolved"
    STATUS_CHOICES = [
        (STATUS_NEW, "New"),
        (STATUS_REVIEWED, "Reviewed"),
        (STATUS_RESOLVED, "Resolved"),
    ]

    name = models.CharField(max_length=120)
    email = models.EmailField(blank=True, default="")
    message = models.TextField()
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="feedback_entries",
    )
    status = models.CharField(max_length=16, choices=STATUS_CHOICES, default=STATUS_NEW)
    admin_notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "smartbus_feedback"
        ordering = ["-created_at", "-id"]
        verbose_name = "Passenger Feedback"
        verbose_name_plural = "Passenger Feedback"

    def __str__(self):
        return f"{self.name}: {self.message[:50]}"
