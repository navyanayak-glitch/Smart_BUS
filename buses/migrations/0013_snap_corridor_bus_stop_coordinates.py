from decimal import Decimal
from django.db import migrations


UPDATED_COORDINATES = {
    # Exact NH-66 roadside bus stop coordinates from OpenStreetMap / Google Maps
    # (replacing village-centroid pins that sat inside side streets off NH-66).
    "ST10": (Decimal("13.550562"), Decimal("74.701596")),  # Thekkatte Bus Stop (NH-66)
    "ST12": (Decimal("13.496747"), Decimal("74.710160")),  # Saligrama Bus Stop (NH-66)
    "ST13": (Decimal("13.470185"), Decimal("74.713721")),  # Sasthan Bus Stop (NH-66)
    "ST15": (Decimal("13.402168"), Decimal("74.748970")),  # Uppur Bus Stop (NH-66)
}

PREVIOUS_COORDINATES = {
    "ST10": (Decimal("13.550400"), Decimal("74.700900")),
    "ST12": (Decimal("13.497800"), Decimal("74.711300")),
    "ST13": (Decimal("13.470600"), Decimal("74.714200")),
    "ST15": (Decimal("13.399000"), Decimal("74.749300")),
}


def apply_corridor_bus_stop_coordinates(apps, schema_editor):
    BusStop = apps.get_model("buses", "BusStop")
    for stop_id, (latitude, longitude) in UPDATED_COORDINATES.items():
        BusStop.objects.filter(pk=stop_id).update(latitude=latitude, longitude=longitude)


def revert_corridor_bus_stop_coordinates(apps, schema_editor):
    BusStop = apps.get_model("buses", "BusStop")
    for stop_id, (latitude, longitude) in PREVIOUS_COORDINATES.items():
        BusStop.objects.filter(pk=stop_id).update(latitude=latitude, longitude=longitude)


class Migration(migrations.Migration):

    dependencies = [
        ("buses", "0012_announcement_kannada_fields"),
    ]

    operations = [
        migrations.RunPython(
            apply_corridor_bus_stop_coordinates,
            revert_corridor_bus_stop_coordinates,
        ),
    ]
