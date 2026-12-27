/**
 * جسر التطبيق الأصلي (Android WebView) الذي يزوّده MainActivity عبر window.LaundryApp:
 * الطباعة، فتح الملفات، المشاركة، وإرسال رسائل SMS من شريحة الجهاز.
 *
 * على المتصفح العادي لا يوجد الجسر، فتعمل كل الدوال هنا بأمان دون تنفيذ أي شيء.
 */

export type SmsSubscription = {
  subscriptionId: number;
  simSlotIndex: number;
  carrierName?: string;
  displayName?: string;
  number?: string;
};

export type ContactPickResult = {
  ok: boolean;
  phone?: string;
  name?: string;
  code?: string;
  error?: string;
};

type LaundryNative = {
  canPrint?: () => boolean;
  printHtml?: (jobName: string, html: string) => void;
  openFile?: (fileName: string, mime: string, base64: string) => void;
  shareText?: (subject: string, text: string) => void;
  notify?: (message: string) => void;
  hasSmsPermission?: () => boolean;
  requestSmsPermission?: () => void;
  openAppSettings?: () => void;
  listSmsSubscriptions?: () => string;
  sendSms?: (phone: string, message: string, subscriptionId: number, requestId: string) => void;
  hasContactsPermission?: () => boolean;
  requestContactsPermission?: () => void;
  pickContact?: (requestId: string) => void;
};

function bridge(): LaundryNative | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { LaundryApp?: LaundryNative }).LaundryApp || null;
}

export function isNativeBridgeAvailable(): boolean {
  return !!bridge();
}

export function nativeShareText(subject: string, text: string): boolean {
  const native = bridge();
  if (!native || typeof native.shareText !== "function") return false;
  try {
    native.shareText(subject, text);
    return true;
  } catch {
    return false;
  }
}

export function nativeNotify(message: string): void {
  const native = bridge();
  if (!native || typeof native.notify !== "function") return;
  try {
    native.notify(message);
  } catch {
    /* تجاهل */
  }
}

/* ------------------------------- SMS ------------------------------- */

export function nativeSmsAvailable(): boolean {
  const native = bridge();
  return !!(native && typeof native.sendSms === "function" && typeof native.listSmsSubscriptions === "function");
}

export function nativeHasSmsPermission(): boolean {
  const native = bridge();
  if (!native || typeof native.hasSmsPermission !== "function") return false;
  try {
    return !!native.hasSmsPermission();
  } catch {
    return false;
  }
}

export function nativeRequestSmsPermission(): boolean {
  const native = bridge();
  if (!native || typeof native.requestSmsPermission !== "function") return false;
  try {
    native.requestSmsPermission();
    return true;
  } catch {
    return false;
  }
}

/** فتح إعدادات التطبيق في Android (لمنح الصلاحية يدوياً بعد رفضها). */
export function nativeOpenAppSettings(): boolean {
  const native = bridge();
  if (!native || typeof native.openAppSettings !== "function") return false;
  try {
    native.openAppSettings();
    return true;
  } catch {
    return false;
  }
}

export function nativeSmsSubscriptions(): SmsSubscription[] {
  const native = bridge();
  if (!native || typeof native.listSmsSubscriptions !== "function") return [];
  try {
    const list = JSON.parse(native.listSmsSubscriptions() || "[]");
    return Array.isArray(list) ? (list as SmsSubscription[]) : [];
  } catch {
    return [];
  }
}

export function nativeSendSms(
  phone: string,
  message: string,
  subscriptionId: number,
  requestId: string,
): void {
  const native = bridge();
  if (!native || typeof native.sendSms !== "function") throw new Error("إرسال الرسائل متاح داخل تطبيق Android فقط.");
  native.sendSms(phone, message, subscriptionId, requestId);
}

/* ---------------------------- جهات الاتصال ---------------------------- */

export function nativeContactsAvailable(): boolean {
  const native = bridge();
  return !!(native && typeof native.pickContact === "function");
}

export function nativeHasContactsPermission(): boolean {
  const native = bridge();
  if (!native || typeof native.hasContactsPermission !== "function") return false;
  try {
    return !!native.hasContactsPermission();
  } catch {
    return false;
  }
}

export function nativeRequestContactsPermission(): boolean {
  const native = bridge();
  if (!native || typeof native.requestContactsPermission !== "function") return false;
  try {
    native.requestContactsPermission();
    return true;
  } catch {
    return false;
  }
}

export function nativePickContact(requestId: string): void {
  const native = bridge();
  if (!native || typeof native.pickContact !== "function") {
    throw new Error("اختيار جهة الاتصال متاح داخل تطبيق Android فقط.");
  }
  native.pickContact(requestId);
}
