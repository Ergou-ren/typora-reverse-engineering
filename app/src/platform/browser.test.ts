// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import {
  browserPlatform,
  clearBrowserMockEpubs,
  clearBrowserMockMdIndex,
  clearBrowserMockSsh,
  clearBrowserMockTables,
  clearBrowserMockTerminals,
  emitBrowserMockTerminalOutput,
  exitBrowserMockTerminal,
  getBrowserMockTable,
  registerBrowserMockEpub,
  registerBrowserMockTable,
  seedBrowserMockMdIndex,
  seedBrowserMockSshConfigHosts,
  setBrowserMockTerminalForeground,
} from './browser'
import { tauriPlatform } from './tauri'

describe('platform openExternalUrl & isPathGranted', () => {
  it('allows only http and https URLs in browserPlatform.openExternalUrl', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    try {
      await browserPlatform.openExternalUrl('https://example.com/a?b=1')
      await browserPlatform.openExternalUrl('http://example.com/')
      expect(openSpy).toHaveBeenCalledTimes(2)
      expect(openSpy).toHaveBeenNthCalledWith(
        1,
        'https://example.com/a?b=1',
        '_blank',
        'noopener,noreferrer',
      )

      for (const bad of [
        'javascript:alert(1)',
        'file:///etc/passwd',
        'data:text/html,hi',
        'mailto:a@b.com',
        'not a url',
      ]) {
        await expect(browserPlatform.openExternalUrl(bad)).rejects.toThrow()
      }
      expect(openSpy).toHaveBeenCalledTimes(2)
      expect(await browserPlatform.isPathGranted('/any/path.pdf')).toBe(true)
    } finally {
      openSpy.mockRestore()
    }
  })
})

describe('platform pdfFileUrl', () => {
  it('returns null in browser fallback and percent-encoded wbfile URL in tauri', () => {
    expect(browserPlatform.pdfFileUrl('/docs/my paper.pdf')).toBeNull()
    expect(tauriPlatform.pdfFileUrl('/docs/my paper#1.pdf')).toBe(
      'wbfile://localhost/%2Fdocs%2Fmy%20paper%231.pdf',
    )
  })
})

