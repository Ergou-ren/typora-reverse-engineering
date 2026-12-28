// Annotations tab in the Home sidebar (ADR 0009 §2.4, ADR 0016 §2.3, Issue #288):
// Scheme 2 — independent floating reading note cards with compact top color
// filter bar, collapsible chapter/page eyebrow headers, 2.5px highlight accent
// bar, separate note footer band, unlocated amber pill, and minimal left-aligned
// empty states matching Sessions Scheme 6.
import { useEffect, useState, useSyncExternalStore as useSES } from 'react'
import { onLocaleChange, t } from '../i18n'
import {
  ANNOTATION_FILTER_COLORS,
  filterAnnotationsByColor,
  groupAnnotationsByPage,
  type AnnotationFilterColor,
} from './annotationsModel'
import type { CardManager } from './cardManager'
import type { CardInstance } from './types'
import { getUi, subscribeUi } from './uiStore'
import { ArrowUpRight, BookOpen, ChevronDown, ChevronRight, Icon, Pencil } from '../ui/Icon'
import { activeScopes, runCommand } from '../commands'

const EMPTY_COLLAPSED: ReadonlySet<number> = new Set()

export function AnnotationsPanel(props: { manager: CardManager }) {
  useSES(subscribeUi, getUi)
  const [, forceRender] = useState(0)
  const [panelState, setPanelState] = useState<{
    card: CardInstance | null
    colorFilter: AnnotationFilterColor | null
    collapsedGroups: ReadonlySet<number>
  }>(() => ({
    card: null,
    colorFilter: null,
    collapsedGroups: EMPTY_COLLAPSED,
  }))

  // Re-render whenever card focus / stage membership or locale changes.
  useEffect(() => props.manager.onChange(() => forceRender((n) => n + 1)), [props.manager])
  useEffect(() => onLocaleChange(() => forceRender((n) => n + 1)), [])

  const card = props.manager.focused

  // Follow live annotation mutations emitted by the focused card.
  useEffect(() => {
    if (!card) return
    return card.onChange((ev) => {
      if (ev.type === 'annotations') forceRender((n) => n + 1)
    })
  }, [card])

  // Derive filter & collapse state scoped to the active card so switching cards
  // automatically resets both without calling setState inside an effect.
  const colorFilter = panelState.card === card ? panelState.colorFilter : null
  const collapsedGroups = panelState.card === card ? panelState.collapsedGroups : EMPTY_COLLAPSED

  const setColorFilter = (
    next:
      | AnnotationFilterColor
      | null
      | ((prev: AnnotationFilterColor | null) => AnnotationFilterColor | null),
  ) => {
    setPanelState((prev) => {
      const baseColor = prev.card === card ? prev.colorFilter : null
      const baseCollapsed = prev.card === card ? prev.collapsedGroups : EMPTY_COLLAPSED
      const resolved = typeof next === 'function' ? next(baseColor) : next
      return { card, colorFilter: resolved, collapsedGroups: baseCollapsed }
    })
  }

  if (
    !card ||
    (card.kind !== 'pdf' && card.kind !== 'epub') ||
    typeof card.annotations !== 'function'
  ) {
    return (
      <div className="wb-annots-empty-flow" data-annotations-empty="not-reader">
        <div className="wb-annots-empty-title">{t('annotations.notReaderTitle')}</div>
        <div className="wb-annots-empty-desc">{t('annotations.notPdf')}</div>
        <button
          type="button"
          className="wb-annots-empty-action"
          data-annotations-action="open-file"
          onClick={() => runCommand('file.open', { editor: null, card: null }, activeScopes())}
        >
          <span>{t('annotations.openReaderAction')}</span>
        </button>
      </div>
    )
  }

  const isEpub = card.kind === 'epub'
  const items = card.annotations()
  if (items.length === 0) {
    return (
      <div className="wb-annots-empty-flow" data-annotations-empty={isEpub ? 'epub' : 'pdf'}>
        <div className="wb-annots-empty-title">
          {isEpub ? t('annotations.epubEmptyTitle') : t('annotations.emptyTitle')}
        </div>
        <div className="wb-annots-empty-desc">
          {isEpub ? t('annotations.epubEmpty') : t('annotations.empty')}
        </div>
        {!isEpub && (
          <button
            type="button"
            className="wb-annots-empty-action"
            data-annotations-action="import-annotations"
            onClick={() =>
              runCommand('metadata.importAnnotations', { editor: null, card: null }, activeScopes())
            }
          >
            <span>{t('cmd.metadata.importAnnotations')}</span>
          </button>
        )}
      </div>
    )
  }

  const filteredItems = filterAnnotationsByColor(items, colorFilter)
  const groups = groupAnnotationsByPage(filteredItems)

  const toggleGroup = (page: number) => {
    setPanelState((prev) => {
      const baseColor = prev.card === card ? prev.colorFilter : null
      const baseCollapsed = prev.card === card ? prev.collapsedGroups : EMPTY_COLLAPSED
      const next = new Set(baseCollapsed)
      if (next.has(page)) next.delete(page)
      else next.add(page)
      return { card, colorFilter: baseColor, collapsedGroups: next }
    })
  }

  return (
    <div className="wb-annots" data-panel="annotations">
      <div className="wb-annots-toolbar">
        <span className="wb-annots-count">
          {colorFilter
            ? t('annotations.countFiltered', {
                shown: filteredItems.length,
                total: items.length,
              })
            : t('annotations.count', { count: items.length })}
        </span>
        <div className="wb-annots-filters" role="group" aria-label={t('annotations.filterAllTip')}>
          <button
            type="button"
            className={`wb-annots-filter-all${colorFilter === null ? ' active' : ''}`}
            data-filter-color="all"
            aria-pressed={colorFilter === null}
            title={t('annotations.filterAllTip')}
            onClick={() => setColorFilter(null)}
          >
            {t('annotations.filterAll')}
          </button>
          {ANNOTATION_FILTER_COLORS.map((color) => {
            const active = colorFilter === color
            const tip = t('annotations.filterColorTip', { color: t(`pdf.annot.color.${color}`) })
            return (
              <button
                key={color}
                type="button"
                className={`wb-annots-filter-dot${active ? ' active' : ''}`}
                data-color={color}
                data-filter-color={color}
                aria-pressed={active}
                aria-label={tip}
                title={tip}
                onClick={() => setColorFilter((prev) => (prev === color ? null : color))}
              />
            )
          })}
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div className="wb-annots-filter-empty" data-annotations-empty="filtered">
          <div className="wb-annots-filter-empty-text">{t('annotations.filterEmpty')}</div>
          <button
            type="button"
            className="wb-annots-filter-reset"
            data-annotations-action="clear-filter"
            onClick={() => setColorFilter(null)}
          >
            {t('annotations.filterReset')}
          </button>
        </div>
      ) : (
        groups.map((group) => {
          const collapsed = collapsedGroups.has(group.page)
          const headerText = isEpub
            ? group.chapterTitle || t('annotations.chapterHeader', { chapter: group.page })
            : t('annotations.pageHeader', { page: group.page })
          return (
            <section
              key={group.page}
              className="wb-annots-group"
              data-group-page={group.page}
              data-collapsed={collapsed ? 'true' : 'false'}
            >
              <button
                type="button"
                className="wb-annots-group-hdr"
                aria-expanded={!collapsed}
                title={t('annotations.toggleGroup')}
                onClick={() => toggleGroup(group.page)}
              >
                <span className="wb-annots-chevron" aria-hidden="true">
                  <Icon icon={collapsed ? ChevronRight : ChevronDown} size={11} />
                </span>
                <span className="wb-annots-book" aria-hidden="true">
                  <Icon icon={BookOpen} size={12} />
                </span>
                <span className="wb-annots-pagehdr">{headerText}</span>
                <span className="wb-annots-group-count">{group.items.length}</span>
              </button>

              {!collapsed && (
                <div className="wb-annots-cards">
                  {group.items.map((item) => {
                    const hasNote = item.note.trim().length > 0
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`wb-annots-item${hasNote ? ' has-note' : ''}`}
                        data-annotation-id={item.id}
                        data-color={item.color}
                        onClick={() =>
                          isEpub
                            ? card.locate?.({
                                spineIndex: item.spineIndex ?? Math.max(0, item.page - 1),
                                ...(item.cfi ? { cfi: item.cfi } : {}),
                                annotationId: item.id,
                              })
                            : card.locate?.({ page: item.page, annotationId: item.id })
                        }
                      >
                        <div className="wb-annots-card-top">
                          <span
                            className="wb-annots-bar"
                            data-color={item.color}
                            aria-hidden="true"
                          />
                          <div className="wb-annots-body">
                            <div className="wb-annots-quote">{item.quote}</div>
                            {item.unlocated && (
                              <span
                                className="wb-annots-unlocated"
                                title={
                                  isEpub
                                    ? t('annotations.epubUnlocatedTip')
                                    : t('annotations.unlocatedTip')
                                }
                              >
                                {t('annotations.unlocated')}
                              </span>
                            )}
                          </div>
                          {!hasNote && (
                            <span
                              className="wb-annots-jump wb-annots-jump-inline"
                              aria-hidden="true"
                              title={t('annotations.jumpTip')}
                            >
                              <Icon icon={ArrowUpRight} size={12} />
                            </span>
                          )}
                        </div>
                        {hasNote && (
                          <div className="wb-annots-note-foot">
                            <span className="wb-annots-note-icon" aria-hidden="true">
                              <Icon icon={Pencil} size={11} />
                            </span>
                            <div className="wb-annots-note">{item.note}</div>
                            <span
                              className="wb-annots-jump"
                              aria-hidden="true"
                              title={t('annotations.jumpTip')}
                            >
                              <Icon icon={ArrowUpRight} size={12} />
                            </span>
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })
      )}
    </div>
  )
}
