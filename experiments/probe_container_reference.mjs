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
