/**
 * حالة الاتصال "بالخادم" وليس بالشبكة فقط.
 *
 * navigator.onLine قد تكون true حتى لو كان الخادم غير قابل للوصول، لذلك نحتفظ
 * بآخر نتيجة فحص فعلية مع وقتها، وتُستخدم في شارات "متصل / دون اتصال" في الواجهة.
 */

let reachable = false;
let checkedAt = 0;
const FRESH_MS = 90_000;

/** تسجيل نتيجة آخر فحص للخادم. */
export function markReachable(ok: boolean): void {
  reachable = ok;
  checkedAt = Date.now();
}

/** هل كان الخادم قابلاً للوصول حديثًا (خلال المدة المحددة)؟ */
export function recentlyReachable(maxAgeMs: number = FRESH_MS): boolean {
  return reachable && Date.now() - checkedAt <= maxAgeMs;
}

/** حالة الشبكة كما يراها المتصفح/WebView. */
export function browserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return typeof navigator.onLine === "boolean" ? navigator.onLine : true;
}

/** متصل = شبكة متاحة أو خادم تم الوصول إليه حديثًا. */
export function isOnlineNow(): boolean {
  return browserOnline() || recentlyReachable();
}
