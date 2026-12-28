"use client";

/**
 * ط¥ط±ط³ط§ظ„ ط±ط³ط§ط¦ظ„ SMS ظ…ظ† ط´ط±ظٹط­ط© ط§ظ„ط¬ظ‡ط§ط² (ط´ط±ظٹط­ط© ظ…ط´ط±ظپ ط§ظ„ط³ظƒظ† ط£ظˆ ظ…ط¯ظٹط± ط§ظ„ظ†ط¸ط§ظ…)
 * ط¹ط¨ط± ط¬ط³ط± Android ط§ظ„ط£طµظ„ظٹطŒ ظ…ط¹ ط§ط®طھظٹط§ط± ط§ظ„ط´ط±ظٹط­ط©طŒ ط§ظ„طµظ„ط§ط­ظٹط§طھطŒ ظˆط³ط¬ظ„ ط¢ط®ط± ط§ظ„ط¥ط´ط¹ط§ط±ط§طھ.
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

/** ط§ظ„ظ‚ط§ظ„ط¨ ط§ظ„ط§ظپطھط±ط§ط¶ظٹ ظ„ط¥ط´ط¹ط§ط± ط§ظ„ط³ط§ظƒظ† ط§ظ„ظ…طھط¬ط§ظˆط² ظ„ظ…ط¯ط© ط§ظ„طھط³ظ„ظٹظ…. */
export const DEFAULT_NOTICE_TEMPLATE =
  "ط¹ط²ظٹط²ظ†ط§ {employee}طŒ ظ†ظˆط¯ ط¥ط´ط¹ط§ط±ظƒ ط¨ط£ظ†ظ‡ ظ…ط¶ظ‰ {days} ظٹظˆظ… ط¯ظˆط§ظ… ظپط¹ظ„ظٹ ط¯ظˆظ† طھط³ظ„ظٹظ… ط£ط؛ط±ط§ط¶ ط§ظ„ظ†ظˆظ… ط§ظ„ط®ط§طµط© ط¨ظƒ ط¥ظ„ظ‰ ط§ظ„ظ…ط؛ط³ظ„ط©. ظ†ط±ط¬ظˆ طھط³ظ„ظٹظ…ظ‡ط§ ظپظٹ ط£ظ‚ط±ط¨ ظˆظ‚طھ ظ…ظ…ظƒظ†. â€” ظ…ط؛ط³ظ„ط© ط§ظ„ط؛ظٹط«";

const KEY_NOTICE_TEMPLATE = "ln_notice_template";
const KEY_NOTICE_LOG = "ln_notice_log";

type NoticeLogEntry = { name: string; phone: string; at: string; days: number | null };
export type NoticeLog = Record<string, NoticeLogEntry>;

const pendingRequests = new Map<string, (error: string | null) => void>();
let sequence = 0;

/* ط±ط¯ ط§ظ„ظ€ Android ط§ظ„ط£طµظ„ظٹ ط¨ط¹ط¯ ظ…ط­ط§ظˆظ„ط© ط§ظ„ط¥ط±ط³ط§ظ„ ظ„ظƒظ„ ظ…ظ‚ط·ط¹ ظ…ظ† ط§ظ„ط±ط³ط§ظ„ط©. */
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

/** ط§ظ„ط´ط±ط§ط¦ط­ ط§ظ„ظ…طھط§ط­ط© ظپظٹ ط§ظ„ط¬ظ‡ط§ط² (1-4) ظ…ط¹ ط§ط³ظ… ط§ظ„ظ…ط´ط؛ظ‘ظ„ ظˆط§ظ„ط±ظ‚ظ… ط¥ظ† ط³ظڈظ…ط­ ط¨ظ‚ط±ط§ط،طھظ‡. */
export function simOptions(): SimOption[] {
  const options: SimOption[] = [];
  const seen = new Set<number>();
  for (const sim of nativeSmsSubscriptions()) {
    const slot = Number(sim.simSlotIndex) + 1;
    if (!slot || seen.has(slot)) continue;
    seen.add(slot);
    const name = sim.displayName || sim.carrierName || `ط§ظ„ط´ط±ظٹط­ط© ${slot}`;
    options.push({ slot, label: sim.number ? `${name} â€” ${sim.number}` : name });
  }
  if (!options.length) {
    for (let slot = 1; slot <= 4; slot += 1) options.push({ slot, label: `ط§ظ„ط´ط±ظٹط­ط© ${slot}` });
  }
  return options.sort((a, b) => a.slot - b.slot);
}

function subscriptionForSlot(slot: number): SmsSubscription | null {
  const subscriptions = nativeSmsSubscriptions();
  const wanted = Number(slot) || 1;
  return subscriptions.find((entry) => Number(entry.simSlotIndex) + 1 === wanted) || subscriptions[0] || null;
}

