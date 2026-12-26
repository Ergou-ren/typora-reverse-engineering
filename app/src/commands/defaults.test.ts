// ADR 0002 §2.5: one key combination must never bind two commands in the same
// scope. Runs the real defaults (core + every module) through the merge on
// each OS, with no user bindings.
import { describe, expect, it } from 'vitest'
import { coreDefaultBindings } from './defaults'
import { mergeBindings } from './keymap'
import { listCommands, registerCommand } from './registry'
import type { PlatformOS } from './types'
import { registerShellCommands } from '../shell/shellCommands'
import { markdownCommands } from '../modules/markdown/commands'
import { pdfCommands } from '../modules/pdf/commands'
import { epubCommands } from '../modules/epub/commands'
import { terminalCommands } from '../modules/terminal/commands'

const markdown = markdownCommands({ getMode: () => 'hybrid', onToggleMode: () => {} })
const pdf = pdfCommands()
const epub = epubCommands()
const terminal = terminalCommands()
for (const c of [...markdown.commands, ...pdf.commands, ...epub.commands, ...terminal.commands])
  registerCommand(c)
registerShellCommands({ manager: () => ({}) as never, notify: () => {} })

const commandIds = new Set(listCommands().map((c) => c.id))
const commandScopes = new Map(listCommands().map((c) => [c.id, c.scope]))

describe('default bindings (ADR 0002 §2.5)', () => {
  for (const os of ['mac', 'windows', 'linux'] as PlatformOS[]) {
    it(`merge without conflicts on ${os}`, () => {
      const { table, warnings } = mergeBindings({
        core: coreDefaultBindings,
        modules: [...markdown.bindings, ...pdf.bindings, ...epub.bindings, ...terminal.bindings],
        user: [],
        os,
        commandIds,
        commandScopes,
      })
      expect(warnings).toEqual([])
      expect(table.filter((e) => e.command === 'file.new').map((e) => e.key)).toEqual([
        os === 'mac' ? 'Meta-n' : 'Ctrl-n',
      ])
      const seen = new Set<string>()
      for (const e of table) {
        const id = `${e.scope} ${e.key}`
        expect(seen.has(id), `duplicate binding ${id}`).toBe(false)
        seen.add(id)
      }
      expect(table.length).toBeGreaterThan(0)
    })
  }
})
