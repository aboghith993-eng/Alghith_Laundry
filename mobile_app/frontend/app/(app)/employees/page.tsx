"use client";

/**
 * تبويب الموظفين: عرض بيانات الساكنين الأساسية المحفوظة على الجهاز،
 * مع إمكانية إضافة رقم الهاتف يدوياً وحفظه مباشرة في قاعدة البيانات.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Phone, PhoneOff, Search, UsersRound } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Modal,
  PageHead,
  Panel,
  StatCard,
  TextInput,
} from "@/components/ui";
import { useApp } from "@/lib/store";
import ContactPickButton from "@/components/ContactPickButton";
import { updateEmployeeFields } from "@/lib/offlineStore";
import { canManageEmployees } from "@/lib/permissions";
import { TablePager } from "@/components/TablePager";
import { DEFAULT_PAGE_SIZE, paginate } from "@/lib/pagination";
import type { Employee } from "@/lib/types";

export default function EmployeesPage() {
  const { session, snapshot, toast } = useApp();
  const allowed = canManageEmployees(session);

  const [q, setQ] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [phone, setPhone] = useState("");
  const [serviceType, setServiceType] = useState("");
  const [housing, setHousing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<number>(DEFAULT_PAGE_SIZE);

  const employees = snapshot?.employees || [];

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return employees
      .filter((employee) => (onlyMissing ? !(employee.phone || "").trim() : true))
      .filter((employee) => {
        if (!term) return true;
        return (
          employee.name.toLowerCase().includes(term) ||
          employee.employee_code.toLowerCase().includes(term) ||
          (employee.phone || "").toLowerCase().includes(term) ||
          (employee.housing_location || "").toLowerCase().includes(term)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name, "ar"));
  }, [employees, q, onlyMissing]);

  const missing = employees.filter((employee) => !(employee.phone || "").trim()).length;
  const paged = useMemo(() => paginate(filtered, page, size), [filtered, page, size]);

  if (!allowed) {
    return (
      <div className="stack">
        <PageHead title="الموظفون" />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title="هذه الصفحة غير متاحة لحسابك"
            hint="إدارة الموظفين متاحة لمشرف السكن ومدير النظام فقط."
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

  function openEdit(employee: Employee) {
    setEditing(employee);
    setPhone(employee.phone || "");
    setServiceType(employee.service_type || "");
    setHousing(employee.housing_location || "");
    setError("");
  }

  async function save() {
    if (!editing) return;
    setBusy(true);
    setError("");
    const result = await updateEmployeeFields(Number(editing.id), {
      phone,
      service_type: serviceType,
      housing_location: housing,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error || "تعذر حفظ رقم الهاتف.");
      return;
    }
    toast(`تم حفظ رقم هاتف ${editing.name} في قاعدة البيانات.`, "success");
    setEditing(null);
  }

  return (
    <div className="stack-lg">
      <PageHead
        eyebrow="بيانات الساكنين"
        title="الموظفون"
        subtitle="البيانات الأساسية محفوظة على الجهاز، ورقم الهاتف يُضاف مرة واحدة ويُحفظ في قاعدة البيانات."
      />

      <div className="metric-grid">
        <StatCard icon={UsersRound} label="إجمالي الساكنين" value={employees.length} hint="في النسخة المحلية" tone="primary" />
        <StatCard icon={Phone} label="لديهم رقم هاتف" value={employees.length - missing} hint="جاهزون لإشعار SMS" tone="success" />
        <StatCard icon={PhoneOff} label="بدون رقم هاتف" value={missing} hint="أضف الرقم من القائمة" tone={missing ? "warn" : "muted"} />
      </div>

      <Card>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <div className="search-box grow">
            <Search size={17} />
            <input
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="ابحث بالاسم أو رقم الموظف أو الهاتف أو موقع السكن..."
              inputMode="search"
            />
          </div>
          <Button
            size="sm"
            variant={onlyMissing ? "primary" : "outline"}
            icon={PhoneOff}
            onClick={() => setOnlyMissing((value) => !value)}
          >
            بدون هاتف فقط
          </Button>
        </div>
      </Card>

      <Panel
        title="قائمة الموظفين"
        subtitle={`${filtered.length} موظفاً معروضاً — الأرقام تُحفظ فوراً في قاعدة البيانات`}
        actions={<Badge tone="primary">{employees.length}</Badge>}
      >
        {filtered.length === 0 ? (
          <EmptyState
            icon={UsersRound}
            title={employees.length ? "لا يوجد موظفون مطابقون" : "لا توجد بيانات موظفين"}
            hint={employees.length ? "جرّب تغيير البحث أو خيار العرض." : "اتصل بالإنترنت وحدّث البيانات من الرئيسية."}
          />
        ) : (
          <div className="stack" style={{ gap: 7 }}>
            {paged.rows.map((employee) => {
              const hasPhone = !!(employee.phone || "").trim();
              return (
                <div key={employee.id} className="employee-row">
                  <span className={hasPhone ? "emp-avatar" : "emp-avatar off"}>
                    {employee.name.slice(0, 1)}
                  </span>
                  <div className="emp-main">
                    <strong>{employee.name}</strong>
                    <small dir="ltr">
                      {employee.employee_code}
                      {employee.housing_location ? ` · ${employee.housing_location}` : ""}
                    </small>
                  </div>
                  <span className={hasPhone ? "chip-phone" : "chip-phone off"} dir="ltr">
                    {hasPhone ? employee.phone : "لا يوجد رقم"}
                  </span>
                  <Button size="sm" variant={hasPhone ? "ghost" : "soft"} icon={hasPhone ? Phone : PhoneOff} onClick={() => openEdit(employee)}>
                    {hasPhone ? "تعديل" : "إضافة رقم"}
                  </Button>
                </div>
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
      </Panel>

      <Modal
        open={!!editing}
        title={editing?.phone ? "تعديل رقم الهاتف" : "إضافة رقم الهاتف"}
        subtitle={editing ? `${editing.name} — ${editing.employee_code}` : ""}
        onClose={() => setEditing(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)} disabled={busy}>
              إلغاء
            </Button>
            <Button loading={busy} onClick={() => void save()}>
              حفظ في قاعدة البيانات
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <Field
            label="رقم هاتف الموظف"
            required
            hint="يُستخدم لإرسال رسائل المغسلة وإشعارات تجاوز المدة — اكتبه أو اختره من جهات الاتصال."
          >
            <div className="phone-pick-row">
              <TextInput
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                dir="ltr"
                inputMode="tel"
                placeholder="مثال: 967700000000"
                autoFocus
              />
              <ContactPickButton onPick={(value) => setPhone(value)} />
            </div>
          </Field>
          <div className="filter-grid">
            <Field label="نوع الخدمة" hint="سكن / نقل-سكن / نقل ...">
              <TextInput
                value={serviceType}
                onChange={(event) => setServiceType(event.target.value)}
                placeholder="سكن"
              />
            </Field>
            <Field label="موقع السكن">
              <TextInput
                value={housing}
                onChange={(event) => setHousing(event.target.value)}
                placeholder="مبنى / غرفة"
              />
            </Field>
          </div>
          {error && <div className="alert alert-error">{error}</div>}
          <div className="alert alert-info">
            <Phone size={15} />
            <span>يُحفظ الرقم مرة واحدة، ولا يظهر مرة أخرى أثناء إنشاء الطلب أو التسليم.</span>
          </div>
        </div>
      </Modal>
    </div>
  );
}
