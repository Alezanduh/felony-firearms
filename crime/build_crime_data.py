"""Build the map's data files from Detroit's RMS Crime Incidents CSV.

    python build_crime_data.py              downloads the CSV (about 350 MB), then builds
    python build_crime_data.py rms.csv      builds from a CSV you already have

Sources: https://detroitdata.org/dataset/rms-crime-incidents
         https://detroitdata.org/dataset/current-city-of-detroit-neighborhoods
Needs pandas. Writes data/meta.js, data/hoods.js and one data/<year>.js per year.
"""

import base64
import json
import sys
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd

CSV_URL = "https://data.detroitmi.gov/api/download/v1/items/8e532daeec1149879bd5e67fdd9c8be0/csv?layers=0"
# The query API, not the file download: the download is in state plane feet rather than longitude/latitude.
HOODS_URL = ("https://services2.arcgis.com/qvkbeam7Wirps6zC/arcgis/rest/services/Current_City_of_Detroit_Neighborhoods/"
             "FeatureServer/0/query?where=1%3D1&outFields=nhood_name&outSR=4326&geometryPrecision=5&f=geojson")
FIRST_YEAR, LAST_YEAR = 2017, 2026
NO_HOOD = 255
MILES_PER_DEGREE = 69.055
OUT = Path(__file__).parent / "data"
SAME_INCIDENT = 0x80

COLUMNS = [
    "report_number", "nearest_intersection", "neighborhood", "police_precinct",
    "offense_category", "offense_description", "charge_description", "case_status",
    "incident_occurred_at", "incident_year", "longitude", "latitude",
]


def most_common(frame, column):
    counts = frame.dropna(subset=[column]).groupby(["loc", column]).size()
    top = counts.sort_values(ascending=False).reset_index().drop_duplicates("loc")
    return top.set_index("loc")[column]


def square_miles(rings):
    """Area of one polygon: outer ring minus holes, on a local flat projection."""
    areas = []
    for ring in rings:
        lon, lat = np.array(ring).T[:2]
        x = lon * MILES_PER_DEGREE * np.cos(np.radians(lat.mean()))
        y = lat * MILES_PER_DEGREE
        areas.append(abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))) / 2)
    return areas[0] - sum(areas[1:])


def build_hoods():
    """Neighborhood outlines with their areas, in the order records refer to them."""
    with urllib.request.urlopen(HOODS_URL) as response:
        source = json.load(response)
    features = []
    for feature in source["features"]:
        geometry = feature["geometry"]
        polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
        polygons = [[[[round(x, 5), round(y, 5)] for x, y, *_ in ring] for ring in rings] for rings in polygons]
        features.append({
            "type": "Feature",
            "properties": {
                "name": " ".join(feature["properties"]["nhood_name"].split()),
                "sqmi": round(float(sum(square_miles(rings) for rings in polygons)), 3),
            },
            "geometry": {"type": "MultiPolygon", "coordinates": polygons},
        })
    features.sort(key=lambda f: f["properties"]["name"])
    for index, feature in enumerate(features):
        feature["properties"]["i"] = index
    assert len(features) < NO_HOOD
    total = sum(f["properties"]["sqmi"] for f in features)
    assert 130 < total < 150, f"neighborhoods add up to {total} square miles; Detroit is about 139"
    print(f"{len(features)} neighborhoods, {total:.1f} square miles")
    return features


