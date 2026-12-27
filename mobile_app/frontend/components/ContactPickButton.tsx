"use client";

import { useEffect, useState } from "react";
import { Contact } from "lucide-react";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/store";
import {
  contactsAvailable,
  normalizeContactPhone,
  pickContactFromPhone,
} from "@/lib/contacts";

/**
 * زر «من جهات الاتصال»: يفتح منتقي جهات الاتصال في Android ويطلب صلاحية
 * READ_CONTACTS عند أول استخدام، ثم يعيد الرقم المختار جاهزاً للحقل.
 * لا يظهر في المتصفح العادي أو في نسخ APK القديمة التي لا تحتوي الجسر الأصلي.
 */
export default function ContactPickButton({
  onPick,
  label = "من جهات الاتصال",
  disabled = false,
}: {
  onPick: (phone: string, name?: string) => void;
  label?: string;
  disabled?: boolean;
}) {
  const { toast } = useApp();
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAvailable(contactsAvailable());
  }, []);

  if (!available) return null;

  async function handlePick() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await pickContactFromPhone();
      if (!result.ok) {
        if (result.code === "cancelled") return;
        if (result.code === "permission_denied") {
          toast(
            "لم يُمنح إذن الوصول إلى جهات الاتصال. فعّله من إعدادات التطبيق ← الصلاحيات ← جهات الاتصال.",
            "error",
          );
          return;
        }
        toast(result.error || "تعذر اختيار جهة الاتصال.", "error");
        return;
      }
      const phone = normalizeContactPhone(result.phone || "");
      if (!phone) {
        toast("رقم جهة الاتصال غير صالح.", "error");
        return;
      }
      onPick(phone, result.name || "");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      icon={Contact}
      loading={busy}
      disabled={disabled}
      onClick={() => void handlePick()}
    >
      {label}
    </Button>
  );
}
