"use client";

import { useEffect } from "react";

/**
 * تجهيز محدّث الواجهة (OTA) عند العمل داخل تطبيق APK.
 *
 * داخل المتصفح العادي لا يفعل شيئًا. داخل Capacitor:
 * - notifyAppReady(): يخبر المحدّث أن الواجهة المحزومة أقلعت بنجاح، وإلا فقد يُرجع النسخة السابقة.
 * - عند إضافة خادم تحديثات متوافق لاحقًا، تُضاف مراقبة updateAvailable هنا كما في تطبيق السائق.
 */
export default function NativeUpdater() {
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { Capacitor } = await import("@capacitor/core");
        if (!Capacitor.isNativePlatform()) return;
        const { CapacitorUpdater } = await import("@capgo/capacitor-updater");
        if (cancelled) return;
        await CapacitorUpdater.notifyAppReady();
      } catch {
        /* المحدّث غير متاح (نسخة ويب أو بدون إضافة) — يتجاهل بهدوء */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
