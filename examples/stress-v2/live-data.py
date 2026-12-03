#!/usr/bin/env python3
"""Keep the torture playlist's live data changing while it plays.

  live-data.py <content-dir> [every-seconds, default 20]

Writes a new snapshot of each source in data-sources.json (weather, news, rooms, prices) to <content-dir>/data/<id>.json,
where the player reads static content's data once a minute, so every spot bound to one plays new values each loop: the
temperature and the weather code (clear, rain, snow, storm, which the weather template draws), the headlines, the
bookings around now, and the prices. Standard library only, so it runs on a Pi, the N100 rig, the MeLE or a Mac.
"""
import json, os, sys, time
from datetime import datetime, timedelta, timezone

HEADLINES = [
    ("Night market returns to Pier 9 with forty stalls", "Organisers expect record crowds for the first weekend, with late-night food and live music."),
    ("River path reopens after a summer of repairs", "The 4-mile loop now has lighting from the old mill to the harbour steps."),
    ("City council approves new tram stop at Market Square", "Construction starts in spring; buses will divert along Ferry Road for six weeks."),
    ("Local bakery wins regional sourdough prize", "The judges praised its rye and its 48-hour fermentation."),
    ("Harbour lights festival moves to the waterfront", "Twelve installations will light the quay from dusk until 11 pm."),
    ("Library extends opening hours through the winter", "All branches open until 9 pm on weekdays from next Monday."),
    ("Stadium sells out for Saturday's derby", "Extra trains run from Central from 5 pm; the last leaves at 11:40."),
    ("New cycle lanes link the university and downtown", "Protected lanes now run the full length of College Avenue."),
    ("Farmers report a bumper apple harvest", "Orchards around the valley expect prices to fall through November."),
    ("Museum unveils restored 19th-century ferry", "The steam ferry goes on show in the east gallery from Friday."),
    ("Snow expected in the hills by Thursday", "Forecasters advise drivers on the pass to carry chains."),
    ("Riverside warehouse marks its 200th day open", "The co-op now supplies more than sixty local restaurants."),
]
PRICES = [("Honeycrisp apples", "Valley orchards", 2.49, "New"), ("Heirloom tomatoes", "Mixed colours", 3.99, ""),
          ("Wild salmon", "Line caught, per fillet", 12.5, "Popular"), ("Sourdough loaf", "Baked this morning", 6.0, ""),
          ("Mushroom mix", "Oyster, shiitake, chestnut", 7.25, "Vegan"), ("Aged cheddar", "18 months, per wedge", 8.75, ""),
          ("Chili oil", "House made, 250 mL", 9.0, "Spicy"), ("Pears", "Bartlett and Bosc", 2.29, ""),
          ("Free-range eggs", "Dozen, large", 5.49, ""), ("Pumpkin", "Each, carving size", 4.0, "Limited"),
          ("Oat milk", "Per litre", 3.49, "Vegan"), ("Cold brew", "Per bottle", 4.25, "Popular")]
ROOMS = ["Design review", "Quarterly planning", "Candidate interviews", "Vendor demo", "Sprint retrospective", "All hands rehearsal"]
CODES = [0, 2, 3, 61, 63, 71, 73, 95]


def data(n, now):
    iso = lambda t: t.isoformat(timespec="seconds")
    midnight = int(now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    days = [midnight + 86400 * i for i in range(4)]
    weather = {
        "timezone": "America/New_York",
        "current": {"temperature_2m": 40 + (n * 3) % 35, "weather_code": CODES[n % len(CODES)], "is_day": int(n % 3 != 0),
                    "wind_speed_10m": 4 + n % 18, "relative_humidity_2m": 40 + (n * 7) % 55},
        "daily": {"time": days, "temperature_2m_max": [60 + (n + i * 5) % 25 for i in range(4)],
                  "temperature_2m_min": [35 + (n + i * 3) % 20 for i in range(4)],
                  "weather_code": [CODES[(n + i) % len(CODES)] for i in range(4)],
                  "sunrise": [d + 7 * 3600 for d in days], "sunset": [d + 17 * 3600 + 1800 for d in days]},
    }
    news = {"title": "Stress v2 wire", "language": "en",
            "items": [{"title": t, "summary": s, "source": "Stress v2 wire", "published": iso(now - timedelta(minutes=7 * i + n % 7))}
                      for i, (t, s) in enumerate(HEADLINES[n % len(HEADLINES):] + HEADLINES[:n % len(HEADLINES)])]}
    rooms = {"events": [{"title": ROOMS[(n + i) % len(ROOMS)], "start": iso(now + timedelta(minutes=50 * i - 30)),
                         "end": iso(now + timedelta(minutes=50 * i + 10)), "allDay": False, "location": "Harbour Room",
                         "organizer": ["Ana", "Sam", "Priya", "Jo"][i % 4]} for i in range(6)]}
    prices = {"items": [{"name": name, "description": desc, "price": f"${p + ((n + i) % 5 - 2) * 0.1:.2f}", "tag": tag}
                        for i, (name, desc, p, tag) in enumerate(PRICES)]}
    return {"weather": weather, "news": news, "rooms": rooms, "prices": prices}


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    out = os.path.join(sys.argv[1], "data")
    every = float(sys.argv[2]) if len(sys.argv) > 2 else 20
    os.makedirs(out, exist_ok=True)
    n = 0
    while True:
        now = datetime.now(timezone.utc).replace(microsecond=0)
        for id, value in data(n, now).items():
            snap = {"id": id, "version": int(time.time() * 1000), "fetchedAt": now.isoformat().replace("+00:00", "Z"),
                    "checkedAt": now.isoformat().replace("+00:00", "Z"), "data": value}
            tmp = os.path.join(out, f".{id}.json")
            with open(tmp, "w") as fh:
                json.dump(snap, fh)
            os.replace(tmp, os.path.join(out, f"{id}.json"))
        n += 1
        time.sleep(every)


if __name__ == "__main__":
    main()
