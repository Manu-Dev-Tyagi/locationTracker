"""
Direct MongoDB import from customer_contact.xlsx.
Only imports rows that have BOTH lat/long already in the Excel.
Skips: no email, no lat/long, no street & no city.

Usage:
    pip install pandas openpyxl pymongo
    python3 import_to_mongo.py
"""

from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4
import os

import pandas as pd
from pymongo import MongoClient, UpdateOne


MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017")
MONGO_DB_NAME = os.getenv("MONGO_DB_NAME", "locationMaster")
MONGO_COLLECTION = os.getenv("MONGO_COLLECTION", "geocode_requests")
EXCEL_FILE = os.getenv("EXCEL_FILE", "customer_contact.xlsx")

REQUIRED_COLUMNS = {
    "Name",
    "Email",
    "Street",
    "City",
    "State / Province",
    "Zip / Postal code",
    "Latitude",
    "Longitude",
}


def resolve_excel_path():
    candidates = [
        Path(EXCEL_FILE),
        Path.cwd() / EXCEL_FILE,
        Path.cwd() / "customer_contact.xlsx",
        Path.cwd() / "node_modules" / "customer_contact.xlsx",
    ]

    for candidate in candidates:
        if candidate.exists():
            return candidate

    raise FileNotFoundError(
        "Excel file not found. Set EXCEL_FILE or place customer_contact.xlsx "
        "in the project root."
    )


def clean_str(value):
    return str(value).strip() if pd.notna(value) else ""


def clean_zip(value):
    try:
        return str(int(value)) if pd.notna(value) else ""
    except (ValueError, TypeError):
        return str(value).strip() if pd.notna(value) else ""


def validate_columns(df):
    missing = sorted(REQUIRED_COLUMNS - set(df.columns))
    if missing:
        raise ValueError(f"Missing required Excel columns: {', '.join(missing)}")


def build_ops(df):
    ops = []
    stats = {
        "imported": 0,
        "skipped_no_email": 0,
        "skipped_no_latlong": 0,
        "skipped_no_location": 0,
    }

    for _, row in df.iterrows():
        if pd.isna(row["Email"]) or str(row["Email"]).strip() == "":
            stats["skipped_no_email"] += 1
            continue

        if pd.isna(row["Latitude"]) or pd.isna(row["Longitude"]):
            stats["skipped_no_latlong"] += 1
            continue

        street = clean_str(row["Street"])
        city = clean_str(row["City"])

        if not street and not city:
            stats["skipped_no_location"] += 1
            continue

        email = str(row["Email"]).strip().lower()
        state = clean_str(row["State / Province"])
        zip_code = clean_zip(row["Zip / Postal code"])

        ops.append(
            UpdateOne(
                {
                    "email": email,
                    "street": street,
                    "city": city,
                    "state": state,
                    "zip": zip_code,
                },
                {
                    "$set": {
                        "name": clean_str(row["Name"]),
                        "email": email,
                        "street": street,
                        "city": city,
                        "state": state,
                        "zip": zip_code,
                        "country": "USA",
                        "status": "Found",
                        "latitude": float(row["Latitude"]),
                        "longitude": float(row["Longitude"]),
                        "display_name": None,
                        "type": None,
                        "source": "excel_import",
                        "query_used": None,
                        "created_at": datetime.now(timezone.utc),
                    },
                    "$setOnInsert": {"request_id": str(uuid4())},
                },
                upsert=True,
            )
        )
        stats["imported"] += 1

    return ops, stats


def main():
    excel_path = resolve_excel_path()

    print(f"Reading {excel_path} ...")
    df = pd.read_excel(excel_path)
    validate_columns(df)
    print(f"Loaded {len(df):,} rows\n")

    ops, stats = build_ops(df)

    print("=== Pre-import summary ===")
    print(f"  To import (has email + lat/long): {stats['imported']:,}")
    print(f"  Skipped - no email              : {stats['skipped_no_email']:,}")
    print(f"  Skipped - no lat/long           : {stats['skipped_no_latlong']:,}")
    print(f"  Skipped - no street & no city   : {stats['skipped_no_location']:,}")
    print()

    if not ops:
        print("Nothing to import.")
        return

    print(f"Connecting to MongoDB at {MONGO_URI} ...")
    client = MongoClient(MONGO_URI)
    collection = client[MONGO_DB_NAME][MONGO_COLLECTION]

    collection.create_index(
        [("email", 1), ("street", 1), ("city", 1), ("state", 1), ("zip", 1)],
        unique=True,
        name="unique_user_location",
    )
    collection.create_index([("email", 1)], name="idx_email")
    collection.create_index([("latitude", 1), ("longitude", 1)], name="idx_lat_lon")
    collection.create_index([("created_at", 1)], name="idx_created_at")

    print("Running bulk upsert ...")
    result = collection.bulk_write(ops, ordered=False)

    print()
    print("=== Import complete ===")
    print(f"  Inserted (new docs) : {result.upserted_count:,}")
    print(f"  Updated (existing)  : {result.modified_count:,}")
    print(f"  Total in DB now     : {collection.count_documents({}):,}")


if __name__ == "__main__":
    main()
