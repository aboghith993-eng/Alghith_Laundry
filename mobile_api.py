"""واجهة JSON لتطبيق الجوال (Flutter) — نفس بيانات تطبيق الويب بلا اختلاف.

المبدأ: تطبيق الجوال يعرض نفس الشاشات ونفس البيانات ونفس قواعد العمل في
تطبيق الويب (`app.py`). لذلك تعتمد كل نقاط النهاية هنا على الدوال نفسها
(`order_query`, `order_items`, `employee_cycle`, `employee_shift_warnings`)،
ولا توجد نسخة ثانية من قواعد البيانات أو الحسابات.

- تسجيل الدخول برموز موقّعة (itsdangerous) مع رمز تحديث.
- لقطة كاملة للبيانات (Snapshot) للعمل دون اتصال.
- مزامنة الطلبات المُنشأة محلياً (idempotent عبر client_uuid).
- اعتماد/رفض الطلبات وتسجيل التسليم من الجوال.

جميع النقاط تعيد JSON، وتتجاوز حماية CSRF الخاصة بالنماذج، وتسمح بـ CORS
لأصل تطبيق الجوال (Android/WebView أو https://localhost).
"""

from __future__ import annotations

import os
import re
import secrets
import sqlite3
from datetime import date, datetime, timedelta, timezone
from functools import wraps
from typing import Any, Callable

import psycopg
from flask import Blueprint, current_app, g, jsonify, request
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash

bp = Blueprint("mobile_api", __name__)

ACCESS_TOKEN_HOURS = int(os.environ.get("MOBILE_ACCESS_TOKEN_HOURS", "72"))
REFRESH_TOKEN_DAYS = int(os.environ.get("MOBILE_REFRESH_TOKEN_DAYS", "60"))

ALLOWED_ORIGINS = {
    "https://localhost",
    "capacitor://localhost",
    "http://localhost",
    "https://localhost:443",
}

ROLES = ("super_admin", "admin", "contractor", "supervisor")

ROLE_LABELS = {
    "super_admin": "المدير العام",
    "admin": "مدير النظام",
    "contractor": "متعهد المغسلة",
    "supervisor": "مشرف السكن",
}

#: تحويل الأرقام العربية/الفارسية إلى أرقام لاتينية لمطابقة أكواد الموظفين.
_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def _normalize_code(value: Any) -> str:
    return str(value or "").translate(_ARABIC_DIGITS).strip()


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="laundry-mobile-v1")


def _make_tokens(user: Any) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    access = _serializer().dumps(
        {
            "sub": int(user["id"]),
            "username": user["username"],
            "role": user["role"],
            "kind": "access",
        }
    )
    refresh = _serializer().dumps(
        {"sub": int(user["id"]), "username": user["username"], "kind": "refresh"}
    )
    return {
        "access_token": access,
        "refresh_token": refresh,
        "token_type": "Bearer",
        "expires_in": ACCESS_TOKEN_HOURS * 3600,
        "issued_at": now.isoformat(timespec="seconds"),
    }


def _row_value(row: Any, key: str, default: Any = None) -> Any:
    try:
        value = row[key]
    except (KeyError, IndexError, TypeError):
        return default
    return default if value is None else value


def _user_public(user: Any) -> dict[str, Any]:
    company_id = _row_value(user, "company_id")
    system_admin = _row_value(user, "system_admin", 0)
    try:
        system_admin = bool(int(system_admin))
    except Exception:
        system_admin = False
    return {
        "id": int(user["id"]),
        "username": user["username"],
        "full_name": user["full_name"],
        "role": user["role"],
        "role_label": ROLE_LABELS.get(user["role"], user["role"]),
        "company_id": int(company_id) if company_id else None,
        "system_admin": system_admin,
    }


def _company_public(row: Any) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "code": row["code"],
        "name": row["name"],
        "active": bool(row["active"]),
    }


def _company_counts(company_id: int) -> dict[str, int]:
    from app import get_db

    db = get_db()
    def total(sql: str) -> int:
        row = db.execute(sql, (company_id,)).fetchone()
        return int(row["total"] or 0) if row else 0

    return {
        "employees": total("SELECT COUNT(*) AS total FROM employees WHERE company_id=? AND active=1"),
        "users": total("SELECT COUNT(*) AS total FROM users WHERE company_id=?"),
        "orders": total("SELECT COUNT(*) AS total FROM laundry_orders WHERE company_id=?"),
    }


@bp.after_app_request
def _cors(response: Any) -> Any:
    if request.path.startswith("/api/"):
        origin = request.headers.get("Origin", "")
        if origin in ALLOWED_ORIGINS:
            response.headers["Access-Control-Allow-Origin"] = origin
        elif origin:
            response.headers["Access-Control-Allow-Origin"] = origin
        else:
            response.headers["Access-Control-Allow-Origin"] = "*"
        response.headers["Vary"] = "Origin"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
        response.headers["Access-Control-Max-Age"] = "86400"
    return response


def _json_error(message: str, status: int = 400) -> Any:
    return jsonify({"ok": False, "error": message}), status

def _api_is_system_admin(user: Any) -> bool:
    if not user:
        return False
    try:
        if _row_value(user, "system_admin"):
            return True
    except Exception:
        pass
    return _row_value(user, "role") == "super_admin"





def _token_user() -> Any | None:
    header = request.headers.get("Authorization", "")
    if not header.lower().startswith("bearer "):
        return None
    token = header[7:].strip()
    try:
        data = _serializer().loads(token, max_age=ACCESS_TOKEN_HOURS * 3600)
    except (BadSignature, SignatureExpired):
        return None
    if data.get("kind") != "access":
        return None
    from app import get_db  # imported lazily to avoid circular import

    user = get_db().execute(
        "SELECT id,username,full_name,role,active,company_id,system_admin FROM users WHERE id=?", (data.get("sub"),)
    ).fetchone()
    if not user or not user["active"]:
        return None
    return user


def _scope_api_company(user: Any) -> Any:
    """يضبط نطاق الشركة لحساب المستخدم ويعيد صفّ الشركة (None للمدير العام)."""
    from app import get_db, set_company_scope

    if user["role"] == "super_admin":
        set_company_scope(None)
        return None
    company = get_db().execute(
        "SELECT id,name,code,active FROM companies WHERE id=?", (user["company_id"],)
    ).fetchone()
    set_company_scope(user["company_id"])
    return company


