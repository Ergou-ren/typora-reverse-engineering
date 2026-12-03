import type { WorkspaceModuleId } from './workspaceModules'

export type WorkspacePaneIndex = 0 | 1

export interface WorkspacePaneState {
  activeModule: WorkspaceModuleId
}

export interface WorkspaceLayoutState {
  mode: 'single' | 'split'
  orientation: 'columns' | 'rows'
  focusedPane: WorkspacePaneIndex
  panes: [WorkspacePaneState, WorkspacePaneState]
}

export const defaultWorkspaceLayout: WorkspaceLayoutState = {
  mode: 'single',
  orientation: 'columns',
  focusedPane: 0,
  panes: [
    { activeModule: 'markdown' },
    { activeModule: 'todo' },
  ],
}

function validModule(moduleId: unknown, validModuleIds: readonly WorkspaceModuleId[]): moduleId is WorkspaceModuleId {
  return typeof moduleId === 'string' && validModuleIds.includes(moduleId as WorkspaceModuleId)
}

function firstAlternative(excluded: WorkspaceModuleId, validModuleIds: readonly WorkspaceModuleId[]) {
  return validModuleIds.find((moduleId) => moduleId !== excluded) ?? excluded
}

export function normalizeWorkspaceLayout(value: unknown, validModuleIds: readonly WorkspaceModuleId[]): WorkspaceLayoutState | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<WorkspaceLayoutState>
  if (candidate.mode !== 'single' && candidate.mode !== 'split') return null
  if (candidate.orientation !== 'columns' && candidate.orientation !== 'rows') return null
  if (!Array.isArray(candidate.panes) || candidate.panes.length < 2) return null
  const first = (candidate.panes[0] as WorkspacePaneState | undefined)?.activeModule
  const second = (candidate.panes[1] as WorkspacePaneState | undefined)?.activeModule
  if (!validModule(first, validModuleIds) || !validModule(second, validModuleIds)) return null

  const panes: [WorkspacePaneState, WorkspacePaneState] = [{ activeModule: first }, { activeModule: second }]
  if (candidate.mode === 'split' && panes[0].activeModule === panes[1].activeModule) {
    panes[1].activeModule = firstAlternative(panes[0].activeModule, validModuleIds)
  }

  return {
    mode: candidate.mode,
    orientation: candidate.orientation,
    focusedPane: candidate.focusedPane === 1 && candidate.mode === 'split' ? 1 : 0,
    panes,
  }
}

export function parseWorkspaceLayout(serialized: string | null, validModuleIds: readonly WorkspaceModuleId[]) {
  if (!serialized) return null
  try {
    return normalizeWorkspaceLayout(JSON.parse(serialized), validModuleIds)
  } catch {
    return null
  }
}

export function focusWorkspacePane(layout: WorkspaceLayoutState, paneIndex: WorkspacePaneIndex): WorkspaceLayoutState {
  if (paneIndex === 1 && layout.mode !== 'split') return layout
  return { ...layout, focusedPane: paneIndex }
}

export function setWorkspaceLayoutMode(
  layout: WorkspaceLayoutState,
  mode: 'single' | 'split',
  orientation: 'columns' | 'rows' = layout.orientation,
): WorkspaceLayoutState {
  return {
    ...layout,
    mode,
    orientation,
    focusedPane: mode === 'single' ? 0 : layout.focusedPane,
  }
}

export function activateModuleInLayout(
  layout: WorkspaceLayoutState,
  moduleId: WorkspaceModuleId,
  pinnedModuleIds: readonly WorkspaceModuleId[],
): WorkspaceLayoutState {
  const panes: [WorkspacePaneState, WorkspacePaneState] = [
    { ...layout.panes[0] },
    { ...layout.panes[1] },
  ]
  const focused = layout.focusedPane

  if (pinnedModuleIds.includes(moduleId)) {
    if (panes[0].activeModule === moduleId) return layout
    const displaced = panes[0].activeModule
    panes[0].activeModule = moduleId
    if (layout.mode === 'split' && focused === 1) panes[1].activeModule = displaced
    if (layout.mode === 'split' && panes[0].activeModule === panes[1].activeModule) {
      panes[1].activeModule = displaced === moduleId ? 'todo' : displaced
    }
    return { ...layout, panes }
  }

  const existingPane = panes.findIndex((pane) => pane.activeModule === moduleId)
  if (layout.mode === 'split' && existingPane !== -1 && existingPane !== focused) {
    const displaced = panes[focused].activeModule
    panes[focused].activeModule = moduleId
    panes[existingPane as WorkspacePaneIndex].activeModule = displaced
  } else {
    panes[focused].activeModule = moduleId
  }

  return { ...layout, panes }
}
