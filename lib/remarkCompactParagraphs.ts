import type { ListItem, Nodes, Paragraph, Root } from 'mdast';

function paragraphText(node: Nodes): string | null {
  if (['image', 'imageReference', 'html'].includes(node.type)) {
    return null;
  }
  if (node.type === 'break') return ' ';

  if ('children' in node) {
    const parts = node.children.map(paragraphText);
    return parts.includes(null) ? null : parts.join(node.type === 'listItem' ? ' ' : '');
  }

  return 'value' in node ? node.value : '';
}

function isShortText(node: Nodes): boolean {
  const text = paragraphText(node);
  if (text === null) return false;

  const chineseCharacters = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ')
    .match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const length = chineseCharacters + words;
  return length > 0 && length < 15;
}

function isPlainListItem(node: Nodes | undefined): node is ListItem {
  return node?.type === 'listItem' && typeof node.checked !== 'boolean'
    && node.children.length > 0 && node.children.every((child) => child.type === 'paragraph');
}

function isShortBlock(node: Nodes): boolean {
  return (node.type === 'paragraph' || isPlainListItem(node)) && isShortText(node);
}

function joinParagraphs(current: Paragraph, next: Paragraph): void {
  current.children.push({ type: 'text', value: ' ' }, ...next.children);
}

function compactParagraphs(node: Nodes): void {
  if (!('children' in node)) return;

  // Work backwards so joins use the original paragraph or list item's length.
  for (let index = node.children.length - 1; index >= 0; index--) {
    const current = node.children[index];
    const next = node.children[index + 1];
    const isShort = isShortBlock(current);
    compactParagraphs(current);

    if (
      node.type === 'list' && !node.ordered && isShort
      && isPlainListItem(current) && isPlainListItem(next)
      && paragraphText(next) !== null
    ) {
      const currentParagraph = current.children[current.children.length - 1];
      const nextParagraph = next.children[0];
      if (currentParagraph.type === 'paragraph' && nextParagraph.type === 'paragraph') {
        joinParagraphs(currentParagraph, nextParagraph);
        current.children.push(...next.children.slice(1));
        node.children.splice(index + 1, 1);
      }
      continue;
    }

    if (
      isShort && current.type === 'paragraph' && next?.type === 'paragraph'
      && paragraphText(next) !== null
    ) {
      joinParagraphs(current, next);
      node.children.splice(index + 1, 1);
    }
  }
}

export default function remarkCompactParagraphs() {
  return (tree: Root): void => compactParagraphs(tree);
}
