import { fromMarkdown } from '../prototype/node_modules/mdast-util-from-markdown/index.js';
import { gfmTable } from '../prototype/node_modules/micromark-extension-gfm-table/index.js';
import { gfmTableFromMarkdown } from '../prototype/node_modules/mdast-util-gfm-table/index.js';

const cases = {
  outer_pipes: '| a | b |\n| --- | :---: |\n| c | d |\n',
  bare_rows: 'a | b\n--- | ---\nc | d\n',
  no_body: 'a | b\n--- | ---\n',
  irregular_body: 'a | b\n--- | ---\nc | d | e\n',
  inline_code_pipe: '`a|b` | c\n--- | ---\nx | y\n',
  strong_pipe: '**a|b** | c\n--- | ---\nx | y\n',
  unmatched_strong_pipe: 'unmatched **a|b\n--- | ---\n',
  escaped_pipe: 'a \\| b | c\n--- | ---\n',
  escaped_backslash_pipe: 'a \\\\| b | c\n--- | ---\n',
  multiple_escaped_pipes: 'a \\| b \\| c | d\n--- | ---\nx | y\n',
  delimiter_escaped_pipe: 'a | b\n--- \\| --- | ---\n',
  escaped_body_mismatch: 'a | b\n--- | ---\nx \\| y\n',
  short_body_row: 'a | b\n--- | ---\nonlyone\n',
  short_body_pipe: 'a | b\n--- | ---\nonly |\n',
  long_body_row: 'a | b\n--- | ---\nx | y | z\n',
  empty_body_row: 'a | b\n--- | ---\n\nnext | row\n',
  missing_trailing_pipe: 'a | b\n--- | ---\n| x | y\n',
  extra_then_heading: 'a | b\n--- | ---\nx | y | z\n# heading\n',
  pipe_then_list: 'a | b\n--- | ---\n- item | pipe\n',
  short_escaped_combination: 'a | b\n--- | ---\nx \\| y\n',
  rootless_indent: '    a | b\n    --- | ---\n',
};

function summarize(node, depth = 0) {
  const extra = node.type === 'table' ? `:align=${JSON.stringify(node.align)}` : '';
  const lines = [`${'  '.repeat(depth)}${node.type}${extra}`];
  for (const child of node.children ?? []) lines.push(...summarize(child, depth + 1));
  return lines;
}

for (const [name, source] of Object.entries(cases)) {
  console.log(`## ${name}`);
  const ast = fromMarkdown(source, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  console.log(summarize(ast).slice(1).join('\n'));
}
