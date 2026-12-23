import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { sharedMarkdownExtensions } from '../markdown/parserConfig'
import { computeHybridDecorations } from '../markdown/hybrid'
import type { MdTaskItem } from '../../platform/types'
import {
  classifyTaskDate,
  extractTaskDueDate,
  extractTasksFromMarkdown,
  formatQuickAddTask,
  groupAndSortTasks,
  isValidCalendarDate,
  parseTaskLine,
  resolveQuickAddTargets,
  selectWidgetTasks,
  stripTaskDateForDisplay,
} from './taskModel'

const TODAY = '2026-12-22'

function makeTask(overrides: Partial<MdTaskItem> & { line: number }): MdTaskItem {
  return {
    sourcePath: '/ws/notes.md',
    sourceTitle: 'notes',
    checked: false,
    text: `Task ${overrides.line}`,
    dueDate: null,
    rawLineHash: `hash-${overrides.line}`,
    ...overrides,
  }
}

describe('taskModel — calendar & due date parsing (ADR 0017 §2.3)', () => {
  it('validates real Gregorian dates including leap years and rejects invalid dates', () => {
    expect(isValidCalendarDate(2024, 2, 29)).toBe(true)
    expect(isValidCalendarDate(2000, 2, 29)).toBe(true)
    expect(isValidCalendarDate(2025, 2, 29)).toBe(false)
    expect(isValidCalendarDate(2026, 2, 30)).toBe(false)
    expect(isValidCalendarDate(2026, 13, 1)).toBe(false)
    expect(isValidCalendarDate(2026, 4, 31)).toBe(false)
    expect(isValidCalendarDate(2026, 0, 10)).toBe(false)
    expect(isValidCalendarDate(2026, 12, 0)).toBe(false)
  })

  it('recognizes both 📅 YYYY-MM-DD (with/without U+FE0F and space) and @YYYY-MM-DD', () => {
    expect(extractTaskDueDate('Ship v0.8 📅 2026-12-25')).toMatchObject({
      date: '2026-12-25',
      syntax: 'emoji',
    })
    expect(extractTaskDueDate('Compact 📅\uFE0F2026-12-26')).toMatchObject({
      date: '2026-12-26',
      syntax: 'emoji',
    })
    expect(extractTaskDueDate('Keyboard @2026-12-24 done')).toMatchObject({
      date: '2026-12-24',
      syntax: 'at',
    })
    expect(extractTaskDueDate('@2026-12-22 at start')).toMatchObject({
      date: '2026-12-22',
      syntax: 'at',
    })
  })

  it('rejects invalid dates, emails, paths, and dates inside inline code/math', () => {
    expect(extractTaskDueDate('Invalid 📅 2026-02-30')).toBeNull()
    expect(extractTaskDueDate('Invalid @2026-13-01')).toBeNull()
    expect(extractTaskDueDate('Email user@2026-12-22.com')).toBeNull()
    expect(extractTaskDueDate('Path foo/@2026-12-22')).toBeNull()
    expect(extractTaskDueDate('Extra digit 📅 2026-12-221')).toBeNull()
    expect(extractTaskDueDate('In code `@2026-12-22` and $📅 2026-12-23$')).toBeNull()
    // First valid date wins when multiple appear
    expect(extractTaskDueDate('First @2026-12-20 then 📅 2026-12-30')?.date).toBe('2026-12-20')
  })

  it('parses GFM task lines with accurate checkboxOffset', () => {
    const p1 = parseTaskLine('  - [ ] Write docs 📅 2026-12-22')
    expect(p1).not.toBeNull()
    expect(p1?.checked).toBe(false)
    expect('  - [ ] Write docs 📅 2026-12-22'[p1!.checkboxOffset]).toBe(' ')
    expect(p1?.dueDate).toBe('2026-12-22')

    const p2 = parseTaskLine('1. [X] Completed item @2026-12-20')
    expect(p2?.checked).toBe(true)
    expect('1. [X] Completed item @2026-12-20'[p2!.checkboxOffset]).toBe('X')
    expect(p2?.dueDate).toBe('2026-12-20')

    expect(parseTaskLine('- [ ]No space after bracket')).toBeNull()
    expect(parseTaskLine('Regular paragraph')).toBeNull()
  })

  it('extractTasksFromMarkdown skips fenced code, indented code, block math, and HTML blocks', () => {
    const md = [
      '# Plan',
      '- [ ] Real task 📅 2026-12-22',
      '```md',
      '- [ ] Fake in fenced code 📅 2026-12-22',
      '```',
      '',
      '    - [ ] Fake in indented code @2026-12-22',
      '',
      '$$',
      '- [ ] Fake in block math @2026-12-22',
      '$$',
      '<!--',
      '- [ ] Fake in HTML comment @2026-12-22',
      '-->',
      '<div>',
      '- [ ] Fake in HTML block @2026-12-22',
      '</div>',
      '',
      '- [x] Done task @2026-12-20',
    ].join('\n')

    const items = extractTasksFromMarkdown(md, '/ws/plan.md', 'plan')
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ line: 2, checked: false, dueDate: '2026-12-22' })
    expect(items[1]).toMatchObject({ line: 19, checked: true, dueDate: '2026-12-20' })
  })
})

