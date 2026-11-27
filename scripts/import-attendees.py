import argparse
import json
import os
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

from openpyxl import load_workbook


def clean(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def name_key(value):
    normalized = unicodedata.normalize("NFKD", clean(value).casefold())
    return "".join(char for char in normalized if not unicodedata.combining(char))


def all_rows(sheet):
    rows = iter(sheet.iter_rows(min_row=4, values_only=True))
    headers = next(rows)
    for row in rows:
        yield dict(zip(headers, row))


def team_name(value):
    value = clean(value)
    return "" if value.casefold() in {"—", "–", "-", "n/a", "none", "unknown"} else value


def phone_key(value):
    digits = re.sub(r"\D", "", value)
    return digits.removeprefix("1") if len(digits) == 11 else digits


def convert(source):
    book = load_workbook(source, read_only=True, data_only=True)
    try:
        people = {}
        emails = defaultdict(set)
        names = defaultdict(set)
        for row in all_rows(book["Attendees"]):
            attendee_id = clean(row["Attendee ID"])
            if not attendee_id:
                continue
            full_name = clean(row["Contact: Full Name"])
            first, _, last = full_name.partition(" ")
            email = clean(row["Contact: Email"])
            mobile = clean(row["Contact: Mobile"])
            phone = clean(row["Contact: Phone"])
            if email:
                emails[email.casefold()].add(attendee_id)
            if full_name:
                names[name_key(full_name)].add(attendee_id)
            person = people.setdefault(attendee_id, {
                "id": attendee_id, "firstName": first, "lastName": last, "email": email,
                "phone": mobile or phone, "alternatePhone": "", "team": ""
            })
            person["firstName"] = person["firstName"] or first
            person["lastName"] = person["lastName"] or last
            person["email"] = person["email"] or email
            person["phone"] = person["phone"] or mobile or phone
            for alternate in (mobile, phone):
                if alternate and phone_key(alternate) != phone_key(person["phone"]):
                    person["alternatePhone"] = person["alternatePhone"] or alternate

        for sheet, column in [
            ("RealTrends Matches", "RealTrends team"),
            ("Confirmed Tom Ferry Clients", "RealTrends team"),
            ("Hitlist", "Team"),
        ]:
            if sheet not in book:
                continue
            for row in all_rows(book[sheet]):
                team = team_name(row.get(column))
                email = clean(row.get("Registration email")).casefold()
                ids = emails.get(email, set()) if email else set()
                if not ids:
                    ids = names.get(name_key(row.get("Attendee")), set())
                if team and len(ids) == 1:
                    person = people[next(iter(ids))]
                    person["team"] = person["team"] or team
        return list(people.values())
    finally:
        book.close()


def main():
    parser = argparse.ArgumentParser(description="Import the private EDGE registration workbook.")
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--output", type=Path, default=Path("private/attendees.json"))
    args = parser.parse_args()
    people = convert(args.workbook)
    if not people:
        parser.error("The workbook contained no attendee records.")
    args.output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        json.dump(people, output, ensure_ascii=False, separators=(",", ":"))
    args.output.chmod(0o600)
    print(f"Imported {len(people)} unique attendees, including {sum(bool(p['team']) for p in people)} team names.")


if __name__ == "__main__":
    main()
