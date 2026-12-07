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
  if (node.type === 'paragraph' || isPlainListItem(node)) return isShortText(node);
  if (node.type !== 'list' || node.ordered) return false;

  const lastItem = node.children[node.children.length - 1];
  return isPlainListItem(lastItem) && isShortText(lastItem);
}

function trailingParagraph(node: Nodes): Paragraph | undefined {
  if (node.type === 'paragraph') return node;
  if (node.type !== 'list' || node.ordered) return undefined;

  const lastItem = node.children[node.children.length - 1];
  if (!isPlainListItem(lastItem)) return undefined;
  const lastChild = lastItem.children[lastItem.children.length - 1];
  return lastChild.type === 'paragraph' ? lastChild : undefined;
}

function joinParagraphs(current: Paragraph, next: Paragraph): void {
  current.children.push({ type: 'text', value: ' ' }, ...next.children);
}

function compactParagraphs(node: Nodes): void {
  if (!('children' in node)) return;

  // Work backwards so each decision uses the original paragraph's length.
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

    const paragraph = trailingParagraph(current);

    if (
      isShort && paragraph && next?.type === 'paragraph' && paragraphText(next) !== null
      && (current.type !== 'list' || node.type !== 'listItem')
    ) {
      joinParagraphs(paragraph, next);
      node.children.splice(index + 1, 1);
    }
  }
}

export default function remarkCompactParagraphs() {
  return (tree: Root): void => compactParagraphs(tree);
}
