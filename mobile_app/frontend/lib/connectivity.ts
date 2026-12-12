"use client";

import { useEffect, useState } from "react";
import { backendBaseUrl } from "@/lib/offlineStore";
import { browserOnline, isOnlineNow, markReachable, recentlyReachable } from "@/lib/netStatus";

let inFlight: Promise<boolean> | null = null;

/**
 * فحص فعلي لوصول الخادم عبر /api/mobile/ping.
 * لا يعتمد على navigator.onLine وحدها: قد تكون الشبكة متاحة والخادم متوقفًا.
 */
export async function probeBackend(force = false, timeoutMs = 4500): Promise<boolean> {
  if (!force && recentlyReachable(15_000)) return true;
  if (inFlight) return inFlight;
  const base = backendBaseUrl();
  const url = `${base || ""}/api/mobile/ping`;
  inFlight = (async () => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer =
      typeof window !== "undefined" && controller ? window.setTimeout(() => controller.abort(), timeoutMs) : 0;
    try {
      const res = await fetch(url, { method: "GET", cache: "no-store", signal: controller?.signal });
      markReachable(res.ok);
      return res.ok;
    } catch {
      // فشل الشبكة: إذا كان المتصفح يرى الشبكة متاحة فقد يكون الخادم فقط غير قابل للوصول.
      if (!browserOnline()) markReachable(false);
      return browserOnline();
    } finally {
      if (timer) window.clearTimeout(timer);
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * هوك يراقب حالة الاتصال بالخادم: عند الإقلاع، عند تغيّر الشبكة، عند عودة التطبيق للواجهة،
 * وكل فترة محددة. القيمة الابتدائية true دائمًا لتفادي اختلاف HTML عن ما بعد الترطيب (Hydration).
 */
export function useOnlineStatus(pollMs = 30_000): boolean {
  const [online, setOnline] = useState<boolean>(true);

  useEffect(() => {
    let alive = true;
    const sync = async (force = false) => {
      const ok = await probeBackend(force);
      if (alive) setOnline(ok || browserOnline());
    };
    setOnline(isOnlineNow());
    void sync(true);
    const onOnline = () => {
      setOnline(true);
      markReachable(true);
      void sync(true);
    };
    const onOffline = () => {
      void sync(true);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void sync();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => void sync(), pollMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollMs]);

  return online;
}