def main():
    if len(sys.argv) > 1:
        source = sys.argv[1]
    else:
        source = Path(tempfile.mkdtemp()) / "rms.csv"
        print("Downloading", CSV_URL)
        urllib.request.urlretrieve(CSV_URL, source)

    df = pd.read_csv(source, usecols=COLUMNS, dtype=str, encoding="utf-8-sig")
    df = df[df.incident_year.astype(int).between(FIRST_YEAR, LAST_YEAR)]
    in_range = len(df)
    df = df[df.case_status != "UNFOUNDED"]
    unfounded = in_range - len(df)
    df = df.dropna(subset=["longitude", "latitude"]).copy()
    unmapped = in_range - unfounded - len(df)

    for column in ["offense_category", "offense_description", "charge_description", "case_status",
                   "nearest_intersection", "neighborhood"]:
        df[column] = df[column].str.strip().str.replace(r"\s+", " ", regex=True)

    when = pd.to_datetime(df.incident_occurred_at, format="ISO8601", utc=True).dt.tz_convert("America/Detroit")
    when = when.dt.tz_localize(None)
    df["year"] = when.dt.year
    year_start = pd.to_datetime(df.year.astype(str) + "-01-01")
    df["minute"] = ((when - year_start).dt.total_seconds() // 60).astype("uint32")
    updated = when.max().strftime("%Y-%m-%d")

    df["lon"] = df.longitude.astype(float).round(5)
    df["lat"] = df.latitude.astype(float).round(5)
    df["loc"] = df.groupby(["lon", "lat"]).ngroup()
    places = df.groupby("loc")[["lon", "lat"]].first()
    places["name"] = most_common(df, "nearest_intersection")
    places["hood"] = most_common(df, "neighborhood")
    places = places.fillna("")

    categories = sorted(df.offense_category.unique())
    descriptions = sorted(set(df.offense_description) | set(df.charge_description))
    statuses = sorted(df.case_status.unique())
    assert len(places) < 2**16 and len(descriptions) < 2**16 and len(statuses) < SAME_INCIDENT

    df["cat"] = df.offense_category.map({v: i for i, v in enumerate(categories)})
    df["desc"] = df.offense_description.map({v: i for i, v in enumerate(descriptions)})
    df["charge"] = df.charge_description.map({v: i for i, v in enumerate(descriptions)})
    df["status"] = df.case_status.map({v: i for i, v in enumerate(statuses)})

    hoods = build_hoods()
    hood_index = {f["properties"]["name"]: f["properties"]["i"] for f in hoods}
    unknown = set(df.neighborhood.dropna()) - set(hood_index)
    if unknown:
        print("neighborhoods without an outline:", sorted(unknown))
    df["hood"] = df.neighborhood.map(hood_index).fillna(NO_HOOD).astype("uint8")

    OUT.mkdir(exist_ok=True)
    collection = {"type": "FeatureCollection", "features": hoods}
    (OUT / "hoods.js").write_text("window.CRIME_HOODS=" + json.dumps(collection, separators=(",", ":")) + ";\n")
    years = {}
    for year, rows in df.groupby("year"):
        if not FIRST_YEAR <= year <= LAST_YEAR:
            continue
        # Grouped by place, newest first, so one incident's offenses sit together.
        rows = rows.sort_values(["loc", "minute", "report_number", "cat"], ascending=[True, False, True, True])
        same = (rows.report_number == rows.report_number.shift()) & (rows["loc"] == rows["loc"].shift())
        status = rows.status.to_numpy("uint8") | np.where(same, SAME_INCIDENT, 0).astype("uint8")
        blob = b"".join([
            rows.minute.to_numpy("<u4").tobytes(),
            rows["loc"].to_numpy("<u2").tobytes(),
            rows.desc.to_numpy("<u2").tobytes(),
            rows.charge.to_numpy("<u2").tobytes(),
            rows.cat.to_numpy("uint8").tobytes(),
            status.tobytes(),
            rows.hood.to_numpy("uint8").tobytes(),
        ])
        years[int(year)] = len(rows)
        (OUT / f"{year}.js").write_text(f'CRIME_YEAR({year},"{base64.b64encode(blob).decode()}");\n')

    meta = {
        "updated": updated,
        "years": years,
        "categories": categories,
        "descriptions": descriptions,
        "statuses": statuses,
        "places": places[["lon", "lat", "name", "hood"]].values.tolist(),
        "omitted": {"unfounded": unfounded, "unmapped": unmapped},
    }
    (OUT / "meta.js").write_text("window.CRIME_META=" + json.dumps(meta, separators=(",", ":")) + ";\n")
    print(f"{sum(years.values()):,} offenses at {len(places):,} places, through {updated}")
    print("left out:", meta["omitted"])


if __name__ == "__main__":
    main()
