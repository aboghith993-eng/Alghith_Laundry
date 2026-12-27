"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  Bell,
  BookOpen,
  Building2,
  ChartColumn,
  ClipboardList,
  Clock,
  CloudUpload,
  Home,
  Lock,
  LogOut,
  MessageCircle,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Tags,
  UserRound,
  UsersRound,
  WashingMachine,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useApp } from "@/lib/store";
import { canCreateOrder, canManageEmployees, canViewSettings, roleLabel } from "@/lib/permissions";
import { timeAgo } from "@/lib/format";
import { WEB_VERSION_LABEL } from "@/lib/appVersion";
import { routePath } from "@/lib/nav";

/** توقيت اليمن ثابت على UTC+3 طوال العام (لا توقيت صيفي). */
const YEMEN_TZ = "Asia/Aden";

type NavItem = readonly [string, string, LucideIcon];
type NavGroup = { key: string; label: string; icon: LucideIcon; items: NavItem[] };

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const {
    session,
    snapshot,
    online,
    syncing,
    pending,
    pendingServices,
    lastSync,
    lastError,
    syncNow,
    lock,
    signOut,
  } = useApp();

  const [mounted, setMounted] = useState(false);
  const [otaVersion, setOtaVersion] = useState("");
  const [notifOpen, setNotifOpen] = useState(false);
  const [nowClock, setNowClock] = useState<Date | null>(null);
  const [search, setSearch] = useState("");

  const admin = canViewSettings(session);
  const creator = canCreateOrder(session);

  useEffect(() => {
    setMounted(true);
    // إصدار حزمة OTA الحالية يظهر في الهيدر ليتأكد المستخدم من وصول التحديث.
    void (async () => {
      try {
        const { Capacitor } = await import("@capacitor/core");
        if (!Capacitor.isNativePlatform()) return;
        const { CapacitorUpdater } = await import("@capgo/capacitor-updater");
        const current = await CapacitorUpdater.current();
        setOtaVersion(current?.bundle?.version || "");
      } catch {
        /* المحدّث غير متاح */
      }
    })();
  }, []);

  // ساعة الهيدر بتوقيت اليمن — تتحدّث كل ١٠ ثوانٍ فقط حفاظًا على خفة الواجهة،
  // وتُعرض بعد التحميل لتفادي اختلاف وقت البناء/العميل (Hydration).
  useEffect(() => {
    const tick = () => setNowClock(new Date());
    tick();
    const timer = window.setInterval(tick, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => setSearch(window.location.search), [pathname]);

  useEffect(() => {
    if (!notifOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNotifOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [notifOpen]);

  const groups = useMemo<NavGroup[]>(() => {
    const list: NavGroup[] = [
      { key: "home", label: "الرئيسية", icon: Home, items: [["/home", "لوحة المغسلة", Home] as NavItem] },
      {
        key: "orders",
        label: "الطلبات",
        icon: ClipboardList,
        items: [
          ["/orders", "كل الطلبات", ClipboardList] as NavItem,
          ...(creator ? [["/new", "طلب جديد", Plus] as NavItem] : []),
        ],
      },
      {
        key: "reports",
        label: "التقارير",
        icon: ChartColumn,
        items: [
          ["/reports", "تقرير الطلبات", ChartColumn] as NavItem,
          ["/reports?tab=residents", "تقرير الساكنين", UsersRound] as NavItem,
        ],
      },
    ];
    if (admin) {
      list.push({ key: "services", label: "الخدمات", icon: Tags, items: [["/services", "الخدمات والأسعار", Tags] as NavItem] });
    }
    if (canManageEmployees(session)) {
      const manageItems: NavItem[] = [
        ["/manage", "مركز الإدارة", UsersRound],
        ["/employees", "الموظفون", UsersRound],
        ["/notify", "إشعار الساكنين", MessageCircle],
      ];
      if (admin) manageItems.push(["/users", "المستخدمون", ShieldCheck]);
      list.push({ key: "manage", label: "الإدارة", icon: UsersRound, items: manageItems });
    }
    const system: NavItem[] = [["/account", "حسابي", UserRound] as NavItem];
    if (admin) system.unshift(["/settings", "الإعدادات", Settings] as NavItem);
    list.push({ key: "system", label: "الحساب", icon: UserRound, items: system });
    // الدليل مجموعة مستقلة تظهر لكل الأدوار (بما فيها المتعهد).
    list.push({
      key: "guide",
      label: "الدليل",
      icon: BookOpen,
      items: [["/guide", "دليل الغسيل والجودة", BookOpen] as NavItem],
    });
    return list;
  }, [admin, creator]);

  const searchParams = useMemo(
    () => new URLSearchParams(search.startsWith("?") ? search : `?${search}`),
    [search],
  );

  /** مطابقة رابط مع المسار والاستعلام الحاليين (وليس مجرد احتواء نصّي). */
  const navActive = (href: string) => {
    const [base, query] = href.split("?");
    const pathMatch = pathname === base || pathname.startsWith(`${base}/`);
    if (!pathMatch) return false;
    if (!query) return true;
    const want = new URLSearchParams(query);
    for (const [key, value] of want) if (searchParams.get(key) !== value) return false;
    return true;
  };
  const groupActive = (group: NavGroup) => group.items.some(([href]) => navActive(href));

  const companyName =
    (typeof session?.company === "string" ? session.company : "") ||
    (typeof snapshot?.company === "string" ? snapshot.company : "");
  const displayName = session?.full_name || session?.name || session?.username || "المستخدم";

  const clockNow = mounted ? nowClock : null;
  const yemenTimeLabel = clockNow
    ? new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
        timeZone: YEMEN_TZ,
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }).format(clockNow)
    : "";
  const yemenDateLabel = clockNow
    ? new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
        timeZone: YEMEN_TZ,
        weekday: "short",
        day: "numeric",
        month: "long",
      }).format(clockNow)
    : "";
  const yemenClockTitle = clockNow
    ? `توقيت اليمن (UTC+3) — ${new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
        timeZone: YEMEN_TZ,
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(clockNow)}`
    : "توقيت اليمن (UTC+3)";

  const lastSyncLabel = lastSync
    ? `آخر مزامنة ${new Date(lastSync).toLocaleTimeString("ar-EG-u-nu-latn", { hour: "2-digit", minute: "2-digit" })}`
    : "لم تتم مزامنة بعد";

  const pendingTotal = pending + pendingServices;
  const notifCount = pendingTotal + (lastError ? 1 : 0) + (!online ? 1 : 0);

  const doSync = () => {
    void syncNow();
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mini">
            <WashingMachine size={20} />
          </div>
          <div className="brand-id">
            <span className="brand-title-row">
              <strong>مغسلة الشركة</strong>
              {clockNow && (
                <span className="brand-clock" title={yemenClockTitle} aria-label={`${yemenTimeLabel} — ${yemenDateLabel} بتوقيت اليمن`}>
                  <Clock size={11} />
                  <span className="brand-clock-body">
                    <span className="brand-clock-time">{yemenTimeLabel}</span>
                    <span className="brand-clock-date">{yemenDateLabel}</span>
                  </span>
                </span>
              )}
            </span>
            <span className="brand-sub">
              <span className="brand-version">
                {WEB_VERSION_LABEL}
                {otaVersion ? ` · ${otaVersion}` : ""}
              </span>
              {companyName && (
                <span className="brand-company-inline" title={companyName}>
                  <Building2 size={12} />
                  {companyName}
                </span>
              )}
              {mounted && <span className="brand-last-sync" title={lastSyncLabel}>{lastSyncLabel}</span>}
            </span>
          </div>
          <div className="topbar-actions">
            <span className={online ? "net-chip online" : "net-chip offline"} title={online ? "متصل بالإنترنت" : "يعمل محليًا — ستُزامن البيانات عند عودة الاتصال"}>
              {online ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>{online ? "متصل" : "محلي"}</span>
            </span>
            <button
              type="button"
              className="sync-btn"
              title={`${lastSyncLabel} — مزامنة المعلّقات ثم تحديث الواجهة`}
              disabled={syncing}
              aria-busy={syncing}
              onClick={doSync}
            >
              <CloudUpload size={18} />
              <span>مزامنة</span>
              {pendingTotal > 0 && <b className="sync-count">{pendingTotal}</b>}
            </button>
            <button
              type="button"
              className="notif-btn"
              aria-label={notifCount ? `الإشعارات (${notifCount})` : "الإشعارات"}
              aria-expanded={notifOpen}
              onClick={() => setNotifOpen((open) => !open)}
            >
              <Bell size={16} />
              {notifCount > 0 && <b className="notif-count">{notifCount}</b>}
            </button>
            {session && (
              <Link className="top-user" href="/account" title="بياناتي وتغيير كلمة المرور">
                <UserRound size={14} />
                <span>
                  {displayName} ({roleLabel(session)})
                </span>
              </Link>
            )}
            <button type="button" className="top-logout" onClick={() => signOut()} title="تسجيل الخروج">
              <LogOut size={14} />
              <span>خروج</span>
            </button>
          </div>
        </div>

        <nav aria-label="التنقل الرئيسي">
          {groups.map((group) => {
            const active = groupActive(group);
            const GroupIcon = group.icon;
            return (
              <div className={`nav-block${active ? " active" : ""}`} key={group.key}>
                <Link
                  href={routePath(group.items[0][0])}
                  className={active ? "nav-link nav-group-link active" : "nav-link nav-group-link"}
                  aria-current={active ? "page" : undefined}
                >
                  <GroupIcon size={19} />
                  <span>{group.label}</span>
                </Link>
                {active && group.items.length > 1 && (
                  <div className="nav-sub">
                    {group.items.map(([href, label, Icon]) => {
                      const itemActive = navActive(href);
                      return (
                        <Link
                          key={href}
                          href={routePath(href)}
                          className={itemActive ? "nav-sub-link active" : "nav-sub-link"}
                          aria-current={itemActive ? "page" : undefined}
                        >
                          <Icon size={15} />
                          <span>{label}</span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <button type="button" className="sb-lock" onClick={() => lock()}>
            <Lock size={14} /> قفل التطبيق
          </button>
          <span>يعمل دون إنترنت · يُزامن تلقائيًا</span>
        </div>
      </aside>

      <nav className="bottom-nav" aria-label="التنقل الرئيسي">
        {groups.map((group) => {
          const active = groupActive(group);
          const GroupIcon = group.icon;
          return (
            <Link
              key={group.key}
              href={routePath(group.items[0][0])}
              className={active ? "nav-item active" : "nav-item"}
              aria-current={active ? "page" : undefined}
              title={group.label}
            >
              <GroupIcon size={20} />
              <span>{group.label}</span>
            </Link>
          );
        })}
      </nav>

      <main className="app-main">{children}</main>

      {notifOpen && (
        <div className="notif-overlay" role="presentation" onClick={() => setNotifOpen(false)}>
          <section
            className="notif-panel"
            role="dialog"
            aria-modal="true"
            aria-label="الإشعارات"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="notif-head">
              <strong>الإشعارات</strong>
              <button type="button" className="notif-close" onClick={() => setNotifOpen(false)} aria-label="إغلاق">
                <X size={16} />
              </button>
            </div>

            <div className={`notif-item ${online ? "trip fresh" : "duty"}`}>
              <span className="notif-icon">{online ? <Wifi size={18} /> : <WifiOff size={18} />}</span>
              <div>
                <strong>{online ? "متصل بالخادم" : "يعمل دون اتصال"}</strong>
                <small>{lastSyncLabel} · {online ? "المزامنة التلقائية مفعّلة" : "كل الإجراءات تُحفظ محليًا وتُزامن لاحقًا"}</small>
              </div>
            </div>

            {pendingTotal > 0 && (
              <button type="button" className="notif-item duty" onClick={doSync} disabled={syncing}>
                <span className="notif-icon"><CloudUpload size={18} /></span>
                <div>
                  <strong>{pendingTotal} عملية بانتظار الإرسال</strong>
                  <small>{pending} إجراء · {pendingServices} خدمة — اضغط للمزامنة الآن</small>
                </div>
              </button>
            )}

            {lastError && (
              <div className="notif-item fault">
                <span className="notif-icon"><AlertTriangle size={18} /></span>
                <div>
                  <strong>آخر خطأ في المزامنة</strong>
                  <small>{lastError}</small>
                </div>
              </div>
            )}

            {snapshot?.built_at && (
              <div className="notif-item trip">
                <span className="notif-icon"><RefreshCw size={18} /></span>
                <div>
                  <strong>بيانات الساكنين والخدمات</strong>
                  <small>محفوظة من {timeAgo(snapshot.built_at)} · {(snapshot.employees || []).length} ساكنًا</small>
                </div>
              </div>
            )}

            {notifCount === 0 && !snapshot?.built_at && <div className="notif-empty">لا توجد إشعارات جديدة</div>}
          </section>
        </div>
      )}
    </div>
  );
}
