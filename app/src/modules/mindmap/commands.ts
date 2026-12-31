// Mind map card commands & default bindings (ADR 0002, ADR 0021, Issue #208).
// Intentionally imports ZERO runtime code from `./card`, `./model`, or
// `./layout` so startup registration keeps the mind map engine 100% lazy.
import type { Binding, Command } from '../../commands/types'
import type { CardInstance } from '../../shell/types'

export interface MindMapCommandHooks {
  openNewMindMap?: (opts?: { mode?: 'split' | 'replace' }) => void
  fromMarkdown?: () => void
}

export interface MindMapActionCard extends CardInstance {
  readonly kind: 'mindmap'
  isEditingNode(): boolean
  addChildNode(parentId?: string): boolean
  addSiblingNode(): boolean
  beginEditSelectedNode(): boolean
  deleteSelectedNode(): boolean
  navigateSelection(dir: 'up' | 'down' | 'left' | 'right'): boolean
  toggleSelectedCollapse(): boolean
  toggleLayoutMode(): boolean
  undo(): boolean
  redo(): boolean
  zoomIn(): boolean
  zoomOut(): boolean
  zoomFit(): boolean
  exportSvgToMarkdown(): Promise<boolean>
  exportSvgToFile(): Promise<boolean>
  exportPngToFile(): Promise<boolean>
  exportToMarkdownOutline(): Promise<boolean>
  askAgentExpandSelectedNode(): Promise<boolean>
  askAgentGenerateOutline(): Promise<boolean>
}

export function isMindMapActionCard(
  card: CardInstance | null | undefined,
): card is MindMapActionCard {
  return (
    card != null &&
    card.kind === 'mindmap' &&
    typeof (card as Partial<MindMapActionCard>).addChildNode === 'function' &&
    typeof (card as Partial<MindMapActionCard>).isEditingNode === 'function'
  )
}

