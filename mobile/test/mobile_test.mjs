/* اختبار منطق تطبيق الجوال دون متصفح: يحاكي localStorage/fetch ويتحقق من
   الدخول، تحميل النسخة، إنشاء طلب، ومزامنة الطابور. */

import fs from "node:fs";

const BASE = "http://127.0.0.1:5505";

/* ---------- محاكاة بيئة المتصفح ---------- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true, writable: true });
globalThis.window = { location: { origin: BASE, protocol: "http:", hostname: "127.0.0.1", port: "5505" } };
// Node 24 provides native webcrypto (randomUUID + subtle) — لا حاجة لاستبداله.
globalThis.document = {
  addEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, remove() {}, appendChild() {} }),
  body: { appendChild() {} },
};

const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url, method: opts.method || "GET" });
  return realFetch(url, opts);
};

let pass = 0, fail = 0;
function check(name, condition, extra = "") {
  if (condition) { pass++; console.log(`  [OK] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name} ${extra}`); }
}

/* ---------- الاختبارات ---------- */
const storeMod = await import("../www/js/store.js");
const { shiftWarnings, employeeCycle } = await import("../www/js/shift.js");

console.log("\n== 0) سلامة وحدات ES ==");
// فحص ثابت: كل اسم مستورد يجب أن يكون مُصدَّراً فعلياً في الوحدة المصدر.
const jsDir = new URL("../www/js/", import.meta.url);
const files = ["store.js", "shift.js", "app.js", "bootstrap.js"];
for (const file of files) {
  const src = fs.readFileSync(new URL(file, jsDir), "utf8");
  const importRe = /import\s*\{([^}]+)\}\s*from\s*"\.\/([\w.]+)"/g;
  let m;
  while ((m = importRe.exec(src))) {
    const names = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    const targetPath = new URL(m[2], jsDir);
    const target = fs.readFileSync(targetPath, "utf8");
    for (const name of names) {
      const exported =
        new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`).test(target) ||
        new RegExp(`export\\s+(const|let|var|class)\\s+${name}\\b`).test(target) ||
        new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(target);
      check(`${file} يستورد ${name} من ${m[2]}`, exported, "غير مُصدَّر");
    }
  }
}
// فحص فعلي: تحميل وحدة app.js كاملة (رصد أخطاء التصدير أثناء الربط).
try {
  const appMod = await import("../www/js/app.js");
  check("وحدة app.js تُحمَّل دون أخطاء", typeof appMod.render === "function" && typeof appMod.esc === "function");
} catch (err) {
  check("وحدة app.js تُحمَّل دون أخطاء", false, String(err.message));
}

console.log("\n== 1) الدخول عبر الخادم ==");
const login = await storeMod.tryOnlineLogin("admin", "Admin@12345");
check("تسجيل الدخول نجح", login.ok === true, JSON.stringify(login));
check("تم تخزين الجلسة", storeMod.hasSession() === true);
check("تم تخزين الرموز", !!storeMod.state.tokens?.access_token);

console.log("\n== 2) كلمة مرور خاطئة ==");
const bad = await storeMod.tryOnlineLogin("admin", "wrong-password");
check("رُفضت كلمة المرور الخاطئة", bad.ok === false && bad.code === "unauthorized", JSON.stringify(bad));

console.log("\n== 3) تحميل النسخة المحلية (snapshot) ==");
const snap = await storeMod.syncSnapshotFromServer();
check("نجح تحميل النسخة", snap.ok === true, JSON.stringify(snap.error));
check("عدد الموظفين > 700", (snap.counts?.employees || 0) > 700, String(snap.counts?.employees));
check("عدد الأصناف = 7", snap.counts?.service_items === 7, String(snap.counts?.service_items));
check("البحث عن موظف بالاسم", storeMod.findEmployeesByName("20848").length > 0);

console.log("\n== 4) إنشاء طلب محلي ثم مزامنته ==");
const emp = storeMod.searchEmployee("20848");
check("وُجد الموظف 20848", !!emp, JSON.stringify(emp));
const items = storeMod.serviceItems();
const blanket = items.find((i) => i.code === "BLANKET");
const pillow = items.find((i) => i.code === "PILLOW_CASE");
check("وُجد صنف البطانية", !!blanket);
check("وُجد صنف المخدات", !!pillow);

const clientUuid = "test-" + Date.now();
const order = {
  client_uuid: clientUuid,
  employee_code: emp.employee_code,
  person_name: "",
  service_date: "2026-10-15",
  notes: "اختبار التطبيق",
  items: {
    [blanket.id]: { quantity: 3, unit_price: Number(blanket.rate), item_name: blanket.name },
    [pillow.id]: { quantity: 5, unit_price: Number(pillow.rate), item_name: pillow.name },
  },
  created_at: new Date().toISOString(),
  sync_state: "pending",
};
storeMod.saveLocalOrder(order);
const queued = storeMod.enqueueOrder(order);
check("أُضيف الطلب للطابور", queued === 1 && storeMod.pendingCount() === 1, String(queued));

// لا يُرفع الطلب بين الاستلام والتسليم: ينتظر تسليم الموظف ثم تُزامن.
const sync0 = await storeMod.syncOrders();
check("لا يُرسل الطلب قبل تسليم الموظف", sync0.pushed === 0 && sync0.deferred === 1, JSON.stringify(sync0));
const localOrder = storeMod.getOrderByUuid(clientUuid);
storeMod.queueAction("deliver", localOrder, {});
// نفس مسار التطبيق: التسليم يُزامن، فيُدفع الطلب أولاً ثم يُسجَّل التسليم.
const delivered = await storeMod.syncActions();
check("سُجّل التسليم على الخادم بعد دفع الطلب", delivered.applied === 1, JSON.stringify(delivered));
check("أُفرغ الطابور بعد التسليم", storeMod.pendingCount() === 0);
const synced = storeMod.getOrderByUuid(clientUuid);
check("الطلب يحمل مرجع الخادم", !!synced?.reference, JSON.stringify(synced?.reference));

console.log("\n== 5) تكرار المزامنة لا ي��شئ طلباً مكرراً ==");
storeMod.enqueueOrder(order);
const sync2 = await storeMod.syncOrders();
check("تم اكتشاف التكرار", sync2.pushed === 1, JSON.stringify(sync2));
const dupeCheck = await storeMod.apiRequest(`/api/orders?q=${encodeURIComponent(synced.reference)}`);
const refs = (dupeCheck.data?.orders || []).map((o) => o.reference).filter((r) => r === synced.reference);
check("طلب واحد فقط في الخادم بنفس المرجع", refs.length === 1, `refs=${refs.length}`);

console.log("\n== 6) منطق الدوام يطابق الخادم ==");
const cycle = employeeCycle(emp, "2026-10-15");
check("يوم الدورة محسوب", cycle.known === true && cycle.cycle_day > 0, JSON.stringify(cycle));
const warnings = shiftWarnings(emp, "2026-10-15");
check("التنبيهات مصفوفة", Array.isArray(warnings));

console.log("\n== 7) رمز الدخول المحلي ==");
await storeMod.setLocalPin("1234", "admin");
check("الرمز محفوظ", storeMod.hasLocalPin("admin") === true);
check("الرمز الصحيح يُقبل", (await storeMod.verifyLocalPin("1234", "admin")) === true);
check("الرمز الخاطئ يُرفض", (await storeMod.verifyLocalPin("9999", "admin")) === false);

console.log("\n== 8) الصلاحيات ==");
const supLogin = await storeMod.tryOnlineLogin("supervisor", "Housing@12345");
check("دخول المشرف", supLogin.ok === true, JSON.stringify(supLogin));
const supOrders = await storeMod.apiRequest("/api/orders?limit=1");
check("المشرف يقرأ الطلبات", supOrders.status === 200, String(supOrders.status));
const supUsers = await storeMod.apiRequest("/api/users");
check("المشرف لا يصل لإدارة المستخدمين (403/404)", supUsers.status === 403 || supUsers.status === 404, String(supUsers.status));

console.log("\n== 9) سجل الطلبات من الخادم ==");
await storeMod.tryOnlineLogin("admin", "Admin@12345");
const history = await storeMod.fetchServerOrders({ limit: 50 });
check("تحميل سجل الخادم", history.ok === true, JSON.stringify(history));
const merged = storeMod.getLocalOrders().find((o) => o.reference === synced.reference);
check("الطلب المُرسل موجود في السجل", !!merged, String(merged?.reference));
check("أصناف الخادم حُوّلت لكائن مفهرس", !!merged && Object.keys(merged.items || {}).length > 0, JSON.stringify(merged?.items));
check("حالة المراجعة وصلت", !!merged && ["pending", "approved", "rejected"].includes(merged.status), String(merged?.status));

console.log("\n== 10) طابور الإجراءات (تسليم/اعتماد) ==");
const target = storeMod.getLocalOrders().find((o) => o.status === "pending" && o.server_id);
check("يوجد طلب قابل للتنفيذ", !!target, String(target?.reference));
if (target) {
  storeMod.queueAction("deliver", target, {});
  check("الإجراء حُفظ في الطابور", storeMod.pendingActionCount() === 1, String(storeMod.pendingActionCount()));
  const act = await storeMod.syncActions();
  check("تم تنفيذ الإجراء على الخادم", act.applied === 1, JSON.stringify(act));
  check("الطابور أصبح فارغاً", storeMod.pendingActionCount() === 0, String(storeMod.pendingActionCount()));
  const after = storeMod.getLocalOrders().find((o) => o.server_id === target.server_id);
  check("حالة التسليم تحدّثت محلياً", after?.fulfillment_status === "delivered", String(after?.fulfillment_status));

  storeMod.queueAction("confirm", target, { decision: "approved" });
  const act2 = await storeMod.syncActions();
  check("تم الاعتماد على الخادم", act2.applied === 1, JSON.stringify(act2));
  const after2 = storeMod.getLocalOrders().find((o) => o.server_id === target.server_id);
  check("حالة المراجعة حدّثت محلياً", after2?.status === "approved", String(after2?.status));
}

console.log("\n== 11) قفل الرمز المحلي ==");
check("الجلسة مفتوحة بعد الدخول", storeMod.hasSession() === true);
// عند كل إقلاع للتطبيق ومع وجود رمز محلي يُقفل التطبيق حتى إدخال الرمز.
storeMod.setLocked(true);
check("الجلسة مقفلة عند الإقلاع مع رمز محلي", storeMod.isLocked() === true, String(storeMod.isLocked()));
check("لا جلسة مفتوحة أثناء القفل", storeMod.hasSession() === false);
storeMod.setLocked(false);
check("فتح القفل يعيد الجلسة", storeMod.hasSession() === true);
storeMod.clearSession();
check("تسجيل الخروج يمسح الرموز", storeMod.hasSession() === false);
check("تسجيل الخروج يحفظ الهوية للفتح دون اتصال", !!storeMod.getIdentity()?.username, JSON.stringify(storeMod.getIdentity()));
check("الجلسة مقفلة بعد الخروج", storeMod.isLocked() === true);
check("الرمز المحلي يبقى متاحاً بعد الخروج", storeMod.hasLocalPin("admin") === true);

console.log("\n== 12) التصدير: Excel / CSV / PDF عبر الجسر الأصلي ==");
const exportMod = await import("../www/js/export.js");
const nativeCalls = [];
globalThis.window.Capacitor = { isNativePlatform: () => true };
globalThis.window.LaundryApp = {
  openFile: (f, m, b64) => nativeCalls.push({ kind: "openFile", f, m, b64 }),
  printHtml: (n, h) => nativeCalls.push({ kind: "printHtml", n, h }),
  shareText: (s, t) => nativeCalls.push({ kind: "shareText", s, t }),
  notify: (msg) => nativeCalls.push({ kind: "notify", msg }),
};

const xls = exportMod.tableToXlsText("الكميات", ["الاسم", "الكمية"], [["علي", 5], ["سمير", 2.5]], "تقرير الكميات");
check("Excel SpreadsheetML سليم", xls.includes("<Workbook") && xls.includes('mso-application progid="Excel.Sheet"') && xls.includes("</Workbook>"));
check("Excel يظهر العنوان والرأس", xls.includes('ss:StyleID="title"') && xls.includes('ss:StyleID="hdr"') && xls.includes(">الاسم<"));
check("Excel الأرقام للنوع Number", xls.includes('<Data ss:Type="Number">5</Data>') && xls.includes("2.5"));
check("Excel الهروب الآمن للرموز", exportMod.tableToXlsText("s", ["x"], [["a<b>&\"z"]]).includes("a&lt;b&gt;&amp;&quot;z"));

exportMod.downloadTable("الكميات", "test-report.xls", ["أ"], [["ب"]], "عنوان");
let last = nativeCalls.at(-1) || {};
check("downloadTable يمر عبر openFile الأصلي", last.kind === "openFile" && last.f === "test-report.xls" && String(last.m).includes("ms-excel"), JSON.stringify(last));
check("الملف يحتوي BOM UTF-8", Buffer.from(last.b64 || "", "base64").subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));

const csv = exportMod.toCsv(["الاسم", "ملاحظة"], [["علي", "سطر, فيه فاصلة"], ["سمير", 'حرف"اقتباس']]);
check("CSV يلف القيم الخاصة", csv.includes('"سطر, فيه فاصلة"') && csv.includes('"حرف""اقتباس"'), csv);
exportMod.downloadCsv("test-report.csv", "ع,R");
last = nativeCalls.at(-1) || {};
check("downloadCsv يمر عبر الجسر", last.kind === "openFile" && last.f === "test-report.csv" && last.m === "text/csv", JSON.stringify(last));

const sentPdf = exportMod.printReportSections("تقرير المغسلة", ["سطر إعداد"], [{ heading: "قسم", headers: ["الحقل"], rows: [[1]] }]);
last = nativeCalls.at(-1) || {};
check("printReportSections يعيد true عبر الجسر", sentPdf === true);
check("الطباعة تُرسل printHtml", last.kind === "printHtml" && last.n === "تقرير المغسلة", JSON.stringify(last));
check("HTML الطباعة عربي RTL مع أنماط", String(last.h).includes('dir="rtl"') && String(last.h).includes("<title>") && String(last.h).includes("<style>"));

exportMod.shareText("موضوع", "نص المشاركة");
last = nativeCalls.at(-1) || {};
check("shareText يمر عبر الجسر", last.kind === "shareText" && last.t === "نص المشاركة", JSON.stringify(last));
delete globalThis.window.LaundryApp;
delete globalThis.window.Capacitor;

console.log("\n== 13) شاشة التقارير تحتوي أزرار التصدير ==");
try {
  const appMod = await import("../www/js/app.js");
  // زرّا تصدير الطلبات والتقرير موجودان في الشيفرة المصدرية للشاشات.
  const appSrc = fs.readFileSync(new URL("../www/js/app.js", import.meta.url), "utf8");
  check("زر تصدير Excel للتقارير", appSrc.includes('id="rep-export-xls"'));
  check("زر تصدير CSV للتقارير", appSrc.includes('id="rep-export-csv"'));
  check("زر طباعة PDF للتقارير", appSrc.includes('id="rep-export-pdf"'));
  check("زر تصدير Excel للطلبات", appSrc.includes('id="orders-export-xls"'));
  check("زر تصدير CSV للطلبات", appSrc.includes('id="orders-export-csv"'));
  check("الربط يعمل مع شاشة التقارير", appSrc.includes("bindReportsPage"));
  check("وحدة app.js ما زالت تُحمَّل", typeof appMod.render === "function");
} catch (err) {
  check("شاشة التقارير تحتوي أزرار التصدير", false, String(err.message));
}

console.log("\n== 14) نصوص رسائل الاستلام والتسليم (تعمل دون إنترنت) ==");
try {
  const { receiptSms, deliverySms, formatQty } = await import("../www/js/sms-text.js");
  const received = receiptSms({
    employeeName: "محمد أحمد",
    companyName: "مغسلة الشركة",
    reference: "LND-2612-000123",
    lines: [
      { name: "ملاية", unit: "قطعة", quantity: 2 },
      { name: "بطانية", unit: "قطعة", quantity: 1 },
    ],
  });
  check("رسالة الاستلام تذكر الموظف", received.includes("محمد أحمد"));
  check("رسالة الاستلام تجمع عدد القطع", received.includes("عدد 3 قطعة"));
  check("رسالة الاستلام تفصّل الأصناف", received.includes("- ملاية: 2 قطعة") && received.includes("- بطانية: 1 قطعة"));
  check("رسالة الاستلام تحمل رقم الطلب", received.includes("LND-2612-000123"));

  const partial = deliverySms({
    employeeName: "محمد أحمد",
    companyName: "مغسلة الشركة",
    reference: "LND-2612-000123",
    receiverName: "محمد أحمد",
    sameReceiver: true,
    lines: [{ name: "ملاية", unit: "قطعة", quantity: 2 }],
    remainingTotal: 1,
  });
  check("رسالة التسليم تكامل بالمستلم", partial.includes("المستلم: محمد أحمد"));
  check("رسالة تسليم شخص آخر تنسب القطع للموظف", deliverySms({
    employeeName: "محمد أحمد",
    receiverName: "عبدالله",
    sameReceiver: false,
    lines: [{ name: "بطانية", unit: "قطعة", quantity: 2 }],
  }).includes("تم تسليم قطع الموظف محمد أحمد النظيفة"));
  check("رسالة التسليم توضح التسليم الجزئي", partial.includes("تسليم جزئي") && partial.includes("المتبقي 1 قطعة"));
  check("رسالة التسليم تكامل بالمستلم الآخر", deliverySms({
    receiverName: "عبدالله",
    sameReceiver: false,
    lines: [{ name: "مخدة", unit: "قطعة", quantity: 1 }],
    remainingTotal: 0,
  }).includes("المستلم: عبدالله"));
  check("رسالة التسليم الكامل تؤكد الاكتمال", deliverySms({
    lines: [{ name: "مخدة", unit: "قطعة", quantity: 1 }],
  }).includes("اكتمل تسليم جميع القطع"));
  check("تنسيق الكميات الكسرية", formatQty(2.5) === "2.5" && formatQty(3) === "3");
} catch (err) {
  check("نصوص رسائل الاستلام والتسليم", false, String(err.message));
}

console.log(`\n=== النتيجة: ${pass} ناجح / ${fail} فاشل ===`);
process.exit(fail ? 1 : 0);
