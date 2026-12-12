"use client";

/**
 * إشعار الساكنين المتجاوزين لمدة التسليم (30 يوم دوام فعلي افتراضياً).
 *
 * الرسائل تُرسل من شريحة جهاز المشرف/مدير النظام عبر جسر Android الأصلي،
 * وتُظهر اسم الموظف وعدد أيام التجاوز. لكل موظف سجل آخر إشعار محلي.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  MessageCircle,
  PhoneOff,
  RefreshCw,
  Send,
  UsersRound,
  WifiOff,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  PageHead,
  Panel,
  SearchInput,
  Select,
  StatCard,
  TextArea,
  TextInput,
} from "@/components/ui";
import { useApp } from "@/lib/store";
import { canNotifyResidents } from "@/lib/permissions";
import { findOverdueResidents, OVERDUE_WORK_DAYS, type OverdueResident } from "@/lib/overdue";
import {
  DEFAULT_NOTICE_TEMPLATE,
  buildNoticeMessage,
  getSmsSimSlot,
  hasSmsPermission,
  loadNoticeLog,
  markNoticeSent,
  noticeTemplate,
  onSmsPermission,
  openAppSettings,
  requestSmsPermission,
  saveNoticeTemplate,
  sendSms,
  setSmsSimSlot,
  simOptions,
  smsAvailable,
  type NoticeLog,
} from "@/lib/sms";
import { timeAgo } from "@/lib/format";
import { TablePager } from "@/components/TablePager";
import { DEFAULT_PAGE_SIZE, paginate } from "@/lib/pagination";

export default function NotifyPage() {
  const { session, snapshot, orders, toast } = useApp();
  const allowed = canNotifyResidents(session);

  const [threshold, setThreshold] = useState(OVERDUE_WORK_DAYS);
  const [q, setQ] = useState("");
  const [onlyWithPhone, setOnlyWithPhone] = useState(false);
  const [serviceFilter, setServiceFilter] = useState<string[]>([]);
  const [template, setTemplate] = useState(DEFAULT_NOTICE_TEMPLATE);
  const [templateDirty, setTemplateDirty] = useState(false);
  const [simSlot, setSimSlot] = useState(1);
  const [sims, setSims] = useState<Array<{ slot: number; label: string }>>([]);
  const [permission, setPermission] = useState(false);
  const [nativeReady, setNativeReady] = useState(false);
  const [log, setLog] = useState<NoticeLog>({});
  const [sending, setSending] = useState("");
  const [bulkSending, setBulkSending] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(DEFAULT_PAGE_SIZE);

  useEffect(() => {
    setMounted(true);
    setTemplate(noticeTemplate());
    setLog(loadNoticeLog());
    setPermission(hasSmsPermission());
    setNativeReady(smsAvailable());
    setSims(simOptions());
    setSimSlot(getSmsSimSlot());
    // إعادة فحص الصلاحية عند العودة من نافذة الصلاحيات أو إعدادات النظام.
    const recheck = () => setPermission(hasSmsPermission());
    const offPermission = onSmsPermission((granted) => {
      setPermission(granted);
      toast(granted ? "تم منح صلاحية إرسال الرسائل." : "لم تُمنح صلاحية إرسال الرسائل.", granted ? "success" : "error");
    });
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
      offPermission();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overdue = useMemo(
    () => findOverdueResidents(snapshot?.employees || [], orders, threshold),
    [snapshot, orders, threshold],
  );

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return overdue.filter((row) => {
      if (onlyWithPhone && !row.phone) return false;
      if (serviceFilter.length && !serviceFilter.includes((row.employee.service_type || "").trim())) return false;
      if (!term) return true;
      return (
        row.employee.name.toLowerCase().includes(term) ||
        row.employee.employee_code.toLowerCase().includes(term) ||
        (row.employee.housing_location || "").toLowerCase().includes(term)
      );
    });
  }, [overdue, q, onlyWithPhone, serviceFilter]);

  const noticeServiceTypes = useMemo(
    () =>
      Array.from(
        new Set(
          (snapshot?.employees || [])
            .map((employee) => (employee.service_type || "").trim())
            .filter(Boolean),
        ),
      ).sort(),
    [snapshot],
  );

  const paged = useMemo(() => paginate(rows, page, size), [rows, page, size]);
  const withPhone = rows.filter((row) => row.phone).length;
  const sentToday = rows.filter((row) => {
    const entry = log[row.employee.employee_code];
    return entry && entry.at.slice(0, 10) === new Date().toISOString().slice(0, 10);
  }).length;

  if (!allowed) {
    return (
      <div className="stack">
        <PageHead title="إشعار الساكنين" />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title="هذه الصفحة غير متاحة لحسابك"
            hint="إشعار الساكنين متاح لمشرف السكن ومدير النظام فقط."
            action={
              <Link href="/home" className="btn btn-primary btn-sm">
                العودة للرئيسية
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  async function sendOne(row: OverdueResident): Promise<boolean> {
    if (!row.phone) {
      toast(`لا يوجد رقم هاتف للساكن ${row.employee.name}. أضفه من صفحة الموظفين.`, "error");
      return false;
    }
    if (!permission) {
      requestSmsPermission();
      toast("اسمح بإرسال الرسائل من الجهاز ثم أعد المحاولة.", "info");
      return false;
    }
    setSending(row.employee.employee_code);
    try {
      const message = buildNoticeMessage(row.employee.name, row.workDays, template);
      const error = await sendSms({ phone: row.phone, message, simSlot });
      if (error) {
        toast(error, "error");
        return false;
      }
      const next = markNoticeSent(row.employee.employee_code, {
        name: row.employee.name,
        phone: row.phone,
        at: new Date().toISOString(),
        days: row.workDays,
      });
      setLog({ ...next });
      toast(`أُرسلت الرسالة إلى ${row.employee.name}.`, "success");
      return true;
    } finally {
      setSending("");
    }
  }

  async function sendAll() {
    const targets = rows.filter((row) => row.phone);
    if (!targets.length) return;
    if (!window.confirm(`إرسال الرسالة إلى ${targets.length} ساكناً من الشريحة المحددة؟`)) return;
    setBulkSending(true);
    let ok = 0;
    try {
      for (const row of targets) {
        if (await sendOne(row)) ok += 1;
      }
    } finally {
      setBulkSending(false);
      toast(`تم إرسال ${ok} من ${targets.length} رسالة.`, ok === targets.length ? "success" : "info");
    }
  }

  return (
    <div className="stack-lg">
      <section className="drv-hero">
        <div className="drv-hero-main">
          <div className="drv-hero-avatar">
            <MessageCircle size={27} />
          </div>
          <div className="drv-hero-text">
            <div className="eyebrow">RESIDENT NOTICES · SMS</div>
            <h1>إشعار الساكنين</h1>
            <p>من تجاوز مدة التسليم يُنبَّه برسالة من شريحة جهازك إلى رقم هاتفه.</p>
            <div className="drv-hero-chips">
              <span className="drv-chip">
                <UsersRound size={13} />
                {overdue.length} متجاوزاً
              </span>
              <span className="drv-chip">
                <Send size={13} />
                {withPhone} برقم هاتف
              </span>
              {mounted && !nativeReady && (
                <span className="drv-chip warn">
                  <WifiOff size={13} />
                  الإرسال الفعلي داخل تطبيق Android فقط
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="metric-grid">
        <StatCard icon={UsersRound} label="المتجاوزون" value={overdue.length} hint={`${threshold} يوم دوام فعلي`} tone="warn" />
        <StatCard icon={Send} label="أرقام متاحة" value={withPhone} hint="يمكن إشعارها فوراً" tone="success" />
        <StatCard icon={PhoneOff} label="بدون هاتف" value={overdue.length - withPhone} hint="تُضاف من صفحة الموظفين" tone={overdue.length - withPhone ? "danger" : "muted"} />
        <StatCard icon={CheckCircle2} label="أُرسل اليوم" value={sentToday} hint="حسب سجل الجهاز" tone="info" />
      </div>

      <Card>
        <div className="filter-grid">
          <Field label="حد التجاوز (يوم دوام)">
            <TextInput
              type="number"
              min={1}
              max={180}
              value={String(threshold)}
              onChange={(event) => setThreshold(Math.max(1, Number(event.target.value) || OVERDUE_WORK_DAYS))}
              inputMode="numeric"
            />
          </Field>
          <Field label="الشريحة المرسلة">
            <Select
              value={String(simSlot)}
              onChange={(event) => {
                const value = Number(event.target.value) || 1;
                setSimSlot(value);
                setSmsSimSlot(value);
              }}
              options={sims.map((sim) => ({ value: String(sim.slot), label: sim.label }))}
            />
          </Field>
          <div className="span-2">
            <SearchInput value={q} onChange={setQ} placeholder="ابحث بالاسم أو رقم الموظف أو موقع السكن..." />
          </div>
          <Field label="الفلترة">
            <label className="switch-row">
              <input type="checkbox" checked={onlyWithPhone} onChange={(event) => setOnlyWithPhone(event.target.checked)} />
              <span>أصحاب أرقام الهاتف فقط</span>
            </label>
          </Field>
          <Field label="نوع الخدمة (متعدد)">
            <div className="chip-row">
              {noticeServiceTypes.map((type) => (
                <button
                  key={type}
                  type="button"
                  className={serviceFilter.includes(type) ? "chip-filter active" : "chip-filter"}
                  onClick={() =>
                    setServiceFilter((current) =>
                      current.includes(type)
                        ? current.filter((value) => value !== type)
                        : [...current, type],
                    )
                  }
                >
                  {type}
                </button>
              ))}
              {serviceFilter.length > 0 && (
                <button type="button" className="chip-filter clear" onClick={() => setServiceFilter([])}>
                  مسح
                </button>
              )}
            </div>
          </Field>
          <div className="span-2 row" style={{ gap: 6 }}>
            {[30, 45, 60, 90].map((days) => (
              <Button key={days} size="sm" variant={threshold === days ? "primary" : "soft"} onClick={() => setThreshold(days)}>
                {days} يوم
              </Button>
            ))}
          </div>
        </div>
      </Card>

      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <Badge tone={permission ? "good" : "warn"} dot>
          {permission ? "صلاحية الرسائل ممنوحة" : nativeReady ? "صلاحية الرسائل غير ممنوحة" : "الإرسال داخل تطبيق Android"}
        </Badge>
        {nativeReady && !permission && (
          <>
            <Button size="sm" variant="outline" onClick={() => requestSmsPermission()}>
              منح صلاحية إرسال الرسائل
            </Button>
            <Button size="sm" variant="ghost" onClick={() => openAppSettings()}>
              فتح إعدادات التطبيق
            </Button>
          </>
        )}
        <Button
          size="sm"
          icon={Send}
          loading={bulkSending}
          onClick={() => void sendAll()}
          disabled={!rows.some((row) => row.phone) || bulkSending}
        >
          إرسال للكل ({rows.filter((row) => row.phone).length})
        </Button>
      </div>

      <Panel title="قالب الرسالة" subtitle="يُستخدم لكل ساكن: {employee} الاسم، {days} أيام التجاوز">
        <TextArea
          rows={3}
          value={template}
          onChange={(event) => {
            setTemplate(event.target.value);
            setTemplateDirty(true);
          }}
        />
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              saveNoticeTemplate(template);
              setTemplateDirty(false);
              toast("تم حفظ قالب الرسالة على هذا الجهاز.", "success");
            }}
            disabled={!templateDirty}
          >
            حفظ القالب
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setTemplate(DEFAULT_NOTICE_TEMPLATE); setTemplateDirty(true); }}>
            استعادة الافتراضي
          </Button>
          <span className="muted tiny">
            معاينة: {buildNoticeMessage(rows[0]?.employee.name || "اسم الموظف", rows[0]?.workDays ?? null, template).slice(0, 90)}
          </span>
        </div>
      </Panel>

      <div>
        <div className="section-title">
          <div>
            <h2>قائمة المتجاوزين</h2>
            <span>المرجع آخر تسليم للمغسلة، وتُحسب أيام الدوام فقط دون أيام الراحة</span>
          </div>
          <Badge tone="primary">{rows.length}</Badge>
        </div>
        {rows.length === 0 ? (
          <Card>
            <EmptyState icon={ClipboardList} title="لا يوجد متجاوزون" hint={`لا يوجد ساكن تجاوز ${threshold} يوم دوام فعلي دون تسليم.`} />
          </Card>
        ) : (
          <div className="stack" style={{ gap: 9 }}>
            {paged.rows.map((row) => {
              const entry = log[row.employee.employee_code];
              return (
                <Card key={row.employee.employee_code} className="notify-card">
                  <div className="row-between" style={{ gap: 10 }}>
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 14 }}>{row.employee.name}</strong>
                      <div className="muted tiny" dir="ltr">
                        {row.employee.employee_code}
                        {row.employee.housing_location ? ` · ${row.employee.housing_location}` : ""}
                      </div>
                      <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                        <Badge tone={row.workDays == null ? "muted" : row.workDays >= threshold ? "bad" : "warn"}>
                          {row.workDays == null ? "لا توجد بيانات كافية" : `${row.workDays} يوم دوام`}
                        </Badge>
                        {row.neverSent && <Badge tone="warn">لم يسلّم من قبل</Badge>}
                        {!row.knownCycle && <Badge tone="muted">دورة دوام غير معروفة</Badge>}
                        {row.lastSent ? <Badge tone="primary">آخر تسليم {row.lastSent}</Badge> : null}
                        {entry && <Badge tone="good">أُرسل {timeAgo(entry.at)}</Badge>}
                      </div>
                    </div>
                    <div className="stack" style={{ gap: 6, alignItems: "flex-end" }}>
                      <span className={row.phone ? "chip-phone" : "chip-phone off"} dir="ltr">
                        {row.phone || "لا يوجد رقم هاتف"}
                      </span>
                      <Button
                        size="sm"
                        icon={Send}
                        loading={sending === row.employee.employee_code}
                        disabled={!row.phone || bulkSending}
                        onClick={() => void sendOne(row)}
                      >
                        إرسال
                      </Button>
                    </div>
                  </div>
                  {!row.phone && (
                    <div className="alert alert-info" style={{ marginTop: 8 }}>
                      <PhoneOff size={15} />
                      <span className="grow">أضف رقم هاتف الساكن من صفحة الموظفين ليصبح الإشعار متاحاً.</span>
                      <Link href="/employees" className="back-link" style={{ margin: 0 }}>
                        الموظفون <ArrowRight size={14} />
                      </Link>
                    </div>
                  )}
                </Card>
              );
            })}
            <TablePager
              page={paged.page}
              pageCount={paged.pageCount}
              total={paged.total}
              from={paged.from}
              to={paged.to}
              size={size}
              onPage={setPage}
              onSize={(value) => {
                setSize(value);
                setPage(1);
              }}
            />
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 10 }}>
        <Button size="sm" variant="outline" icon={RefreshCw} onClick={() => setLog(loadNoticeLog())}>
          تحديث السجل
        </Button>
        <span className="muted tiny">يُحفظ سجل آخر 500 إشعار على هذا الجهاز فقط.</span>
      </div>
    </div>
  );
}
