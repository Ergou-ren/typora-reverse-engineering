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