describe('taskModel — grouping, sorting, widget selection & quick-add formatting', () => {
  it('classifies and stably groups overdue -> today -> upcoming -> nodate -> completed', () => {
    expect(classifyTaskDate('2026-12-21', TODAY)).toBe('overdue')
    expect(classifyTaskDate('2026-12-22', TODAY)).toBe('today')
    expect(classifyTaskDate('2026-12-23', TODAY)).toBe('upcoming')

    const tasks: MdTaskItem[] = [
      makeTask({ line: 5, dueDate: '2026-12-25', text: 'Later' }),
      makeTask({ line: 2, dueDate: null, text: 'Someday' }),
      makeTask({ line: 3, dueDate: '2026-12-20', text: 'Oldest overdue' }),
      makeTask({ line: 4, dueDate: '2026-12-21', text: 'Recent overdue' }),
      makeTask({ line: 1, dueDate: TODAY, text: 'Due today' }),
      makeTask({ line: 6, dueDate: '2026-12-23', text: 'Soon' }),
      makeTask({ line: 7, checked: true, dueDate: '2026-12-20', text: 'Finished' }),
    ]

    const grouped = groupAndSortTasks(tasks, TODAY)
    expect(grouped.overdue.map((t) => t.dueDate)).toEqual(['2026-12-20', '2026-12-21'])
    expect(grouped.today.map((t) => t.line)).toEqual([1])
    expect(grouped.upcoming.map((t) => t.dueDate)).toEqual(['2026-12-23', '2026-12-25'])
    expect(grouped.nodate.map((t) => t.line)).toEqual([2])
    expect(grouped.completed.map((t) => t.line)).toEqual([7])

    const widget = selectWidgetTasks(tasks, TODAY, 6)
    expect(widget.openCount).toBe(6)
    expect(widget.completedCount).toBe(1)
    expect(widget.items.map((t) => t.line)).toEqual([3, 4, 1, 6, 5, 2])
  })

  it('formats quick-add tasks using 📅 YYYY-MM-DD by default and normalizes @YYYY-MM-DD', () => {
    expect(formatQuickAddTask('Buy coffee', TODAY)).toEqual({
      line: '- [ ] Buy coffee 📅 2026-12-22',
      text: 'Buy coffee 📅 2026-12-22',
      dueDate: TODAY,
    })
    expect(formatQuickAddTask('Review PR @2026-12-28', TODAY)).toEqual({
      line: '- [ ] Review PR 📅 2026-12-28',
      text: 'Review PR 📅 2026-12-28',
      dueDate: '2026-12-28',
    })
    expect(formatQuickAddTask('- [ ] Already prefixed 📅 2026-12-30', TODAY)).toEqual({
      line: '- [ ] Already prefixed 📅 2026-12-30',
      text: 'Already prefixed 📅 2026-12-30',
      dueDate: '2026-12-30',
    })
    expect(formatQuickAddTask('Undated task', null)).toEqual({
      line: '- [ ] Undated task',
      text: 'Undated task',
      dueDate: null,
    })
    expect(formatQuickAddTask('   ', TODAY)).toBeNull()
  })

  it('strips display date cleanly and resolves quick-add target paths', () => {
    expect(stripTaskDateForDisplay('Ship release 📅 2026-12-22')).toBe('Ship release')
    expect(stripTaskDateForDisplay('📅 2026-12-22')).toBe('📅 2026-12-22')

    expect(resolveQuickAddTargets('/ws', TODAY, 'daily', 'YYYY-MM-DD')).toMatchObject({
      dailyPath: '/ws/daily/2026-12-22.md',
      inboxPath: '/ws/Tasks.md',
    })
    expect(resolveQuickAddTargets('/ws', TODAY, '', 'YYYY/MM/YYYY-MM-DD')).toMatchObject({
      dailyPath: '/ws/2026/12/2026-12-22.md',
      inboxPath: '/ws/Tasks.md',
    })
    // Invalid traversal folder falls back to default `daily`
    expect(resolveQuickAddTargets('/ws', TODAY, '../escape', 'YYYY-MM-DD').dailyPath).toBe(
      '/ws/daily/2026-12-22.md',
    )
  })
})

describe('hybrid editor task-date badge decorations (ADR 0017 §2.3)', () => {
  function hybridFor(doc: string, cursor: number) {
    const state = EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [markdown({ extensions: sharedMarkdownExtensions })],
    })
    return computeHybridDecorations(state, [{ from: 0, to: doc.length }], {
      docPath: '/ws/a.md',
      today: TODAY,
    })
  }

  it('decorates overdue, today, upcoming, and completed task dates and ignores code/invalid dates', () => {
    const doc = [
      '- [ ] Overdue 📅 2026-12-20',
      '- [ ] Today @2026-12-22',
      '- [ ] Future 📅 2026-12-28',
      '- [x] Done @2026-12-19',
      '- [ ] Invalid 📅 2026-02-30',
      '```md',
      '- [ ] Code block 📅 2026-12-22',
      '```',
      '',
    ].join('\n')

    const res = hybridFor(doc, doc.length)
    const dateMarks = res.marks.filter((m) => m.class.startsWith('wb-task-date'))
    expect(dateMarks.map((m) => ({ text: doc.slice(m.from, m.to), cls: m.class }))).toEqual([
      { text: '📅 2026-12-20', cls: 'wb-task-date wb-task-date-overdue' },
      { text: '@2026-12-22', cls: 'wb-task-date wb-task-date-today' },
      { text: '📅 2026-12-28', cls: 'wb-task-date wb-task-date-upcoming' },
      { text: '@2026-12-19', cls: 'wb-task-date wb-task-date-done' },
    ])
  })

  it('reveals raw editable text when cursor enters the date badge range', () => {
    const doc = '- [ ] Finish PR @2026-12-22\n'
    const atPos = doc.indexOf('@2026-12-22')
    // Cursor elsewhere on the same line keeps the badge styled
    const outside = hybridFor(doc, 8)
    expect(outside.marks.some((m) => m.class.includes('wb-task-date-today'))).toBe(true)
    // Cursor inside the date span restores plain text
    const inside = hybridFor(doc, atPos + 3)
    expect(inside.marks.some((m) => m.class.includes('wb-task-date'))).toBe(false)
  })
})
