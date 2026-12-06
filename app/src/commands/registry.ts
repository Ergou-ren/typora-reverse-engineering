import type { Command, CommandContext, Scope } from './types'
import { t } from '../i18n'

const commands = new Map<string, Command>()

export function registerCommand(cmd: Command): void {
  commands.set(cmd.id, cmd)
}

export function getCommand(id: string): Command | undefined {
  return commands.get(id)
}

export function listCommands(): Command[] {
  return [...commands.values()]
}

/**
 * Runs a command if its scope is active. Returns whether it was handled —
 * a command returning false counts as not handled so callers can fall through.
 */
export function runCommand(
  id: string,
  ctx: CommandContext,
  activeScopes: readonly Scope[],
): boolean | Promise<boolean> {
  const cmd = commands.get(id)
  if (!cmd) return false
  if (!activeScopes.includes(cmd.scope)) return false
  return cmd.run(ctx)
}

/** Localized title: titleKey when present, else the English fallback. */
export function commandTitle(cmd: Command): string {
  return cmd.titleKey ? t(cmd.titleKey) : cmd.title
}