describe('browserPlatform metadata fallback', () => {
  it('resolves stable document ids and roundtrips reading state in memory', async () => {
    const first = await browserPlatform.metadataResolveDocument('/docs/a.pdf', 'pdf')
    const second = await browserPlatform.metadataResolveDocument('/docs/a.pdf', 'pdf')
    const other = await browserPlatform.metadataResolveDocument('/docs/b.pdf', 'pdf')

    expect(first.id).toBe(second.id)
    expect(first.possiblyOutdated).toBe(false)
    expect(other.id).not.toBe(first.id)

    expect(await browserPlatform.metadataReadingStateGet(first.id)).toBeNull()
    const state = { page: 4, zoom: 1.25, scrollY: 180 }
    await browserPlatform.metadataReadingStateSet(first.id, state)
    expect(await browserPlatform.metadataReadingStateGet(first.id)).toEqual(state)

    const unsub = browserPlatform.onMetadataDocumentUpdated(() => {})
    expect(typeof unsub).toBe('function')
    unsub()

    expect(await browserPlatform.metadataAnnotationsList(first.id)).toEqual([])
    const created = await browserPlatform.metadataAnnotationUpsert({
      documentId: first.id,
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 1,
      anchorJson: {
        v: 1,
        page: 2,
        rects: [[10, 20, 100, 34]],
        quote: { exact: 'hello', prefix: '', suffix: '' },
      },
      note: '',
    })
    expect(created.id).toBeTruthy()
    expect(created.unlocated).toBe(false)
    const marked = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'highlight',
      color: 'yellow',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: '',
      unlocated: true,
    })
    expect(marked.unlocated).toBe(true)
    // Omitting `unlocated` on update preserves existing `unlocated: true`.
    const edited = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'note',
      color: 'blue',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: 'keep unlocated',
    })
    expect(edited.unlocated).toBe(true)
    expect(await browserPlatform.metadataAnnotationsList(first.id)).toHaveLength(1)
    expect((await browserPlatform.metadataAnnotationsList(first.id))[0].unlocated).toBe(true)
    // Explicitly passing `unlocated: false` clears it.
    const cleared = await browserPlatform.metadataAnnotationUpsert({
      id: created.id,
      documentId: first.id,
      kind: 'note',
      color: 'blue',
      pageIndex: 1,
      anchorJson: created.anchorJson,
      note: 'keep unlocated',
      unlocated: false,
    })
    expect(cleared.unlocated).toBe(false)
    await browserPlatform.metadataAnnotationDelete(created.id)
    expect(await browserPlatform.metadataAnnotationsList(first.id)).toEqual([])
  })

  it('provides no-op/reject updater fallbacks in browserPlatform', async () => {
    expect(await browserPlatform.updaterCheck()).toBeNull()
    await expect(browserPlatform.updaterDownload()).rejects.toThrow(/browser/)
    await expect(browserPlatform.updaterInstallAndRestart()).rejects.toThrow(/browser/)
    const unsub = browserPlatform.onUpdaterProgress(() => {})
    expect(() => unsub()).not.toThrow()
  })

  it('supports mock EPUB fixtures and rejects unknown EPUBs in browserPlatform', async () => {
    clearBrowserMockEpubs()
    expect(browserPlatform.epubAssetUrl('/books/missing.epub', 'OEBPS/a.png')).toBeNull()
    await expect(browserPlatform.epubOpen('/books/missing.epub')).rejects.toThrow(/browser/)
    await expect(browserPlatform.epubReadChapter('/books/missing.epub', 0)).rejects.toThrow(
      /browser/,
    )

    registerBrowserMockEpub(
      '/books/demo.epub',
      {
        path: '/books/demo.epub',
        title: 'Demo EPUB',
        authors: ['Author'],
        language: 'en',
        identifier: 'id-1',
        coverHref: 'OEBPS/cover.png',
        spine: [
          {
            spineIndex: 0,
            idref: 'ch1',
            href: 'OEBPS/ch1.xhtml',
            mediaType: 'application/xhtml+xml',
            title: 'Ch 1',
          },
        ],
        toc: [
          { title: 'Ch 1', href: 'OEBPS/ch1.xhtml', spineIndex: 0, fragment: null, children: [] },
        ],
      },
      [
        {
          spineIndex: 0,
          href: 'OEBPS/ch1.xhtml',
          mediaType: 'application/xhtml+xml',
          xhtml: '<html><body><p>Hello</p></body></html>',
        },
      ],
      { 'OEBPS/cover.png': 'data:image/png;base64,AA==' },
    )
    try {
      const meta = await browserPlatform.epubOpen('/books/demo.epub')
      expect(meta.title).toBe('Demo EPUB')
      const ch = await browserPlatform.epubReadChapter('/books/demo.epub', 0)
      expect(ch.xhtml).toContain('Hello')
      expect(browserPlatform.epubAssetUrl('/books/demo.epub', 'OEBPS/cover.png')).toBe(
        'data:image/png;base64,AA==',
      )
    } finally {
      clearBrowserMockEpubs()
    }
  })

  it('provides full in-memory terminal session mock in browserPlatform', async () => {
    clearBrowserMockTerminals()
    const decoder = new TextDecoder()
    const stream1: string[] = []
    try {
      const info = await browserPlatform.terminalSpawn(
        { cwd: '/workspace/demo', cols: 100, rows: 30 },
        (ev) => {
          if (ev.kind === 'data') stream1.push(decoder.decode(ev.data))
        },
      )
      expect(info.running).toBe(true)
      expect(info.cwd).toBe('/workspace/demo')
      expect(info.cols).toBe(100)
      expect(info.rows).toBe(30)
      expect(await browserPlatform.terminalList()).toHaveLength(1)

      await browserPlatform.terminalWrite(info.sessionId, 'echo hi\n')
      emitBrowserMockTerminalOutput(info.sessionId, 'hi\n')
      expect(stream1.join('')).toBe('echo hi\nhi\n')

      await browserPlatform.terminalResize(info.sessionId, 999, 0)
      const resized = (await browserPlatform.terminalList())[0]
      expect(resized.cols).toBe(500)
      expect(resized.rows).toBe(1)

      expect(await browserPlatform.terminalHasForegroundProcess(info.sessionId)).toEqual({
        hasForegroundProcess: false,
      })
      setBrowserMockTerminalForeground(info.sessionId, {
        hasForegroundProcess: true,
        processName: 'cargo',
      })
      expect(await browserPlatform.terminalHasForegroundProcess(info.sessionId)).toEqual({
        hasForegroundProcess: true,
        processName: 'cargo',
      })

      // Attach replays history and switches live output subscription.
      const stream2: Array<{ kind: string; val: string | number | null }> = []
      const attached = await browserPlatform.terminalAttach(info.sessionId, (ev) => {
        if (ev.kind === 'data') stream2.push({ kind: 'data', val: decoder.decode(ev.data) })
        else stream2.push({ kind: 'exit', val: ev.exitCode })
      })
      expect(decoder.decode(attached.snapshot)).toBe('echo hi\nhi\n')

      exitBrowserMockTerminal(info.sessionId, 0)
      expect(stream2).toEqual([{ kind: 'exit', val: 0 }])
      expect((await browserPlatform.terminalList())[0].running).toBe(false)
      expect(await browserPlatform.terminalHasForegroundProcess(info.sessionId)).toEqual({
        hasForegroundProcess: false,
      })

      await browserPlatform.terminalKill(info.sessionId)
      expect(await browserPlatform.terminalList()).toEqual([])
      await expect(browserPlatform.terminalWrite(info.sessionId, 'x')).rejects.toThrow(/not found/)
    } finally {
      clearBrowserMockTerminals()
    }
  })

  it('provides full in-memory v0.8 derived Markdown index & task toggle mock', async () => {
    clearBrowserMockMdIndex()
    const updates: string[] = []
    const unsub = browserPlatform.onMdIndexUpdated((ws) => updates.push(ws))
    try {
      seedBrowserMockMdIndex('/ws', {
        files: [
          { path: '/ws/a.md', relPath: 'a.md', title: 'Doc A', headings: ['Doc A', 'Sec'] },
          { path: '/ws/b.md', relPath: 'b.md', title: 'Doc B', headings: ['Doc B'] },
        ],
        backlinksByTarget: {
          '/ws/b.md': [
            {
              sourcePath: '/ws/a.md',
              sourceTitle: 'Doc A',
              line: 3,
              col: 4,
              targetRaw: 'b',
              heading: '',
              alias: '',
              kind: 'wikilink',
              context: 'See [[b]]',
            },
          ],
        },
        tasks: [
          {
            sourcePath: '/ws/a.md',
            sourceTitle: 'Doc A',
            line: 5,
            checked: false,
            text: 'Ship v0.8 📅 2026-12-22',
            dueDate: '2026-12-22',
            rawLineHash: 'hash-1',
          },
          {
            sourcePath: '/ws/b.md',
            sourceTitle: 'Doc B',
            line: 2,
            checked: true,
            text: 'Done',
            dueDate: null,
            rawLineHash: 'hash-2',
          },
        ],
      })

      const stats = await browserPlatform.mdIndexSyncWorkspace('/ws')
      expect(stats.totalFiles).toBe(2)
      expect(await browserPlatform.mdIndexFiles('/ws')).toHaveLength(2)
      expect(await browserPlatform.mdIndexBacklinks('/ws', '/ws/b.md')).toHaveLength(1)

      const openTasks = await browserPlatform.mdIndexTasks('/ws', { checked: false })
      expect(openTasks.tasks).toHaveLength(1)
      expect(openTasks.countsByDate['2026-12-22']).toEqual({ total: 1, open: 1, completed: 0 })

      // Stale hash returns structured conflict without modifying task.
      const conflict = await browserPlatform.toggleMarkdownTask('/ws/a.md', 5, false, 'wrong-hash')
      expect(conflict).toMatchObject({
        updated: false,
        conflict: true,
        conflictReason: 'line_hash_mismatch',
      })

      // Valid hash toggles cleanly and notifies subscribers.
      const ok = await browserPlatform.toggleMarkdownTask('/ws/a.md', 5, false, 'hash-1')
      expect(ok.updated).toBe(true)
      expect(ok.conflict).toBe(false)
      expect(ok.checked).toBe(true)
      expect(updates).toEqual(['/ws'])
    } finally {
      unsub()
      clearBrowserMockMdIndex()
    }
  })

  it('supports SSH spawn, config host listing, and password-free bookmark CRUD in browserPlatform (ADR 0018)', async () => {
    clearBrowserMockTerminals()
    clearBrowserMockSsh()
    try {
      seedBrowserMockSshConfigHosts([
        { alias: 'prod-web', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
      ])
      expect(await browserPlatform.sshListConfigHosts()).toEqual([
        { alias: 'prod-web', hostName: '10.0.0.5', user: 'deploy', port: 2222 },
      ])

      const events: string[] = []
      const decoder = new TextDecoder()
      const sshAlias = await browserPlatform.terminalSpawnSsh(
        { target: { kind: 'alias', alias: 'prod-web' }, cols: 90, rows: 30, colorScheme: 'dark' },
        (ev) => {
          if (ev.kind === 'data') events.push(decoder.decode(ev.data))
        },
      )
      expect(sshAlias.sessionKind).toBe('ssh')
      expect(sshAlias.sshTarget).toBe('prod-web')
      expect(sshAlias.title).toBe('prod-web')
      expect(await browserPlatform.terminalHasForegroundProcess(sshAlias.sessionId)).toEqual({
        hasForegroundProcess: true,
        processName: 'ssh',
      })

      emitBrowserMockTerminalOutput(sshAlias.sessionId, 'welcome\n')
      expect(events).toEqual(['welcome\n'])
      exitBrowserMockTerminal(sshAlias.sessionId, 0)
      expect(await browserPlatform.terminalHasForegroundProcess(sshAlias.sessionId)).toEqual({
        hasForegroundProcess: false,
      })

      const sshDirect = await browserPlatform.terminalSpawnSsh(
        {
          target: {
            kind: 'direct',
            host: '10.0.0.8',
            user: 'alice',
            port: 2222,
            label: 'Staging API',
          },
        },
        () => {},
      )
      expect(sshDirect.sessionKind).toBe('ssh')
      expect(sshDirect.title).toBe('Staging API')
      expect(sshDirect.sshTarget).toBe('alice@10.0.0.8:2222')

      // Rejects option injection & invalid ports.
      await expect(
        browserPlatform.terminalSpawnSsh(
          { target: { kind: 'alias', alias: '-oProxyCommand=id' } },
          () => {},
        ),
      ).rejects.toThrow()
      await expect(
        browserPlatform.terminalSpawnSsh(
          { target: { kind: 'direct', host: 'example.com', port: 0 } },
          () => {},
        ),
      ).rejects.toThrow()

      // Saved bookmarks CRUD roundtrip.
      expect(await browserPlatform.sshSavedHostsList()).toEqual([])
      const saved = await browserPlatform.sshSavedHostUpsert({
        name: 'Prod DB',
        host: '10.0.0.9',
        user: 'dba',
        port: 2200,
      })
      expect(saved.id).toBeTruthy()
      expect(await browserPlatform.sshSavedHostsList()).toEqual([saved])

      const updated = await browserPlatform.sshSavedHostUpsert({
        id: saved.id,
        name: 'Prod DB Primary',
        host: '10.0.0.10',
      })
      expect(updated).toEqual({ id: saved.id, name: 'Prod DB Primary', host: '10.0.0.10' })
      expect(await browserPlatform.sshSavedHostDelete(saved.id)).toBe(true)
      expect(await browserPlatform.sshSavedHostDelete(saved.id)).toBe(false)
      expect(await browserPlatform.sshSavedHostsList()).toEqual([])
    } finally {
      clearBrowserMockTerminals()
      clearBrowserMockSsh()
    }
  })

  it('supports in-memory ADR 0019 table pagination, sort/filter, mutations, and formula overwrite guard in browserPlatform', async () => {
    clearBrowserMockTables()
    try {
      await expect(browserPlatform.tableOpen('/ws/missing.csv')).rejects.toThrow(/TABLE_NOT_FOUND/)

      registerBrowserMockTable('/ws/scores.csv', {
        format: 'csv',
        sheets: [
          {
            name: 'scores',
            rows: [
              ['Name', 'Score'],
              ['Bob', '20'],
              ['Alice', '5'],
              ['Empty', ''],
              ['Dan', '100'],
            ],
          },
        ],
      })

      const info = await browserPlatform.tableOpen('/ws/scores.csv')
      expect(info.format).toBe('csv')
      expect(info.sheets[0].rowCount).toBe(5)

      const q = await browserPlatform.tableQuery(info.sessionId, {
        sheetIndex: 0,
        sort: { col: 1, direction: 'asc' },
        preserveHeaderRow: true,
        rowOffset: 0,
        rowLimit: 10,
      })
      expect(q.window.rows.map((r) => r[1])).toEqual(['Score', '5', '20', '100', ''])

      const mut = await browserPlatform.tableMutate(info.sessionId, {
        kind: 'setCell',
        sheetIndex: 0,
        row: 2,
        col: 1,
        value: '55',
      })
      expect(mut.dirty).toBe(true)

      const saved = await browserPlatform.tableSave(info.sessionId)
      expect(saved.dirty).toBe(false)
      expect(getBrowserMockTable('/ws/scores.csv')?.sheets[0].rows[2]).toEqual(['Alice', '55'])
      expect(await browserPlatform.tableClose(info.sessionId)).toBe(true)

      // Formula-bearing XLSX blocks tableSave and same-path tableSaveAs, allows new-path export.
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
            formulaCount: 1,
          },
        ],
      })
      const xInfo = await browserPlatform.tableOpen('/ws/budget.xlsx')
      expect(xInfo.hasFormulas).toBe(true)
      await expect(browserPlatform.tableSave(xInfo.sessionId)).rejects.toThrow(
        /FORMULA_OVERWRITE_BLOCKED/,
      )
      await expect(browserPlatform.tableSaveAs(xInfo.sessionId, '/ws/budget.xlsx')).rejects.toThrow(
        /FORMULA_OVERWRITE_BLOCKED/,
      )

      const exported = await browserPlatform.tableSaveAs(xInfo.sessionId, '/ws/budget-values.csv', {
        format: 'csv',
        sheetIndex: 0,
      })
      expect(exported.format).toBe('csv')
      expect(getBrowserMockTable('/ws/budget-values.csv')?.sheets[0].rows[1]).toEqual([
        'Total',
        '30',
      ])
      expect(await browserPlatform.tableClose(xInfo.sessionId)).toBe(true)
    } finally {
      clearBrowserMockTables()
    }
  })
})
