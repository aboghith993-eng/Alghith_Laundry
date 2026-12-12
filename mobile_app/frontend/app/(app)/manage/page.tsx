"use client";

/**
 * مركز الإدارة: روابط صفحات الإدارة الفرعية.
 * ضروري على الجوال لأن الشريط السفلي يعرض عنصرًا واحدًا لكل مجموعة،
 * وكانت الصفحات الفرعية (المستخدمون/الإشعارات) غير قابلة للوصول.
 */

import Link from "next/link";
import { ChevronLeft, MessageCircle, ShieldCheck, UsersRound } from "lucide-react";
import { Card, PageHead } from "@/components/ui";
import { useApp } from "@/lib/store";
import { canManageEmployees, canViewSettings } from "@/lib/permissions";

export default function ManagePage() {
  const { session } = useApp();
  const admin = canViewSettings(session);
  const canManage = canManageEmployees(session);

  const links = [
    canManage
      ? { href: "/employees", title: "الموظفون", desc: "البيانات الأساسية وأرقام الهواتف", icon: UsersRound }
      : null,
    canManage
      ? { href: "/notify", title: "إشعار الساكنين", desc: "المتجاوزون لمدة التسليم ورسائل SMS", icon: MessageCircle }
      : null,
    admin
      ? { href: "/users", title: "المستخدمون", desc: "الحسابات والأدوار وكلمات المرور", icon: ShieldCheck }
      : null,
    admin
      ? { href: "/services", title: "الخدمات والأسعار", desc: "إضافة وتعديل أسعار الخدمات", icon: ShieldCheck }
      : null,
    admin
      ? { href: "/settings", title: "الإعدادات", desc: "الخادم والمزامنة ورسائل SMS", icon: ShieldCheck }
      : null,
  ].filter(Boolean) as Array<{ href: string; title: string; desc: string; icon: typeof UsersRound }>;

  return (
    <div className="stack-lg">
      <PageHead eyebrow="مركز التحكم" title="الإدارة" subtitle="كل صفحات الإدارة في مكان واحد." />
      <div className="quick-grid">
        {links.map(({ href, title, desc, icon: Icon }) => (
          <Link key={href} href={href} className="quick-tile">
            <span className="quick-icon">
              <Icon size={20} />
            </span>
            <strong>{title}</strong>
            <small>{desc}</small>
            <ChevronLeft size={15} style={{ position: "absolute", insetInlineEnd: 12, top: 14, opacity: 0.5 }} />
          </Link>
        ))}
      </div>
      {!links.length && (
        <Card>
          <div className="muted small" style={{ padding: 12 }}>
            لا توجد صفحات إدارة متاحة لحسابك.
          </div>
        </Card>
      )}
    </div>
  );
}
