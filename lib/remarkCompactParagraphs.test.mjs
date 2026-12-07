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

function inlineItem(content, { start = false, end = false } = {}) {
  const classes = ['markdown-compact-list-item'];
  if (start) classes.push('markdown-compact-list-start');
  if (end) classes.push('markdown-compact-list-end');
  return `<li class="${classes.join(' ')}">${content}</li>`;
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

test('short bullets retain separate list elements while paragraph continuations join with spaces', () => {
  assert.equal(
    render('- **Overview**\n\n  Details here.\n\n- Next item\n\n  More details.'),
    `<ul>\n${inlineItem('\n<p><strong>Overview</strong> Details here.</p>\n', { start: true })}\n${inlineItem('\n<p>Next item More details.</p>\n', { end: true })}\n</ul>`
  );
  assert.equal(
    render('- First\n- Second'),
    `<ul>\n${inlineItem('First', { start: true })}\n${inlineItem('Second', { end: true })}\n</ul>`
  );
});

test('inline bulleted and numbered rows use original item lengths and end after a long item', () => {
  const long = '汉'.repeat(15);
  for (const [marker, tag] of [['-', 'ul'], ['1.', 'ol']]) {
    assert.equal(
      render(`${marker} First\n${marker} ${long}\n${marker} Third\n${marker} Fourth`),
      `<${tag}>\n${inlineItem('First', { start: true })}\n${inlineItem(long, { end: true })}\n${inlineItem('Third', { start: true })}\n${inlineItem('Fourth', { end: true })}\n</${tag}>`
    );
    for (const [text, joined] of [
      ['汉'.repeat(14), true],
      ['汉'.repeat(15), false],
      [Array(14).fill('word').join(' '), true],
      [Array(15).fill('word').join(' '), false],
      [`${'汉'.repeat(13)} English`, true],
      [`${'汉'.repeat(14)} English`, false],
    ]) {
      assert.equal(render(`${marker} ${text}\n${marker} Details`), joined
        ? `<${tag}>\n${inlineItem(text, { start: true })}\n${inlineItem('Details', { end: true })}\n</${tag}>`
        : `<${tag}>\n<li>${text}</li>\n<li>Details</li>\n</${tag}>`);
    }
  }
});

test('numbered lists retain native numbering and a non-default start across inline rows', () => {
  assert.equal(
    render('9. **First**\n10. [Second](https://example.com)\n11. `Third`'),
    `<ol start="9">\n${inlineItem('<strong>First</strong>', { start: true })}\n${inlineItem('<a href="https://example.com">Second</a>')}\n${inlineItem('<code>Third</code>', { end: true })}\n</ol>`
  );
  const long = '汉'.repeat(15);
  assert.equal(
    render(`9. First\n10. ${long}\n11. Third\n12. Fourth`),
    `<ol start="9">\n${inlineItem('First', { start: true })}\n${inlineItem(long, { end: true })}\n${inlineItem('Third', { start: true })}\n${inlineItem('Fourth', { end: true })}\n</ol>`
  );
});

test('inline bullets preserve links, emphasis, and code without adding text bullet characters', () => {
  const html = render('- **First**\n- [Second](https://example.com)\n- `Third`');
  assert.equal(
    html,
    `<ul>\n${inlineItem('<strong>First</strong>', { start: true })}\n${inlineItem('<a href="https://example.com">Second</a>')}\n${inlineItem('<code>Third</code>', { end: true })}\n</ul>`
  );
  assert.equal(html.match(/<li\b/g)?.length, 3);
  assert.equal(html.includes('•'), false);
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
    `<ul>\n${inlineItem('First', { start: true })}\n${inlineItem('<strong>Overview</strong>', { end: true })}\n</ul>\n<p>Details here.</p>`
  );
  const long = '汉'.repeat(15);
  assert.equal(render(`- ${long}\n\nDetails.`), `<ul>\n<li>${long}</li>\n</ul>\n<p>Details.</p>`);
});

