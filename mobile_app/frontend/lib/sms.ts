"use client";

/**
 * إرسال رسائل SMS من شريحة الجهاز (شريحة مشرف السكن أو مدير النظام)
 * عبر جسر Android الأصلي، مع اختيار الشريحة، الصلاحيات، وسجل آخر الإشعارات.
 */

import { apiRequest, settings } from "./offlineStore";
import {
  nativeHasSmsPermission,
  nativeOpenAppSettings,
  nativeRequestSmsPermission,
  nativeSendSms,
  nativeSmsAvailable,
  nativeSmsSubscriptions,
  type SmsSubscription,
} from "./nativeBridge";

export type SimOption = { slot: number; label: string };

/** القالب الافتراضي لإشعار الساكن المتجاوز لمدة التسليم. */
export const DEFAULT_NOTICE_TEMPLATE =
  "عزيزنا {employee}، نود إشعارك بأنه مضى {days} يوم دوام فعلي دون تسليم أغراض النوم الخاصة بك إلى المغسلة. نرجو تسليمها في أقرب وقت ممكن. — مغسلة الغيث";

const KEY_NOTICE_TEMPLATE = "ln_notice_template";
const KEY_NOTICE_LOG = "ln_notice_log";

type NoticeLogEntry = { name: string; phone: string; at: string; days: number | null };
export type NoticeLog = Record<string, NoticeLogEntry>;

const pendingRequests = new Map<string, (error: string | null) => void>();
let sequence = 0;

/* رد الـ Android الأصلي بعد محاولة الإرسال لكل مقطع من الرسالة. */
if (typeof window !== "undefined") {
  (window as unknown as { LaundrySmsCallback?: (requestId: string, error: string | null) => void }).LaundrySmsCallback =
    (requestId, error) => {
      const resolve = pendingRequests.get(String(requestId));
      if (!resolve) return;
      pendingRequests.delete(String(requestId));
      resolve(error ? String(error) : null);
    };
}

export function smsAvailable(): boolean {
  return nativeSmsAvailable();
}

export function hasSmsPermission(): boolean {
  return nativeHasSmsPermission();
}

export function requestSmsPermission(): boolean {
  return nativeRequestSmsPermission();
}

/** فتح إعدادات التطبيق لمنح صلاحية الرسائل يدوياً. */
export function openAppSettings(): boolean {
  return nativeOpenAppSettings();
}

export function onSmsPermission(handler: (granted: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ granted?: boolean }>).detail;
    handler(!!detail?.granted);
  };
  window.addEventListener("laundry-sms-permission", listener);
  return () => window.removeEventListener("laundry-sms-permission", listener);
}

/** الشرائح المتاحة في الجهاز (1-4) مع اسم المشغّل والرقم إن سُمح بقراءته. */
export function simOptions(): SimOption[] {
  const options: SimOption[] = [];
  const seen = new Set<number>();
  for (const sim of nativeSmsSubscriptions()) {
    const slot = Number(sim.simSlotIndex) + 1;
    if (!slot || seen.has(slot)) continue;
    seen.add(slot);
    const name = sim.displayName || sim.carrierName || `الشريحة ${slot}`;
    options.push({ slot, label: sim.number ? `${name} — ${sim.number}` : name });
  }
  if (!options.length) {
    for (let slot = 1; slot <= 4; slot += 1) options.push({ slot, label: `الشريحة ${slot}` });
  }
  return options.sort((a, b) => a.slot - b.slot);
}

function subscriptionForSlot(slot: number): SmsSubscription | null {
  const subscriptions = nativeSmsSubscriptions();
  const wanted = Number(slot) || 1;
  return subscriptions.find((entry) => Number(entry.simSlotIndex) + 1 === wanted) || subscriptions[0] || null;
}

/**
 * هل الخطأ مجرد انتهاء مهلة انتظار تأكيد الشبكة؟ على شبكات CDMA قد يتأخر تأكيد
 * الجزء الثاني من الرسالة الطويلة دقائق، والرسالة تكون قد أُرسلت فعلًا رغم ذلك.
 */
export function isSmsTimeoutError(error: string | null | undefined): boolean {
  const text = String(error || "");
  return (
    text.includes("المهلة") ||
    text.includes("لم يصل تأكيد الإرسال") ||
    text.includes("لم تصل نتيجة الإرسال")
  );
}

