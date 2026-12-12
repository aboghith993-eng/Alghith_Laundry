/** أدوات ترقيم الصفحات للجداول والقوائم الطويلة. */
export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

export function clampPage(page: number, total: number, size: number): number {
  const pages = Math.max(1, Math.ceil(total / size));
  return Math.min(Math.max(1, page), pages);
}

export function paginate<T>(
  rows: T[],
  page: number,
  size: number,
): {
  rows: T[];
  page: number;
  pageCount: number;
  total: number;
  from: number;
  to: number;
} {
  const total = rows.length;
  const safeSize = PAGE_SIZES.includes(size as (typeof PAGE_SIZES)[number]) ? size : DEFAULT_PAGE_SIZE;
  const safePage = clampPage(page, total, safeSize);
  const start = (safePage - 1) * safeSize;
  return {
    rows: rows.slice(start, start + safeSize),
    page: safePage,
    pageCount: Math.max(1, Math.ceil(total / safeSize)),
    total,
    from: total ? start + 1 : 0,
    to: Math.min(start + safeSize, total),
  };
}
