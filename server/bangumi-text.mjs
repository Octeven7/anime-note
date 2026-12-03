import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm);

export function bangumiText(markdown) {
  const tree = parser.parse(markdown);
  const links = new Map(
    tree.children.filter((n) => n.type === 'definition').map((n) => [n.identifier, n.url]),
  );
  function render(node) {
    const children = (node.children || []).map(render);
    switch (node.type) {
      case 'text':
        return node.value.replaceAll('||', '');
      case 'inlineCode':
      case 'code':
        return node.value;
      case 'break':
        return '\n';
      case 'image':
      case 'imageReference':
        return node.alt || '';
      case 'link':
      case 'linkReference': {
        const label = children.join('');
        const url = node.url ?? links.get(node.identifier);
        return url && label !== url ? `${label}（${url}）` : label;
      }
      case 'root':
      case 'blockquote':
        return children.filter(Boolean).join('\n\n');
      case 'list':
        return children
          .map((item, i) => `${node.ordered ? (node.start ?? 1) + i + '.' : '•'} ${item}`)
          .join('\n');
      case 'tableRow':
        return children.join('　');
      case 'listItem':
      case 'table':
        return children.join('\n');
      default:
        return children.join('');
    }
  }
  return render(tree).trim();
}
