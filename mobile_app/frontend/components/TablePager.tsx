"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { PAGE_SIZES } from "@/lib/pagination";

/** شريط ترقيم صفحة موحّد للجداول والقوائم الطويلة. */
export function TablePager({
  page,
  pageCount,
  total,
  from,
  to,
  size,
  onPage,
  onSize,
}: {
  page: number;
  pageCount: number;
  total: number;
  from: number;
  to: number;
  size: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
}) {
  return (
    <div className="table-pager">
      <span className="table-pager-info">
        {total ? `${from}–${to} من ${total}` : "لا توجد نتائج"}
      </span>
      <label className="table-pager-size">
        في الصفحة:
        <select value={size} onChange={(event) => onSize(Number(event.target.value))}>
          {PAGE_SIZES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      <div className="table-pager-nav">
        <button
          type="button"
          className="icon-btn"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          aria-label="الصفحة السابقة"
        >
          <ChevronRight size={16} />
        </button>
        <span>{page} / {pageCount}</span>
        <button
          type="button"
          className="icon-btn"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
          aria-label="الصفحة التالية"
        >
          <ChevronLeft size={16} />
        </button>
      </div>
    </div>
  );
}
