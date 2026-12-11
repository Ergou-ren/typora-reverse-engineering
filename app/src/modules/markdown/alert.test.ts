import { describe, it, expect } from 'vitest'
import { alertTypeFromLine } from './alertInfo'

describe('alertInfo', () => {
  describe('alertTypeFromLine', () => {
    it('recognizes [!NOTE] (uppercase)', () => {
      expect(alertTypeFromLine('[!NOTE]')).toBe('note')
    })

    it('recognizes [!note] (lowercase)', () => {
      expect(alertTypeFromLine('[!note]')).toBe('note')
    })

    it('recognizes [!Note] (mixed case)', () => {
      expect(alertTypeFromLine('[!Note]')).toBe('note')
    })

    it('recognizes [!TIP]', () => {
      expect(alertTypeFromLine('[!TIP]')).toBe('tip')
    })

    it('recognizes [!IMPORTANT]', () => {
      expect(alertTypeFromLine('[!IMPORTANT]')).toBe('important')
    })

    it('recognizes [!WARNING]', () => {
      expect(alertTypeFromLine('[!WARNING]')).toBe('warning')
    })

    it('recognizes [!CAUTION]', () => {
      expect(alertTypeFromLine('[!CAUTION]')).toBe('caution')
    })

    it('ignores leading/trailing whitespace', () => {
      expect(alertTypeFromLine('  [!NOTE]  ')).toBe('note')
    })

    it('returns null for non-alert markers', () => {
      expect(alertTypeFromLine('[!INFO]')).toBeNull()
      expect(alertTypeFromLine('[!ERROR]')).toBeNull()
      expect(alertTypeFromLine('text')).toBeNull()
      expect(alertTypeFromLine('')).toBeNull()
    })

    it('returns null for markers with extra content on the same line', () => {
      expect(alertTypeFromLine('[!NOTE] extra')).toBeNull()
    })

    it('accepts leading/trailing whitespace (trim semantics)', () => {
      expect(alertTypeFromLine(' [!NOTE]')).toBe('note')
      expect(alertTypeFromLine('[!NOTE] ')).toBe('note')
    })

    it('returns null for Obsidian-style alerts', () => {
      // These are NOT GFM alerts per ADR 0012 §2.3
      expect(alertTypeFromLine('[!note] title')).toBeNull()
      expect(alertTypeFromLine('[!note]-')).toBeNull()
    })
  })
})
