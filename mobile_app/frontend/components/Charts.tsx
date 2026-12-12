"use client";
import type { ReactNode } from "react";

/**
 * رسوم بيانية خفيفة (SVG/CSS فقط) بلا أي مكتبة خارجية.
 * تُستخدم في تحليل المخالفات، والمخطط مقابل الفعلي، وتقييم السائقين، وتقارير الرحلات.
 */

export const CHART_COLORS = ["#1769e0", "#0f9d68", "#e6a23c", "#dc3e55", "#7c5cd6", "#0ea5b7", "#8a94a6"];

const NUM = (v: number) => new Intl.NumberFormat("ar-EG-u-nu-latn").format(Math.round((v || 0) * 10) / 10);

export type ChartDatum = {
  key?: string;
  label: string;
  value: number;
  color?: string;
};

/** بطاقة رسم موحّدة: عنوان + وصف + إجراء اختياري. */
export function ChartCard({
  title, subtitle, action, children, className = "",
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`chart-card chart-panel ${className}`.trim()}>
      <div className="chart-card-head">
        <div>
          <strong>{title}</strong>
          {subtitle && <small>{subtitle}</small>}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

/** مخطط دائري (Donut) مع وسيلة إيضاح قابلة للنقر للتصفية. */
export function DonutChart({
  data, total, centerLabel = "الإجمالي", centerValue, activeKeys, onToggle, emptyText = "لا توجد بيانات",
}: {
  data: ChartDatum[];
  total?: number;
  centerLabel?: string;
  centerValue?: ReactNode;
  activeKeys?: string[];
  onToggle?: (key: string, label: string) => void;
  emptyText?: string;
}) {
  const sum = total ?? data.reduce((s, d) => s + (d.value || 0), 0);
  const segments = (() => {
    let offset = 0;
    return data
      .map((d, i) => ({ ...d, color: d.color || CHART_COLORS[i % CHART_COLORS.length] }))
      .filter((d) => d.value > 0)
      .map((d) => {
        const pct = sum ? (d.value / sum) * 100 : 0;
        const seg = { ...d, pct, offset };
        offset += pct;
        return seg;
      });
  })();

  if (!segments.length) return <div className="chart-empty">{emptyText}</div>;

  return (
    <div className="donut-wrap">
      <div className="donut-svg" role="img" aria-label="مخطط دائري">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="48" fill="none" stroke="#eef2f7" strokeWidth="14" />
          <g transform="rotate(-90 60 60)">
            {segments.map((s) => (
              <circle
                key={s.key || s.label}
                cx="60"
                cy="60"
                r="48"
                fill="none"
                stroke={s.color}
                strokeWidth="14"
                pathLength={100}
                strokeDasharray={`${Math.max(s.pct, 0.3)} ${100 - Math.max(s.pct, 0.3)}`}
                strokeDashoffset={-s.offset}
                strokeLinecap="butt"
              >
                <title>{`${s.label}: ${NUM(s.value)} (${NUM(s.pct)}%)`}</title>
              </circle>
            ))}
          </g>
        </svg>
        <div className="donut-center">
          <strong>{centerValue ?? NUM(sum)}</strong>
          <span>{centerLabel}</span>
        </div>
      </div>
      <ul className="donut-legend">
        {segments.map((s) => {
          const key = s.key || s.label;
          const active = activeKeys?.includes(key);
          const canClick = typeof onToggle === "function";
          return (
            <li
              key={key}
              role={canClick ? "button" : undefined}
              tabIndex={canClick ? 0 : undefined}
              className={active ? "is-active" : undefined}
              onClick={canClick ? () => onToggle!(key, s.label) : undefined}
              onKeyDown={canClick ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle!(key, s.label); } } : undefined}
              title={canClick ? "اضغط للتصفية على هذا النوع" : undefined}
            >
              <i style={{ background: s.color }} />
              <span className="donut-legend-label">{s.label}</span>
              <strong>{NUM(s.value)}</strong>
              <small>{NUM(s.pct)}%</small>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export type RankItem = {
  key?: string;
  label: string;
  value: number;
  hint?: string;
  color?: string;
};

/** قائمة أشرطة أفقية مرتّبة — مناسبة للأسماء العربية على الجوال. */
export function RankBars({
  items, max, suffix = "", color, emptyText = "لا توجد بيانات", showRank = true,
}: {
  items: RankItem[];
  max?: number;
  suffix?: string;
  color?: string;
  emptyText?: string;
  showRank?: boolean;
}) {
  if (!items.length) return <div className="chart-empty">{emptyText}</div>;
  const peak = max ?? Math.max(1, ...items.map((i) => i.value));
  return (
    <ol className="rank-list">
      {items.map((it, idx) => {
        const pct = peak ? Math.max(1.5, Math.min(100, (it.value / peak) * 100)) : 0;
        const c = it.color || color || CHART_COLORS[idx % CHART_COLORS.length];
        return (
          <li className="rank-item" key={`${it.key || it.label}-${idx}`} title={it.hint || `${it.label}: ${NUM(it.value)}`}>
            {showRank && <span className="rank-index">{idx + 1}</span>}
            <div className="rank-body">
              <div className="rank-top">
                <span className="rank-label">{it.label}</span>
                <span className="rank-value" style={{ color: c }}>{NUM(it.value)}{suffix}</span>
              </div>
              <div className="rank-track">
                <div className="rank-fill" style={{ width: `${pct}%`, background: c }} />
              </div>
              {it.hint && <div className="rank-hint">{it.hint}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export type DualItem = {
  key?: string;
  label: string;
  first: number;
  second: number;
  hint?: string;
};

/** شريطان لكل عنصر (مقارنة قيمة أولى/ثانية) — مخطط مقابل فعلي، قادم مقابل مغادر. */
export function DualBars({
  items, firstLabel, secondLabel, firstColor = "#1769e0", secondColor = "#0f9d68",
  max, emptyText = "لا توجد بيانات", totalMode = "sum",
}: {
  items: DualItem[];
  firstLabel: string;
  secondLabel: string;
  firstColor?: string;
  secondColor?: string;
  max?: number;
  emptyText?: string;
  /** مجموع السلسلتين، أو الأولى فقط عندما تكون الثانية جزءاً منها (مثل المخالفين من الصاعدين). */
  totalMode?: "sum" | "first" | "none";
}) {
  if (!items.length) return <div className="chart-empty">{emptyText}</div>;
  const peak = max ?? Math.max(1, ...items.flatMap((i) => [i.first, i.second]));
  return (
    <div className="duo-wrap">
      <div className="chart-legend duo-legend">
        <span><i style={{ background: firstColor }} /> {firstLabel}</span>
        <span><i style={{ background: secondColor }} /> {secondLabel}</span>
      </div>
      <ul className="duo-list">
        {items.map((it, idx) => (
          <li className="duo-item" key={`${it.key || it.label}-${idx}`} title={it.hint || `${it.label} · ${firstLabel} ${NUM(it.first)} · ${secondLabel} ${NUM(it.second)}`}>
            <div className="duo-head">
              <span className="duo-label">{it.label}</span>
              {totalMode !== "none" && <span className="duo-total">{NUM(totalMode === "first" ? it.first : it.first + it.second)}</span>}
            </div>
            <div className="duo-bar-row">
              <i style={{ background: firstColor }} />
              <div className="duo-track"><span style={{ width: `${peak ? Math.max(1.5, (it.first / peak) * 100) : 0}%`, background: firstColor }} /></div>
              <strong style={{ color: firstColor }}>{NUM(it.first)}</strong>
            </div>
            <div className="duo-bar-row">
              <i style={{ background: secondColor }} />
              <div className="duo-track"><span style={{ width: `${peak ? Math.max(1.5, (it.second / peak) * 100) : 0}%`, background: secondColor }} /></div>
              <strong style={{ color: secondColor }}>{NUM(it.second)}</strong>
            </div>
            {it.hint && <div className="rank-hint">{it.hint}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** لون درجة السائق (100 = أخضر، 70 = برتقالي، أقل = أحمر). */
export function scoreColor(score: number): string {
  if (score >= 85) return "#0f9d68";
  if (score >= 70) return "#e6a23c";
  return "#dc3e55";
}
