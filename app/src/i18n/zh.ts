// zh is the source of truth for the key set — en.ts is typed as
// `typeof zh`, so a missing key there is a compile error.
// Domain-modularized shards live under `src/i18n/zh/*.ts` (Issue #360).
import zhCommon from './zh/common'
import zhEditor from './zh/editor'
import zhSidebar from './zh/sidebar'
import zhPreferences from './zh/preferences'
import zhModules from './zh/modules'
import zhGit from './zh/git'
import zhAgent from './zh/agent'

export const zhShards = {
  common: zhCommon,
  editor: zhEditor,
  sidebar: zhSidebar,
  preferences: zhPreferences,
  modules: zhModules,
  git: zhGit,
  agent: zhAgent,
} as const

const zh = {
  ...zhCommon,
  ...zhEditor,
  ...zhSidebar,
  ...zhPreferences,
  ...zhModules,
  ...zhGit,
  ...zhAgent,
}

export default zh