def api_login_required(view: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(view)
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        user = _token_user()
        if user is None:
            return _json_error("انتهت الجلسة أو الرمز غير صالح. سجّل الدخول مجدداً.", 401)
        company = _scope_api_company(user)
        if user["role"] != "super_admin" and (not company or not company["active"]):
            return _json_error("الشركة المرتبطة بهذا الحساب غير مفعّلة. راجع المدير العام.", 403)
        g.api_user = user
        g.api_company = company
        return view(*args, **kwargs)

    return wrapped


def api_company_required(view: Callable[..., Any]) -> Callable[..., Any]:
    @wraps(view)
    @api_login_required
    def wrapped(*args: Any, **kwargs: Any) -> Any:
        user = g.api_user
        # المدير العام غير مرتبط بشركة في قاعدة البيانات، لكن واجهات الجوال تحتاج نطاقًا.
        # نمنحه شركة محددة (X-Company-Id أو company_id، وإلا أول شركة نشطة) بدل رفضه.
        if user["role"] == "super_admin":
            from app import get_db

            db = get_db()
            requested = request.headers.get("X-Company-Id") or request.args.get("company_id")
            company = None
            try:
                if requested:
                    company = db.execute(
                        "SELECT id, code, name, active FROM companies WHERE id=?",
                        (int(requested),),
                    ).fetchone()
            except (TypeError, ValueError):
                company = None
            if not company:
                company = db.execute(
                    "SELECT id, code, name, active FROM companies WHERE active=1 ORDER BY id LIMIT 1"
                ).fetchone()
            if not company:
                return _json_error("لا توجد شركة نشطة في النظام.", 400)
            from app import set_company_scope

            g.api_user = dict(user)
            g.api_user["company_id"] = int(company["id"])
            g.api_company = company
            # _scope_api_company جعل النطاق None للمدير العام؛ نضبطه على الشركة المختارة
            # حتى تعمل الاستعلامات التي تستدعي require_company_id (مثل البنود والتقارير).
            set_company_scope(int(company["id"]))
        return view(*args, **kwargs)

    return wrapped


def api_roles_required(*roles: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    def decorator(view: Callable[..., Any]) -> Callable[..., Any]:
        @wraps(view)
        @api_login_required
        def wrapped(*args: Any, **kwargs: Any) -> Any:
            user = g.get("api_user")
            if user is None or user["role"] not in roles:
                return _json_error("ليس لديك صلاحية لهذا الإجراء.", 403)
            return view(*args, **kwargs)

        return wrapped

    return decorator


# ---------------------------------------------------------------------------
# المصادقة
# ---------------------------------------------------------------------------


@bp.route("/api/mobile/ping")
def ping() -> Any:
    return jsonify({"ok": True, "app": "Laundry Management", "api": "mobile-v2"})


# ---------------------------------------------------------------------------
# التحديث التلقائي لواجهة الجوال (OTA Live Update)
# يقرأ التطبيق هذه النقطة عند كل فتح: إن تغيّر بصمة ملفات الواجهة (JS/CSS)
# في المستودع المنشور، يحمّل التطبيق النسخة الأحدث ويشغّلها فوراً دون APK جديد
# ودون أي مساس ببيانات الجهاز (localStorage يبقى كما هو).
# ---------------------------------------------------------------------------

MOBILE_WWW_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mobile", "www")
MOBILE_OTA_FILES = (
    "js/bootstrap.js",
    "js/app.js",
    "js/store.js",
    "js/export.js",
    "js/shift.js",
    "js/sms.js",
    "js/sms-text.js",
    "css/app.css",
)
_MOBILE_OTA_CACHE: dict[str, Any] | None = None


def _mobile_ota_bundle() -> dict[str, Any]:
    """يبني حزمة التحديث من مجلد mobile/www (تُحسب مرة عند كل تشغيل الخادم)."""
    global _MOBILE_OTA_CACHE
    if _MOBILE_OTA_CACHE is not None:
        return _MOBILE_OTA_CACHE
    import hashlib

    files: dict[str, str] = {}
    digest = hashlib.sha256()
    for rel in MOBILE_OTA_FILES:
        path = os.path.join(MOBILE_WWW_DIR, *rel.split("/"))
        if not os.path.isfile(path):
            continue
        with open(path, "rb") as handle:
            data = handle.read()
        digest.update(rel.encode("utf-8"))
        digest.update(b"\x00")
        digest.update(data)
        files[rel] = data.decode("utf-8")
    version = "ota-" + digest.hexdigest()[:12]
    _MOBILE_OTA_CACHE = {"version": version, "entry": "js/bootstrap.js", "files": files}
    return _MOBILE_OTA_CACHE


@bp.route("/api/mobile/ota/manifest", methods=["GET"])
def api_mobile_ota_manifest() -> Any:
    """حزمة واجهة التطبيق كاملة في طلب واحد: الإصدار + نص كل ملفات JS/CSS."""
    bundle = _mobile_ota_bundle()
    return jsonify(
        {
            "ok": True,
            "version": bundle["version"],
            "entry": bundle["entry"],
            "files": bundle["files"],
        }
    )


@bp.route("/api/mobile/ota/status", methods=["GET"])
def api_mobile_ota_status() -> Any:
    """معلومات مختصرة عن إصدار الواجهة المنشور (للعرض في الإعدادات)."""
    bundle = _mobile_ota_bundle()
    return jsonify(
        {
            "ok": True,
            "version": bundle["version"],
            "files": sorted(bundle["files"]),
            "size": sum(len(code) for code in bundle["files"].values()),
        }
    )


@bp.route("/api/auth/login", methods=["POST"])
def api_login() -> Any:
    from app import get_db

    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username", "")).strip()
    password = str(payload.get("password", ""))
    if not username or not password:
        return _json_error("اسم المستخدم وكلمة المرور مطلوبان.", 400)
    user = get_db().execute(
        "SELECT * FROM users WHERE username=? AND active=1", (username,)
    ).fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        return _json_error("اسم المستخدم أو كلمة المرور غير صحيحة.", 401)
    company = None
    if user["role"] != "super_admin":
        company = get_db().execute(
            "SELECT id,code,name,active FROM companies WHERE id=?", (user["company_id"],)
        ).fetchone()
        if not company or not company["active"]:
            return _json_error("الشركة المرتبطة بهذا الحساب غير مفعّلة. راجع المدير العام.", 403)
    tokens = _make_tokens(user)
    return jsonify(
        {
            "ok": True,
            "user": _user_public(user),
            "company": _company_public(company) if company else None,
            **tokens,
        }
    )


@bp.route("/api/auth/refresh", methods=["POST"])
def api_refresh() -> Any:
    from app import get_db

    payload = request.get_json(silent=True) or {}
    refresh = str(payload.get("refresh_token", ""))
    if not refresh:
        return _json_error("رمز التحديث مطلوب.", 400)
    try:
        data = _serializer().loads(refresh, max_age=REFRESH_TOKEN_DAYS * 86400)
    except (BadSignature, SignatureExpired):
        return _json_error("انتهت صلاحية رمز التحديث. سجّل الدخول مجدداً.", 401)
    if data.get("kind") != "refresh":
        return _json_error("رمز تحديث غير صالح.", 401)
    user = get_db().execute(
        "SELECT id,username,full_name,role,active,company_id,system_admin FROM users WHERE id=? AND active=1", (data.get("sub"),)
    ).fetchone()
    if not user:
        return _json_error("الحساب غير موجود أو معطّل.", 401)
    company = None
    if user["role"] != "super_admin":
        company = get_db().execute(
            "SELECT id,code,name,active FROM companies WHERE id=?", (user["company_id"],)
        ).fetchone()
        if not company or not company["active"]:
            return _json_error("الشركة المرتبطة بهذا الحساب غير مفعّلة.", 403)
    tokens = _make_tokens(user)
    return jsonify(
        {
            "ok": True,
            "user": _user_public(user),
            "company": _company_public(company) if company else None,
            **tokens,
        }
    )


@bp.route("/api/auth/me")
@api_login_required
def api_me() -> Any:
    return jsonify({"ok": True, "user": _user_public(g.api_user), "company": _company_public(g.api_company) if g.get("api_company") else None})


@bp.route("/api/account/password", methods=["POST"])
@api_login_required
def api_change_password() -> Any:
    from app import get_db

    payload = request.get_json(silent=True) or {}
    old_password = str(payload.get("old_password", ""))
    new_password = str(payload.get("new_password", ""))
    confirm = str(payload.get("confirm_password", ""))
    row = get_db().execute(
        "SELECT password_hash FROM users WHERE id=?", (g.api_user["id"],)
    ).fetchone()
    if not row or not check_password_hash(row["password_hash"], old_password):
        return _json_error("كلمة المرور الحالية غير صحيحة.", 400)
    if len(new_password) < 8:
        return _json_error("كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.", 400)
    if new_password != confirm:
        return _json_error("تأكيد كلمة المرور غير مطابق.", 400)
    get_db().execute(
        "UPDATE users SET password_hash=? WHERE id=?",
        (generate_password_hash(new_password), g.api_user["id"]),
    )
    get_db().commit()
    return jsonify({"ok": True, "message": "تم تغيير كلمة المرور بنجاح."})


# ---------------------------------------------------------------------------
# أدوات مشتركة
# ---------------------------------------------------------------------------


def _bool(value: Any) -> bool:
    return bool(value)


def _rows_to_dicts(rows: Any) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        for key, value in list(item.items()):
            if isinstance(value, datetime):
                item[key] = value.isoformat(timespec="seconds")
            elif isinstance(value, date):
                item[key] = value.isoformat()
        result.append(item)
    return result


def _order_receipts(db: Any, order_id: int) -> list[dict[str, Any]]:
    """سجل دفعات استلام الأصناف لهذا الطلب: قد يسلم نفس الطلب لأكثر من مستلم على دفعات."""
    receipts = _rows_to_dicts(
        db.execute(
            "SELECT r.id, r.receiver_kind, r.receiver_name, r.received_at, "
            "u.full_name AS recorded_by_name FROM laundry_receipts r "
            "LEFT JOIN users u ON u.id=r.received_by WHERE r.order_id=? ORDER BY r.id",
            (order_id,),
        ).fetchall()
    )
    for receipt in receipts:
        receipt["items"] = _rows_to_dicts(
            db.execute(
                "SELECT ri.quantity, i.item_name, i.unit FROM laundry_receipt_items ri "
                "JOIN laundry_order_items i ON i.id=ri.order_item_id "
                "WHERE ri.receipt_id=? ORDER BY ri.id",
                (receipt["id"],),
            ).fetchall()
        )
    return receipts


def _finalize_order_dict(data: dict[str, Any]) -> dict[str, Any]:
    for key, value in list(data.items()):
        if isinstance(value, datetime):
            data[key] = value.isoformat(timespec="seconds")
        elif isinstance(value, date):
            data[key] = value.isoformat()
    return data


def _order_payload(row: Any, with_receipts: bool = True) -> dict[str, Any]:
    from app import order_items

    data = dict(row)
    data["items"] = _rows_to_dicts(order_items(row["id"]))
    if with_receipts:
        from app import get_db

        data["receipts"] = _order_receipts(get_db(), row["id"])
    else:
        data["receipts"] = []
    return _finalize_order_dict(data)


def _orders_payload_bulk(rows: list[Any], include_receipts: bool = False) -> list[dict[str, Any]]:
    """بناء حمولة عدة طلبات بعدد ثابت من الاستعلامات بدل استعلام لكل طلب.

    استدعاء `_order_payload` لكل صف ينفذ استعلاماً مستقلاً لبنود كل طلب
    (475 طلباً = 475 استعلاماً) ويجعل القائمة تستغرق عشرات الثواني على الشبكة
    البعيدة. هنا تُجلب البنود دفعة واحدة لكل 90 طلباً وتُبنى الحمولة في الذاكرة،
    وتبقى الإيصالات فارغة في القوائم واللقطة (تُجلب في تفاصيل الطلب فقط).
    """
    from app import order_items_bulk

    if not rows:
        return []
    ids = [int(row["id"]) for row in rows]
    items_by_order: dict[int, list[dict[str, Any]]] = {}
    chunk_size = 90
    for start in range(0, len(ids), chunk_size):
        chunk = ids[start : start + chunk_size]
        for order_id, items in order_items_bulk(chunk).items():
            items_by_order[int(order_id)] = _rows_to_dicts(items)
    payloads: list[dict[str, Any]] = []
    for row in rows:
        data = dict(row)
        order_id = int(data["id"])
        data["items"] = items_by_order.get(order_id, [])
        data["receipts"] = []
        payloads.append(_finalize_order_dict(data))
    if include_receipts:
        _attach_receipts_bulk(payloads)
    return payloads


def _attach_receipts_bulk(orders: list[dict[str, Any]]) -> None:
    """إرفاق سجل دفعات الاستلام لكل الطلبات بعدد استعلامات قليل (للقطة المزامنة)."""
    from app import get_db

    if not orders:
        return
    db = get_db()
    order_by_id = {int(order["id"]): order for order in orders}
    for order in orders:
        order["receipts"] = []
    ids = sorted(order_by_id.keys())
    chunk_size = 90
    for start in range(0, len(ids), chunk_size):
        chunk = ids[start : start + chunk_size]
        placeholders = ", ".join("?" for _ in chunk)
        receipt_rows = _rows_to_dicts(
            db.execute(
                f"SELECT r.id, r.order_id, r.receiver_kind, r.receiver_name, r.received_at, "
                f"u.full_name AS recorded_by_name FROM laundry_receipts r "
                f"LEFT JOIN users u ON u.id=r.received_by WHERE r.order_id IN ({placeholders}) ORDER BY r.id",
                tuple(chunk),
            ).fetchall()
        )
        if not receipt_rows:
            continue
        receipt_ids = [int(receipt["id"]) for receipt in receipt_rows]
        piece_rows = _rows_to_dicts(
            db.execute(
                f"SELECT ri.receipt_id, ri.quantity, i.item_name, i.unit FROM laundry_receipt_items ri "
                f"JOIN laundry_order_items i ON i.id=ri.order_item_id "
                f"WHERE ri.receipt_id IN ({', '.join('?' for _ in receipt_ids)}) ORDER BY ri.id",
                tuple(receipt_ids),
            ).fetchall()
        )
        pieces_by_receipt: dict[int, list[dict[str, Any]]] = {}
        for piece in piece_rows:
            pieces_by_receipt.setdefault(int(piece.pop("receipt_id")), []).append(piece)
        for receipt in receipt_rows:
            target = order_by_id.get(int(receipt.pop("order_id")))
            if target is not None:
                receipt["items"] = pieces_by_receipt.get(int(receipt["id"]), [])
                target["receipts"].append(receipt)


def _settings_map() -> dict[str, str]:
    from app import get_db

    try:
        user = g.get("api_user")
        company_id = (
            int(user["company_id"]) if user and user["role"] != "super_admin" else None
        )
        if company_id:
            rows = get_db().execute(
                "SELECT key, value FROM settings WHERE company_id=?", (company_id,)
            ).fetchall()
        else:
            rows = get_db().execute("SELECT key, value FROM settings").fetchall()
        return {row["key"]: row["value"] for row in rows}
    except Exception:
        return {}


def _filter_orders(
    from_date: str = "",
    to_date: str = "",
    status: str = "",
    search: str = "",
    fulfillment: str = "",
    limit: int | None = None,
    include_receipts: bool = False,
) -> list[dict[str, Any]]:
    """نفس منطق `/transactions` في تطبيق الويب."""
    from app import order_query

    if from_date and to_date and from_date > to_date:
        from_date, to_date = to_date, from_date
    conditions: list[str] = []
    params: list[Any] = []
    if from_date:
        conditions.append("o.service_date >= ?")
        params.append(from_date)
    if to_date:
        conditions.append("o.service_date <= ?")
        params.append(to_date)
    if status in {"pending", "approved", "rejected"}:
        conditions.append("o.status = ?")
        params.append(status)
    if fulfillment in ("received", "delivered"):
        conditions.append("o.fulfillment_status = ?")
        params.append(fulfillment)
    elif fulfillment == "partial":
        conditions.append(
            "(o.fulfillment_status = 'delivered' AND EXISTS ("
            "SELECT 1 FROM laundry_order_items ri WHERE ri.order_id = o.id "
            "AND COALESCE(ri.received_quantity, 0) < ri.quantity))"
        )
    if search:
        like = f"%{search}%"
        conditions.append(
            "(o.reference LIKE ? OR e.name LIKE ? OR e.employee_code LIKE ? OR o.person_name LIKE ? OR e.company LIKE ?)"
        )
        params.extend([like, like, like, like, like])
    where = " AND ".join(conditions)
    rows = order_query(where, tuple(params), limit=limit)
    return _orders_payload_bulk(rows, include_receipts=include_receipts)


# ---------------------------------------------------------------------------
# اللقطة الكاملة (Offline-first)
# ---------------------------------------------------------------------------


@bp.route("/api/mobile/snapshot")
@bp.route("/api/sync/full_snapshot")
@bp.route("/api/sync/snapshot_full")
@api_company_required
def api_mobile_snapshot_full() -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    employees = _rows_to_dicts(
        db.execute(
            """
            SELECT id, employee_code, name, company, department, phone, person_type, active, notes,
                   service_type, shift_system, shift_description, work_days, rest_days,
                   cycle_start, cycle_anchor, cycle_day, status_label, departure_time,
                   housing_location, job_title, gender, transport_class
            FROM employees WHERE company_id=? ORDER BY employee_code
            """,
            (company_id,),
        ).fetchall()
    )
    for employee in employees:
        employee["active"] = _bool(employee.get("active"))

    items = _rows_to_dicts(
        db.execute(
            "SELECT id, code, name, unit, rate, active FROM service_items "
            "WHERE company_id=? ORDER BY name",
            (company_id,),
        ).fetchall()
    )
    for item in items:
        item["active"] = _bool(item.get("active"))

    users = _rows_to_dicts(
        db.execute(
            "SELECT id, username, full_name, role, active, company_id FROM users "
            "WHERE company_id=? ORDER BY id",
            (company_id,),
        ).fetchall()
    )
    for user in users:
        user["active"] = _bool(user.get("active"))
        user["role_label"] = ROLE_LABELS.get(user["role"], user["role"])

    settings = _settings_map()
    orders = _filter_orders()

    return jsonify(
        {
            "ok": True,
            "version": 5,
            "built_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
            "counts": {
                "employees": len(employees),
                "service_items": len(items),
                "users": len(users),
                "orders": len(orders),
            },
            "employees": employees,
            "service_items": items,
            "users": users,
            "orders": orders,
            "settings": settings,
            "company": _company_public(g.api_company) if g.get("api_company") else None,
            "meta": {"source": "mobile-offline-full-v5-receipts"},
        }
    )


@bp.route("/api/mobile/snapshot/version")
@api_company_required
def api_mobile_snapshot_version() -> Any:
    """بصمة خفيفة لبيانات الموظفين والخدمات والإعدادات.

    التطبيق يحتفظ بنسخة محلية كاملة، ويسأل عن هذه البصمة فقط أثناء المزامنة:
    إذا لم تتغير لا يُعاد تنزيل النسخة الكاملة، ويقتصر التحديث على الطلبات،
    ويُعاد التنزيل فقط عند تعديل بيانات موظف أو خدمة أو الإعدادات.
    """
    from app import get_db
    import hashlib

    db = get_db()
    company_id = int(g.api_user["company_id"])
    digest = hashlib.sha256()
    for row in db.execute(
        """
        SELECT id, employee_code, name, company, department, phone, person_type, active, notes,
               service_type, shift_system, shift_description, work_days, rest_days,
               cycle_start, cycle_anchor, cycle_day, status_label, departure_time,
               housing_location, job_title, gender, transport_class
        FROM employees WHERE company_id=? ORDER BY id
        """,
        (company_id,),
    ).fetchall():
        digest.update("|".join("" if value is None else str(value) for value in row).encode("utf-8"))
        digest.update(b"\n")
    for row in db.execute(
        "SELECT id, code, name, unit, rate, active FROM service_items WHERE company_id=? ORDER BY id",
        (company_id,),
    ).fetchall():
        digest.update("|".join("" if value is None else str(value) for value in row).encode("utf-8"))
        digest.update(b"\n")
    for key, value in sorted(_settings_map().items()):
        digest.update(f"{key}={value}\n".encode("utf-8"))
    if g.get("api_company"):
        digest.update(str(_company_public(g.api_company)).encode("utf-8"))
    return jsonify({"ok": True, "version": digest.hexdigest()[:16]})


# ---------------------------------------------------------------------------
# لوحة المتابعة
# ---------------------------------------------------------------------------


@bp.route("/api/dashboard")
@api_company_required
def api_dashboard() -> Any:
    from app import get_db, order_query

    db = get_db()
    company_id = int(g.api_user["company_id"])
    today = date.today()
    first_day = today.replace(day=1).isoformat()
    metrics = {
        "employees": db.execute(
            "SELECT COUNT(*) AS total FROM employees WHERE company_id=? AND active=1 AND person_type='company'",
            (company_id,),
        ).fetchone()["total"],
        "pending": db.execute(
            "SELECT COUNT(*) AS total FROM laundry_orders WHERE company_id=? AND status='pending'",
            (company_id,),
        ).fetchone()["total"],
        "month_approved": db.execute(
            "SELECT COUNT(*) AS total FROM laundry_orders WHERE company_id=? AND status='approved' AND service_date>=?",
            (company_id, first_day),
        ).fetchone()["total"],
        "month_amount": db.execute(
            "SELECT COALESCE(SUM(subtotal),0) AS total FROM laundry_orders WHERE company_id=? AND status='approved' AND service_date>=?",
            (company_id, first_day),
        ).fetchone()["total"],
        "month_pending_amount": db.execute(
            "SELECT COALESCE(SUM(subtotal),0) AS total FROM laundry_orders WHERE company_id=? AND status='pending' AND service_date>=?",
            (company_id, first_day),
        ).fetchone()["total"],
    }
    latest = _orders_payload_bulk(order_query(limit=8), include_receipts=True)
    settings = _settings_map()
    return jsonify(
        {
            "ok": True,
            "metrics": metrics,
            "latest": latest,
            "settings": settings,
            "month": first_day[:7],
            "today": today.isoformat(),
        }
    )


# ---------------------------------------------------------------------------
# الطلبات
# ---------------------------------------------------------------------------


@bp.route("/api/orders")
@api_company_required
def api_orders() -> Any:
    from_date = request.args.get("from", "").strip()
    to_date = request.args.get("to", "").strip()
    status = request.args.get("status", "").strip()
    search = request.args.get("q", "").strip()
    limit_raw = request.args.get("limit", "").strip()
    limit: int | None = None
    if limit_raw:
        try:
            limit = max(1, min(int(limit_raw), 3000))
        except ValueError:
            limit = None
    orders = _filter_orders(from_date, to_date, status, search, limit=limit)
    return jsonify({"ok": True, "orders": orders, "count": len(orders)})


@bp.route("/api/orders/<int:order_id>")
@api_company_required
def api_order_detail(order_id: int) -> Any:
    from app import order_query

    rows = order_query("o.id=?", (order_id,))
    if not rows:
        return _json_error("الطلب غير موجود.", 404)
    return jsonify({"ok": True, "order": _order_payload(rows[0])})


def _create_order_payload(raw: dict[str, Any]) -> dict[str, Any]:
    """إنشاء طلب واحد بنفس منطق `/transactions/new` في تطبيق الويب."""
    from app import employee_shift_warnings, get_db, normalize_sim_slot, safe_date

    db = get_db()
    company_id = int(g.api_user["company_id"])
    client_uuid = str(raw.get("client_uuid", "")).strip()
    if client_uuid:
        existing = db.execute(
            "SELECT id, reference FROM laundry_orders WHERE company_id=? AND client_uuid=?",
            (company_id, client_uuid),
        ).fetchone()
        if existing:
            return {
                "client_uuid": client_uuid,
                "status": "duplicate",
                "order_id": existing["id"],
                "reference": existing["reference"],
            }

    # يقبل التطبيق إرسال employee_id (النسخة الحديثة) أو employee_code فقط
    # (الطلبات المحفوظة في طابور الأجهزة القديمة) — كلاهما يُحلّ إلى نفس الموظف.
    employee = None
    raw_employee_id = raw.get("employee_id")
    if raw_employee_id not in (None, ""):
        try:
            employee_id = int(raw_employee_id)
        except (TypeError, ValueError):
            employee_id = 0
        if employee_id > 0:
            employee = db.execute(
                "SELECT * FROM employees WHERE id=? AND company_id=? AND active=1",
                (employee_id, company_id),
            ).fetchone()

    if not employee:
        employee_code = _normalize_code(raw.get("employee_code"))
        if employee_code:
            employee = db.execute(
                "SELECT * FROM employees WHERE company_id=? AND active=1 AND employee_code=?",
                (company_id, employee_code),
            ).fetchone()

    if not employee:
        return {"client_uuid": client_uuid, "status": "error", "error": "اختر موظفاً فعالاً من قاعدة البيانات."}
    employee_id = int(employee["id"])

    service_date = safe_date(str(raw.get("service_date", "")), "")
    if not service_date:
        return {"client_uuid": client_uuid, "status": "error", "error": "أدخل تاريخ الخدمة بشكل صحيح."}

    person_name = str(raw.get("person_name", "")).strip()
    if employee["person_type"] == "general" and not person_name:
        return {"client_uuid": client_uuid, "status": "error", "error": "للسجل العام، اكتب اسم الزائر أو الضيف الفعلي."}

    notes = str(raw.get("notes", "")).strip()
    sms_sim_slot = normalize_sim_slot(raw.get("sms_sim_slot", 1))
    lines = raw.get("items") or []
    line_data: list[tuple[Any, float]] = []
    for line in lines:
        try:
            qty = float(line.get("quantity"))
            item_id = int(line.get("service_item_id"))
        except (ValueError, TypeError):
            return {"client_uuid": client_uuid, "status": "error", "error": "أحد الأصناف أو الكميات غير صحيح."}
        item = db.execute(
            "SELECT * FROM service_items WHERE id=? AND company_id=? AND active=1",
            (item_id, company_id),
        ).fetchone()
        if not item or qty <= 0:
            return {
                "client_uuid": client_uuid,
                "status": "error",
                "error": "تحقق من الصنف والكمية؛ الكمية يجب أن تكون أكبر من صفر.",
            }
        line_data.append((item, qty))
    if not line_data:
        return {"client_uuid": client_uuid, "status": "error", "error": "أضف صنفاً واحداً على الأقل للطلب."}

    subtotal = sum(float(item["rate"]) * qty for item, qty in line_data)
    user = g.get("api_user")
    created_at = str(raw.get("created_at", "")).strip()
    try:
        cursor = db.execute(
            "INSERT INTO laundry_orders(company_id,employee_id,person_name,service_date,notes,status,subtotal,created_by,client_uuid,created_at,sms_sim_slot) "
            "VALUES(?,?,?,?,?, 'pending',?,?,?,COALESCE(?, CURRENT_TIMESTAMP),?) RETURNING id",
            (
                company_id,
                employee_id,
                person_name,
                service_date,
                notes,
                subtotal,
                user["id"] if user else None,
                client_uuid or None,
                created_at or None,
                sms_sim_slot,
            ),
        )
        order_id = cursor.fetchone()["id"]
        reference = f"LND-{datetime.now():%y%m}-{order_id:06d}"
        db.execute("UPDATE laundry_orders SET reference=? WHERE id=?", (reference, order_id))
        for item, qty in line_data:
            rate = float(item["rate"])
            db.execute(
                "INSERT INTO laundry_order_items(order_id,service_item_id,item_name,unit,quantity,unit_price,line_total) "
                "VALUES(?,?,?,?,?,?,?)",
                (order_id, item["id"], item["name"], item["unit"], qty, rate, rate * qty),
            )
        db.commit()
    except (sqlite3.Error, psycopg.Error) as exc:
        db.rollback()
        return {"client_uuid": client_uuid, "status": "error", "error": f"تعذر الحفظ: {exc}"}

    return {
        "client_uuid": client_uuid,
        "status": "created",
        "order_id": order_id,
        "reference": reference,
        "subtotal": subtotal,
        "warnings": employee_shift_warnings(employee, service_date),
    }


@bp.route("/api/orders", methods=["POST"])
@api_roles_required("admin", "contractor")
def api_create_order() -> Any:
    payload = request.get_json(silent=True) or {}
    result = _create_order_payload(payload)
    if result.get("status") == "error":
        return _json_error(str(result.get("error", "تعذر إنشاء الطلب.")), 400)
    return jsonify({"ok": True, **result})


def _sync_orders_batch(orders: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """مزامنة دفعة طلبات بكفاءة: استعلامات مرجعية واحدة للدفعة كلها،
    وإدراج جماعي واحد، بدل 10-12 رحلة قاعدة بيانات لكل طلب منفرد.
    تُرجع نتيجة لكل طلب بنفس ترتيب الإدخال (نفس صيغة _create_order_payload)."""
    from app import employee_shift_warnings, get_db, normalize_sim_slot, safe_date

    db = get_db()
    company_id = int(g.api_user["company_id"])
    user = g.get("api_user")
    user_id = user["id"] if user else None

    results: list[dict[str, Any] | None] = [None] * len(orders)

    def norm_code(raw: Any) -> str:
        return _normalize_code(raw)

    # 1) تحقق واحد من التكرار لكل client_uuid في الدفعة.
    uuids = [str(o.get("client_uuid", "")).strip() for o in orders if isinstance(o, dict)]
    uuids = [u for u in uuids if u]
    existing: dict[str, Any] = {}
    for start in range(0, len(uuids), 200):
        chunk = uuids[start:start + 200]
        marks = ",".join("?" for _ in chunk)
        rows = db.execute(
            f"SELECT id, reference, client_uuid FROM laundry_orders "
            f"WHERE company_id=? AND client_uuid IN ({marks})",
            (company_id, *chunk),
        ).fetchall()
        for row in rows:
            existing[row["client_uuid"]] = row

    # 2) تجميع الموظفين والأصناف المطلوبة ثم جلبها باستعلام واحد لكل نوع.
    emp_ids: set[int] = set()
    emp_codes: set[str] = set()
    item_ids: set[int] = set()
    for raw in orders:
        if not isinstance(raw, dict):
            continue
        try:
            eid = int(raw.get("employee_id") or 0)
        except (TypeError, ValueError):
            eid = 0
        if eid > 0:
            emp_ids.add(eid)
        code = norm_code(raw.get("employee_code"))
        if code:
            emp_codes.add(code)
        for line in raw.get("items") or []:
            try:
                item_ids.add(int(line.get("service_item_id")))
            except (TypeError, ValueError):
                pass

    employees_by_id: dict[int, Any] = {}
    employees_by_code: dict[str, Any] = {}
    if emp_ids or emp_codes:
        clauses = []
        params: list[Any] = [company_id]
        if emp_ids:
            clauses.append("id IN (" + ",".join("?" for _ in emp_ids) + ")")
            params.extend(sorted(emp_ids))
        if emp_codes:
            clauses.append("employee_code IN (" + ",".join("?" for _ in emp_codes) + ")")
            params.extend(sorted(emp_codes))
        for row in db.execute(
            f"SELECT * FROM employees WHERE company_id=? AND active=1 AND ({' OR '.join(clauses)})",
            tuple(params),
        ).fetchall():
            employees_by_id[int(row["id"])] = row
            employees_by_code[str(row["employee_code"])] = row

    items_by_id: dict[int, Any] = {}
    if item_ids:
        marks = ",".join("?" for _ in item_ids)
        for row in db.execute(
            f"SELECT * FROM service_items WHERE company_id=? AND active=1 AND id IN ({marks})",
            (company_id, *sorted(item_ids)),
        ).fetchall():
            items_by_id[int(row["id"])] = row

    # 3) تحقق من كل طلب وبناء قائمة الإدراج.
    to_insert: list[dict[str, Any]] = []
    for idx, raw in enumerate(orders):
        if not isinstance(raw, dict):
            results[idx] = {"client_uuid": "", "status": "error", "error": "صيغة الطلب غير صحيحة."}
            continue
        client_uuid = str(raw.get("client_uuid", "")).strip()
        if client_uuid and client_uuid in existing:
            row = existing[client_uuid]
            results[idx] = {"client_uuid": client_uuid, "status": "duplicate", "order_id": row["id"], "reference": row["reference"]}
            continue
        if not client_uuid:
            # بلا معرّف عميل لا يمكن مطابقة النتيجة: يُعالج بالمسار الفردي المعتاد.
            results[idx] = _create_order_payload(raw)
            continue
        employee = None
        try:
            eid = int(raw.get("employee_id") or 0)
        except (TypeError, ValueError):
            eid = 0
        if eid > 0:
            employee = employees_by_id.get(eid)
        if not employee:
            employee = employees_by_code.get(norm_code(raw.get("employee_code")))
        if not employee:
            results[idx] = {"client_uuid": client_uuid, "status": "error", "error": "اختر موظفاً فعالاً من قاعدة البيانات."}
            continue
        service_date = safe_date(str(raw.get("service_date", "")), "")
        if not service_date:
            results[idx] = {"client_uuid": client_uuid, "status": "error", "error": "أدخل تاريخ الخدمة بشكل صحيح."}
            continue
        person_name = str(raw.get("person_name", "")).strip()
        if employee["person_type"] == "general" and not person_name:
            results[idx] = {"client_uuid": client_uuid, "status": "error", "error": "للسجل العام، اكتب اسم الزائر أو الضيف الفعلي."}
            continue
        line_data: list[tuple[Any, float]] = []
        bad_line = False
        for line in raw.get("items") or []:
            try:
                qty = float(line.get("quantity"))
                item_id = int(line.get("service_item_id"))
            except (ValueError, TypeError):
                bad_line = True
                break
            item = items_by_id.get(item_id)
            if not item or qty <= 0:
                bad_line = True
                break
            line_data.append((item, qty))
        if bad_line:
            results[idx] = {"client_uuid": client_uuid, "status": "error", "error": "تحقق من الصنف والكمية؛ الكمية يجب أن تكون أكبر من صفر."}
            continue
        if not line_data:
            results[idx] = {"client_uuid": client_uuid, "status": "error", "error": "أضف صنفاً واحداً على الأقل للطلب."}
            continue
        subtotal = sum(float(item["rate"]) * qty for item, qty in line_data)
        to_insert.append({
            "idx": idx,
            "client_uuid": client_uuid,
            "employee": employee,
            "employee_id": int(employee["id"]),
            "person_name": person_name,
            "service_date": service_date,
            "notes": str(raw.get("notes", "")).strip(),
            "subtotal": subtotal,
            "sms_sim_slot": normalize_sim_slot(raw.get("sms_sim_slot", 1)),
            "created_at": str(raw.get("created_at", "")).strip(),
            "line_data": line_data,
        })

    if not to_insert:
        return [r if r is not None else {"client_uuid": "", "status": "error", "error": "لم يُعالج الطلب."} for r in results]

    # 4) إدراج جماعي (مع RETURNING) ثم مراجع وأصناف وcommit — 4 رحلات للدفعة كلها.
    try:
        inserted: dict[str, int] = {}
        CHUNK = 30
        for start in range(0, len(to_insert), CHUNK):
            chunk = to_insert[start:start + CHUNK]
            values = ",".join("(?,?,?,?,?, 'pending',?,?,?,COALESCE(?, CURRENT_TIMESTAMP),?)" for _ in chunk)
            params: list[Any] = []
            for o in chunk:
                params.extend([
                    company_id, o["employee_id"], o["person_name"], o["service_date"], o["notes"],
                    o["subtotal"], user_id, o["client_uuid"], o["created_at"] or None,
                    o["sms_sim_slot"],
                ])
            cursor = db.execute(
                "INSERT INTO laundry_orders(company_id,employee_id,person_name,service_date,notes,status,subtotal,created_by,client_uuid,created_at,sms_sim_slot) "
                f"VALUES {values} RETURNING id, client_uuid",
                tuple(params),
            )
            for row in cursor.fetchall():
                inserted[row["client_uuid"]] = int(row["id"])
        stamp = f"LND-{datetime.now():%y%m}-"
        db.executemany(
            "UPDATE laundry_orders SET reference=? WHERE id=?",
            [(stamp + f"{oid:06d}", oid) for oid in inserted.values()],
        )
        item_rows: list[tuple[Any, ...]] = []
        for o in to_insert:
            oid = inserted.get(o["client_uuid"])
            if oid is None:
                continue
            for item, qty in o["line_data"]:
                rate = float(item["rate"])
                item_rows.append((oid, item["id"], item["name"], item["unit"], qty, rate, rate * qty))
        if item_rows:
            db.executemany(
                "INSERT INTO laundry_order_items(order_id,service_item_id,item_name,unit,quantity,unit_price,line_total) "
                "VALUES(?,?,?,?,?,?,?)",
                item_rows,
            )
        db.commit()
        for o in to_insert:
            oid = inserted.get(o["client_uuid"])
            if oid is None:
                results[o["idx"]] = {"client_uuid": o["client_uuid"], "status": "error", "error": "تعذر الحفظ."}
                continue
            results[o["idx"]] = {
                "client_uuid": o["client_uuid"],
                "status": "created",
                "order_id": oid,
                "reference": stamp + f"{oid:06d}",
                "subtotal": o["subtotal"],
                "warnings": employee_shift_warnings(o["employee"], o["service_date"]),
            }
    except (sqlite3.Error, psycopg.Error) as exc:
        db.rollback()
        # فشل جماعي: يُعاد كل طلب على حدة بدقة (مع تسجيل الناجح فقط).
        for o in to_insert:
            results[o["idx"]] = _create_order_payload({
                "client_uuid": o["client_uuid"],
                "employee_id": o["employee_id"],
                "person_name": o["person_name"],
                "service_date": o["service_date"],
                "notes": o["notes"],
                "created_at": o["created_at"],
                "items": [
                    {"service_item_id": item["id"], "quantity": qty}
                    for item, qty in o["line_data"]
                ],
            })

    return [r if r is not None else {"client_uuid": "", "status": "error", "error": "لم يُعالج الطلب."} for r in results]


@bp.route("/api/sync/orders", methods=["POST"])
@api_roles_required("admin", "contractor")
def api_sync_orders() -> Any:
    payload = request.get_json(silent=True) or {}
    orders = payload.get("orders") or []
    if not isinstance(orders, list):
        return _json_error("صيغة الطلبات غير صحيحة.", 400)
    results = _sync_orders_batch(orders)
    accepted = sum(1 for r in results if r.get("status") == "created")
    duplicates = sum(1 for r in results if r.get("status") == "duplicate")
    failed = sum(1 for r in results if r.get("status") not in ("created", "duplicate"))
    return jsonify(
        {
            "ok": True,
            "accepted": accepted,
            "duplicates": duplicates,
            "failed": failed,
            "results": results,
        }
    )


def _delivery_items_state(db: Any, order_id: int) -> list[dict[str, Any]]:
    """الكميات المستلمة والمتبقية لكل صنف بعد آخر عملية تسليم."""
    return _rows_to_dicts(
        db.execute(
            "SELECT id, quantity, COALESCE(received_quantity, 0) AS received_quantity "
            "FROM laundry_order_items WHERE order_id=? ORDER BY id",
            (order_id,),
        ).fetchall()
    )


def _delivery_ok(db: Any, order_id: int, message: str) -> Any:
    items_after = _delivery_items_state(db, order_id)
    remaining = sum(
        max(float(item["quantity"] or 0) - float(item["received_quantity"] or 0), 0.0)
        for item in items_after
    )
    return jsonify(
        {
            "ok": True,
            "message": message,
            "remaining": max(remaining, 0.0),
            "fulfillment_status": "delivered",
            "items": items_after,
            # سجل كامل لدفعات الاستلام (قد يكون هناك أكثر من مستلم لنفس الطلب).
            "receipts": _order_receipts(db, order_id),
        }
    )


@bp.route("/api/orders/<int:order_id>/deliver", methods=["POST"])
@api_roles_required("admin", "contractor")
def api_deliver(order_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    order = db.execute(
        """SELECT o.*, e.name AS display_name FROM laundry_orders o
           JOIN employees e ON e.id=o.employee_id WHERE o.id=? AND o.company_id=?""",
        (order_id, company_id),
    ).fetchone()
    if not order:
        return _json_error("الطلب غير موجود.", 404)
    if order["status"] == "rejected":
        return _json_error("لا يمكن تسجيل استلام لطلب مرفوض.", 400)
    items = db.execute(
        "SELECT id, service_item_id, item_name, quantity, COALESCE(received_quantity, 0) AS received_quantity "
        "FROM laundry_order_items WHERE order_id=? ORDER BY id",
        (order_id,),
    ).fetchall()
    remaining_total = sum(
        max(float(item["quantity"] or 0) - float(item["received_quantity"] or 0), 0.0) for item in items
    )
    if remaining_total <= 0:
        # تسليم مكرر بعد استلام كل القطع: عملية آمنة (idempotent) بلا خطأ.
        return _delivery_ok(db, order_id, "تم استلام جميع القطع في هذا الطلب مسبقاً.")
    payload = request.get_json(silent=True) or {}

    # مستلم الأصناف من المغسلة: نفس الموظف المسجل في الطلب أو اسم آخر يُسجَّل.
    receiver_kind = str(payload.get("receiver_kind", "same_employee")).strip() or "same_employee"
    if receiver_kind not in ("same_employee", "other"):
        return _json_error("اختر خيار مستلم الأصناف الصحيح.", 400)
    if receiver_kind == "other":
        receiver_name = str(payload.get("receiver_name", "")).strip()
        if not receiver_name:
            return _json_error("اكتب اسم مستلم الأصناف الآخر بعد استكمال الغسل.", 400)
    else:
        receiver_name = (order["person_name"] or order["display_name"] or "").strip()

    # القطع المستلمة في هذه الدفعة مع العدد: افتراضياً كل الكميات المتبقية.
    remaining_map = {
        int(item["id"]): max(float(item["quantity"] or 0) - float(item["received_quantity"] or 0), 0.0)
        for item in items
        if float(item["quantity"] or 0) - float(item["received_quantity"] or 0) > 0
    }
    item_names = {int(item["id"]): item["item_name"] for item in items}
    # يسمح التطبيق بإرسال معرّف صنف الخدمة أيضاً (للطلبات القديمة التي لا تحمل معرّفات بنود).
    service_to_item = {
        int(item["service_item_id"]): int(item["id"])
        for item in items
        if item["service_item_id"] is not None
    }
    received_map: dict[int, float] = dict(remaining_map)
    if payload.get("pieces"):
        received_map = {}
        for piece in payload.get("pieces") or []:
            try:
                piece_qty = float(piece.get("quantity"))
            except (TypeError, ValueError):
                return _json_error("الكمية المستلمة غير صحيحة.", 400)
            candidates: list[int] = []
            for raw_id in (piece.get("id"), piece.get("service_item_id")):
                if raw_id in (None, ""):
                    continue
                try:
                    candidates.append(int(raw_id))
                except (TypeError, ValueError):
                    continue
            piece_id = next((cid for cid in candidates if cid in remaining_map), None)
            if piece_id is None:
                piece_id = next((cid for cid in candidates if cid in item_names), None)
            if piece_id is None:
                piece_id = next(
                    (service_to_item.get(cid) for cid in candidates if service_to_item.get(cid) in item_names),
                    None,
                )
            if piece_id is None:
                return _json_error("قطعة غير تابعة لهذا الطلب.", 400)
            if piece_id not in remaining_map:
                # استُلمت هذه القطعة بالكامل مسبقاً — نتجاهلها بدل إظهار خطأ.
                continue
            if piece_qty <= 0:
                continue
            if piece_qty > remaining_map[piece_id] + 1e-9:
                return _json_error(
                    f"الكمية المستلمة للصنف {item_names[piece_id]} أكبر من المتبقي ({remaining_map[piece_id]:g}).",
                    400,
                )
            received_map[piece_id] = piece_qty
    if not received_map:
        return _delivery_ok(db, order_id, "تم استلام جميع القطع في هذا الطلب مسبقاً.")

    user = g.api_user
    receipt_row = db.execute(
        "INSERT INTO laundry_receipts(company_id,order_id,receiver_kind,receiver_name,received_by,received_at) "
        "VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) RETURNING id",
        (company_id, order_id, receiver_kind, receiver_name, user["id"]),
    ).fetchone()
    receipt_id = receipt_row["id"]
    for item_id, qty in received_map.items():
        db.execute(
            "INSERT INTO laundry_receipt_items(receipt_id,order_item_id,quantity) VALUES(?,?,?)",
            (receipt_id, item_id, qty),
        )
        db.execute(
            "UPDATE laundry_order_items SET received_quantity=COALESCE(received_quantity, 0)+? "
            "WHERE id=? AND order_id=?",
            (qty, item_id, order_id),
        )
    db.execute(
        """UPDATE laundry_orders SET fulfillment_status='delivered',
           delivered_at=COALESCE(delivered_at, CURRENT_TIMESTAMP),
           delivered_by=COALESCE(delivered_by, ?),
           receiver_kind=?, receiver_name=?, received_at=CURRENT_TIMESTAMP
           WHERE id=? AND company_id=?""",
        (user["id"], receiver_kind, receiver_name, order_id, company_id),
    )
    db.commit()
    remaining_after = remaining_total - sum(received_map.values())
    message = (
        "تم تسجيل الاستلام، وما زالت هناك قطع متبقية يمكن استلامها لاحقاً."
        if remaining_after > 0
        else "تم استلام جميع القطع النظيفة من المغسلة."
    )
    return _delivery_ok(db, order_id, message)


@bp.route("/api/orders/<int:order_id>/confirm", methods=["POST"])
@api_roles_required("admin", "supervisor")
def api_confirm(order_id: int) -> Any:
    from app import get_db, queue_approval_sms

    db = get_db()
    company_id = int(g.api_user["company_id"])
    order = db.execute(
        "SELECT * FROM laundry_orders WHERE id=? AND company_id=?", (order_id, company_id)
    ).fetchone()
    if not order:
        return _json_error("الطلب غير موجود.", 404)
    if order["status"] != "pending":
        return _json_error("هذا الطلب تمت مراجعته مسبقاً.", 400)
    payload = request.get_json(silent=True) or {}
    decision = str(payload.get("decision", "")).strip()
    if decision not in ("approved", "rejected"):
        return _json_error("اختر قرار المراجعة الصحيح.", 400)
    if decision == "approved" and order["fulfillment_status"] != "delivered":
        return _json_error("لا يمكن اعتماد المستحقات قبل تسجيل تسليم الملابس أو المفروشات للموظف.", 400)
    reason = str(payload.get("rejection_reason", "")).strip()
    if decision == "rejected" and not reason:
        return _json_error("اكتب سبب الرفض لتوضيح المطلوب تعديله.", 400)
    user = g.api_user
    db.execute(
        "UPDATE laundry_orders SET status=?,confirmed_by=?,confirmed_at=CURRENT_TIMESTAMP,rejection_reason=? WHERE id=? AND company_id=?",
        (decision, user["id"], reason, order_id, int(user["company_id"])),
    )
    queued = queue_approval_sms(db, [order_id], company_id) if decision == "approved" else 0
    db.commit()
    return jsonify({
        "ok": True,
        "message": "تم اعتماد الطلب." if decision == "approved" else "تم رفض الطلب.",
        "sms_queued": queued,
    })


@bp.route("/api/orders/confirm-batch", methods=["POST"])
@api_roles_required("admin", "supervisor")
def api_confirm_batch() -> Any:
    """اعتماد أو رفض مجموعة طلبات دفعة واحدة (تحديد فردي أو الكل)."""
    from app import get_db, queue_approval_sms

    db = get_db()
    company_id = int(g.api_user["company_id"])
    user = g.api_user
    payload = request.get_json(silent=True) or {}
    decision = str(payload.get("decision", "")).strip()
    reason = str(payload.get("rejection_reason", "")).strip()
    if decision not in ("approved", "rejected"):
        return _json_error("اختر قرار المراجعة الصحيح.", 400)
    if decision == "rejected" and not reason:
        return _json_error("اكتب سبب الرفض لتوضيح المطلوب تعديله.", 400)
    raw_ids = payload.get("order_ids") or []
    if not isinstance(raw_ids, list):
        return _json_error("صيغة الطلبات غير صحيحة.", 400)
    ids: list[int] = []
    for raw in raw_ids[:500]:
        try:
            oid = int(raw)
        except (TypeError, ValueError):
            continue
        if oid > 0:
            ids.append(oid)
    if not ids:
        return _json_error("حدّد طلباً واحداً على الأقل.", 400)

    marks = ",".join("?" for _ in ids)
    rows = db.execute(
        f"SELECT id, status, fulfillment_status FROM laundry_orders WHERE company_id=? AND id IN ({marks})",
        (company_id, *ids),
    ).fetchall()
    by_id = {int(row["id"]): row for row in rows}
    to_update: list[int] = []
    skipped: list[dict[str, Any]] = []
    for oid in ids:
        row = by_id.get(oid)
        if not row:
            skipped.append({"order_id": oid, "reason": "الطلب غير موجود."})
        elif row["status"] != "pending":
            skipped.append({"order_id": oid, "reason": "تمت مراجعته مسبقاً."})
        elif decision == "approved" and row["fulfillment_status"] != "delivered":
            skipped.append({"order_id": oid, "reason": "لم تُسلَّم الملابس بعد."})
        else:
            to_update.append(oid)

    done = 0
    queued = 0
    if to_update:
        db.executemany(
            "UPDATE laundry_orders SET status=?,confirmed_by=?,confirmed_at=CURRENT_TIMESTAMP,rejection_reason=? "
            "WHERE id=? AND company_id=? AND status='pending'",
            [(decision, user["id"], reason, oid, company_id) for oid in to_update],
        )
        if decision == "approved":
            queued = queue_approval_sms(db, to_update, company_id)
        db.commit()
        done = len(to_update)
    return jsonify({
        "ok": True,
        "count": done,
        "decision": decision,
        "skipped": skipped,
        "sms_queued": queued,
        "message": f"تم {'اعتماد' if decision == 'approved' else 'رفض'} {done} طلباً.",
    })


# ---------------------------------------------------------------------------
# صندوق رسائل تأكيد الاعتماد (يرسله تطبيق الجوال من شريحة الجهاز)
# ---------------------------------------------------------------------------


@bp.route("/api/sms/outbox")
@api_company_required
def api_sms_outbox() -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    rows = db.execute(
        "SELECT id, order_id, phone, message, sim_slot, status, attempts, error, created_at "
        "FROM sms_outbox WHERE company_id=? AND status='pending' ORDER BY id LIMIT 100",
        (company_id,),
    ).fetchall()
    return jsonify({"ok": True, "messages": _rows_to_dicts(rows)})


@bp.route("/api/sms/outbox/<int:message_id>/result", methods=["POST"])
@api_company_required
def api_sms_result(message_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    payload = request.get_json(silent=True) or {}
    status = str(payload.get("status", "")).strip()
    if status not in ("sent", "failed"):
        return _json_error("حالة النتيجة غير صحيحة.", 400)
    message = db.execute(
        "SELECT id, status FROM sms_outbox WHERE id=? AND company_id=?",
        (message_id, company_id),
    ).fetchone()
    if not message:
        return _json_error("الرسالة غير موجودة.", 404)
    if message["status"] != "pending":
        return jsonify({"ok": True, "message": "تم تسجيل نتيجة هذه الرسالة مسبقاً."})
    error = str(payload.get("error", "")).strip()[:300]
    if status == "sent":
        db.execute(
            "UPDATE sms_outbox SET status='sent', attempts=attempts+1, error='', "
            "sent_at=CURRENT_TIMESTAMP WHERE id=? AND company_id=?",
            (message_id, company_id),
        )
    else:
        db.execute(
            "UPDATE sms_outbox SET status='failed', attempts=attempts+1, error=? "
            "WHERE id=? AND company_id=?",
            (error or "تعذر إرسال الرسالة", message_id, company_id),
        )
    db.commit()
    return jsonify({"ok": True, "message": "تم تسجيل نتيجة الإرسال."})


@bp.route("/api/sms/outbox/<int:message_id>/retry", methods=["POST"])
@api_company_required
def api_sms_retry(message_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    db.execute(
        "UPDATE sms_outbox SET status='pending', error='' "
        "WHERE id=? AND company_id=? AND status='failed'",
        (message_id, company_id),
    )
    db.commit()
    return jsonify({"ok": True, "message": "أُعيدت الرسالة إلى قائمة الإرسال."})


@bp.route("/api/orders/<int:order_id>", methods=["DELETE"])
@api_roles_required("admin", "contractor")
def api_delete_order(order_id: int) -> Any:
    from app import get_db

    db = get_db()
    user = g.api_user
    company_id = int(user["company_id"])
    order = db.execute(
        "SELECT status, created_by FROM laundry_orders WHERE id=? AND company_id=?",
        (order_id, company_id),
    ).fetchone()
    if not order:
        return _json_error("الطلب غير موجود.", 404)
    if user["role"] == "contractor" and (
        order["status"] != "pending" or int(order["created_by"] or 0) != int(user["id"])
    ):
        return _json_error("يمكنك حذف طلباتك التي لم تُعتمد فقط.", 403)
    db.execute(
        "DELETE FROM laundry_orders WHERE id=? AND company_id=?", (order_id, company_id)
    )
    db.commit()
    return jsonify({"ok": True, "message": "تم حذف الطلب نهائياً."})


@bp.route("/api/orders/<int:order_id>", methods=["PUT", "POST"])
@api_roles_required("admin", "contractor")
def api_update_order(order_id: int) -> Any:
    """تعديل طلب لم تتم مراجعته ولم يبدأ تسليمه — يعيد حساب الإجمالي والبنود."""
    from app import get_db, order_query, safe_date

    db = get_db()
    user = g.api_user
    company_id = int(user["company_id"])
    order = db.execute(
        "SELECT * FROM laundry_orders WHERE id=? AND company_id=?", (order_id, company_id)
    ).fetchone()
    if not order:
        return _json_error("الطلب غير موجود.", 404)
    if order["status"] != "pending":
        return _json_error("لا يمكن تعديل طلب تمت مراجعته.", 400)
    if user["role"] == "contractor" and int(order["created_by"] or 0) != int(user["id"]):
        return _json_error("يمكنك تعديل طلباتك التي لم تُعتمد فقط.", 403)
    received = db.execute(
        "SELECT COALESCE(SUM(COALESCE(received_quantity, 0)), 0) AS total "
        "FROM laundry_order_items WHERE order_id=?",
        (order_id,),
    ).fetchone()
    if float(received["total"] or 0) > 0:
        return _json_error("لا يمكن تعديل طلب بدأ تسليمه. احذف الطلب وأنشئ طلباً جديداً.", 400)

    payload = request.get_json(silent=True) or {}

    employee = None
    raw_employee_id = payload.get("employee_id")
    if raw_employee_id not in (None, ""):
        try:
            employee_id_value = int(raw_employee_id)
        except (TypeError, ValueError):
            employee_id_value = 0
        if employee_id_value > 0:
            employee = db.execute(
                "SELECT * FROM employees WHERE id=? AND company_id=? AND active=1",
                (employee_id_value, company_id),
            ).fetchone()
    if not employee:
        employee_code = _normalize_code(payload.get("employee_code"))
        if employee_code:
            employee = db.execute(
                "SELECT * FROM employees WHERE company_id=? AND active=1 AND employee_code=?",
                (company_id, employee_code),
            ).fetchone()
    if not employee:
        return _json_error("اختر موظفاً فعالاً من قاعدة البيانات.", 400)
    employee_id = int(employee["id"])

    service_date = safe_date(str(payload.get("service_date", "")), "")
    if not service_date:
        return _json_error("أدخل تاريخ الخدمة بشكل صحيح.", 400)

    person_name = str(payload.get("person_name", "")).strip()
    if employee["person_type"] == "general" and not person_name:
        return _json_error("للسجل العام، اكتب اسم الزائر أو الضيف الفعلي.", 400)

    notes = str(payload.get("notes", "")).strip()
    lines = payload.get("items") or []
    line_data: list[tuple[Any, float]] = []
    for line in lines:
        try:
            qty = float(line.get("quantity"))
            item_id = int(line.get("service_item_id"))
        except (ValueError, TypeError):
            return _json_error("أحد الأصناف أو الكميات غير صحيح.", 400)
        item = db.execute(
            "SELECT * FROM service_items WHERE id=? AND company_id=? AND active=1",
            (item_id, company_id),
        ).fetchone()
        if not item or qty <= 0:
            return _json_error(
                "تحقق من الصنف والكمية؛ الكمية يجب أن تكون أكبر من صفر.", 400
            )
        line_data.append((item, qty))
    if not line_data:
        return _json_error("أضف صنفاً واحداً على الأقل للطلب.", 400)

    subtotal = sum(float(item["rate"]) * qty for item, qty in line_data)
    try:
        db.execute(
            "UPDATE laundry_orders SET employee_id=?,person_name=?,service_date=?,notes=?,subtotal=? "
            "WHERE id=? AND company_id=?",
            (employee_id, person_name, service_date, notes, subtotal, order_id, company_id),
        )
        db.execute("DELETE FROM laundry_order_items WHERE order_id=?", (order_id,))
        for item, qty in line_data:
            rate = float(item["rate"])
            db.execute(
                "INSERT INTO laundry_order_items(order_id,service_item_id,item_name,unit,quantity,unit_price,line_total) "
                "VALUES(?,?,?,?,?,?,?)",
                (order_id, item["id"], item["name"], item["unit"], qty, rate, rate * qty),
            )
        db.commit()
    except (sqlite3.Error, psycopg.Error) as exc:
        db.rollback()
        return _json_error(f"تعذر حفظ التعديل: {exc}", 400)

    rows = order_query("o.id=?", (order_id,))
    row = _order_payload(rows[0]) if rows else None
    return jsonify(
        {
            "ok": True,
            "message": "تم تعديل الطلب.",
            "order_id": order_id,
            "subtotal": subtotal,
            "order": row,
        }
    )


# ---------------------------------------------------------------------------
# قاعدة الموظفين
# ---------------------------------------------------------------------------


def _employee_rows(q: str = "", type_filter: str = "", service_filter: str = "") -> list[dict[str, Any]]:
    from app import get_db

    db = get_db()
    sql = "SELECT * FROM employees WHERE company_id=?"
    conditions: list[str] = []
    params: list[Any] = [int(g.api_user["company_id"])]
    if q:
        like = f"%{q}%"
        conditions.append("(employee_code LIKE ? OR name LIKE ? OR company LIKE ? OR department LIKE ?)")
        params.extend([like, like, like, like])
    if type_filter in ("company", "general"):
        conditions.append("person_type=?")
        params.append(type_filter)
    if service_filter and service_filter != "all":
        conditions.append("service_type=?")
        params.append(service_filter)
    if conditions:
        sql += " AND " + " AND ".join(conditions)
    sql += " ORDER BY active DESC, LOWER(name)"
    rows = _rows_to_dicts(db.execute(sql, params).fetchall())
    for row in rows:
        row["active"] = _bool(row.get("active"))
    return rows


@bp.route("/api/employees")
@api_company_required
def api_employees() -> Any:
    from app import get_db

    q = request.args.get("q", "").strip()
    type_filter = request.args.get("type", "all").strip()
    service_filter = request.args.get("service", "all").strip()
    employees = _employee_rows(q, type_filter, service_filter)
    service_types = [
        row["service_type"]
        for row in get_db().execute(
            "SELECT DISTINCT service_type FROM employees WHERE company_id=? AND service_type<>'' ORDER BY service_type",
            (int(g.api_user["company_id"]),),
        ).fetchall()
    ]
    return jsonify(
        {
            "ok": True,
            "employees": employees,
            "service_types": service_types,
            "count": len(employees),
        }
    )


@bp.route("/api/employees", methods=["POST"])
@api_roles_required("admin", "supervisor")
def api_employee_create() -> Any:
    from app import get_db

    db = get_db()
    payload = request.get_json(silent=True) or {}
    code = str(payload.get("employee_code", "")).strip()
    name = str(payload.get("name", "")).strip()
    person_type = str(payload.get("person_type", "company")).strip()
    if person_type not in ("company", "general"):
        person_type = "company"
    if not code or not name:
        return _json_error("رقم الموظف والاسم مطلوبان.", 400)
    try:
        db.execute(
            "INSERT INTO employees(company_id,employee_code,name,company,department,phone,person_type,notes) VALUES(?,?,?,?,?,?,?,?)",
            (
                int(g.api_user["company_id"]),
                code,
                name,
                str(payload.get("company", "")).strip(),
                str(payload.get("department", "")).strip(),
                str(payload.get("phone", "")).strip(),
                person_type,
                str(payload.get("notes", "")).strip(),
            ),
        )
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("رقم الموظف مستخدم من قبل. أدخل رقماً مختلفاً.", 400)
    return jsonify({"ok": True, "message": "تمت إضافة السجل بنجاح."})


@bp.route("/api/employees/<int:employee_id>", methods=["POST", "PUT"])
@api_roles_required("admin", "supervisor")
def api_employee_update(employee_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT id FROM employees WHERE id=? AND company_id=?", (employee_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("السجل غير موجود.", 404)
    payload = request.get_json(silent=True) or {}
    code = str(payload.get("employee_code", "")).strip()
    name = str(payload.get("name", "")).strip()
    person_type = str(payload.get("person_type", "company")).strip()
    if person_type not in ("company", "general"):
        person_type = "company"
    if not code or not name:
        return _json_error("رقم الموظف والاسم مطلوبان.", 400)
    try:
        db.execute(
            "UPDATE employees SET employee_code=?,name=?,company=?,department=?,phone=?,person_type=?,notes=?,"
            "service_type=COALESCE(?,service_type),housing_location=COALESCE(?,housing_location) "
            "WHERE id=? AND company_id=?",
            (
                code,
                name,
                str(payload.get("company", "")).strip(),
                str(payload.get("department", "")).strip(),
                str(payload.get("phone", "")).strip(),
                person_type,
                str(payload.get("notes", "")).strip(),
                None if payload.get("service_type") is None else str(payload.get("service_type", "")).strip(),
                None if payload.get("housing_location") is None else str(payload.get("housing_location", "")).strip(),
                employee_id,
                company_id,
            ),
        )
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("رقم الموظف مستخدم من سجل آخر.", 400)
    return jsonify({"ok": True, "message": "تم تحديث بيانات السجل."})


@bp.route("/api/employees/<int:employee_id>/phone", methods=["POST", "PUT"])
@api_roles_required("admin", "supervisor", "contractor")
def api_employee_update_phone(employee_id: int) -> Any:
    """حفظ رقم هاتف الموظف فقط.

    متاح للمتعهد أيضاً لأنه يُدخل الرقم أثناء إنشاء الطلب للموظف الذي لا يملك
    رقماً، دون أن يمنحه ذلك صلاحية تعديل باقي بيانات الموظف.
    """
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT id FROM employees WHERE id=? AND company_id=?", (employee_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("السجل غير موجود.", 404)
    payload = request.get_json(silent=True) or {}
    raw_phone = payload.get("phone")
    phone = str(raw_phone).strip() if raw_phone is not None else ""
    if not re.fullmatch(r"[+0-9][0-9+\- ]{5,19}", phone):
        return _json_error("رقم الهاتف غير صالح.", 400)
    try:
        db.execute(
            "UPDATE employees SET phone=? WHERE id=? AND company_id=?",
            (phone, employee_id, company_id),
        )
        db.commit()
    except (sqlite3.Error, psycopg.Error) as exc:
        db.rollback()
        return _json_error(f"تعذر حفظ رقم الهاتف: {exc}", 400)
    return jsonify({"ok": True, "message": "تم حفظ رقم الهاتف.", "phone": phone})


@bp.route("/api/employees/<int:employee_id>", methods=["DELETE"])
@api_roles_required("admin")
def api_employee_delete(employee_id: int) -> Any:
    """حذف سجل موظف بلا طلبات؛ عند وجود طلبات يُطلب إيقافه بدل الحذف."""
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT id, person_type FROM employees WHERE id=? AND company_id=?",
        (employee_id, company_id),
    ).fetchone()
    if not row:
        return _json_error("السجل غير موجود.", 404)
    if row["person_type"] == "general":
        return _json_error("لا يمكن حذف سجل الموظف العام.", 400)
    used = db.execute(
        "SELECT COUNT(*) AS c FROM laundry_orders WHERE employee_id=? AND company_id=?",
        (employee_id, company_id),
    ).fetchone()
    if int(used["c"] or 0):
        return _json_error("لهذا الموظف طلبات مسجّلة ولا يمكن حذفه — أوقف سجله بدل الحذف.", 400)
    db.execute("DELETE FROM employees WHERE id=? AND company_id=?", (employee_id, company_id))
    db.commit()
    return jsonify({"ok": True, "message": "تم حذف السجل."})


@bp.route("/api/employees/<int:employee_id>/toggle", methods=["POST"])
@api_roles_required("admin", "supervisor")
def api_employee_toggle(employee_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT active FROM employees WHERE id=? AND company_id=?", (employee_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("السجل غير موجود.", 404)
    db.execute(
        "UPDATE employees SET active=? WHERE id=? AND company_id=?",
        (0 if row["active"] else 1, employee_id, company_id),
    )
    db.commit()
    return jsonify({"ok": True, "message": "تم تحديث حالة السجل."})


# ---------------------------------------------------------------------------
# الخدمات والأسعار
# ---------------------------------------------------------------------------


@bp.route("/api/service-items")
@api_company_required
def api_service_items() -> Any:
    from app import get_db

    rows = _rows_to_dicts(
        get_db().execute(
            "SELECT * FROM service_items WHERE company_id=? ORDER BY active DESC,name",
            (int(g.api_user["company_id"]),),
        ).fetchall()
    )
    for row in rows:
        row["active"] = _bool(row.get("active"))
    return jsonify({"ok": True, "service_items": rows})


@bp.route("/api/service-items", methods=["POST"])
@api_roles_required("admin")
def api_service_item_create() -> Any:
    from app import get_db

    db = get_db()
    payload = request.get_json(silent=True) or {}
    code = str(payload.get("code", "")).strip().upper().replace(" ", "_")
    name = str(payload.get("name", "")).strip()
    unit = str(payload.get("unit", "قطعة")).strip() or "قطعة"
    try:
        rate = float(payload.get("rate", "0"))
    except (TypeError, ValueError):
        rate = -1
    if rate < 0 or not code or not name:
        return _json_error(
            "تعذرت الإضافة. تأكد من الاسم والرمز وأن السعر رقم غير سالب والرمز غير مكرر.", 400
        )
    try:
        cursor = db.execute(
            "INSERT INTO service_items(company_id,code,name,unit,rate) VALUES(?,?,?,?,?) RETURNING id",
            (int(g.api_user["company_id"]), code, name, unit, rate),
        )
        new_id = cursor.fetchone()["id"]
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error(
            "تعذرت الإضافة. تأكد من الاسم والرمز وأن السعر رقم غير سالب والرمز غير مكرر.", 400
        )
    row = db.execute("SELECT * FROM service_items WHERE id=?", (new_id,)).fetchone()
    item = _rows_to_dicts([row])[0] if row else None
    if item:
        item["active"] = _bool(item.get("active"))
    return jsonify(
        {"ok": True, "message": "تمت إضافة الخدمة والسعر.", "service_item": item}
    )


@bp.route("/api/service-items/<int:item_id>", methods=["POST", "PUT"])
@api_roles_required("admin")
def api_service_item_update(item_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT id FROM service_items WHERE id=? AND company_id=?", (item_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("الخدمة غير موجودة.", 404)
    payload = request.get_json(silent=True) or {}
    name = str(payload.get("name", "")).strip()
    unit = str(payload.get("unit", "قطعة")).strip() or "قطعة"
    try:
        rate = float(payload.get("rate", ""))
    except (TypeError, ValueError):
        rate = -1
    if not name or rate < 0:
        return _json_error("أدخل اسماً وسعراً صحيحاً غير سالب.", 400)
    code = str(payload.get("code", "")).strip().upper().replace(" ", "_")
    active = payload.get("active")
    try:
        if code:
            db.execute(
                "UPDATE service_items SET code=?,name=?,unit=?,rate=? WHERE id=? AND company_id=?",
                (code, name, unit, rate, item_id, company_id),
            )
        else:
            db.execute(
                "UPDATE service_items SET name=?,unit=?,rate=? WHERE id=? AND company_id=?",
                (name, unit, rate, item_id, company_id),
            )
        if active is not None:
            db.execute(
                "UPDATE service_items SET active=? WHERE id=? AND company_id=?",
                (1 if active else 0, item_id, company_id),
            )
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("الرمز مستخدم لخدمة أخرى في نفس الشركة.", 400)
    row = db.execute(
        "SELECT * FROM service_items WHERE id=? AND company_id=?", (item_id, company_id)
    ).fetchone()
    item = _rows_to_dicts([row])[0] if row else None
    if item:
        item["active"] = _bool(item.get("active"))
    return jsonify(
        {
            "ok": True,
            "message": "تم حفظ السعر. الطلبات السابقة تحتفظ بالسعر المسجل وقت إنشائها.",
            "service_item": item,
        }
    )


@bp.route("/api/service-items/<int:item_id>/toggle", methods=["POST"])
@api_roles_required("admin")
def api_service_item_toggle(item_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT active FROM service_items WHERE id=? AND company_id=?", (item_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("الخدمة غير موجودة.", 404)
    db.execute(
        "UPDATE service_items SET active=? WHERE id=? AND company_id=?",
        (0 if row["active"] else 1, item_id, company_id),
    )
    db.commit()
    return jsonify({"ok": True, "message": "تم تحديث حالة الخدمة."})


@bp.route("/api/service-items/<int:item_id>", methods=["DELETE"])
@api_roles_required("admin")
def api_service_item_delete(item_id: int) -> Any:
    from app import get_db

    db = get_db()
    company_id = int(g.api_user["company_id"])
    row = db.execute(
        "SELECT id FROM service_items WHERE id=? AND company_id=?", (item_id, company_id)
    ).fetchone()
    if not row:
        return _json_error("الخدمة غير موجودة.", 404)
    used = db.execute(
        "SELECT COUNT(*) AS total FROM laundry_order_items WHERE service_item_id=?", (item_id,)
    ).fetchone()["total"]
    if used:
        db.execute(
            "UPDATE service_items SET active=0 WHERE id=? AND company_id=?", (item_id, company_id)
        )
        db.commit()
        return jsonify(
            {
                "ok": True,
                "message": "الخدمة مستخدمة في طلبات سابقة، لذلك تم تعطيلها بدل حذفها للحفاظ على السجل.",
            }
        )
    db.execute("DELETE FROM service_items WHERE id=? AND company_id=?", (item_id, company_id))
    db.commit()
    return jsonify({"ok": True, "message": "تم حذف الخدمة نهائياً."})


# ---------------------------------------------------------------------------
# التقارير والمستحقات
# ---------------------------------------------------------------------------


@bp.route("/api/reports")
@api_company_required
def api_reports() -> Any:
    from app import employee_item_summary

    from_date = request.args.get("from", "").strip()
    to_date = request.args.get("to", "").strip()
    status = request.args.get("status", "all").strip()
    search = request.args.get("q", "").strip()
    orders = _filter_orders(from_date, to_date, status, search)
    approved_total = sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "approved")
    pending_total = sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "pending")
    rejected_total = sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "rejected")
    order_ids = [o["id"] for o in orders]
    summary = employee_item_summary(order_ids)
    return jsonify(
        {
            "ok": True,
            "orders": orders,
            "approved_total": approved_total,
            "pending_total": pending_total,
            "rejected_total": rejected_total,
            "summary": summary,
            "settings": _settings_map(),
        }
    )


# ---------------------------------------------------------------------------
# المستخدمون والصلاحيات
# ---------------------------------------------------------------------------


@bp.route("/api/users")
@api_roles_required("admin")
def api_users() -> Any:
    from app import get_db

    rows = _rows_to_dicts(
        get_db().execute(
            "SELECT id,username,full_name,role,active,created_at,company_id FROM users "
            "WHERE company_id=? ORDER BY id",
            (int(g.api_user["company_id"]),),
        ).fetchall()
    )
    for row in rows:
        row["active"] = _bool(row.get("active"))
        row["role_label"] = ROLE_LABELS.get(row["role"], row["role"])
    return jsonify({"ok": True, "users": rows})


@bp.route("/api/users", methods=["POST"])
@api_roles_required("admin")
def api_user_create() -> Any:
    from app import get_db

    db = get_db()
    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username", "")).strip()
    full_name = str(payload.get("full_name", "")).strip()
    password = str(payload.get("password", ""))
    role = str(payload.get("role", "contractor")).strip()
    if role not in ROLES:
        role = "contractor"
    if len(username) < 3 or not full_name or len(password) < 8:
        return _json_error(
            "اسم المستخدم 3 أحرف على الأقل، والاسم مطلوب، وكلمة المرور 8 أحرف على الأقل.", 400
        )
    try:
        db.execute(
            "INSERT INTO users(username,password_hash,full_name,role,company_id) VALUES(?,?,?,?,?)",
            (
                username,
                generate_password_hash(password),
                full_name,
                role,
                int(g.api_user["company_id"]),
            ),
        )
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("اسم المستخدم موجود مسبقاً.", 400)
    return jsonify({"ok": True, "message": "تم إنشاء حساب المستخدم."})


@bp.route("/api/users/<int:user_id>/reset", methods=["POST"])
@api_roles_required("admin")
def api_user_reset(user_id: int) -> Any:
    from app import get_db

    db = get_db()
    password = str((request.get_json(silent=True) or {}).get("password", ""))
    row = db.execute(
        "SELECT id FROM users WHERE id=? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    ).fetchone()
    if not row:
        return _json_error("الحساب غير موجود.", 404)
    if len(password) < 8:
        return _json_error("كلمة المرور الجديدة يجب ألا تقل عن 8 أحرف.", 400)
    db.execute(
        "UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(password), user_id)
    )
    db.commit()
    return jsonify({"ok": True, "message": "تم تغيير كلمة مرور الحساب."})


@bp.route("/api/users/<int:user_id>/toggle", methods=["POST"])
@api_roles_required("admin")
def api_user_toggle(user_id: int) -> Any:
    from app import get_db

    db = get_db()
    if g.api_user["id"] == user_id:
        return _json_error("لا يمكن تعطيل الحساب المستخدم حالياً.", 400)
    row = db.execute(
        "SELECT active FROM users WHERE id=? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    ).fetchone()
    if not row:
        return _json_error("الحساب غير موجود.", 404)
    db.execute("UPDATE users SET active=? WHERE id=?", (0 if row["active"] else 1, user_id))
    db.commit()
    return jsonify({"ok": True, "message": "تم تحديث حالة الحساب."})


def _other_active_admins(user_id: int) -> int:
    from app import get_db

    row = get_db().execute(
        "SELECT COUNT(*) AS total FROM users WHERE role='admin' AND active=1 AND id<>? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    ).fetchone()
    return int(row["total"] or 0) if row else 0


@bp.route("/api/users/<int:user_id>", methods=["PUT", "POST"])
@api_roles_required("admin")
def api_user_update(user_id: int) -> Any:
    from app import get_db

    db = get_db()
    row = db.execute(
        "SELECT id,username,full_name,role FROM users WHERE id=? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    ).fetchone()
    if not row:
        return _json_error("الحساب غير موجود.", 404)
    payload = request.get_json(silent=True) or {}
    username = str(payload.get("username", row["username"])).strip()
    full_name = str(payload.get("full_name", row["full_name"])).strip()
    role = str(payload.get("role", row["role"])).strip()
    password = str(payload.get("password", "") or "")
    if role not in ROLES:
        return _json_error("الدور غير صالح.", 400)
    if len(username) < 3 or not full_name:
        return _json_error("اسم المستخدم 3 أحرف على الأقل، والاسم مطلوب.", 400)
    if password and len(password) < 8:
        return _json_error("كلمة المرور يجب ألا تقل عن 8 أحرف.", 400)
    if g.api_user["id"] == user_id and role != "admin":
        return _json_error("لا يمكن تغيير دور الحساب المستخدم حالياً.", 400)
    if row["role"] == "admin" and role != "admin" and _other_active_admins(user_id) == 0:
        return _json_error("لا يمكن إزالة صلاحية آخر مدير نظام نشط.", 400)
    try:
        db.execute(
            "UPDATE users SET username=?, full_name=?, role=? WHERE id=?",
            (username, full_name, role, user_id),
        )
        if password:
            db.execute(
                "UPDATE users SET password_hash=? WHERE id=?",
                (generate_password_hash(password), user_id),
            )
        db.commit()
    except (sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("اسم المستخدم موجود مسبقاً.", 400)
    return jsonify({"ok": True, "message": "تم تحديث بيانات الحساب."})


@bp.route("/api/users/<int:user_id>", methods=["DELETE"])
@api_roles_required("admin")
def api_user_delete(user_id: int) -> Any:
    from app import get_db

    db = get_db()
    if g.api_user["id"] == user_id:
        return _json_error("لا يمكن حذف الحساب المستخدم حالياً.", 400)
    row = db.execute(
        "SELECT id,full_name,role FROM users WHERE id=? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    ).fetchone()
    if not row:
        return _json_error("الحساب غير موجود.", 404)
    if row["role"] == "admin" and _other_active_admins(user_id) == 0:
        return _json_error("لا يمكن حذف آخر مدير نظام نشط.", 400)
    linked = db.execute(
        "SELECT COUNT(*) AS total FROM laundry_orders "
        "WHERE created_by=? OR delivered_by=? OR confirmed_by=?",
        (user_id, user_id, user_id),
    ).fetchone()
    if linked and int(linked["total"] or 0) > 0:
        return _json_error(
            "لا يمكن حذف الحساب لارتباطه بطلبات مسجّلة؛ عطّله بدلاً من ذلك.", 400
        )
    db.execute(
        "DELETE FROM users WHERE id=? AND company_id=?",
        (user_id, int(g.api_user["company_id"])),
    )
    db.commit()
    return jsonify({"ok": True, "message": "تم حذف الحساب."})


# ---------------------------------------------------------------------------
# الإعدادات
# ---------------------------------------------------------------------------


@bp.route("/api/settings")
@api_roles_required("admin")
def api_settings() -> Any:
    return jsonify({"ok": True, "settings": _settings_map()})


@bp.route("/api/settings", methods=["POST"])
@api_roles_required("admin")
def api_settings_update() -> Any:
    from app import get_db

    payload = request.get_json(silent=True) or {}
    currency = str(payload.get("currency", "")).strip()
    company_name = str(payload.get("company_name", "")).strip()
    sms_template = str(payload.get("sms_template", "")).strip()
    sms_template_delivery = str(payload.get("sms_template_delivery", "")).strip()
    sms_template_overdue = str(payload.get("sms_template_overdue", "")).strip()
    if not currency or not company_name:
        return _json_error("اسم النظام والعملة مطلوبان.", 400)
    company_id = int(g.api_user["company_id"])
    db = get_db()
    pairs = [("currency", currency), ("company_name", company_name)]
    # الإصدارات القديمة من التطبيق لا ترسل القالب؛ اترك قيمته المحفوظة كما هي.
    if sms_template:
        pairs.append(("sms_template", sms_template))
    if sms_template_delivery:
        pairs.append(("sms_template_delivery", sms_template_delivery))
    if sms_template_overdue:
        pairs.append(("sms_template_overdue", sms_template_overdue))
    for key, value in pairs:
        db.execute(
            "INSERT INTO settings(company_id,key,value) VALUES(?,?,?) "
            "ON CONFLICT(company_id,key) DO UPDATE SET value=excluded.value",
            (company_id, key, value),
        )
    db.execute("UPDATE companies SET name=? WHERE id=?", (company_name, company_id))
    db.commit()
    return jsonify({"ok": True, "message": "تم حفظ الإعدادات."})


# ---------------------------------------------------------------------------
# الشركات (المدير العام)
# ---------------------------------------------------------------------------


@bp.route("/api/companies")
@api_roles_required("super_admin")
def api_companies() -> Any:
    user = g.get("api_user")
    if not _api_is_system_admin(user):
        return _json_error("غير مصرح", 403)
    from app import get_db

    rows = get_db().execute(
        "SELECT id, code, name, active, created_at FROM companies ORDER BY id"
    ).fetchall()
    companies = []
    for row in rows:
        data = dict(row)
        data["active"] = _bool(data.get("active"))
        data.update(_company_counts(int(row["id"])))
        companies.append(data)
    return jsonify({"ok": True, "companies": companies, "count": len(companies)})


@bp.route("/api/companies", methods=["POST"])
@api_roles_required("super_admin")
def api_company_create() -> Any:
    from app import create_company, get_db

    payload = request.get_json(silent=True) or {}
    code = str(payload.get("code", "")).strip()
    name = str(payload.get("name", "")).strip()
    admin_username = str(payload.get("admin_username", "")).strip()
    admin_name = str(payload.get("admin_name", "")).strip() or f"مدير {name}"
    admin_password = str(payload.get("admin_password", ""))
    if not code or not name:
        return _json_error("رمز الشركة واسمها مطلوبان.", 400)
    if admin_username and len(admin_password) < 8:
        return _json_error("كلمة مرور مدير الشركة يجب ألا تقل عن 8 أحرف.", 400)
    db = get_db()
    try:
        company_id = create_company(db, code, name)
        if admin_username:
            db.execute(
                "INSERT INTO users(username,password_hash,full_name,role,company_id) "
                "VALUES(?,?,?,'admin',?)",
                (admin_username, generate_password_hash(admin_password), admin_name, company_id),
            )
        db.commit()
    except (ValueError, sqlite3.IntegrityError, psycopg.IntegrityError):
        db.rollback()
        return _json_error("تعذر إنشاء الشركة. تأكد من عدم تكرار رمز الشركة أو اسم المستخدم.", 400)
    return jsonify(
        {
            "ok": True,
            "company_id": company_id,
            "message": "تم إنشاء الشركة" + (" وإضافة مديرها." if admin_username else "."),
        }
    )


@bp.route("/api/companies/<int:company_id>", methods=["PUT", "POST"])
@api_roles_required("super_admin")
def api_company_update(company_id: int) -> Any:
    from app import get_db

    db = get_db()
    row = db.execute("SELECT id, name, active FROM companies WHERE id=?", (company_id,)).fetchone()
    if not row:
        return _json_error("الشركة غير موجودة.", 404)
    payload = request.get_json(silent=True) or {}
    name = str(payload.get("name", row["name"])).strip() or row["name"]
    active = payload.get("active", row["active"])
    active_value = 1 if active in (True, 1, "1", "true", "True") else 0
    db.execute("UPDATE companies SET name=?, active=? WHERE id=?", (name, active_value, company_id))
    if name != row["name"]:
        db.execute(
            "INSERT INTO settings(company_id,key,value) VALUES(?,'company_name',?) "
            "ON CONFLICT(company_id,key) DO UPDATE SET value=excluded.value",
            (company_id, name),
        )
    db.commit()
    return jsonify({"ok": True, "message": "تم تحديث بيانات الشركة."})


@bp.route("/api/companies/<int:company_id>/toggle", methods=["POST"])
@api_roles_required("super_admin")
def api_company_toggle(company_id: int) -> Any:
    user = g.get("api_user")
    if not _api_is_system_admin(user):
        return _json_error("غير مصرح", 403)
    from app import get_db

    db = get_db()
    row = db.execute("SELECT active FROM companies WHERE id=?", (company_id,)).fetchone()
    if not row:
        return _json_error("الشركة غير موجودة.", 404)
    db.execute("UPDATE companies SET active=? WHERE id=?", (0 if row["active"] else 1, company_id))
    db.commit()
    return jsonify({"ok": True, "message": "تم تحديث حالة الشركة."})


@bp.route("/api/users/companies")
@api_roles_required("super_admin")
def api_users_companies() -> Any:
    """قائمة مستخدمي شركة محددة للمدير العام (عرض فقط)."""
    from app import get_db

    company_id = request.args.get("company_id", "").strip()
    if not company_id.isdigit():
        return _json_error("حدّد رقم الشركة.", 400)
    rows = _rows_to_dicts(
        get_db().execute(
            "SELECT id, username, full_name, role, active, company_id FROM users "
            "WHERE company_id=? ORDER BY id",
            (int(company_id),),
        ).fetchall()
    )
    for row in rows:
        row["active"] = _bool(row.get("active"))
        row["role_label"] = ROLE_LABELS.get(row["role"], row["role"])
    return jsonify({"ok": True, "users": rows})


# ---------------------------------------------------------------------------
# النسخ الاحتياطي المؤتمت
# ---------------------------------------------------------------------------


@bp.route("/api/admin/backup/export", methods=["GET"])
def api_backup_export() -> Any:
    """تصدير كامل لقاعدة البيانات (JSON) لتخزينه نسخةً احتياطية يومية.

    محمي بـ BACKUP_TOKEN (متغير بيئة على الخادم) حتى لا يعتمد على جلسة تنتهي.
    """
    import hmac
    import json
    import re

    from flask import Response

    from app import DATABASE_URL, get_db

    expected = os.environ.get("BACKUP_TOKEN", "").strip()
    if not expected:
        return _json_error(
            "النسخ الاحتياطي غير مفعّل: عيّن BACKUP_TOKEN في متغيرات بيئة الخادم.", 503
        )
    provided = request.headers.get("Authorization", "")
    if not hmac.compare_digest(provided, f"Bearer {expected}"):
        return _json_error("غير مصرح.", 401)

    db = get_db()
    if DATABASE_URL:
        table_rows = db.execute(
            "SELECT table_name AS name FROM information_schema.tables "
            "WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name"
        ).fetchall()
    else:
        table_rows = db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        ).fetchall()

    tables: dict[str, Any] = {}
    for row in table_rows:
        try:
            name = row["name"]
        except (KeyError, IndexError, TypeError):
            name = list(row.values())[0] if hasattr(row, "values") else row[0]
        if not re.fullmatch(r"[A-Za-z0-9_]+", str(name)):
            continue
        rows = db.execute(f'SELECT * FROM "{name}"').fetchall()
        out = []
        for item in rows:
            out.append(dict(item) if not isinstance(item, dict) else item)
        tables[str(name)] = out

    payload = {
        "ok": True,
        "app": "Laundry Management",
        "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "database": "supabase-postgres" if DATABASE_URL else "sqlite",
        "tables": tables,
        "counts": {name: len(rows) for name, rows in tables.items()},
    }
    body = json.dumps(payload, ensure_ascii=False, default=str)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return Response(
        body,
        mimetype="application/json",
        headers={"Content-Disposition": f'attachment; filename="laundry-backup-{stamp}.json"'},
    )


# ---------------------------------------------------------------------------
# تقرير غسيل سكن الموظفين
# ---------------------------------------------------------------------------


def _housing_query_dates() -> tuple[str, str]:
    from datetime import date

    from app import safe_date

    today = date.today()
    start = safe_date(request.args.get("from", ""), today.replace(day=1).isoformat())
    end = safe_date(request.args.get("to", ""), today.isoformat())
    if start > end:
        start, end = end, start
    return start, end


@bp.route("/api/reports/housing")
@api_roles_required("admin", "supervisor")
def api_housing_report() -> Any:
    from app import housing_report_data

    start, end = _housing_query_dates()
    housing_only = request.args.get("housing") in ("1", "true", "True")
    company = g.api_company
    data = housing_report_data(int(company["id"]), start, end, housing_only)
    data["company_name"] = company["name"]
    return jsonify({"ok": True, **data})


@bp.route("/api/reports/housing/export")
@api_roles_required("admin", "supervisor")
def api_housing_report_export() -> Any:
    from flask import Response

    from app import housing_report_data
    from report_exports import build_housing_csv, build_housing_pdf, build_housing_xlsx

    fmt = request.args.get("format", "pdf").strip().lower()
    if fmt not in ("pdf", "xlsx", "csv"):
        return _json_error("صيغة التصدير يجب أن تكون pdf أو xlsx أو csv.", 400)
    start, end = _housing_query_dates()
    housing_only = request.args.get("housing") in ("1", "true", "True")
    company = g.api_company
    data = housing_report_data(int(company["id"]), start, end, housing_only)
    data["company_name"] = company["name"]
    data["today"] = start
    if fmt == "xlsx":
        payload = build_housing_xlsx(data)
        mimetype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    elif fmt == "csv":
        payload = build_housing_csv(data)
        mimetype = "text/csv; charset=utf-8"
    else:
        payload = build_housing_pdf(data)
        mimetype = "application/pdf"
    filename = f"housing-report-{data['start']}-{data['end']}.{fmt}"
    return Response(
        payload,
        mimetype=mimetype,
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


# ---------------------------------------------------------------------------
# تصدير التقارير PDF / Excel
# ---------------------------------------------------------------------------


@bp.route("/api/reports/export")
@api_company_required
def api_report_export() -> Any:
    from datetime import date as _date

    from flask import Response

    from app import get_setting, safe_date
    from report_exports import build_pdf, build_table_csv, build_xlsx

    fmt = request.args.get("format", "pdf").strip().lower()
    if fmt not in ("pdf", "xlsx", "csv"):
        return _json_error("صيغة التصدير يجب أن تكون pdf أو xlsx أو csv.", 400)
    today = _date.today()
    from_date = safe_date(request.args.get("from", "").strip(), today.replace(day=1).isoformat())
    to_date = safe_date(request.args.get("to", "").strip(), today.isoformat())
    if from_date > to_date:
        from_date, to_date = to_date, from_date
    status = request.args.get("status", "all").strip()
    fulfillment = request.args.get("fulfillment", "all").strip()
    if fulfillment not in ("all", "received", "delivered", "partial"):
        fulfillment = "all"
    search = request.args.get("q", "").strip()
    orders = _filter_orders(from_date, to_date, status, search, fulfillment)
    # البنود مبنية مسبقاً ضمن حمولة كل طلب (استعلامات دفعة واحدة بدل استعلام لكل طلب).
    items_by_order = {int(order["id"]): order.get("items") or [] for order in orders}
    from app import department_summary

    order_ids = [int(order["id"]) for order in orders]
    totals = {
        "approved": sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "approved"),
        "pending": sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "pending"),
        "rejected": sum(float(o.get("subtotal") or 0) for o in orders if o["status"] == "rejected"),
    }
    company = g.api_company
    payload = {
        "company_name": company["name"] if company else "مغسلة الشركة",
        "currency": get_setting("currency", "ريال يمني"),
        "start": from_date or "—",
        "end": to_date or "—",
        "status": status,
        "fulfillment": fulfillment,
        "orders": orders,
        "items_by_order": items_by_order,
        "department_summary": department_summary(orders),
        "totals": totals,
    }
    stamp = f"{from_date or 'all'}-{to_date or 'all'}"
    if fmt == "xlsx":
        data = build_xlsx(payload)
        mimetype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        filename = f"laundry-report-{stamp}.xlsx"
    elif fmt == "csv":
        headers = [
            "رقم الطلب",
            "التاريخ",
            "رقم الموظف",
            "الاسم",
            "الشركة",
            "القسم",
            "الصنف",
            "الكمية",
            "المستلم",
            "المتبقي",
            "الوحدة",
            "سعر الوحدة",
            "الإجمالي",
            "الحالة",
            "التسليم",
            "مستلم الأصناف",
            "وقت الاستلام",
            "مدخل الطلب",
            "ملاحظات",
        ]
        status_labels = {"pending": "بانتظار التأكيد", "approved": "معتمد", "rejected": "مرفوض"}
        csv_rows: list[list[Any]] = []
        for order in orders:
            for item in items_by_order[int(order["id"])]:
                received = item.get("received_quantity")
                quantity = float(item.get("quantity") or 0)
                remaining = max(quantity - float(received or 0), 0.0) if received is not None else quantity
                csv_rows.append(
                    [
                        order.get("reference"),
                        order.get("service_date"),
                        order.get("employee_code"),
                        order.get("person_name") or order.get("employee_name"),
                        order.get("company"),
                        order.get("department"),
                        item.get("item_name"),
                        quantity,
                        received if received is not None else "",
                        remaining,
                        item.get("unit"),
                        item.get("unit_price"),
                        item.get("line_total"),
                        status_labels.get(order.get("status"), order.get("status")),
                        "تم التسليم" if order.get("fulfillment_status") == "delivered" else "لم يُسلَّم",
                        order.get("receiver_name") or "",
                        order.get("received_at") or "",
                        order.get("creator_name") or "",
                        order.get("notes") or "",
                    ]
                )
        data = build_table_csv(headers, csv_rows)
        mimetype = "text/csv; charset=utf-8"
        filename = f"laundry-report-{stamp}.csv"
    else:
        data = build_pdf(payload)
        mimetype = "application/pdf"
        filename = f"laundry-report-{stamp}.pdf"
    response = Response(data, mimetype=mimetype)
    response.headers["Content-Disposition"] = f"attachment; filename={filename}"
    response.headers["Cache-Control"] = "no-store"
    return response


def register(app: Any) -> None:
    app.register_blueprint(bp)



# ---------------------------------------------------------------------------
# تحديث الواجهة OTA (بدون إعادة تثبيت APK)
# ---------------------------------------------------------------------------
# يحزم مجلد dist الخاص بواجهة Next.js كملف ZIP ويخدمه لبروتوكول Capgo.
# المجلد يُقرأ من APP_BUNDLE_DIR أو mobile_app/frontend/dist.
_APP_BUNDLE_CACHE: dict[str, Any] = {}


def _app_bundle_dir() -> str:
    configured = os.environ.get("APP_BUNDLE_DIR", "").strip()
    if configured:
        return configured
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "mobile_app", "frontend", "dist")


def _build_app_bundle() -> dict[str, Any]:
    """يبني حزمة ZIP من dist مع إصدار مشتق من محتواها وبصمة sha256."""
    import hashlib
    import io
    import zipfile

    root = _app_bundle_dir()
    index = os.path.join(root, "index.html")
    if not os.path.isfile(index):
        return {"ok": False, "error": "حزمة الواجهة غير موجودة على الخادم."}
    digest = hashlib.sha256()
    files: list[tuple[str, bytes]] = []
    for base, dirs, names in os.walk(root):
        dirs.sort()
        for name in sorted(names):
            path = os.path.join(base, name)
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            with open(path, "rb") as handle:
                data = handle.read()
            files.append((rel, data))
    # ترتيب ثابت للملفات + طابع زمني ثابت داخل ZIP حتى تتطابق البصمة (sha256)
    # بين جميع عمال gunicorn وبعد كل إعادة تشغيل، وإلا يفشل تحقق Checksum في OTA.
    files.sort(key=lambda item: item[0])
    for rel, data in files:
        digest.update(rel.encode("utf-8"))
        digest.update(b"\x00")
        digest.update(data)
    version = "ota-" + digest.hexdigest()[:12]
    cached = _APP_BUNDLE_CACHE.get(version)
    if cached:
        return cached
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for rel, data in files:
            info = zipfile.ZipInfo(rel, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, data)
    payload = buffer.getvalue()
    result = {
        "ok": True,
        "version": version,
        "zip": payload,
        "checksum": hashlib.sha256(payload).hexdigest(),
    }
    _APP_BUNDLE_CACHE.clear()
    _APP_BUNDLE_CACHE[version] = result
    return result


@bp.route("/api/app/updates", methods=["GET", "POST"])
def api_app_updates() -> Any:
    """نقطة فحص التحديث التي يستدعيها CapacitorUpdater داخل التطبيق.

    ملاحظة: إضافة Capgo (getLatest) ترسل طلب POST بجسم JSON إلى هذا العنوان،
    بينما تسمح GET للفحص اليدوي والمتصفح. الجسم المُرسل لا يُستخدم في الرد.
    """
    bundle = _build_app_bundle()
    if not bundle.get("ok"):
        return jsonify({"error": bundle.get("error") or "لا يوجد تحديث."})
    version = bundle["version"]
    response = jsonify(
        {
            "version": version,
            "url": request.url_root.rstrip("/") + f"/api/app/bundle/{version}.zip",
            "checksum": bundle["checksum"],
        }
    )
    response.headers["Cache-Control"] = "no-store"
    return response


@bp.route("/api/app/bundle/<version>.zip", methods=["GET"])
def api_app_bundle(version: str) -> Any:
    """تنزيل حزمة الواجهة (ZIP) التي وُلدت من dist."""
    bundle = _build_app_bundle()
    if not bundle.get("ok") or bundle.get("version") != version:
        return _json_error("الحزمة غير موجودة.", 404)
    from flask import Response

    return Response(
        bundle["zip"],
        mimetype="application/zip",
        headers={"Cache-Control": "public, max-age=3600"},
    )
