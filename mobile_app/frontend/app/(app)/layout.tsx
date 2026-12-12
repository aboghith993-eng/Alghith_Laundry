"use client";

import AppShell from "@/components/AppShell";
import { LoadingBlock } from "@/components/ui";
import { useAuthGuard } from "@/lib/authGuard";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const ready = useAuthGuard();

  if (!ready) {
    return (
      <div className="login-page">
        <LoadingBlock label="جارٍ تجهيز بياناتك..." />
      </div>
    );
  }

  return <AppShell>{children}</AppShell>;
}
