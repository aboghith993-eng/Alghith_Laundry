/**
 * طبقة الجلسة والهوية على الجهاز.
 *
 * التخزين الفعلي للجلسة والرموز (tokens) موجود داخل offlineStore لأن المزامنة
 * تحتاجها في كل طلب. هذه الوحدة تجمع واجهة موحّدة للجلسة والهوية (بنفس تقسيم
 * تطبيق رحلات السائقين: session / offlineStore) وتضيف معرّف الجهاز.
 */

import {
  fullSignOut,
  hasLocalPin,
  hasSession,
  isLocked,
  isOnlineSession,
  lockApp,
  setLocalPin,
  state,
  unlockLocal,
  verifyLocalPin,
} from "@/lib/offlineStore";
import type { SessionUser, Tokens } from "@/lib/types";

const DEVICE_KEY = "ln_device_id";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

/** معرّف ثابت لهذا الجهاز يُستخدم في التشخيص وتتبع الجلسات. */
export function deviceId(): string {
  if (!hasWindow()) return "";
  let id = window.localStorage.getItem(DEVICE_KEY) || "";
  if (!id) {
    const raw =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    id = raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || `dev${Date.now()}`;
    window.localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function currentSession(): SessionUser | null {
  return state.session;
}

export function currentTokens(): Tokens | null {
  return state.tokens;
}

export { hasLocalPin, hasSession, isLocked, isOnlineSession, lockApp, setLocalPin, unlockLocal, verifyLocalPin };
export { fullSignOut };
