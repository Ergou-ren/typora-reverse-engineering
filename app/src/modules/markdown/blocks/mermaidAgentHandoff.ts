// Shared Agent Handoff helper for Mermaid diagrams (Issue #340).
// Packs exact workspace relative path, 1-based fence start/end lines, and full
// Mermaid source into an `AgentContextAttachment` (`kind: 'diagram'`) and routes
// through `app/src/shell/agentHandoff.ts` (`sendToAgent`).

import { t } from '../../../i18n'
import type { Platform } from '../../../platform/types'
import {
  sanitizeAttachmentPath,
  sendToAgent,
  type AgentContextAttachment,
  type AgentHandoffRequest,
  type AgentHandoffResult,
} from '../../../shell/agentHandoff'
import { getUi } from '../../../shell/uiStore'

export interface MermaidAgentHandoffInput {
  source: string
  docPath?: string | null
  startLine?: number | null
  endLine?: number | null
  origin?: 'mermaid-hover' | 'mermaid-studio'
}

/**
 * Builds the structured `AgentHandoffRequest` for optimizing a Mermaid diagram
 * via the preferred Agent (Antigravity / Codex).
 */
export function buildMermaidOptimizeRequest(
  input: MermaidAgentHandoffInput,
  workspaceRoot: string | null = getUi().workspaceRoot,
): AgentHandoffRequest {
  const trimmedSource = input.source.replace(/\r\n/g, '\n').trim()
  const { workspaceRelPath } = sanitizeAttachmentPath(
    { absPath: input.docPath ?? null },
    workspaceRoot,
  )

  const attachment: AgentContextAttachment = {
    kind: 'diagram',
    relPath: workspaceRelPath,
    absPath: input.docPath ?? null,
    startLine: input.startLine ?? null,
    endLine: input.endLine ?? null,
    snippet: trimmedSource,
    label: input.docPath ? null : 'mermaid-diagram.mmd',
  }

  return {
    target: 'lastActive',
    contexts: [attachment],
    prompt: t('mermaid.agent.optimizePrompt'),
    autoSend: true,
    source: input.origin ?? 'mermaid-hover',
  }
}

/**
 * Sends a Mermaid diagram block (with file path, line range, and source) to the
 * preferred Agent through the unified `agentHandoff` bus.
 */
export async function sendMermaidDiagramToAgent(
  input: MermaidAgentHandoffInput,
  plat?: Platform,
): Promise<AgentHandoffResult> {
  const req = buildMermaidOptimizeRequest(input)
  return sendToAgent(req, plat)
}
