import ts from 'typescript';
import { expect, it } from 'vitest';

const files = import.meta.glob<string>('../**/*.tsx', {
  query: '?raw',
  import: 'default',
  eager: true,
});
// 这些组件会把 title 原样传给原生元素；其余组件的 title 是正常显示的标题文字
const PASS_THROUGH = new Set(['Button']);

it('界面元素不使用 title，避免悬停时弹出浏览器自带的小方框', () => {
  const found: string[] = [];
  expect(Object.keys(files).length).toBeGreaterThan(20);
  for (const [file, code] of Object.entries(files)) {
    if (file.includes('.test.')) continue;
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText();
        const native = /^[a-z]/.test(tag) || PASS_THROUGH.has(tag);
        const titled = node.attributes.properties.some(
          (a) => ts.isJsxAttribute(a) && a.name.getText() === 'title',
        );
        if (tag === 'title' || (native && titled)) {
          found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(found).toEqual([]);
});
