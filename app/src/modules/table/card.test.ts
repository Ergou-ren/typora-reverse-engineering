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
import type { ConfirmDialogOptions } from '../../shell/uiStore'

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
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
})
