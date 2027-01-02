// Minimal warm-amber background approval banner for unified AgentPanel (Issue #358).
// Subscribes ONLY to the primitive numeric pending count of the inactive engine so
// streaming tokens in either engine NEVER cause unnecessary re-renders.

import { memo, useSyncExternalStore } from 'react'
import { t } from '../../i18n'
import { ArrowRight, Icon, TriangleAlert } from '../../ui/Icon'
import { recordLastActiveAgent } from '../agentHandoff'
import { getAntigravityState, subscribeAntigravity } from '../antigravityStore'
import { getCodexState, subscribeCodex } from '../codexStore'
import type { AgentEngineId } from '../iconRailOrder'
import { setActiveAgentEngine } from '../uiStore'
import './styles.css'

export interface AgentBackgroundApprovalBannerProps {
  activeEngine: AgentEngineId
}

export const AgentBackgroundApprovalBanner = memo(function AgentBackgroundApprovalBanner({
  activeEngine,
}: AgentBackgroundApprovalBannerProps) {
  const inactiveEngine: AgentEngineId = activeEngine === 'antigravity' ? 'codex' : 'antigravity'
  const otherPendingCount = useSyncExternalStore(
    inactiveEngine === 'antigravity' ? subscribeAntigravity : subscribeCodex,
    () =>
      inactiveEngine === 'antigravity'
        ? getAntigravityState().pendingPermissions.length
        : getCodexState().pendingApprovalCount,
  )

  if (otherPendingCount <= 0) return null

  const engineName = inactiveEngine === 'antigravity' ? 'Antigravity' : 'Codex'

  return (
    <div className="wb-agent-bg-approval-wrap" data-testid="agent-bg-approval-banner">
      <button
        type="button"
        className="wb-agent-bg-approval-btn"
        data-testid="agent-bg-approval-switch-btn"
        onClick={() => {
          recordLastActiveAgent(inactiveEngine)
          setActiveAgentEngine(inactiveEngine)
        }}
      >
        <Icon icon={TriangleAlert} size={13} className="wb-agent-bg-approval-icon" />
        <span className="wb-agent-bg-approval-text">
          {t('agent.bgApproval.notice', { engine: engineName, count: otherPendingCount })}
        </span>
        <span className="wb-agent-bg-approval-cta">
          <span>{t('agent.bgApproval.action')}</span>
          <Icon icon={ArrowRight} size={12} />
        </span>
      </button>
    </div>
  )
})