test('list boundaries keep surrounding paragraphs separate in tight, loose, and quoted lists', () => {
  for (const marker of ['-', '*', '+', '1.']) {
    const tag = marker === '1.' ? 'ol' : 'ul';
    const indent = marker === '1.' ? '   ' : '  ';
    for (const source of [
      `Before.\n\n${marker} Short\n\nAfter.`,
      `Before.\n\n${marker} Short\n\n${indent}Continuation.\n\nAfter.`,
      `> Before.\n>\n> ${marker} Short\n>\n> After.`,
    ]) {
      const compact = render(source);
      assert.match(compact, new RegExp(`<p>Before\\.<\\/p>\\n<${tag}>`));
      assert.match(compact, new RegExp(`<\\/${tag}>\\n<p>After\\.<\\/p>`));
    }
  }
});

test('alarm checklist retains each bullet and keeps surrounding paragraphs separate', () => {
  const source = `优先查看：

- 最早出现的告警；
- 最底层的物理告警；
- 多条业务共同经过的节点和链路；
- 两端告警是否对应。

本例的因果关系大致是：`;
  assert.equal(
    render(source),
    `<p>优先查看：</p>\n<ul>\n${inlineItem('最早出现的告警；', { start: true })}\n${inlineItem('最底层的物理告警；')}\n${inlineItem('多条业务共同经过的节点和链路；')}\n${inlineItem('两端告警是否对应。', { end: true })}\n</ul>\n<p>本例的因果关系大致是：</p>`
  );
});

test('nested lists, task checkboxes, and blockquotes keep their structure', () => {
  const nested = render('- Parent\n  - **Child**\n\n    Details.\n\n  - Another child\n\nOutside.');
  assert.ok(nested.includes(inlineItem('\n<p><strong>Child</strong> Details.</p>\n', { start: true })));
  assert.ok(nested.includes(inlineItem('\n<p>Another child</p>\n', { end: true })));
  assert.match(nested, /<\/ul>\n<p>Outside\.<\/p>$/);
  assert.equal(
    render('- [x] Ready\n\n  Details.'),
    '<ul class="contains-task-list">\n<li class="task-list-item">\n<p><input type="checkbox" disabled="" checked=""/> Ready Details.</p>\n</li>\n</ul>'
  );
  const tasks = '- [x] First\n- [ ] Second\n- Third';
  assert.equal(render(tasks), render(tasks, false));
  const numberedTasks = '1. [x] First\n2. [ ] Second\n3. Third';
  assert.equal(render(numberedTasks), render(numberedTasks, false));
  assert.equal(render('> Overview\n>\n> Details.'), '<blockquote>\n<p>Overview Details.</p>\n</blockquote>');
});

