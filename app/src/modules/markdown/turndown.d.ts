declare module 'turndown' {
  export interface TurndownOptions {
    headingStyle?: 'setext' | 'atx'
    hr?: string
    bulletListMarker?: '-' | '+' | '*'
    codeBlockStyle?: 'indented' | 'fenced'
    fence?: '```' | '~~~'
    emDelimiter?: '_' | '*'
    strongDelimiter?: '__' | '**'
    linkStyle?: 'inlined' | 'referenced'
    linkReferenceStyle?: 'full' | 'collapsed' | 'shortcut'
    preformattedCode?: boolean
  }

  export type Filter =
    string | string[] | ((node: HTMLElement, options: TurndownOptions) => boolean)

  export interface TurndownRule {
    filter: Filter
    replacement: (content: string, node: HTMLElement, options: TurndownOptions) => string
  }

  export default class TurndownService {
    constructor(options?: TurndownOptions)
    addRule(key: string, rule: TurndownRule): this
    remove(filter: Filter): this
    keep(filter: Filter): this
    turndown(input: string | Node): string
    escape(text: string): string
  }
}
