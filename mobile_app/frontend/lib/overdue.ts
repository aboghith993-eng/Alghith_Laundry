/**
 * الساكنون المتجاوزون لمدة التسليم.
 *
 * المدة تُحسب بأيام الدوام الفعلية (متواصلة أو متقطعة): تُستبعد أيام الراحة
 * حسب دورة دوام كل موظف (work_days / rest_days / cycle_anchor)، وإذا لم تكن
 * دورة الدوام معروفة تُحسب كل الأيام.
 *
 * المرجع هو آخر طلب مغسلة للموظف، أو بداية دورة الدوام لمن لم يسلّم من قبل.
 */

import { toIso } from "./shift";
import type { Employee, LocalOrder } from "./types";

export const OVERDUE_WORK_DAYS = 30;

export type OverdueResident = {
  employee: Employee;
  phone: string;
  lastSent: string;
  /** أيام الدوام الفعلية منذ آخر تسليم، أو null إذا تعذّر الحساب. */
  workDays: number | null;
  neverSent: boolean;
  knownCycle: boolean;
};

function parseIso(value?: string | null): Date | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value).trim());
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

const DAY_MS = 86_400_000;

/**
 * عدد أيام الدوام الفعلية في الفترة [fromIso, toIsoDate] حسب دورة الموظف.
 * عند معرفة الدورة يُحسب بالرياضيات (دورات كاملة + الباقي)، وإلا تُحسب كل الأيام.
 */
export function countWorkDays(employee: Employee, fromIso: string, toDateIso: string): number {
  const from = parseIso(fromIso);
  const to = parseIso(toDateIso);
  if (!from || !to || to < from) return 0;
  const totalDays = Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1;

  const work = Math.max(0, Number(employee.work_days || 0));
  const rest = Math.max(0, Number(employee.rest_days || 0));
  const cycleLength = work + rest;
  const anchor = parseIso(employee.cycle_anchor || employee.cycle_start);
  if (cycleLength <= 0 || work <= 0 || !anchor) return totalDays;

  const offset = Math.round((from.getTime() - anchor.getTime()) / DAY_MS);
  let index = ((offset % cycleLength) + cycleLength) % cycleLength;
  const fullCycles = Math.floor(totalDays / cycleLength);
  let count = fullCycles * work;
  let remainder = totalDays % cycleLength;
  while (remainder > 0) {
    if (index < work) count += 1;
    index = (index + 1) % cycleLength;
    remainder -= 1;
  }
  return count;
}

/** يجمع آخر تاريخ طلب لكل موظف من الطلبات المحفوظة محلياً. */
export function lastOrderDates(orders: LocalOrder[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const order of orders) {
    const code = (order.employee_code || "").trim();
    const date = (order.service_date || "").slice(0, 10);
    if (!code || !date) continue;
    const previous = map.get(code);
    if (!previous || date > previous) map.set(code, date);
  }
  return map;
}

/** قائمة الساكنين المتجاوزين للمدة المحددة، مرتبة من الأطول تجاوزاً. */
export function findOverdueResidents(
  employees: Employee[],
  orders: LocalOrder[],
  threshold = OVERDUE_WORK_DAYS,
): OverdueResident[] {
  const lastDates = lastOrderDates(orders);
  const today = toIso(new Date());
  const result: OverdueResident[] = [];

  for (const employee of employees) {
    if (employee.active === false) continue;
    // إشعار الساكنين يخص من نوع خدمته سكن (سكن أو نقل-سكن) وليس كل الموظفين.
    if (!(employee.service_type || "").includes("سكن")) continue;
    const code = (employee.employee_code || "").trim();
    if (!code) continue;

    const lastSent = lastDates.get(code) || "";
    const neverSent = !lastSent;
    const phone = (employee.phone || "").trim();
    const knownCycle = Number(employee.work_days || 0) > 0 && !!parseIso(employee.cycle_anchor || employee.cycle_start);

    // المرجع: آخر تسليم، وإلا بداية دورة الدوام. بلا مرجع لا يمكن قياس المدة.
    const anchor = employee.cycle_anchor || employee.cycle_start || "";
    const reference = lastSent || anchor;
    if (!reference) {
      result.push({ employee, phone, lastSent: "", workDays: null, neverSent: true, knownCycle });
      continue;
    }

    let from = reference;
    if (lastSent) {
      // يوم التسليم نفسه لا يُحسب ضمن المدة الجديدة.
      const date = parseIso(lastSent);
      if (date) from = toIso(new Date(date.getTime() + DAY_MS));
    }
    const workDays = countWorkDays(employee, from, today);
    if (workDays < threshold) continue;
    result.push({ employee, phone, lastSent, workDays, neverSent, knownCycle });
  }

  return result.sort((a, b) => {
    if (a.workDays == null && b.workDays == null) return a.employee.name.localeCompare(b.employee.name, "ar");
    if (a.workDays == null) return 1;
    if (b.workDays == null) return -1;
    return b.workDays - a.workDays;
  });
}
