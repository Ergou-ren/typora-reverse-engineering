// English pack — typed as `typeof zh` so a missing key is a compile error.
// Domain-modularized shards live under `src/i18n/en/*.ts` (Issue #360).
import type zh from './zh'
import enCommon from './en/common'
import enEditor from './en/editor'
import enSidebar from './en/sidebar'
import enPreferences from './en/preferences'
import enModules from './en/modules'
import enGit from './en/git'
import enAgent from './en/agent'

export const enShards = {
  common: enCommon,
  editor: enEditor,
  sidebar: enSidebar,
  preferences: enPreferences,
  modules: enModules,
  git: enGit,
  agent: enAgent,
} as const

const en: typeof zh = {
  ...enCommon,
  ...enEditor,
  ...enSidebar,
  ...enPreferences,
  ...enModules,
  ...enGit,
  ...enAgent,
}

export default en
