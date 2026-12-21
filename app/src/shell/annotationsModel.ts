import type { CardAnnotationItem } from './types'

export interface AnnotationPageGroup {
  page: number
  /** 0-based EPUB spine index when items come from an EPUB reader card. */
  spineIndex?: number
  /** First non-empty chapter title in this group (EPUB annotations). */
  chapterTitle?: string
  items: CardAnnotationItem[]
}

/** Pure grouping helper: groups annotations by ascending 1-based page/chapter number. */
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
    .map(([page, list]) => {
      const spineIndex = list.find((i) => i.spineIndex !== undefined)?.spineIndex
      const chapterTitle = list.find(
        (i) => i.chapterTitle && i.chapterTitle.trim().length > 0,
      )?.chapterTitle
      return {
        page,
        ...(spineIndex !== undefined ? { spineIndex } : {}),
        ...(chapterTitle ? { chapterTitle } : {}),
        items: list,
      }
    })
}
