"use client";

/**
 * اختيار رقم هاتف من جهات اتصال الجهاز عبر جسر Android الأصلي (MainActivity).
 * صلاحية READ_CONTACTS تُطلب من النظام تلقائياً عند أول استخدام (pickContact).
 */

import {
  nativeContactsAvailable,
  nativeHasContactsPermission,
  nativeOpenAppSettings,
  nativePickContact,
  nativeRequestContactsPermission,
  type ContactPickResult,
} from "./nativeBridge";

const pendingPicks = new Map<string, (result: ContactPickResult) => void>();
let sequence = 0;

type ContactsWindow = Window & {
  LaundryContactsCallback?: (requestId: string, payload: unknown) => void;
};

if (typeof window !== "undefined") {
  (window as unknown as ContactsWindow).LaundryContactsCallback = (requestId, payload) => {
    const resolve = pendingPicks.get(String(requestId));
    if (!resolve) return;
    pendingPicks.delete(String(requestId));
    let parsed: unknown = payload;
    if (typeof payload === "string") {
      try {
        parsed = JSON.parse(payload);
      } catch {
        parsed = null;
      }
    }
    if (parsed && typeof parsed === "object") {
      resolve(parsed as ContactPickResult);
    } else {
      resolve({ ok: false, error: "تعذر قراءة جهة الاتصال." });
    }
  };
}

export function contactsAvailable(): boolean {
  return nativeContactsAvailable();
}

export function hasContactsPermission(): boolean {
  return nativeHasContactsPermission();
}

export function requestContactsPermission(): boolean {
  return nativeRequestContactsPermission();
}

/** فتح إعدادات التطبيق لمنح صلاحية جهات الاتصال يدوياً بعد رفضها. */
export function openContactsAppSettings(): boolean {
  return nativeOpenAppSettings();
}

export function onContactsPermission(handler: (granted: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ granted?: boolean }>).detail;
    handler(!!detail?.granted);
  };
  window.addEventListener("laundry-contacts-permission", listener);
  return () => window.removeEventListener("laundry-contacts-permission", listener);
}

/**
 * فتح منتقي جهات الاتصال في النظام واختيار رقم هاتف.
 * يطلب صلاحية READ_CONTACTS تلقائياً عند أول استخدام.
 */
export function pickContactFromPhone(): Promise<ContactPickResult> {
  if (!contactsAvailable()) {
    return Promise.resolve({
      ok: false,
      code: "unavailable",
      error: "اختيار جهة الاتصال متاح داخل تطبيق Android فقط.",
    });
  }
  sequence += 1;
  const requestId = `contact-${Date.now()}-${sequence}`;
  return new Promise((resolve) => {
    pendingPicks.set(requestId, resolve);
    try {
      nativePickContact(requestId);
    } catch (error) {
      pendingPicks.delete(requestId);
      resolve({
        ok: false,
        error: error instanceof Error ? error.message : "تعذر فتح جهات الاتصال.",
      });
      return;
    }
    // مهلة طويلة لأن المستخدم قد يتصفّح جهات الاتصال دقائق قبل الاختيار.
    setTimeout(() => {
      if (pendingPicks.delete(requestId)) {
        resolve({ ok: false, code: "timeout", error: "انتهت مهلة اختيار جهة الاتصال." });
      }
    }, 300_000);
  });
}

/**
 * تنظيف رقم جهة الاتصال وتوحيده: تحويل الأرقام العربية/الفارسية، حذف الرموز
 * مثل الأقواس والمسافات، وتحويل البادئة 00 إلى +، ليطابق صيغة التحقق المعتمدة.
 */
export function normalizeContactPhone(raw: string): string {
  const source = (raw || "").trim();
  const hasPlus = source.startsWith("+") || source.startsWith("00");
  let text = source
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[^\d+]/g, "");
  if (text.startsWith("00")) text = text.slice(2);
  const digits = text.replace(/\+/g, "");
  const normalized = hasPlus && digits ? `+${digits}` : digits;
  if (!/^[+0-9][0-9+\- ]{5,19}$/.test(normalized)) return "";
  return normalized;
}