/** ط¥ط±ط³ط§ظ„ ط±ط³ط§ظ„ط© ظˆط§ط­ط¯ط©. ظٹط¹ظٹط¯ ظ†طµ ط§ظ„ط®ط·ط£ ط£ظˆ null ط¹ظ†ط¯ ط§ظ„ظ†ط¬ط§ط­. */
export function sendSms({
  phone,
  message,
  simSlot = 1,
}: {
  phone: string;
  message: string;
  simSlot?: number;
}): Promise<string | null> {  if (!smsAvailable()) return Promise.resolve("ط¥ط±ط³ط§ظ„ ط§ظ„ط±ط³ط§ط¦ظ„ ظ…طھط§ط­ ط¯ط§ط®ظ„ طھط·ط¨ظٹظ‚ Android ظپظ‚ط·.");
  if (!hasSmsPermission()) return Promise.resolve("ظ„ظ… طھظڈظ…ظ†ط­ طµظ„ط§ط­ظٹط© ط¥ط±ط³ط§ظ„ ط§ظ„ط±ط³ط§ط¦ظ„ ط¨ط¹ط¯.");
  const cleaned = (phone || "").replace(/[^0-9+]/g, "");
  if (!cleaned) return Promise.resolve("ط±ظ‚ظ… ط§ظ„ظ‡ط§طھظپ ط؛ظٹط± ظ…طھظˆظپط±.");
  if (!message.trim()) return Promise.resolve("ظ†طµ ط§ظ„ط±ط³ط§ظ„ط© ظپط§ط±ط؛.");

  sequence += 1;
  const requestId = `sms-${Date.now()}-${sequence}`;
  const sim = subscriptionForSlot(simSlot);
  return new Promise((resolve) => {
    pendingRequests.set(requestId, resolve);
    try {
      nativeSendSms(cleaned, message, sim ? sim.subscriptionId : -1, requestId);
    } catch (error) {
      pendingRequests.delete(requestId);
      resolve(error instanceof Error ? error.message : "طھط¹ط°ط± ط¥ط±ط³ط§ظ„ ط§ظ„ط±ط³ط§ظ„ط©.");
      return;
    }
    // ظ…ظ‡ظ„ط© ط£ظ…ط§ظ† ط¥ظ† ظ„ظ… ظٹطµظ„ ط±ط¯ ظ…ظ† ط§ظ„ظ†ط¸ط§ظ….
    setTimeout(() => {
      if (pendingRequests.delete(requestId)) resolve("ظ„ظ… ظٹطµظ„ طھط£ظƒظٹط¯ ط§ظ„ط¥ط±ط³ط§ظ„ ظ…ظ† ط§ظ„ط¬ظ‡ط§ط².");
    }, 330_000);
  });
}

/* ------------------------- ط§ظ„ظ‚ط§ظ„ط¨ ظˆط§ظ„ط³ط¬ظ„ ط§ظ„ظ…ط­ظ„ظٹ ------------------------- */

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

/** ط¨ظ†ط§ط، ظ†طµ ط§ظ„ط±ط³ط§ظ„ط©: ظٹط³طھط¨ط¯ظ„ {employee} ط¨ط§ط³ظ… ط§ظ„ط³ط§ظƒظ† ظˆ{days} ط¨ط¹ط¯ط¯ ط£ظٹط§ظ… ط§ظ„ط¯ظˆط§ظ…. */
export function buildNoticeMessage(employeeName: string, days: number | null, template: string): string {
  return (template || DEFAULT_NOTICE_TEMPLATE)
    .replaceAll("{employee}", employeeName || "ط§ظ„ط³ط§ظƒظ†")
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
  // ظ†ط­طھظپط¸ ط¨ط¢ط®ط± 500 ط¥ط´ط¹ط§ط± ظپظ‚ط· ط­طھظ‰ ظ„ط§ طھطھط¶ط®ظ… ط¨ظٹط§ظ†ط§طھ ط§ظ„ط¬ظ‡ط§ط².
  const trimmed = Object.fromEntries(
    Object.entries(log)
      .sort((a, b) => (b[1].at || "").localeCompare(a[1].at || ""))
      .slice(0, 500),
  );
  try {
    window.localStorage.setItem(KEY_NOTICE_LOG, JSON.stringify(trimmed));
  } catch {
    /* ظ…ط³ط§ط­ط© ط§ظ„طھط®ط²ظٹظ† ظ…ظ…طھظ„ط¦ط© */
  }
  return trimmed;
}

/** ط¥ط±ط³ط§ظ„ طµظ†ط¯ظˆظ‚ ط±ط³ط§ط¦ظ„ ط§ظ„ط®ط§ط¯ظ… ط§ظ„ظ…ط¹ظ„ظ‘ظ‚ ظ…ظ† ط´ط±ظٹط­ط© ط§ظ„ط¬ظ‡ط§ط² ط«ظ… ط¥ط¨ظ„ط§ط؛ ط§ظ„ط®ط§ط¯ظ… ط¨ط§ظ„ظ†طھظٹط¬ط©. */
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
      /* ظٹط¨ظ‚ظ‰ ظ…ط¹ظ„ظ‘ظ‚ط§ظ‹ ظˆظٹظڈط¹ط§ط¯ ظ„ط§ط­ظ‚ط§ظ‹ */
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
  params: { employeeName: string; phone: string; reference: string; date: string; items?: string; receiver?: string },
): Promise<string | null> {
  const phone = (params.phone || "").replace(/[^0-9+]/g, "");
  if (!phone) return "الموظف بلا رقم هاتف مسجّل.";
  if (!smsAvailable()) return "إرسال الرسائل متاح داخل تطبيق Android فقط.";
  if (!hasSmsPermission()) return "صلاحية إرسال الرسائل غير ممنوحة.";
  return sendSms({ phone, message: buildOrderMessage(kind, params), simSlot: getSmsSimSlot() });
}