import { describe, it, expect, beforeEach } from 'vitest'
import zh, { zhShards } from './zh'
import en, { enShards } from './en'
import { t, tn, setLocale, resetLocaleForTests, detectLocale } from './index'

beforeEach(() => {
  resetLocaleForTests()
  globalThis.localStorage?.clear()
})

describe('key-set parity', () => {
  it('zh and en have identical key sets in both directions', () => {
    const zhKeys = Object.keys(zh).sort()
    const enKeys = Object.keys(en).sort()
    const missingInEn = zhKeys.filter((k) => !(k in en))
    const extraInEn = enKeys.filter((k) => !(k in zh))
    expect(missingInEn).toEqual([])
    expect(extraInEn).toEqual([])
  })

  it('every {param} in a zh value exists in the en value with the same names', () => {
    const paramsOf = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    const mismatched: string[] = []
    for (const key of Object.keys(zh) as (keyof typeof zh)[]) {
      const zp = paramsOf(zh[key])
      const ep = paramsOf(en[key])
      if (zp.join(',') !== ep.join(',')) mismatched.push(`${key}: zh(${zp}) en(${ep})`)
    }
    expect(mismatched).toEqual([])
  })

  it('plural-pair bases always come in .one/.other pairs', () => {
    const keys = Object.keys(zh)
    const ones = keys.filter((k) => k.endsWith('.one')).map((k) => k.slice(0, -4))
    for (const base of ones) {
      expect(keys).toContain(`${base}.other`)
    }
  })

  it('modular domain shards have zero duplicate keys and exact shard-to-pack parity (Issue #360)', () => {
    expect(Object.keys(zhShards).sort()).toEqual(Object.keys(enShards).sort())
    const seenZh = new Set<string>()
    const dupZh: string[] = []
    for (const [domain, shard] of Object.entries(zhShards)) {
      for (const k of Object.keys(shard)) {
        if (seenZh.has(k)) dupZh.push(`${domain}:${k}`)
        seenZh.add(k)
      }
    }
    const seenEn = new Set<string>()
    const dupEn: string[] = []
    for (const [domain, shard] of Object.entries(enShards)) {
      for (const k of Object.keys(shard)) {
        if (seenEn.has(k)) dupEn.push(`${domain}:${k}`)
        seenEn.add(k)
      }
    }
    expect(dupZh).toEqual([])
    expect(dupEn).toEqual([])
    expect(seenZh.size).toBe(Object.keys(zh).length)
    expect(seenEn.size).toBe(Object.keys(en).length)
  })
})

describe('t() / tn()', () => {
  it('interpolates params', () => {
    setLocale('en')
    expect(t('dialog.unsaved.message', { file: 'a.md' })).toContain('“a.md”')
    expect(t('dialog.unsaved.message', { file: 'a.md' })).not.toContain('{file}')
  })

  it('resolves per locale', () => {
    setLocale('zh')
    expect(t('menu.file')).toBe('文件')
    setLocale('en')
    expect(t('menu.file')).toBe('File')
  })

  it('tn picks .one for count 1 in English', () => {
    setLocale('en')
    expect(tn('unit.files', 1)).toBe('1 file')
    expect(tn('unit.files', 2)).toBe('2 files')
    expect(tn('unit.matches', 1)).toBe('1 match')
  })

  it('tn is count-invariant in Chinese', () => {
    setLocale('zh')
    expect(tn('unit.files', 1)).toBe('1 个文件')
    expect(tn('unit.files', 5)).toBe('5 个文件')
  })

  it('interpolates count into plural forms', () => {
    setLocale('en')
    expect(tn('unit.filesNotRestored', 3)).toBe('3 files could not be restored')
  })
})

describe('detectLocale', () => {
  it('zh navigator language yields zh', () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { language: 'zh-CN' },
      configurable: true,
    })
    expect(detectLocale()).toBe('zh')
  })

  it('non-zh navigator language yields en', () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { language: 'fr-FR' },
      configurable: true,
    })
    expect(detectLocale()).toBe('en')
  })

  it('localStorage wins over navigator', () => {
    const store: Record<string, string> = { 'workbench.lang': 'en' }
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = v
        },
        clear: () => {
          for (const k of Object.keys(store)) delete store[k]
        },
      },
      configurable: true,
    })
    Object.defineProperty(globalThis, 'navigator', {
      value: { language: 'zh-CN' },
      configurable: true,
    })
    expect(detectLocale()).toBe('en')
  })
})
