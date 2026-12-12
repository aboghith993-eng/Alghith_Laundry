"use client";

/**
 * حارس الجلسة داخل صفحات التطبيق: يتحقق من تسجيل الدخول والصلاحيات
 * ويحوّل المستخدم إلى الصفحة السليمة عند الحاجة.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useApp } from "@/lib/store";
import { homeForRole, roleAllowed } from "@/lib/nav";
import type { UserRole } from "@/lib/types";

export function useAuthGuard(roles?: Array<UserRole | string>): boolean {
  const { ready, session } = useApp();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    if (!session) {
      router.replace("/");
      return;
    }
    if (!roleAllowed(session.role, roles)) {
      router.replace(homeForRole(session.role));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, session, router]);

  return ready && !!session;
}
