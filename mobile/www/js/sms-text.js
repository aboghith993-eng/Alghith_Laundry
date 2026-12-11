/* تركيب نصوص رسائل الاستلام والتسليم — دوال نقية بلا اعتماد على الشبكة. */

export function formatQty(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return "0";
  return Number.isInteger(number) ? String(number) : String(Math.round(number * 100) / 100);
}

function linesText(lines) {
  return lines.map((line) => {
    const unit = line.unit ? ` ${line.unit}` : "";
    return `- ${line.name}: ${formatQty(line.quantity)}${unit}`;
  });
}

function totalOf(lines) {
  return lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
}

/** رسالة استلام القطع المتسخة من الموظف عند تسجيل الطلب. */
export function receiptSms({ employeeName = "", companyName = "", reference = "", lines = [] }) {
  const total = totalOf(lines);
  return [
    `${employeeName ? employeeName + "، " : ""}استلم متعهد المغسلة منكم قطع الغسيل عدد ${formatQty(total)} قطعة:`,
    ...linesText(lines),
    reference ? `رقم الطلب: ${reference}` : null,
    companyName,
  ]
    .filter(Boolean)
    .join("\n");
}

/** رسالة تسليم القطع النظيفة للمستلم، مع توضيح التسليم الجزئي والمتبقي. */
export function deliverySms({
  employeeName = "",
  companyName = "",
  reference = "",
  receiverName = "",
  sameReceiver = true,
  lines = [],
  remainingTotal = 0,
}) {
  const total = totalOf(lines);
  const intro = sameReceiver
    ? `${employeeName ? employeeName + "، " : ""}تم تسليم قطعكم النظيفة عدد ${formatQty(total)} قطعة:`
    : `تم تسليم قطع الموظف ${employeeName || ""} النظيفة عدد ${formatQty(total)} قطعة:`.replace("  ", " ");
  const parts = [
    intro,
    ...linesText(lines),
    `المستلم: ${receiverName || (sameReceiver ? employeeName : "غير محدد")}`,
  ];
  if (remainingTotal > 0.0001) {
    parts.push(`تسليم جزئي — المتبقي ${formatQty(remainingTotal)} قطعة تُسلَّم لاحقاً.`);
  } else {
    parts.push("اكتمل تسليم جميع القطع.");
  }
  if (reference) parts.push(`رقم الطلب: ${reference}`);
  parts.push(companyName);
  return parts.join("\n");
}
