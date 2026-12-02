import { commandsCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import { goToNextCell, isInTable, selectedRect } from '@milkdown/kit/prose/tables'
import { addRowAfterCommand, exitTable, goToNextTableCellCommand } from '@milkdown/kit/preset/gfm'
import { $useKeymap } from '@milkdown/kit/utils'

export const typoraTableKeymap = $useKeymap('typoraTableKeymap', {
  NextCellOrAddRow: {
    priority: 200,
    shortcuts: 'Tab',
    command: (ctx) => {
      const commands = ctx.get(commandsCtx)
      return (state, dispatch, view) => {
        if (!isInTable(state)) return false
        if (goToNextCell(1)(state, dispatch, view)) return true
        if (!dispatch) return true

        commands.call(addRowAfterCommand.key)
        window.setTimeout(() => {
          commands.call(goToNextTableCellCommand.key)
        }, 0)
        return true
      }
    },
  },
  EnterNextRowOrExit: {
    priority: 200,
    shortcuts: 'Enter',
    command: (ctx) => {
      const commands = ctx.get(commandsCtx)
      return (state, dispatch) => {
        if (!isInTable(state)) return false
        const rect = selectedRect(state)

        if (rect.bottom >= rect.map.height) {
          return commands.call(exitTable.key)
        }

        if (!dispatch) return true
        const targetIndex = rect.bottom * rect.map.width + rect.left
        const cellPosition = rect.tableStart + rect.map.map[targetIndex]
        const $cell = state.doc.resolve(cellPosition)
        if (!$cell.nodeAfter) return false
        const forward = state.doc.resolve(cellPosition + $cell.nodeAfter.nodeSize)
        dispatch(
          state.tr
            .setSelection(TextSelection.between($cell, forward))
            .scrollIntoView(),
        )
        return true
      }
    },
  },
})
