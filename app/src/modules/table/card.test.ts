// @vitest-environment jsdom
// Unit & integration tests for zero-dependency virtual-scrolling TableCard
// (ADR 0019 `1A`, Issue #209).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TableCard } from './card'
import { TABLE_FILE_EXTENSIONS, tableModuleDefinition } from './module'
import { TABLE_ROW_HEIGHT } from './virtualModel'
import {
  browserPlatform,
  clearBrowserMockTables,
  getBrowserMockTable,
  registerBrowserMockTable,
} from '../../platform/browser'
import type { Platform } from '../../platform/types'
import { loadModuleForPath, registerModule, resetModulesForTests } from '../../shell/modules'
import { setLocale } from '../../i18n'
import type { ConfirmDialogOptions, NotifyFn } from '../../shell/uiStore'
import { runCommand } from '../../commands/registry'
import { registerShellCommands } from '../../shell/shellCommands'
import { CardManager } from '../../shell/cardManager'
import type { TableMutateResult, TableMutation } from '../../platform/types'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

describe('TableCard (ADR 0019, Issue #209)', () => {
  let host: HTMLDivElement
  let bottomHost: HTMLDivElement

  beforeEach(() => {
    setLocale('en')
    clearBrowserMockTables()
    resetModulesForTests()
    document.body.innerHTML = ''
    host = document.createElement('div')
    bottomHost = document.createElement('div')
    document.body.append(host, bottomHost)
  })

  afterEach(() => {
    clearBrowserMockTables()
    resetModulesForTests()
    document.body.innerHTML = ''
  })

  it('keeps rendered DOM row count strictly O(viewport) on a 100,000-row CSV and loads pages on scroll', async () => {
    const readWindowCalls: number[] = []
    const platform: Platform = {
      ...browserPlatform,
      tableOpen: async (path) => ({
        sessionId: 'big-100k',
        path,
        format: 'csv',
        delimiter: ',',
        hasBom: false,
        readOnly: false,
        readOnlyReason: null,
        hasFormulas: false,
        formulaCount: 0,
        dirty: false,
        sheets: [
          {
            index: 0,
            name: 'big',
            rowCount: 100_000,
            colCount: 4,
            hasFormulas: false,
            formulaCount: 0,
          },
        ],
      }),
      tableReadWindow: async (_sid, sheetIndex, rowOffset, rowLimit, colOffset, colLimit) => {
        readWindowCalls.push(rowOffset)
        const end = Math.min(100_000, rowOffset + rowLimit)
        const rows: string[][] = []
        const sourceRowIndices: number[] = []
        for (let r = rowOffset; r < end; r++) {
          rows.push(
            [`id-${r}`, `name-${r}`, `${r * 2}`, `g-${r % 5}`].slice(
              colOffset,
              colOffset + colLimit,
            ),
          )
          sourceRowIndices.push(r)
        }
        return {
          sheetIndex,
          rowOffset,
          colOffset,
          totalRows: 100_000,
          rawRowCount: 100_000,
          totalCols: 4,
          rows,
          sourceRowIndices,
        }
      },
    }

    const card = new TableCard({ platform, notify: vi.fn() }, { path: '/ws/big.csv' })
    card.mount(host)
    const cleanupBottom = card.mountBottomBar(bottomHost)
    await flush()

    const initialRows = host.querySelectorAll('.wb-sheet-row')
    expect(initialRows.length).toBeGreaterThan(0)
    expect(initialRows.length).toBeLessThan(50)
    expect(host.querySelector('[data-row="0"][data-col="0"]')?.textContent).toBe('id-0')

    // Scroll to row 99,950 -> triggers paged fetch for page 999 and stays O(viewport) DOM nodes.
    const viewport = host.querySelector<HTMLDivElement>('.wb-sheet-viewport')!
    viewport.scrollTop = 99_950 * TABLE_ROW_HEIGHT
    viewport.dispatchEvent(new Event('scroll'))
    await new Promise((r) => setTimeout(r, 30))
    await flush()

    expect(readWindowCalls).toContain(99_900)
    const tailRows = host.querySelectorAll('.wb-sheet-row')
    expect(tailRows.length).toBeGreaterThan(0)
    expect(tailRows.length).toBeLessThan(50)
    expect(host.querySelector('[data-row="99950"][data-col="0"]')?.textContent).toBe('id-99950')

    cleanupBottom()
    card.dispose()
  })

  it('supports cell editing, row/col mutations, sorting, filtering, and in-place Cmd+S save on CSV', async () => {
    registerBrowserMockTable('/ws/scores.csv', {
      format: 'csv',
      sheets: [
        {
          name: 'scores',
          rows: [
            ['Name', 'Score', 'Group'],
            ['Bob', '20', 'alpha'],
            ['Alice', '5', 'beta'],
            ['Dan', '100', 'alpha'],
          ],
        },
      ],
    })
    const notify = vi.fn()
    const card = new TableCard({ platform: browserPlatform, notify }, { path: '/ws/scores.csv' })
    card.mount(host)
    const cleanupBottom = card.mountBottomBar(bottomHost)
    await flush()

    // Click cell (1, 1) -> coordinate B2 in formula bar -> edit to "25" + Enter
    host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
    expect(host.querySelector('[data-table-coord="true"]')?.textContent).toBe('B2')
    const formulaInput = host.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
    expect(formulaInput.value).toBe('20')
    formulaInput.value = '25'
    formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(card.dirty()).toBe(true)

    // Add row & add col via toolbar buttons
    host.querySelector<HTMLButtonElement>('[data-table-action="insert-row"]')!.click()
    await flush()
    host.querySelector<HTMLButtonElement>('[data-table-action="insert-col"]')!.click()
    await flush()

    // Save in place -> clears dirty and persists to mock store
    expect(await card.save()).toBe(true)
    expect(card.dirty()).toBe(false)
    expect(getBrowserMockTable('/ws/scores.csv')?.sheets[0].rows[1][1]).toBe('25')
    expect(getBrowserMockTable('/ws/scores.csv')?.sheets[0].rows).toHaveLength(5)
    expect(getBrowserMockTable('/ws/scores.csv')?.sheets[0].rows[0]).toHaveLength(4)

    // Sort Score column ascending -> header clicks cycle asc -> desc -> none
    const scoreHdr = host.querySelector<HTMLElement>('.wb-sheet-colheader[data-col-index="1"]')!
    scoreHdr.click()
    await flush()
    expect(
      host.querySelector('.wb-sheet-colheader[data-col-index="1"]')?.getAttribute('data-sort-dir'),
    ).toBe('asc')
    expect(host.querySelector('[data-row="1"][data-col="1"]')?.textContent).toBe('5')

    // Filter Group column (shifted to col 3 after insert-col at col 2) by "alpha"
    const colSelect = host.querySelector<HTMLSelectElement>('[data-table-filter="col"]')!
    colSelect.value = '3'
    colSelect.dispatchEvent(new Event('change'))
    const filterInput = host.querySelector<HTMLInputElement>('[data-table-filter="input"]')!
    filterInput.value = 'alpha'
    filterInput.dispatchEvent(new Event('input'))
    filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(bottomHost.querySelector('[data-table-status="true"]')?.textContent).toContain('3 / 5')

    cleanupBottom()
    card.dispose()
  })

  it('enforces ADR 0019 (1A) formula warning banner, blocks in-place tableSave on Cmd+S, and exports via tableSaveAs', async () => {
    registerBrowserMockTable('/ws/budget.xlsx', {
      format: 'xlsx',
      sheets: [
        {
          name: 'Budget',
          rows: [
            ['Item', 'Cost'],
            ['Total', '30'],
          ],
          hasFormulas: true,
          formulaCount: 2,
        },
        {
          name: 'Summary',
          rows: [['Year', '2026']],
          hasFormulas: false,
          formulaCount: 0,
        },
      ],
    })

    const tableSaveSpy = vi.spyOn(browserPlatform, 'tableSave')
    const tableSaveAsSpy = vi.spyOn(browserPlatform, 'tableSaveAs')
    const saveDialogSpy = vi
      .fn<Platform['saveExportDialog']>()
      .mockResolvedValue('/ws/budget-values.xlsx')
    const platform: Platform = {
      ...browserPlatform,
      saveExportDialog: saveDialogSpy,
    }
    const dialogs: ConfirmDialogOptions[] = []
    let nextConfirm = false
    const card = new TableCard(
      { platform, notify: vi.fn() },
      { path: '/ws/budget.xlsx' },
      {
        confirmDialog: async (opts) => {
          dialogs.push(opts)
          return nextConfirm
        },
      },
    )
    card.mount(host)
    const cleanupBottom = card.mountBottomBar(bottomHost)
    await flush()

    // Formula warning banner is visible!
    const banner = host.querySelector<HTMLElement>('[data-table-banner="formula"]')
    expect(banner).not.toBeNull()
    expect(banner?.hidden).toBe(false)
    expect(banner?.textContent).toContain('2')

    // Multi-sheet structure() + locate() switching
    expect(card.structure()).toEqual([
      { title: 'Budget', sheetIndex: 0 },
      { title: 'Summary', sheetIndex: 1 },
    ])
    card.locate({ sheetIndex: 1 })
    await flush()
    expect(card.getActiveSheetIndex()).toBe(1)
    expect(host.querySelector('[data-row="0"][data-col="0"]')?.textContent).toBe('Year')

    // Switch back to sheet 0 via bottom tab click
    bottomHost.querySelector<HTMLButtonElement>('[data-sheet-index="0"]')!.click()
    await flush()
    expect(card.getActiveSheetIndex()).toBe(0)

    // Cmd+S -> Cancel in ConfirmDialog: NEVER calls tableSave or tableSaveAs
    nextConfirm = false
    expect(await card.save()).toBe(false)
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].tone).toBe('danger')
    expect(tableSaveSpy).not.toHaveBeenCalled()
    expect(tableSaveAsSpy).not.toHaveBeenCalled()

    // Cmd+S -> Confirm in ConfirmDialog: NEVER calls tableSave, exports pure-values copy via tableSaveAs!
    nextConfirm = true
    expect(await card.save()).toBe(true)
    expect(tableSaveSpy).not.toHaveBeenCalled()
    expect(saveDialogSpy).toHaveBeenCalledWith(
      'budget-values.xlsx',
      'xlsx',
      '/ws/budget.xlsx',
      expect.any(String),
    )
    expect(tableSaveAsSpy).toHaveBeenCalledWith(
      expect.any(String),
      '/ws/budget-values.xlsx',
      expect.objectContaining({ format: 'xlsx', scope: 'allSheets' }),
    )
    expect(getBrowserMockTable('/ws/budget-values.xlsx')?.sheets).toHaveLength(2)

    tableSaveSpy.mockRestore()
    tableSaveAsSpy.mockRestore()
    cleanupBottom()
    card.dispose()
  })

  it('disables editing on read-only large files, preserves dirty edits across suspend/resume, and registers lazily', async () => {
    registerBrowserMockTable('/ws/huge.csv', {
      format: 'csv',
      readOnly: true,
      readOnlyReason: 'LARGE_FILE_READ_ONLY',
      sheets: [
        {
          name: 'huge',
          rows: [
            ['a', 'b'],
            ['1', '2'],
          ],
        },
      ],
    })

    const closeSpy = vi.spyOn(browserPlatform, 'tableClose')
    const roCard = new TableCard(
      { platform: browserPlatform, notify: vi.fn() },
      { path: '/ws/huge.csv' },
    )
    roCard.mount(host)
    await flush()

    expect(host.querySelector('[data-table-banner="readonly"]')).not.toBeNull()
    expect(
      host.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')?.disabled,
    ).toBe(true)
    expect(
      host.querySelector<HTMLButtonElement>('[data-table-action="insert-row"]')?.disabled,
    ).toBe(true)

    // Clean suspend closes Rust session; resume reopens cleanly
    const cleanSnap = roCard.suspend()
    expect(closeSpy).toHaveBeenCalledTimes(1)
    roCard.resume(cleanSnap)
    await flush()
    expect(host.querySelector('[data-row="0"][data-col="0"]')?.textContent).toBe('a')
    roCard.dispose()

    // Dirty suspend retains session without closing so zero edits are lost!
    registerBrowserMockTable('/ws/dirty.csv', {
      format: 'csv',
      sheets: [
        {
          name: 'dirty',
          rows: [
            ['k', 'v'],
            ['x', '1'],
          ],
        },
      ],
    })
    closeSpy.mockClear()
    const dirtyCard = new TableCard(
      { platform: browserPlatform, notify: vi.fn() },
      { path: '/ws/dirty.csv' },
    )
    dirtyCard.mount(host)
    await flush()
    const input = host.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
    input.value = 'MODIFIED'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(dirtyCard.dirty()).toBe(true)

    const dirtySnap = dirtyCard.suspend()
    expect(closeSpy).not.toHaveBeenCalled()
    dirtyCard.resume(dirtySnap)
    await flush()
    expect(dirtyCard.dirty()).toBe(true)
    expect(host.querySelector('[data-row="0"][data-col="0"]')?.textContent).toBe('MODIFIED')
    dirtyCard.dispose()

    // Lazy module registration resolves .csv / .tsv / .xlsx / .xls / .ods
    registerModule({
      id: 'table',
      fileExtensions: TABLE_FILE_EXTENSIONS,
      load: async () => tableModuleDefinition(),
    })
    const kind = await loadModuleForPath('/ws/report.xlsx')
    expect(kind?.kind).toBe('table')
    expect(kind?.category).toBe('table')

    closeSpy.mockRestore()
  })

  it('creates an editable untitled CSV via table.newCsv and upgrades on first Cmd+S', async () => {
    const written: { path: string; text: string }[] = []
    const platform: Platform = {
      ...browserPlatform,
      saveExportDialog: vi.fn(async () => '/ws/new-table.csv'),
      writeTextFile: vi.fn(async (path: string, text: string) => {
        written.push({ path, text })
        registerBrowserMockTable(path, {
          format: 'csv',
          sheets: [
            {
              name: 'new-table',
              rows: text
                .trim()
                .split('\n')
                .map((l: string) => l.split(',')),
            },
          ],
        })
      }),
    }

    const card = new TableCard({ platform, notify: vi.fn() }, { path: null })
    card.mount(host)
    await flush()
    expect(card.path()).toBeNull()
    expect(card.dirty()).toBe(false)

    const input = host.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
    input.value = 'Title'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(card.dirty()).toBe(true)

    expect(await card.save()).toBe(true)
    expect(written).toHaveLength(1)
    expect(written[0].path).toBe('/ws/new-table.csv')
    expect(written[0].text).toContain('Title,Column 2')
    expect(card.path()).toBe('/ws/new-table.csv')
    expect(card.dirty()).toBe(false)
    card.dispose()
  })

  describe('pending edit commit on save, selection switch, and formula-bar Enter (Issue #238)', () => {
    const CSV_PATH = '/ws/issue-238.csv'
    const makeCsvRows = () => [
      ['Item', 'Count'],
      ['Alpha', '20'],
      ['Beta', '3'],
    ]

    function wireFileSaveCommand(card: TableCard, notify: NotifyFn): void {
      registerShellCommands({
        manager: () => ({ focused: card }) as unknown as CardManager,
        notify,
      })
    }

    it('commits pending inline-cell edit on direct file.save without Enter and persists on reopen', async () => {
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const notify = vi.fn()
      const card = new TableCard({ platform: browserPlatform, notify }, { path: CSV_PATH })
      card.mount(host)
      await flush()
      wireFileSaveCommand(card, notify)

      // Double-click B2 (1, 1) -> type "25" -> keep focus in inline editor -> direct file.save
      const b2 = host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
      b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const editor = host.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
      expect(document.activeElement).toBe(editor)
      editor.value = '25'
      editor.dispatchEvent(new Event('input', { bubbles: true }))
      expect(card.dirty()).toBe(true)

      expect(runCommand('file.save', { editor: null, card }, ['global'])).toBe(true)
      await flush()

      expect(card.dirty()).toBe(false)
      expect(notify).toHaveBeenCalledWith('success', 'Table saved')
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
        ['Item', 'Count'],
        ['Alpha', '25'],
        ['Beta', '3'],
      ])
      card.dispose()

      // Reopen a fresh TableCard -> reads back "25" and "3"
      const reopenHost = document.createElement('div')
      document.body.appendChild(reopenHost)
      const reopened = new TableCard(
        { platform: browserPlatform, notify: vi.fn() },
        { path: CSV_PATH },
      )
      reopened.mount(reopenHost)
      await flush()
      expect(reopenHost.querySelector('[data-row="1"][data-col="1"]')?.textContent).toBe('25')
      expect(reopenHost.querySelector('[data-row="2"][data-col="1"]')?.textContent).toBe('3')
      reopened.dispose()
    })

    it('commits pending top formula-bar edit on direct file.save without Enter and persists on reopen', async () => {
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const notify = vi.fn()
      const card = new TableCard({ platform: browserPlatform, notify }, { path: CSV_PATH })
      card.mount(host)
      await flush()
      wireFileSaveCommand(card, notify)

      host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      const formulaInput = host.querySelector<HTMLInputElement>(
        '[data-table-formula-input="true"]',
      )!
      formulaInput.focus()
      expect(document.activeElement).toBe(formulaInput)
      formulaInput.value = '25'
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      expect(card.dirty()).toBe(true)

      expect(runCommand('file.save', { editor: null, card }, ['global'])).toBe(true)
      await flush()

      expect(card.dirty()).toBe(false)
      expect(notify).toHaveBeenCalledWith('success', 'Table saved')
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
        ['Item', 'Count'],
        ['Alpha', '25'],
        ['Beta', '3'],
      ])
      card.dispose()

      // Reopen verifies disk persistence
      const reopenHost = document.createElement('div')
      document.body.appendChild(reopenHost)
      const reopened = new TableCard(
        { platform: browserPlatform, notify: vi.fn() },
        { path: CSV_PATH },
      )
      reopened.mount(reopenHost)
      await flush()
      expect(reopenHost.querySelector('[data-row="1"][data-col="1"]')?.textContent).toBe('25')
      expect(reopenHost.querySelector('[data-row="2"][data-col="1"]')?.textContent).toBe('3')
      reopened.dispose()
    })

    it('handles Enter+save without duplicate writes and Escape cancellation in both editors', async () => {
      // 1. Inline Enter + save -> single mutate; Escape -> 0 mutates, stays 20
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const mutateSpy = vi.spyOn(browserPlatform, 'tableMutate')
      const card = new TableCard({ platform: browserPlatform, notify: vi.fn() }, { path: CSV_PATH })
      card.mount(host)
      await flush()

      // Inline Escape cancels without writing
      host
        .querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const escInline = host.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
      escInline.value = '99'
      escInline.dispatchEvent(new Event('input', { bubbles: true }))
      escInline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flush()
      expect(mutateSpy).toHaveBeenCalledTimes(0)
      expect(card.dirty()).toBe(false)
      expect(host.querySelector('[data-row="1"][data-col="1"]')?.textContent).toBe('20')

      // Formula bar Escape cancels without writing
      const formulaInput = host.querySelector<HTMLInputElement>(
        '[data-table-formula-input="true"]',
      )!
      formulaInput.focus()
      formulaInput.value = '88'
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await flush()
      expect(mutateSpy).toHaveBeenCalledTimes(0)
      expect(card.dirty()).toBe(false)
      expect(formulaInput.value).toBe('20')

      // Inline Enter then save -> exactly 1 mutate, no duplicate write on save
      host
        .querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const okInline = host.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
      okInline.value = '25'
      okInline.dispatchEvent(new Event('input', { bubbles: true }))
      okInline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()
      expect(mutateSpy).toHaveBeenCalledTimes(1)
      expect(await card.save()).toBe(true)
      expect(mutateSpy).toHaveBeenCalledTimes(1)
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows[1][1]).toBe('25')

      // Formula bar Enter then save -> exactly 1 additional mutate, no duplicate write on save
      host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      formulaInput.focus()
      formulaInput.value = '30'
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()
      expect(mutateSpy).toHaveBeenCalledTimes(2)
      expect(await card.save()).toBe(true)
      expect(mutateSpy).toHaveBeenCalledTimes(2)
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows[1][1]).toBe('30')

      mutateSpy.mockRestore()
      card.dispose()
    })

    it('commits top formula-bar edit to original cell when switching selection without writing to target cell', async () => {
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const card = new TableCard({ platform: browserPlatform, notify: vi.fn() }, { path: CSV_PATH })
      card.mount(host)
      await flush()

      host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      const formulaInput = host.querySelector<HTMLInputElement>(
        '[data-table-formula-input="true"]',
      )!
      formulaInput.focus()
      formulaInput.value = '25'
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))

      // Switch directly to A3 (2, 0) without pressing Enter
      host.querySelector<HTMLElement>('[data-row="2"][data-col="0"]')!.click()
      await flush()

      expect(host.querySelector('[data-table-coord="true"]')?.textContent).toBe('A3')
      expect(formulaInput.value).toBe('Beta')
      expect(await card.save()).toBe(true)
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
        ['Item', 'Count'],
        ['Alpha', '25'],
        ['Beta', '3'],
      ])
      card.dispose()
    })

    it('P1 regression: formula-bar Enter advances to B3 with value "3" and unfocused/refocused Enter performs 0 writes (CSV & offset XLSX)', async () => {
      // Part A: 3-row CSV (B2: 20 -> 25 -> Enter -> B3 / "3" -> refocus -> Enter -> 0 writes -> save)
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const mutateSpy = vi.spyOn(browserPlatform, 'tableMutate')
      const card = new TableCard({ platform: browserPlatform, notify: vi.fn() }, { path: CSV_PATH })
      card.mount(host)
      await flush()

      host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      const formulaInput = host.querySelector<HTMLInputElement>(
        '[data-table-formula-input="true"]',
      )!
      formulaInput.focus()
      expect(document.activeElement).toBe(formulaInput)
      formulaInput.value = '25'
      formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      // Immediately after Enter: coord is B3 AND formula bar shows B3's real value "3" (NOT stale "25"!)
      expect(host.querySelector('[data-table-coord="true"]')?.textContent).toBe('B3')
      expect(formulaInput.value).toBe('3')
      expect(host.querySelector('[data-row="1"][data-col="1"]')?.textContent).toBe('25')
      expect(host.querySelector('[data-row="2"][data-col="1"]')?.textContent).toBe('3')
      expect(mutateSpy).toHaveBeenCalledTimes(1)

      // Refocus formula bar and press Enter WITHOUT typing anything -> 0 writes, B3 stays "3"!
      mutateSpy.mockClear()
      formulaInput.focus()
      expect(document.activeElement).toBe(formulaInput)
      expect(formulaInput.value).toBe('3')
      formulaInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      expect(mutateSpy).toHaveBeenCalledTimes(0)
      expect(await card.save()).toBe(true)
      expect(mutateSpy).toHaveBeenCalledTimes(0)
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
        ['Item', 'Count'],
        ['Alpha', '25'],
        ['Beta', '3'],
      ])
      card.dispose()

      // Part B: Offset XLSX (C4:D5 -> edit C4 -> Enter -> C5 / "Bench A" -> refocus -> Enter -> 0 writes)
      const XLSX_PATH = '/ws/offset-238.xlsx'
      registerBrowserMockTable(XLSX_PATH, {
        format: 'xlsx',
        sheets: [
          {
            name: 'Main',
            rows: [
              ['Item', 'Quantity'],
              ['Test', '8'],
            ],
          },
          {
            name: 'Other',
            rows: [
              ['', '', '', ''],
              ['', '', '', ''],
              ['', '', '', ''],
              ['', '', 'Station', 'Units'],
              ['', '', 'Bench A', '31'],
            ],
          },
        ],
      })
      mutateSpy.mockClear()
      const xlsxHost = document.createElement('div')
      document.body.appendChild(xlsxHost)
      const xCard = new TableCard(
        { platform: browserPlatform, notify: vi.fn() },
        { path: XLSX_PATH },
      )
      xCard.mount(xlsxHost)
      await flush()
      xCard.locate({ sheetIndex: 1 })
      await flush()

      // Select C4 (row 3, col 2)
      xlsxHost.querySelector<HTMLElement>('[data-row="3"][data-col="2"]')!.click()
      const xFormula = xlsxHost.querySelector<HTMLInputElement>(
        '[data-table-formula-input="true"]',
      )!
      expect(xlsxHost.querySelector('[data-table-coord="true"]')?.textContent).toBe('C4')
      expect(xFormula.value).toBe('Station')

      xFormula.focus()
      expect(document.activeElement).toBe(xFormula)
      xFormula.value = 'Station B'
      xFormula.dispatchEvent(new Event('input', { bubbles: true }))
      xFormula.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      expect(xlsxHost.querySelector('[data-table-coord="true"]')?.textContent).toBe('C5')
      expect(xFormula.value).toBe('Bench A')
      expect(mutateSpy).toHaveBeenCalledTimes(1)

      mutateSpy.mockClear()
      xFormula.focus()
      expect(document.activeElement).toBe(xFormula)
      xFormula.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await flush()

      expect(mutateSpy).toHaveBeenCalledTimes(0)
      expect(await xCard.save()).toBe(true)
      expect(getBrowserMockTable(XLSX_PATH)?.sheets[1].rows[3][2]).toBe('Station B')
      expect(getBrowserMockTable(XLSX_PATH)?.sheets[1].rows[4][2]).toBe('Bench A')

      mutateSpy.mockRestore()
      xCard.dispose()
    })

    it('never reports success toast when pending-edit mutation or tableSave fails', async () => {
      // 1. tableMutate failure aborts save() with no tableSave call and no success toast
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const tableSaveMock = vi.fn(browserPlatform.tableSave)
      const failMutatePlatform: Platform = {
        ...browserPlatform,
        tableMutate: vi.fn(async () => {
          throw new Error('mutation boom')
        }),
        tableSave: tableSaveMock,
      }
      const notify1 = vi.fn()
      const card1 = new TableCard(
        { platform: failMutatePlatform, notify: notify1 },
        { path: CSV_PATH },
      )
      card1.mount(host)
      await flush()

      host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      const f1 = host.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
      f1.focus()
      f1.value = '25'
      f1.dispatchEvent(new Event('input', { bubbles: true }))

      expect(await card1.save()).toBe(false)
      expect(tableSaveMock).not.toHaveBeenCalled()
      expect(notify1).not.toHaveBeenCalledWith('success', expect.anything())
      expect(notify1).toHaveBeenCalledWith('error', expect.stringContaining('mutation boom'))
      expect(card1.dirty()).toBe(true)
      expect(f1.value).toBe('25')
      card1.dispose()

      // 2. tableSave failure reports error, keeps dirty, and never emits success toast
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      const failSavePlatform: Platform = {
        ...browserPlatform,
        tableSave: vi.fn(async () => {
          throw new Error('disk full')
        }),
      }
      const notify2 = vi.fn()
      const host2 = document.createElement('div')
      document.body.appendChild(host2)
      const card2 = new TableCard(
        { platform: failSavePlatform, notify: notify2 },
        { path: CSV_PATH },
      )
      card2.mount(host2)
      await flush()

      host2.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!.click()
      const f2 = host2.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
      f2.focus()
      f2.value = '25'
      f2.dispatchEvent(new Event('input', { bubbles: true }))

      expect(await card2.save()).toBe(false)
      expect(notify2).not.toHaveBeenCalledWith('success', expect.anything())
      expect(notify2).toHaveBeenCalledWith('error', expect.stringContaining('disk full'))
      expect(card2.dirty()).toBe(true)
      card2.dispose()
    })

    it('P1 review #1: blur -> click B3 -> async tableMutate reject -> retry save writes ONLY B2<-25 and keeps B3===3 (formula bar & in-cell)', async () => {
      for (const mode of ['formula', 'inline'] as const) {
        registerBrowserMockTable(CSV_PATH, {
          format: 'csv',
          sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
        })
        const calls: TableMutation[] = []
        let rejectFirst!: (err: Error) => void
        let attempt = 0
        const platform: Platform = {
          ...browserPlatform,
          tableMutate: vi.fn((sid: string, mutation: TableMutation): Promise<TableMutateResult> => {
            calls.push(mutation)
            attempt++
            if (attempt === 1) {
              return new Promise<TableMutateResult>((_, reject) => {
                rejectFirst = reject
              })
            }
            return browserPlatform.tableMutate(sid, mutation)
          }),
        }

        const testHost = document.createElement('div')
        document.body.appendChild(testHost)
        const notify = vi.fn()
        const card = new TableCard({ platform, notify }, { path: CSV_PATH })
        card.mount(testHost)
        await flush()

        // Edit B2 (1, 1) from "20" -> "25", then trigger real blur and switch to B3 (2, 1)
        const b2 = testHost.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        const b3 = testHost.querySelector<HTMLElement>('[data-row="2"][data-col="1"]')!
        if (mode === 'formula') {
          b2.click()
          const formulaInput = testHost.querySelector<HTMLInputElement>(
            '[data-table-formula-input="true"]',
          )!
          formulaInput.focus()
          formulaInput.value = '25'
          formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
          formulaInput.dispatchEvent(new FocusEvent('blur'))
        } else {
          b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          const editor = testHost.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
          editor.value = '25'
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          editor.dispatchEvent(new FocusEvent('blur'))
        }

        // Switch selection to B3 while first tableMutate is still in flight
        b3.click()
        expect(testHost.querySelector('[data-table-coord="true"]')?.textContent).toBe('B3')
        expect(
          testHost.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')?.value,
        ).toBe('3')
        expect(calls).toHaveLength(1)

        // Reject the first write; error toast fires, card stays dirty, B3 remains "3"
        rejectFirst(new Error('transient io failure'))
        await flush()
        expect(notify).toHaveBeenCalledWith(
          'error',
          expect.stringContaining('transient io failure'),
        )
        expect(card.dirty()).toBe(true)
        expect(
          testHost.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')?.value,
        ).toBe('3')

        // Retry save() -> MUST write ONLY B2 <- "25" (NEVER B2 <- "3"), and persist Alpha,25 / Beta,3
        expect(await card.save()).toBe(true)
        expect(calls).toEqual([
          { kind: 'setCell', sheetIndex: 0, row: 1, col: 1, value: '25' },
          { kind: 'setCell', sheetIndex: 0, row: 1, col: 1, value: '25' },
        ])
        expect(card.dirty()).toBe(false)
        expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
          ['Item', 'Count'],
          ['Alpha', '25'],
          ['Beta', '3'],
        ])
        card.dispose()
      }
    })

    it('P1 review #1: blur -> immediate save() commits B2<-25 exactly once without duplicate setCell (formula bar & in-cell)', async () => {
      for (const mode of ['formula', 'inline'] as const) {
        registerBrowserMockTable(CSV_PATH, {
          format: 'csv',
          sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
        })
        const calls: TableMutation[] = []
        let releaseMutate!: () => void
        const platform: Platform = {
          ...browserPlatform,
          tableMutate: vi.fn((sid: string, mutation: TableMutation): Promise<TableMutateResult> => {
            calls.push(mutation)
            return new Promise<TableMutateResult>((resolve, reject) => {
              releaseMutate = () => {
                browserPlatform.tableMutate(sid, mutation).then(resolve, reject)
              }
            })
          }),
        }

        const testHost = document.createElement('div')
        document.body.appendChild(testHost)
        const card = new TableCard({ platform, notify: vi.fn() }, { path: CSV_PATH })
        card.mount(testHost)
        await flush()

        const b2 = testHost.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        if (mode === 'formula') {
          b2.click()
          const formulaInput = testHost.querySelector<HTMLInputElement>(
            '[data-table-formula-input="true"]',
          )!
          formulaInput.focus()
          formulaInput.value = '25'
          formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
          formulaInput.dispatchEvent(new FocusEvent('blur'))
        } else {
          b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          const editor = testHost.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
          editor.value = '25'
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          editor.dispatchEvent(new FocusEvent('blur'))
        }

        // Immediately invoke save() while blur commit is still in flight
        const savePromise = card.save()
        await flush()
        expect(calls).toHaveLength(1)

        releaseMutate()
        expect(await savePromise).toBe(true)
        expect(calls).toEqual([{ kind: 'setCell', sheetIndex: 0, row: 1, col: 1, value: '25' }])
        expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
          ['Item', 'Count'],
          ['Alpha', '25'],
          ['Beta', '3'],
        ])
        card.dispose()
      }
    })

    describe.each(['formula', 'inline'])('reopening the pending cell in the %s editor', (mode) => {
      it.each([
        { action: 'revert before save', revert: true, settle: 'after' },
        { action: 'revert before the first mutation finishes', revert: true, settle: 'before' },
        { action: 'leave unchanged', revert: false, settle: 'after' },
        { action: 'retry a failed mutation without typing', revert: false, settle: 'fail' },
      ])('$action', async ({ revert, settle }) => {
        registerBrowserMockTable(CSV_PATH, {
          format: 'csv',
          sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
        })
        let release!: () => void
        const pending = new Promise<void>((resolve) => {
          release = resolve
        })
        const mutate = vi
          .fn(browserPlatform.tableMutate)
          .mockImplementationOnce(async (sid, edit) => {
            await pending
            if (settle === 'fail') throw new Error('try again')
            return browserPlatform.tableMutate(sid, edit)
          })
        const platform = { ...browserPlatform, tableMutate: mutate }
        const card = new TableCard({ platform, notify: vi.fn() }, { path: CSV_PATH })
        card.mount(host)
        await flush()

        const editor = () =>
          host.querySelector<HTMLInputElement>(
            mode === 'formula' ? '[data-table-formula-input="true"]' : '.wb-sheet-cell-editor',
          )!
        const openB2 = () => {
          const b2 = host.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
          if (mode === 'formula') b2.click()
          else b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          editor().focus()
        }
        const type = (value: string) => {
          editor().value = value
          editor().dispatchEvent(new Event('input', { bubbles: true }))
        }
        openB2()
        type('25')
        editor().blur()
        host.querySelector<HTMLElement>('[data-row="2"][data-col="1"]')!.click()
        openB2()
        expect(editor().value).toBe('25')
        if (revert) type('20')
        if (settle !== 'after') {
          release()
          await flush()
          expect(editor().value).toBe(revert ? '20' : '25')
        }
        const saving = card.save()
        release()
        expect(await saving).toBe(true)
        const b2 = { kind: 'setCell', sheetIndex: 0, row: 1, col: 1, value: '25' }
        const writes = revert ? [b2, { ...b2, value: '20' }] : settle === 'fail' ? [b2, b2] : [b2]
        expect(mutate.mock.calls.map(([, edit]) => edit)).toEqual(writes)
        expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
          ['Item', 'Count'],
          ['Alpha', revert ? '20' : '25'],
          ['Beta', '3'],
        ])
        expect(card.dirty()).toBe(false)
        card.dispose()
      })
    })

    describe.each(['formula', 'inline'])(
      'editing another cell while the %s editor writes',
      (mode) => {
        function edit(row: number, value: string) {
          const cell = host.querySelector<HTMLElement>(`[data-row="${row}"][data-col="1"]`)!
          if (mode === 'formula') cell.click()
          else cell.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          const editor = host.querySelector<HTMLInputElement>(
            mode === 'formula' ? '[data-table-formula-input]' : '.wb-sheet-cell-editor',
          )!
          editor.focus()
          editor.value = value
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          return editor
        }

        beforeEach(() => {
          registerBrowserMockTable(CSV_PATH, {
            format: 'csv',
            sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
          })
        })

        it('does not move focus or replace the next draft when Enter settles', async () => {
          let release!: () => void
          const pending = new Promise<void>((resolve) => {
            release = resolve
          })
          const tableMutate = vi
            .fn(browserPlatform.tableMutate)
            .mockImplementationOnce(async (sid, edit) => {
              await pending
              return browserPlatform.tableMutate(sid, edit)
            })
          const platform = { ...browserPlatform, tableMutate }
          const card = new TableCard({ platform, notify: vi.fn() }, { path: CSV_PATH })
          card.mount(host)
          await flush()
          const first = edit(1, '25')
          first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
          first.blur()
          edit(2, '9')
          release()
          await flush()
          expect((document.activeElement as HTMLInputElement).value).toBe('9')
          expect(await card.save()).toBe(true)
          expect(tableMutate).toHaveBeenCalledTimes(2)
          expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
            ['Item', 'Count'],
            ['Alpha', '25'],
            ['Beta', '9'],
          ])
          card.dispose()
        })

        it.each(['draft', 'committed'])(
          'keeps a newer %s edit when a close-save resolves',
          async (state) => {
            let release!: () => void
            const pending = new Promise<void>((resolve) => {
              release = resolve
            })
            const tableSave = vi
              .fn(browserPlatform.tableSave)
              .mockImplementationOnce(async (sid) => {
                const result = await browserPlatform.tableSave(sid)
                await pending
                return result
              })
            const platform: Platform = {
              ...browserPlatform,
              confirmUnsaved: async () => 'save',
              tableSave,
            }
            registerModule({
              id: 'table',
              fileExtensions: TABLE_FILE_EXTENSIONS,
              definition: tableModuleDefinition(),
            })
            const notify = vi.fn()
            const manager = new CardManager({ platform, notify })
            const card = (await manager.open(CSV_PATH)) as TableCard
            host.append(manager.hostFor(card)!)
            await flush()
            const first = edit(1, '25')
            const closing = manager.close(card)
            await flush()
            expect(tableSave).toHaveBeenCalledOnce()
            first.blur()
            const second = edit(2, '9')
            if (state === 'committed') second.blur()
            await flush()
            release()
            expect(await closing).toBe(false)
            expect(manager.cards).toContain(card)
            expect(card.dirty()).toBe(true)
            expect(notify).not.toHaveBeenCalledWith('success', 'Table saved')
            expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows[2][1]).toBe('3')
            expect(await manager.close(card)).toBe(true)
            expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows).toEqual([
              ['Item', 'Count'],
              ['Alpha', '25'],
              ['Beta', '9'],
            ])
          },
        )
      },
    )

    it('P1 review #2: keeps dirty() true during delayed commit for CardManager.promptIfDirty and keeps session open across suspend()', async () => {
      // Part A: Delayed tableMutate -> CardManager.promptIfDirty sees dirty() === true & prompts
      for (const mode of ['formula', 'inline'] as const) {
        registerBrowserMockTable(CSV_PATH, {
          format: 'csv',
          sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
        })
        let releaseMutate!: () => void
        const confirmUnsaved = vi.fn(async () => 'cancel' as const)
        const platform: Platform = {
          ...browserPlatform,
          confirmUnsaved,
          tableMutate: vi.fn((sid: string, mutation: TableMutation): Promise<TableMutateResult> => {
            return new Promise<TableMutateResult>((resolve, reject) => {
              releaseMutate = () => {
                browserPlatform.tableMutate(sid, mutation).then(resolve, reject)
              }
            })
          }),
        }

        const testHost = document.createElement('div')
        document.body.appendChild(testHost)
        const card = new TableCard({ platform, notify: vi.fn() }, { path: CSV_PATH })
        card.mount(testHost)
        await flush()

        const b2 = testHost.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        const b3 = testHost.querySelector<HTMLElement>('[data-row="2"][data-col="1"]')!
        if (mode === 'formula') {
          b2.click()
          const formulaInput = testHost.querySelector<HTMLInputElement>(
            '[data-table-formula-input="true"]',
          )!
          formulaInput.focus()
          formulaInput.value = '25'
          formulaInput.dispatchEvent(new Event('input', { bubbles: true }))
          formulaInput.dispatchEvent(new FocusEvent('blur'))
        } else {
          b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          const editor = testHost.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
          editor.value = '25'
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          editor.dispatchEvent(new FocusEvent('blur'))
        }
        b3.click()

        // While tableMutate is still in flight, dirty() MUST remain true and promptIfDirty MUST prompt!
        expect(card.dirty()).toBe(true)
        const manager = new CardManager({
          platform,
          notify: vi.fn(),
        })
        expect(await manager.promptIfDirty(card)).toBe(false)
        expect(confirmUnsaved).toHaveBeenCalledTimes(1)

        releaseMutate()
        await flush()
        expect(card.dirty()).toBe(true)
        expect(await card.save()).toBe(true)
        expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows[1][1]).toBe('25')
        card.dispose()
      }

      // Part B: Calling suspend() directly during an in-cell edit keeps Rust session open (no TABLE_NOT_FOUND)
      registerBrowserMockTable(CSV_PATH, {
        format: 'csv',
        sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
      })
      let releaseSuspendMutate!: () => void
      const closeSpy = vi.fn(browserPlatform.tableClose)
      const notify = vi.fn()
      const platform: Platform = {
        ...browserPlatform,
        tableClose: closeSpy,
        tableMutate: vi.fn((sid: string, mutation: TableMutation): Promise<TableMutateResult> => {
          return new Promise<TableMutateResult>((resolve, reject) => {
            releaseSuspendMutate = () => {
              browserPlatform.tableMutate(sid, mutation).then(resolve, reject)
            }
          })
        }),
      }
      const suspendHost = document.createElement('div')
      document.body.appendChild(suspendHost)
      const card = new TableCard({ platform, notify }, { path: CSV_PATH })
      card.mount(suspendHost)
      await flush()

      suspendHost
        .querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const editor = suspendHost.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
      editor.value = '25'
      editor.dispatchEvent(new Event('input', { bubbles: true }))

      const snap = card.suspend()
      expect(card.dirty()).toBe(true)
      expect(closeSpy).not.toHaveBeenCalled()

      releaseSuspendMutate()
      await flush()
      expect(notify).not.toHaveBeenCalledWith('error', expect.stringContaining('TABLE_NOT_FOUND'))

      card.resume(snap)
      await flush()
      expect(card.dirty()).toBe(true)
      expect(await card.save()).toBe(true)
      expect(getBrowserMockTable(CSV_PATH)?.sheets[0].rows[1][1]).toBe('25')
      card.dispose()
    })

    it('P1 review #2: 20 -> 25 -> 20 emits dirty events twice (false->true and true->false) in both editors', async () => {
      for (const mode of ['formula', 'inline'] as const) {
        registerBrowserMockTable(CSV_PATH, {
          format: 'csv',
          sheets: [{ name: 'issue-238', rows: makeCsvRows() }],
        })
        const testHost = document.createElement('div')
        document.body.appendChild(testHost)
        const card = new TableCard(
          { platform: browserPlatform, notify: vi.fn() },
          { path: CSV_PATH },
        )
        card.mount(testHost)
        await flush()

        const dirtyTransitions: boolean[] = []
        card.onChange((ev) => {
          if (ev.type === 'dirty') dirtyTransitions.push(card.dirty())
        })

        const b2 = testHost.querySelector<HTMLElement>('[data-row="1"][data-col="1"]')!
        let inputEl: HTMLInputElement
        if (mode === 'formula') {
          b2.click()
          inputEl = testHost.querySelector<HTMLInputElement>('[data-table-formula-input="true"]')!
          inputEl.focus()
        } else {
          b2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
          inputEl = testHost.querySelector<HTMLInputElement>('.wb-sheet-cell-editor')!
        }

        inputEl.value = '25'
        inputEl.dispatchEvent(new Event('input', { bubbles: true }))
        expect(card.dirty()).toBe(true)

        inputEl.value = '20'
        inputEl.dispatchEvent(new Event('input', { bubbles: true }))
        expect(card.dirty()).toBe(false)

        expect(dirtyTransitions).toEqual([true, false])
        card.dispose()
      }
    })
  })
})
