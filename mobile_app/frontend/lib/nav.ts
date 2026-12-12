/**
 * مسارات التنقل وأدوار المستخدمين.
 * تطبيق المغسلة يستخدم مسارًا واحدًا للرئيسية لكل الأدوار، وتبقى الدوال
 * جاهزة للتوسّع (مثل تطبيق رحلات السائقين الذي يوزّع الأدوار على صفحات مختلفة).
 */

import type { UserRole } from "./types";

/** مسار الصفحة كما تعرضه Next.js (التطبيق يعمل من جذر النطاق المحلي). */
export function routePath(path: string): string {
  return path;
}

/** هل المسار الحالي هو المسار المطلوب؟ (يتجاهل الشرطة الأخيرة). */
export function isCurrentPath(path: string): boolean {
  if (typeof window === "undefined") return false;
  const current = window.location.pathname.replace(/\/+$/, "") || "/";
  const target = path.replace(/\/+$/, "") || "/";
  return current === target;
}

/** الصفحة الرئيسية المناسبة للدور. */
export function homeForRole(_role?: UserRole | string): string {
  return "/home";
}

/** الأدوار المسموح لها بالدخول إلى لوحة الإدارة داخل التطبيق. */
export function roleAllowed(role: UserRole | string | undefined, allowed?: Array<UserRole | string>): boolean {
  if (!allowed || allowed.length === 0) return true;
  return !!role && allowed.includes(role);
}