/** إرسال رسالة واحدة. يعيد نص الخطأ أو null عند النجاح. */
export function sendSms({
  phone,
  message,
  simSlot = 1,
  onSubmitted,
}: {
  phone: string;
  message: string;
  simSlot?: number;
  /** يُستدعى فور تسليم الرسالة لنظام Android (قبل تأكيد الشبكة الذي قد يتأخر دقائق على CDMA). */
  onSubmitted?: () => void;
}): Promise<string | null> {
  if (!smsAvailable()) return Promise.resolve("إرسال الرسائل متاح داخل تطبيق Android فقط.");
  if (!hasSmsPermission()) return Promise.resolve("لم تُمنح صلاحية إرسال الرسائل بعد.");
  const cleaned = (phone || "").replace(/[^0-9+]/g, "");
  if (!cleaned) return Promise.resolve("رقم الهاتف غير متوفر.");
  if (!message.trim()) return Promise.resolve("نص الرسالة فارغ.");

  sequence += 1;
  const requestId = `sms-${Date.now()}-${sequence}`;
  const sim = subscriptionForSlot(simSlot);
  return new Promise((resolve) => {
    pendingRequests.set(requestId, resolve);
    try {
      nativeSendSms(cleaned, message, sim ? sim.subscriptionId : -1, requestId);
    } catch (error) {
      pendingRequests.delete(requestId);
      resolve(error instanceof Error ? error.message : "تعذر إرسال الرسالة.");
      return;
    }
    // الرسالة أصبحت في عهدة النظام؛ نُبلغ الواجهة فورًا بدل انتظار تأكيد الشبكة.
    if (onSubmitted) {
      try {
        onSubmitted();
      } catch {
        /* لا نُفشل الإرسال بسبب خطأ في الإشعار */
      }
    }
    // مهلة أمان إن لم يصل رد من النظام.
    setTimeout(() => {
      if (pendingRequests.delete(requestId)) resolve("لم يصل تأكيد الإرسال من الجهاز.");
    }, 330_000);
  });
}

/* ------------------------- القالب والسجل المحلي ------------------------- */

export function noticeTemplate(): string {
  if (typeof window === "undefined") return DEFAULT_NOTICE_TEMPLATE;
  return window.localStorage.getItem(KEY_NOTICE_TEMPLATE) || DEFAULT_NOTICE_TEMPLATE;
}

export function saveNoticeTemplate(value: string): void {
  if (typeof window === "undefined") return;
  const text = value.trim();
  if (text) window.localStorage.setItem(KEY_NOTICE_TEMPLATE, text);
  else window.localStorage.removeItem(KEY_NOTICE_TEMPLATE);
}

/** بناء نص الرسالة: يستبدل {employee} باسم الساكن و{days} بعدد أيام الدوام. */
export function buildNoticeMessage(employeeName: string, days: number | null, template: string): string {
  return (template || DEFAULT_NOTICE_TEMPLATE)
    .replaceAll("{employee}", employeeName || "الساكن")
    .replaceAll("{days}", days == null ? "30" : String(days));
}

export function loadNoticeLog(): NoticeLog {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY_NOTICE_LOG) || "{}");
    return parsed && typeof parsed === "object" ? (parsed as NoticeLog) : {};
  } catch {
    return {};
  }
}

export function markNoticeSent(key: string, entry: NoticeLogEntry): NoticeLog {
  const log = loadNoticeLog();
  log[key] = entry;
  // نحتفظ بآخر 500 إشعار فقط حتى لا تتضخم بيانات الجهاز.
  const trimmed = Object.fromEntries(
    Object.entries(log)
      .sort((a, b) => (b[1].at || "").localeCompare(a[1].at || ""))
      .slice(0, 500),
  );
  try {
    window.localStorage.setItem(KEY_NOTICE_LOG, JSON.stringify(trimmed));
  } catch {
    /* مساحة التخزين ممتلئة */
  }
  return trimmed;
}

