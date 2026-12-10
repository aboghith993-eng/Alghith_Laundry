"""تحديث أرقام هواتف الموظفين من ملف «ارقام الهواتف.xlsx».

يقرأ العمود «معرف المستخدم/الموظف» و«الاسم الرسمي» و«رقم الهاتف بالنظام»
و«رقم الهاتف بعد التصحيح»، ويستخدم الرقم المُصحَّح إن كان صالحاً وإلا رقم النظام.

الاستخدام:
    .venv\\Scripts\\python.exe import_employee_phones.py
    # للتطبيق على Supabase:
    $env:DATABASE_URL = "<رابط Supabase>"
    .venv\\Scripts\\python.exe import_employee_phones.py
    # لمعاينة التغييرات دون حفظ:
    .venv\\Scripts\\python.exe import_employee_phones.py --dry-run
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_XLSX = Path(r"D:\التطبيقات\صالون الحلاقة\ارقام الهواتف.xlsx")
REPORT_PATH = BASE_DIR / "phone_import_report.json"
HEADER_ROW = 3


def open_connection() -> tuple[Any, Any]:
    url = os.environ.get("DATABASE_URL", "").strip()
    if url:
        import psycopg
        from psycopg.rows import dict_row

        conn = psycopg.connect(url, row_factory=dict_row, sslmode="require", prepare_threshold=None)
        return conn, lambda sql: sql.replace("?", "%s")
    import sqlite3

    path = Path(os.environ.get("DATABASE_PATH", str(BASE_DIR / "instance" / "laundry.db")))
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    return conn, lambda sql: sql


def normalize_name(value: Any) -> str:
    text = re.sub(r"\s+", "", str(value or ""))
    for source, target in (("أ", "ا"), ("إ", "ا"), ("آ", "ا"), ("ة", "ه")):
        text = text.replace(source, target)
    return text


def valid_phone(value: Any) -> str:
    text = re.sub(r"[\s\-()]", "", str(value or "")).strip()
    return text if re.fullmatch(r"\d{9,15}", text) else ""


def read_rows(path: Path) -> list[dict[str, str]]:
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    sheet = workbook.worksheets[0]
    rows: list[dict[str, str]] = []
    for values in sheet.iter_rows(min_row=HEADER_ROW + 1, values_only=True):
        code = str(values[2]).strip() if len(values) > 2 and values[2] is not None else ""
        if not code or code == "None":
            continue
        system = valid_phone(values[6]) if len(values) > 6 else ""
        corrected = valid_phone(values[7]) if len(values) > 7 else ""
        rows.append({
            "code": code,
            "name": str(values[3] or "").strip() if len(values) > 3 else "",
            "phone": corrected or system,
        })
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", default=str(DEFAULT_XLSX), help="مسار ملف Excel")
    parser.add_argument("--dry-run", action="store_true", help="عرض التغييرات دون حفظها")
    args = parser.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

    source = Path(args.file)
    if not source.is_file():
        print(f"الملف غير موجود: {source}")
        return 1

    rows = read_rows(source)
    conn, translate = open_connection()
    employees = [
        dict(row)
        for row in conn.execute(translate("SELECT id, employee_code, name, phone FROM employees")).fetchall()
    ]
    by_code = {str(row["employee_code"]): row for row in employees}
    by_name: dict[str, list[dict[str, Any]]] = {}
    for row in employees:
        by_name.setdefault(normalize_name(row["name"]), []).append(row)

    updated: list[dict[str, str]] = []
    matched_by_name = 0
    skipped: list[dict[str, str]] = []
    for row in rows:
        if not row["phone"]:
            skipped.append({"code": row["code"], "reason": "لا يوجد رقم صالح"})
            continue
        target = by_code.get(row["code"])
        if target is None:
            candidates = by_name.get(normalize_name(row["name"]), [])
            if len(candidates) == 1:
                target = candidates[0]
                matched_by_name += 1
        if target is None:
            skipped.append({"code": row["code"], "reason": "الموظف غير موجود بقاعدة البيانات"})
            continue
        if str(target["phone"] or "") == row["phone"]:
            continue
        updated.append({
            "id": str(target["id"]),
            "code": row["code"],
            "db_code": str(target["employee_code"]),
            "old": str(target["phone"] or ""),
            "new": row["phone"],
        })
        if not args.dry_run:
            conn.execute(
                translate("UPDATE employees SET phone=? WHERE id=?"),
                (row["phone"], target["id"]),
            )

    if not args.dry_run:
        conn.commit()
    conn.close()

    report = {
        "source": str(source),
        "rows_in_file": len(rows),
        "database": "Supabase/Postgres" if os.environ.get("DATABASE_URL") else "SQLite محلي",
        "updated": len(updated),
        "matched_by_name": matched_by_name,
        "skipped": len(skipped),
        "changes": updated,
        "skipped_rows": skipped,
    }
    REPORT_PATH.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"صفوف الملف: {len(rows)} — تحديثات: {len(updated)} — تخطي: {len(skipped)}")
    print(f"التقرير: {REPORT_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
