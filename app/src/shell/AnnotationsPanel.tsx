// Annotations tab in the Home sidebar (ADR 0009 §2.4, UI design §11.5):
// lists the focused PDF card's highlights and notes grouped by page, with
// color indicator, quote excerpt, note text, unlocated badge, and click-to-jump.
import { useEffect, useState, useSyncExternalStore as useSES } from 'react'
import { t } from '../i18n'
import { groupAnnotationsByPage } from './annotationsModel'
import type { CardManager } from './cardManager'
import { getUi, subscribeUi } from './uiStore'
import { BookOpen, MessageSquare } from '../ui/Icon'
import { EmptyState } from '../ui/EmptyState'
import { activeScopes, runCommand } from '../commands'

export function AnnotationsPanel(props: { manager: CardManager }) {
  useSES(subscribeUi, getUi)
  const [, forceRender] = useState(0)

  // Re-render whenever card focus / stage membership changes.
  useEffect(() => props.manager.onChange(() => forceRender((n) => n + 1)), [props.manager])

  const card = props.manager.focused

  // Follow annotation mutations emitted by the focused card.
  useEffect(() => {
    if (!card) return
    return card.onChange((ev) => {
      if (ev.type === 'annotations') forceRender((n) => n + 1)
    })
  }, [card])

  if (
    !card ||
    (card.kind !== 'pdf' && card.kind !== 'epub') ||
    typeof card.annotations !== 'function'
  ) {
    return (
      <EmptyState
        variant="panel"
        className="wb-outlineempty"
        icon={BookOpen}
        description={t('annotations.notPdf')}
        action={{
          label: t('cmd.file.open'),
          onClick: () => runCommand('file.open', { editor: null, card: null }, activeScopes()),
        }}
      />
    )
  }

  const isEpub = card.kind === 'epub'
  const items = card.annotations()
  if (items.length === 0) {
    return (
      <EmptyState
        variant="panel"
        className="wb-outlineempty"
        icon={MessageSquare}
        description={isEpub ? t('annotations.epubEmpty') : t('annotations.empty')}
        action={
          isEpub
            ? undefined
            : {
                label: t('cmd.metadata.importAnnotations'),
                onClick: () =>
                  runCommand(
                    'metadata.importAnnotations',
                    { editor: null, card: null },
                    activeScopes(),
                  ),
              }
        }
      />
    )
  }

  const groups = groupAnnotationsByPage(items)

  return (
    <div className="wb-annots">
      {groups.map((group) => (
        <div key={group.page} className="wb-annots-group">
          <div className="wb-annots-pagehdr">
            {isEpub
              ? group.chapterTitle || t('annotations.chapterHeader', { chapter: group.page })
              : t('annotations.pageHeader', { page: group.page })}
          </div>
          {group.items.map((item) => (
            <div
              key={item.id}
              className="wb-annots-item"
              data-annotation-id={item.id}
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
              <span className="wb-annots-bar" data-color={item.color} />
              <div className="wb-annots-body">
                <div className="wb-annots-quote">{item.quote}</div>
                {item.note.trim().length > 0 && <div className="wb-annots-note">{item.note}</div>}
                {item.unlocated && (
                  <span
                    className="wb-annots-unlocated"
                    title={
                      isEpub ? t('annotations.epubUnlocatedTip') : t('annotations.unlocatedTip')
                    }
                  >
                    {t('annotations.unlocated')}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
