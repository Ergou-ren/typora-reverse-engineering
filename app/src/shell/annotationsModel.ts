import type { CardAnnotationItem } from './types'

export interface AnnotationPageGroup {
  page: number
  items: CardAnnotationItem[]
}

/** Pure grouping helper: groups annotations by ascending 1-based page number. */
export function groupAnnotationsByPage(
  items: readonly CardAnnotationItem[],
): AnnotationPageGroup[] {
  const byPage = new Map<number, CardAnnotationItem[]>()
  for (const item of items) {
    let bucket = byPage.get(item.page)
    if (!bucket) {
      bucket = []
      byPage.set(item.page, bucket)
    }
    bucket.push(item)
  }
  return Array.from(byPage.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([page, list]) => ({ page, items: list }))
}
