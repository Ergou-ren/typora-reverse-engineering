// Pure MindMap -> Agent handoff helpers (Issue #340).
// Reuses `mindMapToMarkdownOutline` from `./convert` (no duplicated serialization)
// and dispatches structured `kind: 'diagram'` contexts through `agentHandoff.ts`.

import { t } from '../../i18n'
import type { Platform } from '../../platform/types'
import {
  sanitizeAttachmentPath,
  sendToAgent,
  type AgentContextAttachment,
  type AgentHandoffRequest,
  type AgentHandoffResult,
} from '../../shell/agentHandoff'
import { getUi } from '../../shell/uiStore'
import { mindMapToMarkdownOutline } from './convert'
import type { MindMapDocument, MindMapNode } from './model'

/**
 * Finds the ancestor path `[root, ..., target]` for `targetId`, or `null` if absent.
 */
export function findMindMapNodePath(root: MindMapNode, targetId: string): MindMapNode[] | null {
  if (root.id === targetId) return [root]
  for (const child of root.children) {
    const sub = findMindMapNodePath(child, targetId)
    if (sub) return [root, ...sub]
  }
  return null
}

function buildMindMapAttachment(
  doc: MindMapDocument,
  filePath: string | null,
  workspaceRoot: string | null,
): AgentContextAttachment {
  const outline = mindMapToMarkdownOutline(doc, 'list')
  const { workspaceRelPath } = sanitizeAttachmentPath({ absPath: filePath }, workspaceRoot)
  const rootLabel = doc.root.text.trim() || t('mindmap.untitledFileBase')
  return {
    kind: 'diagram',
    relPath: workspaceRelPath,
    absPath: filePath,
    snippet: outline,
    label: filePath ? null : `${rootLabel}.mindmap`,
  }
}

export interface MindMapExpandBuildResult {
  request: AgentHandoffRequest
  targetNode: MindMapNode
  breadcrumb: string
  /** True when `selectedId` was empty or missing in the tree so we fell back to root. */
  fellBackToRoot: boolean
}

/**
 * Builds the structured `AgentHandoffRequest` for expanding the currently selected
 * MindMap node (falling back cleanly to the root node if none is selected).
 */
export function buildMindMapExpandRequest(
  params: {
    doc: MindMapDocument
    selectedId?: string | null
    filePath: string | null
  },
  workspaceRoot: string | null = getUi().workspaceRoot,
): MindMapExpandBuildResult {
  const foundPath = params.selectedId
    ? findMindMapNodePath(params.doc.root, params.selectedId)
    : null
  const fellBackToRoot = foundPath === null
  const pathNodes = foundPath ?? [params.doc.root]
  const targetNode = pathNodes[pathNodes.length - 1]
  const breadcrumb = pathNodes.map((n) => n.text.trim() || t('mindmap.untitledNode')).join(' → ')
  const nodeLabel = targetNode.text.trim() || t('mindmap.untitledNode')

  const attachment = buildMindMapAttachment(params.doc, params.filePath, workspaceRoot)
  const request: AgentHandoffRequest = {
    target: 'lastActive',
    contexts: [attachment],
    prompt: t('mindmap.agent.expandPrompt', { node: nodeLabel, path: breadcrumb }),
    autoSend: true,
    source: 'mindmap-expand',
  }

  return { request, targetNode, breadcrumb, fellBackToRoot }
}

/**
 * Builds the structured `AgentHandoffRequest` for generating a full Markdown
 * article outline/draft from the MindMap structure.
 */
export function buildMindMapOutlineRequest(
  params: {
    doc: MindMapDocument
    filePath: string | null
  },
  workspaceRoot: string | null = getUi().workspaceRoot,
): AgentHandoffRequest {
  const topic = params.doc.root.text.trim() || t('mindmap.untitledNode')
  const attachment = buildMindMapAttachment(params.doc, params.filePath, workspaceRoot)
  return {
    target: 'lastActive',
    contexts: [attachment],
    prompt: t('mindmap.agent.outlinePrompt', { topic }),
    autoSend: true,
    source: 'mindmap-outline',
  }
}

export async function sendMindMapExpandToAgent(
  params: {
    doc: MindMapDocument
    selectedId?: string | null
    filePath: string | null
  },
  plat?: Platform,
): Promise<{ result: AgentHandoffResult; fellBackToRoot: boolean }> {
  const built = buildMindMapExpandRequest(params)
  const result = await sendToAgent(built.request, plat)
  return { result, fellBackToRoot: built.fellBackToRoot }
}

export async function sendMindMapOutlineToAgent(
  params: {
    doc: MindMapDocument
    filePath: string | null
  },
  plat?: Platform,
): Promise<AgentHandoffResult> {
  const req = buildMindMapOutlineRequest(params)
  return sendToAgent(req, plat)
}
