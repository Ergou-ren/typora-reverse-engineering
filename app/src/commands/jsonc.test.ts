import { describe, it, expect } from 'vitest'
import { parseJsonc } from './jsonc'

describe('parseJsonc', () => {
  it('parses plain json', () => {
    expect(parseJsonc('{"a": 1}')).toEqual({ a: 1 })
  })
  it('strips line comments', () => {
    expect(parseJsonc('{\n // comment\n "a": 1\n}')).toEqual({ a: 1 })
  })
  it('strips block comments', () => {
    expect(parseJsonc('{/* x */"a": 1}')).toEqual({ a: 1 })
    expect(parseJsonc('{/* multi\nline */"a": 1}')).toEqual({ a: 1 })
  })
  it('preserves comment markers inside strings', () => {
    expect(parseJsonc('{"a": "not // a comment"}')).toEqual({ a: 'not // a comment' })
    expect(parseJsonc('{"a": "not /* a comment */"}')).toEqual({ a: 'not /* a comment */' })
  })
  it('handles escaped quotes in strings', () => {
    expect(parseJsonc('{"a": "quo\\"ted // still string"}')).toEqual({
      a: 'quo"ted // still string',
    })
  })
  it('strips trailing commas', () => {
    expect(parseJsonc('{"a": 1,}')).toEqual({ a: 1 })
    expect(parseJsonc('[1, 2,]')).toEqual([1, 2])
    expect(parseJsonc('{"a": {"b": 2,},}')).toEqual({ a: { b: 2 } })
  })
  it('does not strip commas inside strings', () => {
    expect(parseJsonc('{"a": "x,}"}')).toEqual({ a: 'x,}' })
  })
  it('throws on malformed input', () => {
    expect(() => parseJsonc('{')).toThrow()
    expect(() => parseJsonc('{"a": }')).toThrow()
  })
  it('parses a realistic keybindings template', () => {
    const text = `{
      // comment
      "version": 1,
      "bindings": [
        { "key": "Mod-s", "command": "file.save", "unbind": true }, // trailing
      ]
    }`
    const parsed = parseJsonc(text) as { version: number; bindings: unknown[] }
    expect(parsed.version).toBe(1)
    expect(parsed.bindings).toHaveLength(1)
  })
})