/** إرسال صندوق رسائل الخادم المعلّق من شريحة الجهاز ثم إبلاغ الخادم بالنتيجة. */
export async function flushSmsOutbox(): Promise<{ sent: number; failed: number }> {
  if (!smsAvailable() || !hasSmsPermission()) return { sent: 0, failed: 0 };
  const res = await apiRequest<{
    ok: boolean;
    messages: Array<{ id: number; phone: string; message: string; sim_slot?: number }>;
  }>("/api/sms/outbox");
  if (!res.ok || !res.data || !Array.isArray(res.data.messages)) return { sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  for (const item of res.data.messages) {
    const error = await sendSms({
      phone: item.phone,
      message: item.message,
      simSlot: Number(item.sim_slot) || 1,
    });
    try {
      await apiRequest(`/api/sms/outbox/${item.id}/result`, {
        method: "POST",
        body: { status: error ? "failed" : "sent", error: error || "" },
      });
    } catch {
      /* يبقى معلّقاً ويُعاد لاحقاً */
    }
    if (error) failed += 1;
    else sent += 1;
  }
  return { sent, failed };
}

/* ------------- رسائل الطلبات من جهاز المتعهد (تعمل دون إنترنت) ------------- */

export const DEFAULT_ORDER_TEMPLATE =
  "عزيزي {employee} تم استلام منكم\n{items}\nرقم طلبكم {reference}\nمتعهد المغسلة ، وشكر";
export const DEFAULT_DELIVERY_TEMPLATE =
  "عزيزي {employee} {delivery}\n{items} للطلب رقم {reference}\nمتعهد المغسلة وشكرا";

const KEY_SMS_SIM = "ln_sms_sim";

/** الشريحة المستخدمة في إرسال رسائل الطلبات (1-4). */
export function getSmsSimSlot(): number {
  if (typeof window === "undefined") return 1;
  return Number(window.localStorage.getItem(KEY_SMS_SIM) || 1) || 1;
}

export function setSmsSimSlot(slot: number): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(KEY_SMS_SIM, String(Math.min(4, Math.max(1, Number(slot) || 1))));
}

/** بناء نص رسالة الطلب أو التسليم مع رقم الطلب والتاريخ واسم الموظف. */
/** الاسم الأول والأخير فقط: «علي محمد مبارك» ← «علي مبارك». */
export function shortName(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] || "";
  return `${parts[0]} ${parts[parts.length - 1]}`;
}

export function buildOrderMessage(
  kind: "created" | "delivered",
  params: { employeeName: string; reference: string; date: string; company?: string; items?: string; receiver?: string },
): string {
  const key = kind === "created" ? "sms_template" : "sms_template_delivery";
  const fallback = kind === "created" ? DEFAULT_ORDER_TEMPLATE : DEFAULT_DELIVERY_TEMPLATE;
  let template = "";
  try {
    template = (settings()[key] || "").trim();
  } catch {
    template = "";
  }
  // القوالب القديمة بدون {items} تُتجاوز: الصيغة المتفق عليها تحمل الأصناف والكميات.
  if (template && !template.includes("{items}")) template = "";
  const delivery = params.receiver ? `تم تسليم الأخ /${params.receiver}` : "تم تسليمكم";
  return (template || fallback)
    .replaceAll("{employee}", shortName(params.employeeName) || "الموظف")
    .replaceAll("{delivery}", delivery)
    .replaceAll("{items}", params.items || "—")
    .replaceAll("{reference}", params.reference || "")
    .replaceAll("{date}", params.date || "")
    .replaceAll("{company}", params.company || "مغسلة الشركة");
}

/**
 * إرسال رسالة الطلب (عند الإنشاء) أو التسليم (عند التسليم) مباشرة من شريحة الجهاز.
 * لا تحتاج إنترنت ولا مزامنة، وتذهب دائماً إلى رقم هاتف الموظف نفسه.
 */
export async function sendOrderNotice(
  kind: "created" | "delivered",
  params: {
    employeeName: string;
    phone: string;
    reference: string;
    date: string;
    items?: string;
    receiver?: string;
    /** يُستدعى فور تسليم الرسالة لنظام Android لإظهار التأكيد مباشرة. */
    onSubmitted?: () => void;
  },
): Promise<string | null> {
  const phone = (params.phone || "").replace(/[^0-9+]/g, "");
  if (!phone) return "الموظف بلا رقم هاتف مسجّل.";
  if (!smsAvailable()) return "إرسال الرسائل متاح داخل تطبيق Android فقط.";
  if (!hasSmsPermission()) return "صلاحية إرسال الرسائل غير ممنوحة.";
  return sendSms({
    phone,
    message: buildOrderMessage(kind, params),
    simSlot: getSmsSimSlot(),
    onSubmitted: params.onSubmitted,
  });
}
