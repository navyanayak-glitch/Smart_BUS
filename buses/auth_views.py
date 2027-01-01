from django.conf import settings
from django.contrib import messages
from django.contrib.auth import authenticate, get_user_model, login, logout
from django.contrib.auth.decorators import login_required
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db.models import Q
from django.http import HttpResponseForbidden, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.decorators.http import require_GET, require_POST

from .forms import LoginForm, RegistrationForm
from .models import Announcement, BusService, BusStop, Feedback, ServiceStopTiming

User = get_user_model()


def _login_user(request, admin_only=False):
    form = LoginForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        identity = form.cleaned_data["identity"].strip()
        if "@" in identity:
            account = User.objects.filter(email__iexact=identity).first()
        else:
            account = User.objects.filter(username__iexact=identity).first()
        username = account.get_username() if account else identity
        user = authenticate(request, username=username, password=form.cleaned_data["password"])
        if user and not user.is_active:
            messages.error(request, "This account is inactive.")
        elif user and admin_only and not user.is_staff:
            messages.error(request, "This is a passenger account. Please use User Login instead.")
        elif user and not admin_only and user.is_staff:
            messages.error(request, "This is an administrator account. Please use Admin Login instead.")
        elif user:
            login(request, user)
            if admin_only:
                return redirect("smartbus-admin-dashboard")
            return redirect("smartbus-user-home")
        else:
            messages.error(request, "Invalid username/email or password. Please try again.")
    return form


def admin_login(request):
    if request.user.is_authenticated:
        if request.user.is_staff:
            return redirect("smartbus-admin-dashboard")
        return HttpResponseForbidden("Passenger accounts cannot use administrator sign-in.")
    form = _login_user(request, admin_only=True)
    if not hasattr(form, "fields"):
        return form
    return render(request, "buses/auth/admin_login.html", {"form": form})


def user_login(request):
    if request.user.is_authenticated:
        if request.user.is_staff:
            return redirect("smartbus-admin-dashboard")
        return redirect("smartbus-user-home")
    form = _login_user(request)
    if not hasattr(form, "fields"):
        return form
    return render(request, "buses/auth/user_login.html", {"form": form})


def register(request):
    if request.user.is_authenticated:
        return redirect("smartbus-admin-dashboard" if request.user.is_staff else "smartbus-user-home")
    form = RegistrationForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        user = form.save()
        login(request, user, backend="django.contrib.auth.backends.ModelBackend")
        return redirect("smartbus-user-home")
    return render(request, "buses/auth/register.html", {"form": form})


def _active_announcements(limit=20):
    now = timezone.now()
    return list(
        Announcement.objects.filter(
            is_published=True,
            published_at__lte=now,
        )
        .filter(Q(expires_at__isnull=True) | Q(expires_at__gt=now))
        .select_related("service", "stop")[:limit]
    )


@login_required(login_url="smartbus-user-login")
def user_home(request):
    if request.user.is_staff:
        return redirect("smartbus-admin-dashboard")
    announcements = _active_announcements()
    return render(request, "buses/auth/user_home.html", {
        "planner_url": settings.SMARTBUS_FRONTEND_URL,
        "announcements": announcements,
    })


@login_required(login_url="smartbus-admin-login")
def admin_dashboard(request):
    if not request.user.is_staff:
        return HttpResponseForbidden("Administrator access is required.")
    feedback_qs = Feedback.objects.select_related("user").all()
    return render(request, "buses/auth/admin_dashboard.html", {
        "service_count": BusService.objects.count(),
        "stop_count": BusStop.objects.count(),
        "timing_count": ServiceStopTiming.objects.count(),
        "announcement_count": Announcement.objects.count(),
        "feedback_count": feedback_qs.count(),
        "new_feedback_count": feedback_qs.filter(status=Feedback.STATUS_NEW).count(),
        "feedback_list": list(feedback_qs[:50]),
        "admin_url": reverse("admin:index"),
    })


@login_required(login_url="smartbus-admin-login")
@require_POST
def admin_feedback_status(request, feedback_id):
    if not request.user.is_staff:
        return HttpResponseForbidden("Administrator access is required.")
    item = get_object_or_404(Feedback, pk=feedback_id)
    action = request.POST.get("status", "").strip()
    if action == "delete":
        item.delete()
    elif action in {Feedback.STATUS_NEW, Feedback.STATUS_REVIEWED, Feedback.STATUS_RESOLVED}:
        item.status = action
        item.save(update_fields=["status", "updated_at"])
    return redirect(f"{reverse('smartbus-admin-dashboard')}#feedback-inbox")


@require_POST
def logout_view(request):
    logout(request)
    next_url = request.POST.get("next") or ""
    if next_url == "frontend":
        return redirect(settings.SMARTBUS_FRONTEND_URL)
    return redirect("smartbus-user-login")


def auth_status(request):
    """Return current session auth state and live registered passenger count."""
    user = request.user
    is_auth = bool(user.is_authenticated)
    response = JsonResponse({
        "authenticated": is_auth,
        "username": user.get_username() if is_auth else "",
        "firstName": user.first_name if is_auth else "",
        "fullName": user.get_full_name().strip() if is_auth else "",
        "isStaff": bool(is_auth and user.is_staff),
        "totalUsers": User.objects.filter(is_staff=False).count(),
    })
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response


@require_GET
def announcements_list(request):
    """Return active published announcements for both guest and signed-in passenger views."""
    important_types = {
        Announcement.IMPORTANT_ALERT,
        Announcement.BUS_CANCELLATION,
        Announcement.BUS_STOP_CLOSURE,
    }
    items = []
    for item in _active_announcements():
        local_pub = timezone.localtime(item.published_at)
        items.append({
            "id": item.pk,
            "title": item.title,
            "description": item.description,
            "titleKn": item.title_kn,
            "descriptionKn": item.description_kn,
            "announcementType": item.announcement_type,
            "announcementTypeDisplay": item.get_announcement_type_display(),
            "isImportant": item.announcement_type in important_types,
            "serviceName": item.service.service_name if item.service else "",
            "serviceId": item.service.service_id if item.service else "",
            "serviceRoute": item.service.route if item.service else "",
            "stopName": item.stop.stop_name if item.stop else "",
            "stopId": item.stop.stop_id if item.stop else "",
            "publishedAt": item.published_at.isoformat(),
            "publishedAtDisplay": local_pub.strftime("%b %d, %Y, %I:%M %p").replace(" 0", " "),
        })
    response = JsonResponse({"announcements": items})
    response["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response


@require_POST
def submit_feedback(request):
    """Store route/stop feedback from visitors or passengers so admins receive it immediately."""
    name = request.POST.get("name", "").strip()
    email = request.POST.get("email", "").strip()
    message = request.POST.get("message", "").strip()
    if not name or not message:
        return JsonResponse({"detail": "Please enter both your name and feedback message."}, status=400)
    if len(name) > 120:
        return JsonResponse({"detail": "Name must be 120 characters or fewer."}, status=400)
    if len(message) > 2000:
        return JsonResponse({"detail": "Feedback message must be 2000 characters or fewer."}, status=400)
    if email:
        try:
            validate_email(email)
        except ValidationError:
            return JsonResponse({"detail": "Please enter a valid email address."}, status=400)
    item = Feedback.objects.create(
        name=name,
        email=email,
        message=message,
        user=request.user if request.user.is_authenticated else None,
    )
    return JsonResponse({
        "id": item.pk,
        "status": item.status,
        "message": "Feedback received by SmartBus admin.",
        "createdAt": item.created_at.isoformat(),
    }, status=201)
