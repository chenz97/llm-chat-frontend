import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkCompactParagraphs from './remarkCompactParagraphs.ts';

function render(content, compact = true) {
  return renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm, remarkMath, ...(compact ? [remarkCompactParagraphs] : [])],
  }, content));
}

test('compact rendering joins short Chinese paragraphs with exactly one space', () => {
  const short = '汉'.repeat(14);
  assert.equal(render(`${short}\n\n下一段。`), `<p>${short} 下一段。</p>`);
  const long = '汉'.repeat(15);
  assert.equal(render(`${long}\n\n下一段。`), `<p>${long}</p>\n<p>下一段。</p>`);
});

test('English words and mixed Chinese/English text share the strict 15-unit limit', () => {
  for (const [text, joined] of [
    [Array(14).fill('word').join(' '), true],
    [Array(15).fill('word').join(' '), false],
    [`${'汉'.repeat(13)} English`, true],
    [`${'汉'.repeat(14)} English`, false],
    [Array(14).fill("don't").join(' '), true],
  ]) {
    const htmlText = text.replaceAll("'", '&#x27;');
    assert.equal(render(`${text}\n\nDetails.`), joined
      ? `<p>${htmlText} Details.</p>` : `<p>${htmlText}</p>\n<p>Details.</p>`);
  }
});

test('length uses visible inline text while preserving formatting, code, links, and math', () => {
  assert.equal(
    render('**Overview**: [read more](https://example.com/a/very/long/path)\n\nUse *emphasis*, `code`, and $x$.'),
    '<p><strong>Overview</strong>: <a href="https://example.com/a/very/long/path">read more</a> Use <em>emphasis</em>, <code>code</code>, and <code class="language-math math-inline">x</code>.</p>'
  );
});

test('consecutive short paragraphs join based on each original paragraph length', () => {
  const middle = Array(14).fill('word').join(' ');
  const details = Array(15).fill('detail').join(' ');
  assert.equal(
    render(`Overview\n\n${middle}\n\n${details}\n\nConclusion.`),
    `<p>Overview ${middle} ${details}</p>\n<p>Conclusion.</p>`
  );
});

test('bullet continuations join inside their item and keep separate bullets', () => {
  assert.equal(
    render('- **Overview**\n\n  Details here.\n\n- Next item\n\n  More details.'),
    '<ul>\n<li>\n<p><strong>Overview</strong> Details here.</p>\n</li>\n<li>\n<p>Next item More details.</p>\n</li>\n</ul>'
  );
  assert.equal(render('- First\n- Second'), '<ul>\n<li>First</li>\n<li>Second</li>\n</ul>');
});

test('a short final bullet can join the following paragraph outside the list', () => {
  assert.equal(
    render('- First\n- **Overview**\n\nDetails here.'),
    '<ul>\n<li>First</li>\n<li><strong>Overview</strong> Details here.</li>\n</ul>'
  );
  const long = '汉'.repeat(15);
  assert.equal(render(`- ${long}\n\nDetails.`), `<ul>\n<li>${long}</li>\n</ul>\n<p>Details.</p>`);
});

test('nested lists, task checkboxes, and blockquotes keep their structure', () => {
  const nested = render('- Parent\n  - **Child**\n\n    Details.\n\nOutside.');
  assert.match(nested, /<li>\n<p><strong>Child<\/strong> Details\.<\/p>/);
  assert.match(nested, /<\/ul>\n<p>Outside\.<\/p>$/);
  assert.equal(
    render('- [x] Ready\n\n  Details.'),
    '<ul class="contains-task-list">\n<li class="task-list-item">\n<p><input type="checkbox" disabled="" checked=""/> Ready Details.</p>\n</li>\n</ul>'
  );
  assert.equal(render('> Overview\n>\n> Details.'), '<blockquote>\n<p>Overview Details.</p>\n</blockquote>');
});

test('paragraphs retain internal hard breaks when joining the following paragraph', () => {
  assert.equal(render('First  \nSecond\n\nDetails.'), '<p>First<br/>\nSecond Details.</p>');
});

test('headings, code, tables, images, and ordered list boundaries stay intact', () => {
  for (const source of [
    'Overview\n\n## Heading',
    'Overview\n\n```js\nconst answer = 42;\n```',
    'Overview\n\n| Name | Value |\n| --- | --- |\n| A | B |',
    'Overview\n\n$$\nx = y\n$$',
    'Overview\n\n![Image](https://example.com/image.png)',
    '![Image](https://example.com/image.png)\n\nDetails.',
    '1. First\n2. Second\n\nDetails.',
  ]) {
    assert.equal(render(source), render(source, false), source);
  }
});

test('disabling compact rendering preserves paragraph breaks and the source content', () => {
  const source = '**Overview**\n\nDetails here.\n\n- Bullet\n\n  More details.';
  const original = source;
  const normal = render(source, false);
  assert.match(normal, /<p><strong>Overview<\/strong><\/p>\n<p>Details here\.<\/p>/);
  assert.notEqual(render(source), normal);
  assert.equal(source, original);
  assert.equal(render(source, false), normal);
});
