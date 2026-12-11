/* إرسال رسائل تأكيد الاعتماد من شريحة الجوال عبر الجسر الأصلي في APK.

   آلية الإرسال مطابقة لتطبيق الصالون:
   - قائمة شرائح فعلية (subscriptionId + simSlotIndex + الاسم + الرقم).
   - الإرسال يُبلَّغ عبر window.LaundrySmsCallback(requestId, error) بعد رد الشبكة.
   - الرسائل الطويلة تُقسَّم ويعود الرد بعد إرسال كل الأجزاء (أو مهلة 90 ثانية). */

import { apiRequest, settings } from "./store.js";

const DEFAULT_TEMPLATE =
  "عزيزي {employee}، تم اعتماد طلب الغسيل رقم {reference} بتاريخ {date} " +
  "وهو مكتمل وجاهز لاستلامك. شكراً لتعاونكم.";

const pendingRequests = new Map();
let sequence = 0;
let flushing = false;

function bridge() {
  return typeof window !== "undefined" && window.LaundryApp ? window.LaundryApp : null;
}

export function smsAvailable() {
  const native = bridge();
  // الجسر القديم (قبل 1.2.4) لا يدعم الإبلاغ بنتيجة الإرسال ولا قائمة الشرائح.
  return !!(
    native &&
    typeof native.sendSms === "function" &&
    typeof native.listSmsSubscriptions === "function"
  );
}

