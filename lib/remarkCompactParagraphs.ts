import type { ListItem, Nodes, Paragraph, Root } from 'mdast';
import type { Properties } from 'hast';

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

function markInlineItem(item: ListItem, startsRow: boolean, endsRow: boolean): void {
  const properties = (item.data?.hProperties ?? {}) as Properties;
  const existingClasses = properties.className;
  const classes = new Set(Array.isArray(existingClasses)
    ? existingClasses.map(String)
    : String(existingClasses ?? '').split(/\s+/).filter(Boolean));
  classes.add('markdown-compact-list-item');
  if (startsRow) classes.add('markdown-compact-list-start');
  if (endsRow) classes.add('markdown-compact-list-end');
  item.data = {
    ...item.data,
    hProperties: { ...properties, className: [...classes] },
  };
}

function joinParagraphs(current: Paragraph, next: Paragraph): void {
  current.children.push({ type: 'text', value: ' ' }, ...next.children);
}

function compactParagraphs(node: Nodes): void {
  if (!('children' in node)) return;

  if (node.type === 'list' && !node.ordered) {
    // Capture item lengths before compacting paragraphs inside each item.
    const joinsNext = node.children.map((item, index) => {
      const next = node.children[index + 1];
      return isPlainListItem(item) && isShortText(item)
        && isPlainListItem(next) && paragraphText(next) !== null;
    });
    node.children.forEach(compactParagraphs);
    node.children.forEach((item, index) => {
      const joinsPrevious = joinsNext[index - 1] === true;
      if (joinsPrevious || joinsNext[index]) {
        markInlineItem(item, !joinsPrevious, !joinsNext[index]);
      }
    });
    return;
  }

  // Work backwards so joins use each original paragraph's length.
  for (let index = node.children.length - 1; index >= 0; index--) {
    const current = node.children[index];
    const next = node.children[index + 1];
    const isShort = current.type === 'paragraph' && isShortText(current);
    compactParagraphs(current);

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
