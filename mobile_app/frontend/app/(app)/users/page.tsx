"use client";

/**
 * إدارة المستخدمين (مدير النظام): قائمة المستخدمين، إنشاء، تعديل الدور والاسم،
 * تفعيل/إيقاف، إعادة تعيين كلمة المرور، وحذف — كلها عبر الخادم.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, KeyRound, Plus, RefreshCw, ShieldCheck, UserRound, UsersRound } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Modal,
  PageHead,
  Panel,
  SearchInput,
  Select,
  StatCard,
  TextInput,
} from "@/components/ui";
import { useApp } from "@/lib/store";
import {
  createUserAccount,
  deleteUserAccount,
  refreshUsers,
  resetUserPassword,
  toggleUserAccount,
  updateUserAccount,
} from "@/lib/offlineStore";
import { canViewSettings, roleLabel } from "@/lib/permissions";
import type { SessionUser } from "@/lib/types";

type Row = {
  id: number;
  username: string;
  full_name?: string;
  role?: string;
  active?: boolean;
  company_id?: number;
};

const ROLE_OPTIONS = [
  { value: "admin", label: "مدير النظام" },
  { value: "supervisor", label: "مشرف السكن" },
  { value: "contractor", label: "متعهد المغسلة" },
];

function roleLabelOf(role?: string): string {
  return roleLabel({ role } as SessionUser) || ROLE_OPTIONS.find((option) => option.value === role)?.label || role || "مستخدم";
}

export default function UsersPage() {
  const { session, snapshot, toast } = useApp();
  const allowed = canViewSettings(session);

  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({ username: "", full_name: "", password: "", role: "contractor" });
  const [createError, setCreateError] = useState("");

  const [editTarget, setEditTarget] = useState<Row | null>(null);
  const [editForm, setEditForm] = useState({ full_name: "", role: "contractor" });

  const [resetTarget, setResetTarget] = useState<Row | null>(null);
  const [newPassword, setNewPassword] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);

  const users = (snapshot?.users || []) as Row[];

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return users
      .filter((user) => {
        if (!term) return true;
        return (
          (user.username || "").toLowerCase().includes(term) ||
          (user.full_name || "").toLowerCase().includes(term) ||
          (user.role || "").toLowerCase().includes(term)
        );
      })
      .sort((a, b) => Number(b.active !== false) - Number(a.active !== false) || a.username.localeCompare(b.username));
  }, [users, q]);

  const activeCount = users.filter((user) => user.active !== false).length;

  if (!allowed) {
    return (
      <div className="stack">
        <PageHead title="المستخدمون" />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title="هذه الصفحة لمدير النظام فقط"
            hint="إدارة الحسابات والصلاحيات متاحة لمدير النظام."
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

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      const result = await refreshUsers();
      if (!result.ok) setError(result.error || "تعذر تحميل المستخدمين.");
      else toast("تم تحديث قائمة المستخدمين.", "success");
    } finally {
      setRefreshing(false);
    }
  }

  async function run(id: number, action: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    setBusy(id);
    setError("");
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error || "تعذر تنفيذ العملية.");
        return false;
      }
      toast(success, "success");
      await refreshUsers();
      return true;
    } finally {
      setBusy(0);
    }
  }

  return (
    <div className="stack-lg">
      <PageHead
        eyebrow="إدارة الوصول"
        title="المستخدمون"
        subtitle="حسابات التطبيق وأدوارها — مدير النظام، مشرف السكن، ومتعهد المغسلة."
        actions={
          <>
            <Button size="sm" variant="outline" icon={RefreshCw} loading={refreshing} onClick={() => void refresh()}>
              تحديث
            </Button>
            <Button size="sm" icon={Plus} onClick={() => { setCreateForm({ username: "", full_name: "", password: "", role: "contractor" }); setCreateError(""); setCreateOpen(true); }}>
              مستخدم جديد
            </Button>
          </>
        }
      />

      <div className="metric-grid">
        <StatCard icon={UsersRound} label="إجمالي المستخدمين" value={users.length} tone="primary" />
        <StatCard icon={ShieldCheck} label="نشطون" value={activeCount} tone="success" />
        <StatCard icon={UserRound} label="موقوفون" value={users.length - activeCount} tone={users.length - activeCount ? "warn" : "muted"} />
      </div>

      <Card>
        <SearchInput value={q} onChange={setQ} placeholder="ابحث باسم المستخدم أو الاسم أو الدور..." />
      </Card>

      {error && (
        <div className="alert alert-error">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      <Panel title="قائمة المستخدمين" subtitle={`${filtered.length} مستخدم`} actions={<Badge tone="primary">{users.length}</Badge>}>
        {filtered.length === 0 ? (
          <EmptyState
            icon={UsersRound}
            title={users.length ? "لا يوجد مستخدمون مطابقون" : "لا توجد بيانات مستخدمين"}
            hint={users.length ? "جرّب تغيير البحث." : "اضغط تحديث لتحميل المستخدمين من الخادم."}
            action={
              <Button size="sm" icon={RefreshCw} loading={refreshing} onClick={() => void refresh()}>
                تحديث من الخادم
              </Button>
            }
          />
        ) : (
          <div className="stack" style={{ gap: 7 }}>
            {filtered.map((user) => (
              <div key={user.id} className="employee-row">
                <span className={user.active !== false ? "emp-avatar" : "emp-avatar off"}>
                  {(user.full_name || user.username || "?").slice(0, 1)}
                </span>
                <div className="emp-main">
                  <strong>{user.full_name || user.username}</strong>
                  <small dir="ltr">
                    {user.username} · {roleLabelOf(user.role)}
                  </small>
                </div>
                <Badge tone={user.active !== false ? "good" : "muted"}>{user.active !== false ? "نشط" : "موقوف"}</Badge>
                <div className="row" style={{ gap: 4 }}>
                  <Button size="sm" variant="ghost" icon={KeyRound} loading={busy === user.id} onClick={() => { setResetTarget(user); setNewPassword(""); }} aria-label={`إعادة تعيين كلمة مرور ${user.username}`} />
                  <Button size="sm" variant="ghost" onClick={() => { setEditTarget(user); setEditForm({ full_name: user.full_name || "", role: user.role || "contractor" }); }} aria-label={`تعديل ${user.username}`}>
                    تعديل
                  </Button>
                  <Button
                    size="sm"
                    variant={user.active !== false ? "soft" : "outline"}
                    disabled={busy === user.id}
                    onClick={() => void run(user.id, () => toggleUserAccount(user.id), user.active !== false ? "تم إيقاف المستخدم." : "تم تفعيل المستخدم.")}
                  >
                    {user.active !== false ? "إيقاف" : "تفعيل"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Modal
        open={createOpen}
        title="مستخدم جديد"
        subtitle="يُنشأ الحساب في شركتك بالدور المحدد."
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>إلغاء</Button>
            <Button
              loading={busy === -1}
              onClick={() => {
                setCreateError("");
                if (!createForm.username.trim() || !createForm.password.trim()) {
                  setCreateError("اسم المستخدم وكلمة المرور مطلوبان.");
                  return;
                }
                void (async () => {
                  setBusy(-1);
                  try {
                    const result = await createUserAccount({
                      username: createForm.username.trim(),
                      password: createForm.password,
                      full_name: createForm.full_name.trim() || createForm.username.trim(),
                      role: createForm.role,
                    });
                    if (!result.ok) {
                      setCreateError(result.error || "تعذر إنشاء المستخدم.");
                      return;
                    }
                    toast("تم إنشاء المستخدم.", "success");
                    setCreateOpen(false);
                    await refreshUsers();
                  } finally {
                    setBusy(0);
                  }
                })();
              }}
            >
              إنشاء
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <Field label="اسم المستخدم" required>
            <TextInput value={createForm.username} onChange={(e) => setCreateForm((c) => ({ ...c, username: e.target.value }))} dir="ltr" autoFocus />
          </Field>
          <Field label="الاسم الكامل">
            <TextInput value={createForm.full_name} onChange={(e) => setCreateForm((c) => ({ ...c, full_name: e.target.value }))} />
          </Field>
          <Field label="كلمة المرور" required>
            <TextInput type="password" value={createForm.password} onChange={(e) => setCreateForm((c) => ({ ...c, password: e.target.value }))} dir="ltr" />
          </Field>
          <Field label="الدور">
            <Select value={createForm.role} onChange={(e) => setCreateForm((c) => ({ ...c, role: e.target.value }))} options={ROLE_OPTIONS} />
          </Field>
          {createError && <div className="alert alert-error">{createError}</div>}
        </div>
      </Modal>

      <Modal
        open={!!editTarget}
        title="تعديل المستخدم"
        subtitle={editTarget?.username}
        onClose={() => setEditTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditTarget(null)}>إلغاء</Button>
            <Button
              loading={busy === editTarget?.id}
              onClick={() => {
                if (!editTarget) return;
                void run(editTarget.id, () => updateUserAccount(editTarget.id, editForm), "تم تعديل المستخدم.").then((ok) => { if (ok) setEditTarget(null); });
              }}
            >
              حفظ
            </Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <Field label="الاسم الكامل">
            <TextInput value={editForm.full_name} onChange={(e) => setEditForm((c) => ({ ...c, full_name: e.target.value }))} />
          </Field>
          <Field label="الدور">
            <Select value={editForm.role} onChange={(e) => setEditForm((c) => ({ ...c, role: e.target.value }))} options={ROLE_OPTIONS} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!resetTarget}
        title="إعادة تعيين كلمة المرور"
        subtitle={resetTarget?.username}
        onClose={() => setResetTarget(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setResetTarget(null)}>إلغاء</Button>
            <Button
              loading={busy === resetTarget?.id}
              onClick={() => {
                if (!resetTarget) return;
                if (newPassword.trim().length < 4) {
                  toast("كلمة المرور قصيرة جداً.", "error");
                  return;
                }
                void run(resetTarget.id, () => resetUserPassword(resetTarget.id, newPassword.trim()), "تم إعادة تعيين كلمة المرور.").then((ok) => { if (ok) setResetTarget(null); });
              }}
            >
              تعيين
            </Button>
          </>
        }
      >
        <Field label="كلمة المرور الجديدة" required>
          <TextInput type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} dir="ltr" autoFocus />
        </Field>
      </Modal>

      <ConfirmDialog
        open={!!deleteTarget}
        title="حذف المستخدم"
        message={`سيُحذف الحساب «${deleteTarget?.username || ""}» نهائياً. هل تريد المتابعة؟`}
        confirmLabel="حذف"
        tone="danger"
        busy={busy === deleteTarget?.id}
        onConfirm={() => {
          if (!deleteTarget) return;
          void run(deleteTarget.id, () => deleteUserAccount(deleteTarget.id), "تم حذف المستخدم.").then((ok) => { if (ok) setDeleteTarget(null); });
        }}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
