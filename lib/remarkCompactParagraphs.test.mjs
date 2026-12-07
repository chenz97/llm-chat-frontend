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

test('short bullet items and their continuations join with one space', () => {
  assert.equal(
    render('- **Overview**\n\n  Details here.\n\n- Next item\n\n  More details.'),
    '<ul>\n<li>\n<p><strong>Overview</strong> Details here. Next item More details.</p>\n</li>\n</ul>'
  );
  assert.equal(render('- First\n- Second'), '<ul>\n<li>First Second</li>\n</ul>');
});

test('bullet joins use each original item length and stop after a long item', () => {
  const long = '汉'.repeat(15);
  assert.equal(
    render(`- First\n- ${long}\n- Third\n- Fourth`),
    `<ul>\n<li>First ${long}</li>\n<li>Third Fourth</li>\n</ul>`
  );
  for (const [text, joined] of [
    ['汉'.repeat(14), true],
    ['汉'.repeat(15), false],
    [Array(14).fill('word').join(' '), true],
    [Array(15).fill('word').join(' '), false],
    [`${'汉'.repeat(13)} English`, true],
    [`${'汉'.repeat(14)} English`, false],
  ]) {
    assert.equal(render(`- ${text}\n- Details`), joined
      ? `<ul>\n<li>${text} Details</li>\n</ul>`
      : `<ul>\n<li>${text}</li>\n<li>Details</li>\n</ul>`);
  }
});

test('loose bullets use the full original item length across paragraphs', () => {
  const first = Array(8).fill('first').join(' ');
  const second = Array(8).fill('second').join(' ');
  assert.equal(
    render(`- ${first}\n\n  ${second}\n\n- Next`),
    `<ul>\n<li>\n<p>${first} ${second}</p>\n</li>\n<li>\n<p>Next</p>\n</li>\n</ul>`
  );
});

test('a short final bullet leaves the following paragraph outside the list', () => {
  assert.equal(
    render('- First\n- **Overview**\n\nDetails here.'),
    '<ul>\n<li>First <strong>Overview</strong></li>\n</ul>\n<p>Details here.</p>'
  );
  const long = '汉'.repeat(15);
  assert.equal(render(`- ${long}\n\nDetails.`), `<ul>\n<li>${long}</li>\n</ul>\n<p>Details.</p>`);
});

test('list boundaries keep surrounding paragraphs separate in tight, loose, and quoted lists', () => {
  for (const marker of ['-', '*', '+']) {
    for (const source of [
      `Before.\n\n${marker} Short\n\nAfter.`,
      `Before.\n\n${marker} Short\n\n  Continuation.\n\nAfter.`,
      `> Before.\n>\n> ${marker} Short\n>\n> After.`,
    ]) {
      const compact = render(source);
      assert.match(compact, /<p>Before\.<\/p>\n<ul>/);
      assert.match(compact, /<\/ul>\n<p>After\.<\/p>/);
    }
  }
});

test('alarm checklist joins short bullets while keeping its introduction and conclusion separate', () => {
  const source = `优先查看：

- 最早出现的告警；
- 最底层的物理告警；
- 多条业务共同经过的节点和链路；
- 两端告警是否对应。

本例的因果关系大致是：`;
  assert.equal(
    render(source),
    '<p>优先查看：</p>\n<ul>\n<li>最早出现的告警； 最底层的物理告警； 多条业务共同经过的节点和链路； 两端告警是否对应。</li>\n</ul>\n<p>本例的因果关系大致是：</p>'
  );
});

test('nested lists, task checkboxes, and blockquotes keep their structure', () => {
  const nested = render('- Parent\n  - **Child**\n\n    Details.\n\n  - Another child\n\nOutside.');
  assert.match(nested, /<li>\n<p><strong>Child<\/strong> Details\. Another child<\/p>/);
  assert.match(nested, /<\/ul>\n<p>Outside\.<\/p>$/);
  assert.equal(
    render('- [x] Ready\n\n  Details.'),
    '<ul class="contains-task-list">\n<li class="task-list-item">\n<p><input type="checkbox" disabled="" checked=""/> Ready Details.</p>\n</li>\n</ul>'
  );
  const tasks = '- [x] First\n- [ ] Second\n- Third';
  assert.equal(render(tasks), render(tasks, false));
  assert.equal(render('> Overview\n>\n> Details.'), '<blockquote>\n<p>Overview Details.</p>\n</blockquote>');
});

test('a nested bullet cannot absorb a continuation belonging to its parent item', () => {
  for (const source of [
    '- Parent\n  - Child\n\n  Parent continuation.',
    '1. Parent\n   - Child\n\n   Parent continuation.',
  ]) {
    assert.equal(render(source), render(source, false));
  }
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

test('recipe ingredients form one compact bullet while headings and numbered steps stay separate', () => {
  const source = `**炒方便面，关键是面煮到七分熟、沥干后再炒，口感更筋道。**一人份十分钟左右就能做好。

### 食材
- 方便面 1包
- 鸡蛋 1～2个
- 火腿肠 1根
- 青菜一小把，或包菜、胡萝卜丝
- 生抽 1小勺、蚝油半小勺
- 方便面调料粉少许，按口味加

### 做法
1. **备菜、调汁**：火腿切片，蔬菜洗净切好。生抽、蚝油加1大勺水搅匀；喜欢辣的可以加点辣椒酱。
2. **煮面**：水开后放面饼，煮到刚散开、中心还有一点硬，通常约1分半～2分钟，捞出沥干。后面马上炒就不用过凉水。
3. **炒蛋**：锅里放少许油，鸡蛋打散下锅，炒成块后盛出。
4. **炒配菜**：用锅里余油炒香火腿，放蔬菜炒至基本熟。
5. **炒面**：放入面条、鸡蛋，倒入调好的料汁，用筷子配合锅铲翻拌约1分钟，炒到面条均匀上色、没有明显汤汁即可。尝一下，淡了再补少许调料粉。

**最容易失手的两点：**面别煮软，调料包别全倒--加了生抽和蚝油后通常已经够咸。炒时如果粘锅，沿锅边加1小勺水，再快速翻拌。`;
  const compact = render(source);
  const normal = render(source, false);
  assert.equal(
    compact.match(/<ul>[\s\S]*?<\/ul>/)?.[0],
    '<ul>\n<li>方便面 1包 鸡蛋 1～2个 火腿肠 1根 青菜一小把，或包菜、胡萝卜丝 生抽 1小勺、蚝油半小勺 方便面调料粉少许，按口味加</li>\n</ul>'
  );
  assert.equal(normal.match(/<ul>[\s\S]*?<\/ul>/)?.[0].match(/<li>/g)?.length, 6);
  assert.equal(compact.match(/<ol>[\s\S]*?<\/ol>/)?.[0], normal.match(/<ol>[\s\S]*?<\/ol>/)?.[0]);
  assert.match(compact, /<h3>食材<\/h3>/);
  assert.match(compact, /<h3>做法<\/h3>/);
});
