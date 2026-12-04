import { fromMarkdown } from '../prototype/node_modules/mdast-util-from-markdown/index.js';

const cases = {
  strong_basic: '**bold**\n',
  nested_delimiters: '**strong *em* strong** and *em **strong** em*\n',
  delimiter_run_edges: 'snake_case_word and **unclosed and **both**\n',
  inline_code_precedence: '`[label](dest)` and `**literal**`\n',
  inline_link: '[label](dest) and [angle](<a b>)\n',
  nested_link_label: '[a **b** `c`](dest)\n',
  image_inline: '![alt **strong**](img.png)\n',
  reference_full: '[label][ref]\n\n[ref]: https://example.com "title"\n',
  reference_collapsed: '[label][]\n\n[label]: https://example.com\n',
  reference_shortcut: '[label]\n\n[label]: https://example.com\n',
  reference_missing: '[label][missing]\n',
  reference_inside_code: '`[label][ref]`\n\n[ref]: https://example.com\n',
  reference_nested_label: '[a **b**][ref]\n\n[ref]: https://example.com\n',
  unicode_cjk_strong: '中文**粗体**中文\n',
  unicode_cjk_underscore: '中文_强调_中文\n',
  unicode_cjk_star: '中文*强调*中文\n',
  unicode_fullwidth_punctuation: '“**粗体**” and “_强调_”\n',
  unicode_emoji_adjacent: '😀**bold**😀 and 😀_em_😀\n',
  unicode_combining_mark: 'é**bold**x and é_em_x\n',
  unicode_nbsp_after_opener: '** bold**\n',
  unicode_em_space_after_opener: '** bold**\n',
  unicode_zwsp_after_opener: '**​bold**\n',
  unicode_cjk_triple_rule_three: '中文***粗体***中文\n',
  unicode_symbol_discriminating_copyright: '©**!**©\n',
  unicode_symbol_discriminating_dollar: '$**!**$\n',
  unicode_symbol_discriminating_emoji: '😀**!**😀\n',
  unicode_nonsymbol_discriminating_letter: 'x**!**x\n',
  cross_link_strong_wraps_link: '**[label](dest)**\n',
  cross_link_emphasis_wraps_inner_strong_label: '*[label **bold**](dest)*\n',
  cross_link_strong_inside_label: '[label **bold**](dest)\n',
  cross_link_strong_wraps_text_and_link: '**before [label](dest) after**\n',
  cross_link_starts_outside_ends_inside_label: '**before [label**](dest)\n',
  cross_link_starts_inside_ends_after_link: '[**label](dest) after**\n',
  cross_link_unmatched_bracket: '**[label](dest**\n',
  cross_link_unmatched_paren: '**[label](dest after**\n',
  cross_link_code_precedence: '`**[label](dest)**` and **[label](dest)**\n',
  cross_link_unicode_adjacent: '中文**[标签](dest)**中文\n',
  cross_link_destination_delimiters_opaque: '[label](**x**)\n',
  softbreak_strong: '**a\nb**\n',
  softbreak_link_label: '[a\nb](dest)\n',
  softbreak_inline_code: '`a\nb`\n',
  softbreak_unicode_strong: '中文**粗\n体**中文\n',
  hardbreak_strong: '**a  \nb**\n',
  softbreak_blank_boundary: '**a\n\nb**\n',
  softbreak_multiple_lines: '**a\nb\nc**\n',
  container_quote_cross: '> **a\n> b**\n',
  container_nested_quote_cross: '> > **a\n> > b**\n',
  container_list_cross: '- **a\n  b**\n',
  container_lazy_quote_cross: '> **a\nb**\n',
  container_blank_boundary: '> **a\n>\n> b**\n',



};

function describe(node) {
  const parts = [node.type];
  if (node.value !== undefined) parts.push(JSON.stringify(node.value));
  if (node.url !== undefined) parts.push(`url=${JSON.stringify(node.url)}`);
  if (node.identifier !== undefined) parts.push(`id=${JSON.stringify(node.identifier)}`);
  if (node.referenceType !== undefined) parts.push(`ref=${node.referenceType}`);
  return parts.join(':');
}

function summarize(node, depth = 0) {
  const lines = [`${'  '.repeat(depth)}${describe(node)}`];
  for (const child of node.children ?? []) lines.push(...summarize(child, depth + 1));
  return lines;
}

for (const [name, source] of Object.entries(cases)) {
  console.log(`## ${name}`);
  console.log(summarize(fromMarkdown(source)).slice(1).join('\n'));
}