test('nested numbered items compact within their list and keep parent continuations outside', () => {
  const html = render('1. Parent\n   1. Child one\n   2. Child two\n\n   Parent continuation.\n2. Next parent');
  assert.equal(html.match(/<ol\b/g)?.length, 2);
  assert.ok(html.includes(inlineItem('Child one', { start: true })));
  assert.ok(html.includes(inlineItem('Child two', { end: true })));
  assert.match(html, /<\/ol>\n<p>Parent continuation\.<\/p>/);
  assert.equal(html.match(/class="markdown-compact-list-item/g)?.length, 2);
});

test('a nested bullet cannot absorb a continuation belonging to its parent item', () => {
  for (const source of [
    '- Parent\n  - Child\n\n  Parent continuation.',
    '1. Parent\n   - Child\n\n   Parent continuation.',
  ]) {
    const html = render(source);
    assert.match(html, /<li>Child<\/li>\n<\/ul>\n<p>Parent continuation\.<\/p>/);
    assert.equal(html.match(/Parent continuation\./g)?.length, 1);
  }
});

test('paragraphs retain internal hard breaks when joining the following paragraph', () => {
  assert.equal(render('First  \nSecond\n\nDetails.'), '<p>First<br/>\nSecond Details.</p>');
});

test('headings, code, tables, and images keep their block structure', () => {
  for (const source of [
    'Overview\n\n## Heading',
    'Overview\n\n```js\nconst answer = 42;\n```',
    'Overview\n\n| Name | Value |\n| --- | --- |\n| A | B |',
    'Overview\n\n$$\nx = y\n$$',
    'Overview\n\n![Image](https://example.com/image.png)',
    '![Image](https://example.com/image.png)\n\nDetails.',
  ]) {
    assert.equal(render(source), render(source, false), source);
  }
});

test('disabling compact rendering preserves paragraph breaks and the source content', () => {
  for (const source of [
    '**Overview**\n\nDetails here.\n\n- Bullet\n\n  More details.',
    '**Overview**\n\nDetails here.\n\n1. First\n2. Second',
  ]) {
    const original = source;
    const normal = render(source, false);
    assert.match(normal, /<p><strong>Overview<\/strong><\/p>\n<p>Details here\.<\/p>/);
    assert.notEqual(render(source), normal);
    assert.equal(source, original);
    assert.equal(render(source, false), normal);
  }
});

test('recipe ingredients retain all six inline bullets while long numbered steps stay separate', () => {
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
  const ingredients = [
    '方便面 1包', '鸡蛋 1～2个', '火腿肠 1根', '青菜一小把，或包菜、胡萝卜丝',
    '生抽 1小勺、蚝油半小勺', '方便面调料粉少许，按口味加',
  ];
  assert.equal(
    compact.match(/<ul>[\s\S]*?<\/ul>/)?.[0],
    `<ul>\n${ingredients.map((item, index) => inlineItem(item, {
      start: index === 0, end: index === ingredients.length - 1,
    })).join('\n')}\n</ul>`
  );
  assert.equal(compact.match(/<ul>[\s\S]*?<\/ul>/)?.[0].match(/<li\b/g)?.length, 6);
  assert.equal(normal.match(/<ul>[\s\S]*?<\/ul>/)?.[0].match(/<li>/g)?.length, 6);
  assert.equal(compact.match(/<ol>[\s\S]*?<\/ol>/)?.[0], normal.match(/<ol>[\s\S]*?<\/ol>/)?.[0]);
  assert.match(compact, /<h3>食材<\/h3>/);
  assert.match(compact, /<h3>做法<\/h3>/);
});

test('repair checklist keeps all seven numbered items in a compact row', () => {
  const source = `1. 现场防护与施工协调；
2. 损坏范围确认；
3. 故障缆段处理；
4. 接续光缆和熔接；
5. 接头盒密封、盘留与固定；
6. 双向OTDR及全程损耗测试；
7. 标识和资料更新。`;
  const items = [
    '现场防护与施工协调；', '损坏范围确认；', '故障缆段处理；', '接续光缆和熔接；',
    '接头盒密封、盘留与固定；', '双向OTDR及全程损耗测试；', '标识和资料更新。',
  ];
  const html = render(source);
  assert.equal(
    html,
    `<ol>\n${items.map((item, index) => inlineItem(item, {
      start: index === 0, end: index === items.length - 1,
    })).join('\n')}\n</ol>`
  );
  assert.equal(html.match(/<li\b/g)?.length, 7);
});

test('short parent labels attach child lists for every ordered and unordered combination', () => {
  for (const [outerMarker, outerTag, indent] of [['-', 'ul', '  '], ['1.', 'ol', '   ']]) {
    for (const [innerMarker, innerTag] of [['-', 'ul'], ['1.', 'ol']]) {
      const source = `${outerMarker} **Parent**:\n${indent}${innerMarker} First\n${indent}${innerMarker} Second\n\nOutside.`;
      assert.equal(
        render(source),
        `<${outerTag}>\n<li class="markdown-compact-list-parent"><strong>Parent</strong>:\n<${innerTag} class="markdown-compact-sublist">\n${inlineItem('First', { start: true })}\n${inlineItem('Second', { end: true })}\n</${innerTag}>\n</li>\n</${outerTag}>\n<p>Outside.</p>`
      );
      assert.equal(render(source, false).includes('markdown-compact'), false);
    }
  }
});

test('nested parent labels use the same strict Chinese and English length threshold', () => {
  for (const [label, attaches] of [
    ['汉'.repeat(14), true], ['汉'.repeat(15), false],
    [Array(14).fill('word').join(' '), true], [Array(15).fill('word').join(' '), false],
    [`${'汉'.repeat(13)} English`, true], [`${'汉'.repeat(14)} English`, false],
  ]) {
    const html = render(`- ${label}\n  - First\n  - Second`);
    assert.equal(html.includes('class="markdown-compact-list-parent"'), attaches);
    assert.equal(html.includes('class="markdown-compact-sublist"'), attaches);
    assert.ok(html.includes(inlineItem('First', { start: true })));
    assert.ok(html.includes(inlineItem('Second', { end: true })));
  }
});

test('short parent labels can introduce a single long child without changing its content', () => {
  const long = '汉'.repeat(15);
  assert.equal(
    render(`- Parent\n  - ${long}`),
    `<ul>\n<li class="markdown-compact-list-parent">Parent\n<ul class="markdown-compact-sublist">\n<li>${long}</li>\n</ul>\n</li>\n</ul>`
  );
});

test('deeper mixed nesting preserves native list types, start numbers, and parent continuations', () => {
  const source = '- Root\n\n  3. Branch\n     - First\n     - Second\n\n     Branch continuation.\n\n  Root continuation.';
  const html = render(source);
  assert.equal(html.match(/class="markdown-compact-list-parent"/g)?.length, 2);
  assert.equal(html.match(/class="markdown-compact-sublist"/g)?.length, 2);
  assert.match(html, /<ol start="3" class="markdown-compact-sublist">/);
  assert.match(html, /<\/ul>\n<p>Branch continuation\.<\/p>/);
  assert.match(html, /<\/ol>\n<p>Root continuation\.<\/p>/);
  assert.equal(html.match(/<li\b/g)?.length, 4);
});

test('nested media, code, and task lists retain block boundaries', () => {
  for (const source of [
    '- Parent\n  - ![Image](https://example.com/image.png)',
    '- Parent\n  - > Child quote',
    '- Parent\n  - Child\n\n    ```js\n    const value = 1;\n    ```',
    '- Parent\n  - [x] First\n  - [ ] Second',
    '- [x] Parent\n  - Only child',
  ]) {
    assert.equal(render(source), render(source, false), source);
  }
});

test('chicken cooking instructions retain three parent groups with inline child lists', () => {
  const source = `*   **大鸡腿（琵琶腿/全腿，带骨）**：
    *   **温度**：180℃ - 200℃
    *   **时间**：20 - 25分钟。
    *   **操作**：烤12分钟左右时，拉出来翻个面，再烤剩下的时间。
*   **小鸡腿（鸡翅根）**：
    *   **温度**：180℃
    *   **时间**：15 - 18分钟。
    *   **操作**：中途（约8分钟时）翻面一次。
*   **去骨鸡腿肉（鸡腿排）**：
    *   **温度**：180℃ - 190℃
    *   **时间**：12 - 15分钟。
    *   **操作**：鸡皮朝下先烤8分钟，翻面（鸡皮朝上）再烤4-7分钟，这样鸡皮更脆。`;
  const html = render(source);
  assert.equal(html.match(/class="markdown-compact-list-parent"/g)?.length, 3);
  assert.equal(html.match(/<ul\b/g)?.length, 4);
  assert.equal(html.match(/class="markdown-compact-sublist"/g)?.length, 3);
  assert.equal(html.match(/class="markdown-compact-list-item\b/g)?.length, 9);
  assert.equal(html.match(/<li\b/g)?.length, 12);
  for (const name of ['大鸡腿（琵琶腿/全腿，带骨）', '小鸡腿（鸡翅根）', '去骨鸡腿肉（鸡腿排）']) {
    assert.ok(html.includes(`<li class="markdown-compact-list-parent"><strong>${name}</strong>：`));
  }
});

test('numbered nutrition guidance attaches bulleted details and keeps its later numbered paragraph separate', () => {
  const source = `2. **看营养成分表里的“碳水化合物”**：
   - 约4–6克/100克：基本没加糖
   - 超过10克/100克：加糖较多
3. **认准标签用语**（按国内标准）：
   - “无糖”：每100克糖不超过0.5克
   - “低糖”：每100克糖不超过5克
   - “0蔗糖”不等于无糖：可能加了其他糖，比如葡萄糖、果糖，也可能用了代糖
4. **“乳饮料”不算酸奶**：比如一些“酸酸乳”类产品，蛋白质低，糖却不少。`;
  const html = render(source);
  assert.match(html, /^<ol start="2">/);
  assert.equal(html.match(/class="markdown-compact-list-parent"/g)?.length, 2);
  assert.equal(html.match(/class="markdown-compact-sublist"/g)?.length, 2);
  assert.equal(html.match(/<li\b/g)?.length, 8);
  assert.match(html, /<li><strong>“乳饮料”不算酸奶<\/strong>/);
});