/** الشرائح الفعّالة في الجهاز (مصفوفة فارغة في المتصفح العادي). */
export function smsSubscriptions() {
  const native = bridge();
  if (!native || typeof native.listSmsSubscriptions !== "function") return [];
  try {
    const list = JSON.parse(native.listSmsSubscriptions() || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** خيارات الشريحة للعرض: الشريحة الفعلية إن توفرت وإلا 1-4. */
export function simOptions() {
  const options = [];
  const seen = new Set();
  for (const sim of smsSubscriptions()) {
    const slot = Number(sim.simSlotIndex) + 1;
    if (!slot || seen.has(slot)) continue;
    seen.add(slot);
    const name = sim.displayName || sim.carrierName || `الشريحة ${slot}`;
    options.push({ slot, label: sim.number ? `${name} · ${sim.number}` : name });
  }
  if (!options.length) {
    for (let slot = 1; slot <= 4; slot++) options.push({ slot, label: `الشريحة ${slot}` });
  }
  return options.sort((a, b) => a.slot - b.slot);
}

export function hasSmsPermission() {
  const native = bridge();
  if (!native || typeof native.hasSmsPermission !== "function") return false;
  try {
    return !!native.hasSmsPermission();
  } catch {
    return false;
  }
}

export function requestSmsPermission() {
  const native = bridge();
  if (!native || typeof native.requestSmsPermission !== "function") return false;
  try {
    native.requestSmsPermission();
    return true;
  } catch {
    return false;
  }
}

export function onSmsPermission(handler) {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  window.addEventListener("laundry-sms-permission", (event) => {
    if (typeof handler === "function") handler(!!(event.detail && event.detail.granted));
  });
}

/* يستدعيها الجسر الأصلي عند وصول نتيجة الإرسال الفعلية من الشبكة. */
if (typeof window !== "undefined") {
  window.LaundrySmsCallback = (requestId, error) => {
    const resolve = pendingRequests.get(String(requestId));
    if (!resolve) return;
    pendingRequests.delete(String(requestId));
    resolve(error ? String(error) : null);
  };
}

/** يرسل رسالة ويعيد Promise ينتهي عند إبلاغ الشبكة بالنتيجة (أو المهلة). */
export function sendSms({ phone, message, subscriptionId }) {
  const native = bridge();
  if (!native || typeof native.sendSms !== "function") {
    return Promise.resolve("إرسال SMS غير متاح في هذه النسخة");
  }
  if (!hasSmsPermission()) return Promise.resolve("لم يُمنح إذن إرسال الرسائل");
  sequence += 1;
  const requestId = `sms-${Date.now()}-${sequence}`;
  return new Promise((resolve) => {
    pendingRequests.set(requestId, resolve);
    try {
      native.sendSms(
        String(phone || ""),
        String(message || ""),
        Number(subscriptionId) || -1,
        requestId,
      );
    } catch (err) {
      pendingRequests.delete(requestId);
      resolve(err && err.message ? err.message : "تعذر إرسال الرسالة");
      return;
    }
    // حماية إضافية إن لم يبلغ الجسر الأصلي بالنتيجة.
    setTimeout(() => {
      if (pendingRequests.delete(requestId)) resolve("لم تصل نتيجة الإرسال من الشبكة.");
    }, 95000);
  });
}

export function smsTemplate() {
  return settings().sms_template || DEFAULT_TEMPLATE;
}

/* ---------- رسائل الاستلام/التسليم: إرسال مباشر من الجهاز دون إنترنت ---------- */

const KEY_LOCAL_SMS = "ln_pending_sms";

function loadLocalQueue() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY_LOCAL_SMS) || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveLocalQueue(list) {
  try {
    localStorage.setItem(KEY_LOCAL_SMS, JSON.stringify(list.slice(-300)));
  } catch {
    /* التخزين ممتلئ */
  }
}

export function pendingLocalSmsCount() {
  return loadLocalQueue().length;
}

function subscriptionForSlot(slot) {
  const subscriptions = smsSubscriptions();
  const wanted = Number(slot) || 1;
  const sim = subscriptions.find((entry) => Number(entry.simSlotIndex) + 1 === wanted);
  return sim || subscriptions[0] || null;
}

/** يرسل رسالة محلية الآن إن أمكن، وإلا يحفظها في طابور الجهاز لتُرسل لاحقاً. */
export async function sendLocalSms({ phone, message, simSlot = 1 }) {
  if (!phone || !message) return { sent: false, queued: false, error: "رقم أو نص ناقص" };
  if (!smsAvailable() || !hasSmsPermission()) {
    const queue = loadLocalQueue();
    queue.push({
      phone: String(phone),
      message: String(message),
      sim_slot: Number(simSlot) || 1,
      created_at: new Date().toISOString(),
    });
    saveLocalQueue(queue);
    return { sent: false, queued: true, error: "" };
  }
  const sim = subscriptionForSlot(simSlot);
  const error = await sendSms({ phone, message, subscriptionId: sim ? sim.subscriptionId : undefined });
  return { sent: error == null, queued: false, error: error || "" };
}

/** إرسال الرسائل المحفوظة على الجهاز بعد منح الإذن أو عند العودة للتطبيق. */
export async function flushLocalSmsQueue() {
  const queue = loadLocalQueue();
  if (!queue.length || !smsAvailable() || !hasSmsPermission()) return 0;
  const remaining = [];
  let sent = 0;
  for (const entry of queue) {
    const sim = subscriptionForSlot(entry.sim_slot);
    const error = await sendSms({
      phone: entry.phone,
      message: entry.message,
      subscriptionId: sim ? sim.subscriptionId : undefined,
    });
    if (error == null) sent += 1;
    else remaining.push(entry);
  }
  saveLocalQueue(remaining);
  return sent;
}

/** يجلب كل الرسائل المعلّقة ويرسلها دفعة واحدة، ثم يبلّغ الخادم بنتيجة كل رسالة. */
export async function flushSmsOutbox({ requestPermission = false } = {}) {
  if (flushing || !smsAvailable() || (typeof navigator !== "undefined" && navigator.onLine === false)) {
    return { sent: 0, failed: 0 };
  }
  flushing = true;
  try {
    if (!hasSmsPermission()) {
      if (!requestPermission || !requestSmsPermission()) return { sent: 0, failed: 0 };
      // طلب الإذن غير متزامن؛ الإرسال يتم في الدورة التالية بعد منح الإذن.
      return { sent: 0, failed: 0, waitingPermission: true };
    }
    // أولاً الرسائل المحفوظة على الجهاز (استلام/تسليم) ثم رسائل اعتماد الخادم.
    const localSent = await flushLocalSmsQueue();
    const res = await apiRequest("/api/sms/outbox");
    if (!res.ok || !res.data || !Array.isArray(res.data.messages)) return { sent: 0, failed: 0 };
    const subscriptions = smsSubscriptions();
    let sent = 0;
    let failed = 0;
    for (const item of res.data.messages) {
      const id = Number(item.id);
      if (!id || !item.phone || !item.message) continue;
      // مطابقة الشريحة المختارة عند تسجيل الطلب (رقم الشريحة) بـ subscriptionId الفعلي.
      const slot = Number(item.sim_slot) || 1;
      const sim =
        subscriptions.find((entry) => Number(entry.simSlotIndex) + 1 === slot) || subscriptions[0];
      const error = await sendSms({
        phone: item.phone,
        message: item.message,
        subscriptionId: sim ? sim.subscriptionId : undefined,
      });
      try {
        await apiRequest(`/api/sms/outbox/${id}/result`, {
          method: "POST",
          body: { status: error ? "failed" : "sent", error: error || "" },
        });
      } catch {
        /* تعذّر إبلاغ الخادم لا يمنع متابعة باقي الرسائل. */
      }
      if (error) failed += 1;
      else sent += 1;
    }
    return { sent: sent + localSent, failed };
  } catch {
    return { sent: 0, failed: 0 };
  } finally {
    flushing = false;
  }
}
