import { fromMarkdown } from '../prototype/node_modules/mdast-util-from-markdown/index.js';

const cases = {
  list_nesting: '- parent\n  - child\n- sibling\n',
  list_continuation: '- a\n  continuation\n- b\n',
  list_blank_continuation: '- a\n\n  continuation\n- b\n',
  list_blank_termination: '- a\n\nparagraph\n',
  rootless_indent: '    - item\n',
  quote_lazy_nested: '> outer\n> > inner\nlazy\n\npara\n',
  mixed_list_in_quote: '> - item\n> - two\n',
  mixed_quote_in_list: '- > quote\n- two\n',
  ordered_sibling_nested: '1. parent\n   1. child\n2. sibling\n',
  ordered_continuation: '1. a\n   continuation\n2. b\n',
  ordered_blank_continuation: '1. a\n\n   continuation\n2. b\n',
  ordered_blank_termination: '1. a\n\nparagraph\n',
  rootless_ordered_indent: '    1. item\n',
  unordered_ordered_nested: '- u\n  1. o\n- u2\n',
  ordered_unordered_nested: '1. o\n   - u\n2. o2\n',
  unordered_ordered_root_siblings: '- a\n1. b\n',
  wide_ordered_continuation: '12. wide\n    continuation\n',
  ordered_interrupt_paragraph_one: 'paragraph\n1. item\n',
  ordered_interrupt_paragraph_two: 'paragraph\n2. item\n',
  ordered_after_blank_two: 'paragraph\n\n2. item\n',
};

function summarize(node, depth = 0) {
  const extra = node.ordered === false ? ':unordered' : '';
  const lines = [`${'  '.repeat(depth)}${node.type}${extra}`];
  for (const child of node.children ?? []) lines.push(...summarize(child, depth + 1));
  return lines;
}

for (const [name, source] of Object.entries(cases)) {
  console.log(`## ${name}`);
  console.log(summarize(fromMarkdown(source)).slice(1).join('\n'));
}
