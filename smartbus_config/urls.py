"""
URL configuration for smartbus_config project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/6.1/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
import mimetypes
from pathlib import Path
from django.conf import settings
from django.contrib import admin
from django.http import FileResponse, Http404, JsonResponse
from django.urls import path
from buses import views as bus_views, favorite_views
from buses import auth_views, admin_api


def _serve_frontend_file(rel_path):
    target = (Path(settings.BASE_DIR) / rel_path).resolve()
    base = Path(settings.BASE_DIR).resolve()
    if not str(target).startswith(str(base)) or not target.is_file():
        raise Http404("File not found")
    content_type, _ = mimetypes.guess_type(str(target))
    if target.suffix == ".svg":
        content_type = "image/svg+xml"
    return FileResponse(open(target, "rb"), content_type=content_type or "application/octet-stream")


def frontend_home(request):
    return _serve_frontend_file("index.html")


def frontend_page(request, page_name):
    if page_name not in {"index.html", "route-map.html", "admin.html", "favicon.svg"}:
        raise Http404("Page not found")
    return _serve_frontend_file(page_name)


def frontend_asset(request, folder, filename):
    if folder not in {"css", "js"}:
        raise Http404("Asset not found")
    return _serve_frontend_file(f"{folder}/{filename}")


def api_root(request):
    return JsonResponse({
        "app": "SmartBus API",
        "status": "running",
        "endpoints": {
            "auth_status": "/api/auth/status/",
            "stops": "/api/stops/",
            "popular_routes": "/api/routes/popular/",
            "journeys": "/api/journeys/",
            "user_login": "/auth/user/login/",
            "user_register": "/auth/user/register/",
            "admin_login": "/auth/admin/login/",
            "django_admin": "/admin/",
        },
    })


urlpatterns = [
    path('', frontend_home, name='smartbus-home'),
    path('api/', api_root, name='smartbus-api-root'),
    path('admin/', admin.site.urls),
    path('auth/admin/login/', auth_views.admin_login, name='smartbus-admin-login'),
    path('auth/admin/dashboard/', auth_views.admin_dashboard, name='smartbus-admin-dashboard'),
    path('auth/admin/feedback/<int:feedback_id>/status/', auth_views.admin_feedback_status, name='smartbus-admin-feedback-status'),
    path('auth/user/login/', auth_views.user_login, name='smartbus-user-login'),
    path('auth/user/register/', auth_views.register, name='smartbus-user-register'),
    path('auth/user/home/', auth_views.user_home, name='smartbus-user-home'),
    path('auth/logout/', auth_views.logout_view, name='smartbus-logout'),
    path('api/admin/services/', admin_api.admin_services, name='api-admin-services'),
    path('api/admin/services/<str:service_id>/', admin_api.admin_service_detail, name='api-admin-service-detail'),
    path('api/admin/stops/', admin_api.admin_stops, name='api-admin-stops'),
    path('api/admin/stops/<str:stop_id>/', admin_api.admin_stop_detail, name='api-admin-stop-detail'),
    path('api/admin/timings/', admin_api.admin_timings, name='api-admin-timings'),
    path('api/admin/timings/<str:timing_key>/', admin_api.admin_timing_detail, name='api-admin-timing-detail'),
    path('api/stops/', bus_views.stops, name='api-stops'),
    path('api/stops/<str:stop_id>/info/', bus_views.stop_information, name='api-stop-information'),
    path('api/csrf/', bus_views.api_csrf_token, name='api-csrf-token'),
    path('api/auth/status/', auth_views.auth_status, name='api-auth-status'),
    path('api/announcements/', auth_views.announcements_list, name='api-announcements'),
    path('api/feedback/', auth_views.submit_feedback, name='api-submit-feedback'),
    path('api/maps/config/', bus_views.google_maps_config, name='api-google-maps-config'),
    path('api/maps/route/', bus_views.google_route, name='api-google-route'),
    path('api/maps/live/', bus_views.live_bus_status, name='api-live-bus-status'),
    path('api/stops/nearby/route/', bus_views.nearby_walk_route, name='api-nearby-walk-route'),
    path('api/stops/nearby/', bus_views.nearby_stops, name='api-nearby-stops'),
    path('api/buses/', bus_views.buses, name='api-buses'),
    path('api/buses/<str:service_id>/stops/', bus_views.bus_stops, name='api-bus-stops'),
    path('api/buses/<str:service_id>/route/', bus_views.bus_route, name='api-bus-route'),
    path('api/journeys/', bus_views.journeys, name='api-journeys'),
    path('api/favorites/', favorite_views.favorites, name='api-favorites'),
    path('api/favorites/toggle/', favorite_views.toggle_favorite, name='api-favorite-toggle'),
    path('api/departures/', bus_views.departures, name='api-departures'),
    path('api/routes/popular/', bus_views.popular_routes, name='api-popular-routes'),
    path('api/routes/<str:route_id>/', bus_views.popular_route_detail, name='api-route-detail'),
    path('favicon.ico', lambda request: _serve_frontend_file("favicon.svg")),
    path('<str:page_name>', frontend_page, name='smartbus-frontend-page'),
    path('<str:folder>/<path:filename>', frontend_asset, name='smartbus-frontend-asset'),
]
