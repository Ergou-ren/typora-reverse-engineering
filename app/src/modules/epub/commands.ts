// EPUB card commands & default bindings (ADR 0002, ADR 0016, Issue #149).
// Scope `card:epub` — active only when an EPUB card is focused.
// Intentionally imports NO runtime code from `./card` so these descriptors can
// be registered eagerly at startup (Preferences keybindings & Command Palette)
// while keeping the EPUB card bundle strictly lazily loaded.
import type { Binding, Command } from '../../commands/types'
import type { CardInstance } from '../../shell/types'

interface EpubControllableCard extends CardInstance {
  readonly kind: 'epub'
  zoomIn(): void
  zoomOut(): void
  zoomReset(): void
  prevChapter(): boolean
  nextChapter(): boolean
}

function isEpubControllable(card: CardInstance | null | undefined): card is EpubControllableCard {
  return (
    card != null &&
    card.kind === 'epub' &&
    typeof (card as Partial<EpubControllableCard>).zoomIn === 'function' &&
    typeof (card as Partial<EpubControllableCard>).zoomOut === 'function' &&
    typeof (card as Partial<EpubControllableCard>).zoomReset === 'function' &&
    typeof (card as Partial<EpubControllableCard>).prevChapter === 'function' &&
    typeof (card as Partial<EpubControllableCard>).nextChapter === 'function'
  )
}

export function epubCommands(): { commands: Command[]; bindings: Binding[] } {
  const commands: Command[] = [
    {
      id: 'epub.zoomIn',
      title: 'EPUB: Increase Font Size',
      titleKey: 'cmd.epub.zoomIn',
      scope: 'card:epub',
      palette: true,
      keywords: ['epub', 'zoom', 'font', 'fangda', 'zihao', 'in'],
      run: (ctx) => {
        if (!isEpubControllable(ctx.card)) return false
        ctx.card.zoomIn()
        return true
      },
    },
    {
      id: 'epub.zoomOut',
      title: 'EPUB: Decrease Font Size',
      titleKey: 'cmd.epub.zoomOut',
      scope: 'card:epub',
      palette: true,
      keywords: ['epub', 'zoom', 'font', 'suoxiao', 'zihao', 'out'],
      run: (ctx) => {
        if (!isEpubControllable(ctx.card)) return false
        ctx.card.zoomOut()
        return true
      },
    },
    {
      id: 'epub.zoomReset',
      title: 'EPUB: Reset Font Size',
      titleKey: 'cmd.epub.zoomReset',
      scope: 'card:epub',
      palette: true,
      keywords: ['epub', 'zoom', 'font', 'reset', 'chongzhi', 'zihao'],
      run: (ctx) => {
        if (!isEpubControllable(ctx.card)) return false
        ctx.card.zoomReset()
        return true
      },
    },
    {
      id: 'epub.prevChapter',
      title: 'EPUB: Previous Chapter',
      titleKey: 'cmd.epub.prevChapter',
      scope: 'card:epub',
      palette: true,
      keywords: ['epub', 'chapter', 'prev', 'previous', 'shangyizhang'],
      run: (ctx) => {
        if (!isEpubControllable(ctx.card)) return false
        return ctx.card.prevChapter()
      },
    },
    {
      id: 'epub.nextChapter',
      title: 'EPUB: Next Chapter',
      titleKey: 'cmd.epub.nextChapter',
      scope: 'card:epub',
      palette: true,
      keywords: ['epub', 'chapter', 'next', 'xiayizhang'],
      run: (ctx) => {
        if (!isEpubControllable(ctx.card)) return false
        return ctx.card.nextChapter()
      },
    },
  ]

  const bindings: Binding[] = [
    { key: 'Mod-=', command: 'epub.zoomIn', scope: 'card:epub' },
    { key: 'Mod--', command: 'epub.zoomOut', scope: 'card:epub' },
    { key: 'Mod-0', command: 'epub.zoomReset', scope: 'card:epub' },
    { key: 'Alt-ArrowLeft', command: 'epub.prevChapter', scope: 'card:epub' },
    { key: 'Alt-ArrowRight', command: 'epub.nextChapter', scope: 'card:epub' },
  ]

  return { commands, bindings }
}