export function mindmapCommands(hooks: MindMapCommandHooks = {}): {
  commands: Command[]
  bindings: Binding[]
} {
  const runCardAction = (
    card: CardInstance | null | undefined,
    action: (c: MindMapActionCard) => boolean,
  ): boolean => {
    if (!isMindMapActionCard(card)) return false
    if (card.isEditingNode()) return false
    return action(card)
  }

  const commands: Command[] = [
    {
      id: 'mindmap.new',
      title: 'New Mind Map',
      titleKey: 'cmd.mindmap.new',
      scope: 'global',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'siweidaotu', 'new', 'xinjian', 'tree', 'brainstorm'],
      run: () => {
        if (!hooks.openNewMindMap) return false
        hooks.openNewMindMap({ mode: 'split' })
        return true
      },
    },
    {
      id: 'mindmap.fromMarkdown',
      title: 'Generate Mind Map from Markdown Headings',
      titleKey: 'cmd.mindmap.fromMarkdown',
      scope: 'global',
      palette: true,
      keywords: [
        'mindmap',
        'naotu',
        'daotu',
        'siweidaotu',
        'markdown',
        'heading',
        'biaoti',
        'shengcheng',
        'outline',
        'dagang',
      ],
      run: () => {
        if (!hooks.fromMarkdown) return false
        hooks.fromMarkdown()
        return true
      },
    },
    {
      id: 'mindmap.exportMarkdown',
      title: 'Mind Map: Export as Markdown Outline',
      titleKey: 'cmd.mindmap.exportMarkdown',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'markdown', 'outline', 'dagang', 'export', 'daochu'],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.exportToMarkdownOutline()
        return true
      },
    },
    {
      id: 'mindmap.agentExpandNode',
      title: 'Mind Map: Ask Agent to Expand Selected Node',
      titleKey: 'cmd.mindmap.agentExpandNode',
      scope: 'card:mindmap',
      palette: true,
      keywords: [
        'mindmap',
        'naotu',
        'daotu',
        'agent',
        'ai',
        'expand',
        'kuozhan',
        'zijiedian',
        'brainstorm',
        'antigravity',
        'codex',
      ],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.askAgentExpandSelectedNode()
        return true
      },
    },
    {
      id: 'mindmap.agentGenerateOutline',
      title: 'Mind Map: Ask Agent to Generate Markdown Article Outline',
      titleKey: 'cmd.mindmap.agentGenerateOutline',
      scope: 'card:mindmap',
      palette: true,
      keywords: [
        'mindmap',
        'naotu',
        'daotu',
        'agent',
        'ai',
        'outline',
        'dagang',
        'markdown',
        'article',
        'wenzhang',
        'draft',
        'antigravity',
        'codex',
      ],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.askAgentGenerateOutline()
        return true
      },
    },
    {
      id: 'mindmap.exportSvgToMarkdown',
      title: 'Mind Map: Export SVG and Insert into Markdown',
      titleKey: 'cmd.mindmap.exportSvgToMarkdown',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'svg', 'markdown', 'insert', 'charu', 'daochu'],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.exportSvgToMarkdown()
        return true
      },
    },
    {
      id: 'mindmap.exportSvg',
      title: 'Mind Map: Export as SVG…',
      titleKey: 'cmd.mindmap.exportSvg',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'svg', 'export', 'daochu'],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.exportSvgToFile()
        return true
      },
    },
    {
      id: 'mindmap.exportPng',
      title: 'Mind Map: Export as PNG…',
      titleKey: 'cmd.mindmap.exportPng',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'png', 'export', 'daochu', 'tupian'],
      run: (ctx) => {
        if (!isMindMapActionCard(ctx.card)) return false
        void ctx.card.exportPngToFile()
        return true
      },
    },
    {
      id: 'mindmap.addChild',
      title: 'Mind Map: Add Child Node',
      titleKey: 'cmd.mindmap.addChild',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'child', 'zijiedian', 'tab'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.addChildNode()),
    },
    {
      id: 'mindmap.addSibling',
      title: 'Mind Map: Add Sibling Node',
      titleKey: 'cmd.mindmap.addSibling',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'sibling', 'tongji', 'enter'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.addSiblingNode()),
    },
    {
      id: 'mindmap.editNode',
      title: 'Mind Map: Edit Node',
      titleKey: 'cmd.mindmap.editNode',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'edit', 'bianji', 'rename'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.beginEditSelectedNode()),
    },
    {
      id: 'mindmap.deleteNode',
      title: 'Mind Map: Delete Node',
      titleKey: 'cmd.mindmap.deleteNode',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'delete', 'shanchu'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.deleteSelectedNode()),
    },
    {
      id: 'mindmap.navigateUp',
      title: 'Mind Map: Select Node Above',
      titleKey: 'cmd.mindmap.navigateUp',
      scope: 'card:mindmap',
      run: (ctx) => runCardAction(ctx.card, (c) => c.navigateSelection('up')),
    },
    {
      id: 'mindmap.navigateDown',
      title: 'Mind Map: Select Node Below',
      titleKey: 'cmd.mindmap.navigateDown',
      scope: 'card:mindmap',
      run: (ctx) => runCardAction(ctx.card, (c) => c.navigateSelection('down')),
    },
    {
      id: 'mindmap.navigateLeft',
      title: 'Mind Map: Select Node Left',
      titleKey: 'cmd.mindmap.navigateLeft',
      scope: 'card:mindmap',
      run: (ctx) => runCardAction(ctx.card, (c) => c.navigateSelection('left')),
    },
    {
      id: 'mindmap.navigateRight',
      title: 'Mind Map: Select Node Right',
      titleKey: 'cmd.mindmap.navigateRight',
      scope: 'card:mindmap',
      run: (ctx) => runCardAction(ctx.card, (c) => c.navigateSelection('right')),
    },
    {
      id: 'mindmap.toggleCollapse',
      title: 'Mind Map: Toggle Collapse',
      titleKey: 'cmd.mindmap.toggleCollapse',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'collapse', 'expand', 'zhedie', 'zhankai'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.toggleSelectedCollapse()),
    },
    {
      id: 'mindmap.toggleLayout',
      title: 'Mind Map: Switch Layout (Right / Balanced)',
      titleKey: 'cmd.mindmap.toggleLayout',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'layout', 'buju', 'balanced', 'right'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.toggleLayoutMode()),
    },
    {
      id: 'mindmap.undo',
      title: 'Mind Map: Undo',
      titleKey: 'cmd.mindmap.undo',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'undo', 'chexiao'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.undo()),
    },
    {
      id: 'mindmap.redo',
      title: 'Mind Map: Redo',
      titleKey: 'cmd.mindmap.redo',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'daotu', 'redo', 'chongzuo'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.redo()),
    },
    {
      id: 'mindmap.zoomIn',
      title: 'Mind Map: Zoom In',
      titleKey: 'cmd.mindmap.zoomIn',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'zoom', 'fangda'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.zoomIn()),
    },
    {
      id: 'mindmap.zoomOut',
      title: 'Mind Map: Zoom Out',
      titleKey: 'cmd.mindmap.zoomOut',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'zoom', 'suoxiao'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.zoomOut()),
    },
    {
      id: 'mindmap.zoomFit',
      title: 'Mind Map: Fit View',
      titleKey: 'cmd.mindmap.zoomFit',
      scope: 'card:mindmap',
      palette: true,
      keywords: ['mindmap', 'naotu', 'zoom', 'fit', 'shiying', 'shihe'],
      run: (ctx) => runCardAction(ctx.card, (c) => c.zoomFit()),
    },
  ]

  const bindings: Binding[] = [
    { key: 'Tab', command: 'mindmap.addChild', scope: 'card:mindmap' },
    { key: 'Enter', command: 'mindmap.addSibling', scope: 'card:mindmap' },
    { key: 'Space', command: 'mindmap.editNode', scope: 'card:mindmap' },
    { key: 'F2', command: 'mindmap.editNode', scope: 'card:mindmap' },
    { key: 'Delete', command: 'mindmap.deleteNode', scope: 'card:mindmap' },
    { key: 'Backspace', command: 'mindmap.deleteNode', scope: 'card:mindmap' },
    { key: 'ArrowUp', command: 'mindmap.navigateUp', scope: 'card:mindmap' },
    { key: 'ArrowDown', command: 'mindmap.navigateDown', scope: 'card:mindmap' },
    { key: 'ArrowLeft', command: 'mindmap.navigateLeft', scope: 'card:mindmap' },
    { key: 'ArrowRight', command: 'mindmap.navigateRight', scope: 'card:mindmap' },
    { key: '/', command: 'mindmap.toggleCollapse', scope: 'card:mindmap' },
    { key: 'Mod-z', command: 'mindmap.undo', scope: 'card:mindmap' },
    { key: 'Mod-Shift-z', command: 'mindmap.redo', scope: 'card:mindmap' },
    { key: 'Mod-=', command: 'mindmap.zoomIn', scope: 'card:mindmap' },
    { key: 'Mod--', command: 'mindmap.zoomOut', scope: 'card:mindmap' },
    { key: 'Mod-0', command: 'mindmap.zoomFit', scope: 'card:mindmap' },
  ]

  return { commands, bindings }
}
