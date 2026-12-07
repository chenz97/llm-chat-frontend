import type { Nodes, Paragraph, Root } from 'mdast';

function paragraphText(node: Nodes): string | null {
  if (['image', 'imageReference', 'html'].includes(node.type)) {
    return null;
  }
  if (node.type === 'break') return ' ';

  if ('children' in node) {
    const parts = node.children.map(paragraphText);
    return parts.includes(null) ? null : parts.join('');
  }

  return 'value' in node ? node.value : '';
}

function isShortParagraph(paragraph: Paragraph): boolean {
  const text = paragraphText(paragraph);
  if (text === null) return false;

  const chineseCharacters = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ')
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const length = chineseCharacters + words;
  return length > 0 && length < 15;
}

function trailingParagraph(node: Nodes): Paragraph | undefined {
  if (node.type === 'paragraph') return node;
  if (node.type !== 'list' || node.ordered) return undefined;

  const lastItem = node.children[node.children.length - 1];
  if (lastItem?.children.length !== 1) return undefined;
  const lastChild = lastItem.children[0];
  return lastChild.type === 'paragraph' ? lastChild : undefined;
}

function compactParagraphs(node: Nodes): void {
  if (!('children' in node)) return;

  // Work backwards so each decision uses the original paragraph's length.
  for (let index = node.children.length - 1; index >= 0; index--) {
    const current = node.children[index];
    const next = node.children[index + 1];
    const paragraph = trailingParagraph(current);

    if (
      paragraph && next?.type === 'paragraph'
      && isShortParagraph(paragraph) && paragraphText(next) !== null
    ) {
      paragraph.children.push({ type: 'text', value: ' ' }, ...next.children);
      node.children.splice(index + 1, 1);
    }

    compactParagraphs(current);
  }
}

export default function remarkCompactParagraphs() {
  return (tree: Root): void => compactParagraphs(tree);
}
