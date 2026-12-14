#!/usr/bin/env node
/**
 * 前端周看 · 周刊同步
 *
 * 数据源：Fresh Frontend Links / Frontend Weekly Digest (Medium RSS)
 * 生成：DeepSeek。标题和每条缩略简介都由模型根据目录写中文，不写空泛占位句。
 *
 * 默认只处理源站最新一期；设置 BACKFILL=true 时处理 RSS 中所有缺失期数。
 * 设置 REWRITE_GENERIC=true 时，重写仓库里仍是占位简介的已有期数。
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README_PATH = resolve(ROOT, 'README.md');
const WEEKLY_DIR = resolve(ROOT, 'weekly');
const RSS_URL = process.env.WEEKLY_RSS_URL || 'https://medium.com/feed/@frontender-ua';
const MODEL = process.env.WEEKLY_MODEL || 'deepseek-v4-flash';
const DEEPSEEK_BASE_URL = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const BACKFILL = process.env.BACKFILL === 'true';
const REWRITE_GENERIC = process.env.REWRITE_GENERIC === 'true';
const RSS_FILE = process.env.WEEKLY_RSS_FILE;
export const GENERIC_BLURB = '一篇值得关注的前端技术文章。';

const SECTION_MAP = new Map([
  ['web dev', '🧭 Web Dev'],
  ['web development', '🧭 Web Dev'],
  ['tools', '🛠 Tools'],
  ['tooling', '🛠 Tools'],
  ['performance', '⚡ Performance'],
  ['css', '🎨 CSS'],
  ['javascript', '💡 JavaScripts'],
  ['javascripts', '💡 JavaScripts'],
  ['react', '⚛️ React'],
  ['vue', '🟢 Vue'],
  ['angular', '🅰️ Angular'],
  ['demo', '✨ Demo'],
  ['demos', '✨ Demo'],
]);

function decodeEntities(value = '') {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    hellip: '…',
    laquo: '«',
    ldquo: '“',
    lsquo: '‘',
    lt: '<',
    mdash: '—',
    nbsp: ' ',
    ndash: '–',
    quot: '"',
    raquo: '»',
    rdquo: '”',
    rsquo: '’',
  };

  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (entity, name) => named[name.toLowerCase()] ?? entity);
}

function stripTags(value = '') {
  return decodeEntities(
    value
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

function normalizeSection(value = '') {
  const plain = stripTags(value)
    .replace(/[^\p{L}\p{N}+#.\s-]/gu, '')
    .trim()
    .toLowerCase();

  for (const [key, label] of SECTION_MAP) {
    if (plain === key || plain.startsWith(`${key} `)) return label;
  }

  return '';
}

function extractLinks(html) {
  const tokens = html.match(/<h[1-4][^>]*>[\s\S]*?<\/h[1-4]>|<a\s[^>]*>[\s\S]*?<\/a>/gi) || [];
  const categories = new Map();
  let currentSection = '🧭 Web Dev';

  for (const token of tokens) {
    if (/^<h[1-4]/i.test(token)) {
      const section = normalizeSection(token);
      if (section) currentSection = section;
      continue;
    }

    const hrefMatch = token.match(/href=(?:"([^"]+)"|'([^']+)')/i);
    const url = decodeEntities(hrefMatch?.[1] || hrefMatch?.[2] || '');
    const title = stripTags(token);

    if (!/^https?:\/\//i.test(url) || title.length < 4) continue;
    if (/medium\.com\/(?:@frontender-ua|m\/signin|tag\/)/i.test(url)) continue;
    if (/^(source|read more|open in app|fresh frontend links)$/i.test(title)) continue;

    if (!categories.has(currentSection)) categories.set(currentSection, []);
    const items = categories.get(currentSection);
    if (!items.some((item) => item.url === url)) items.push({ title, url });
  }

  return [...categories]
    .map(([section, items]) => ({ section, items }))
    .filter(({ items }) => items.length > 0);
}

function parseIssue(itemXml) {
  const title = stripTags(extractTag(itemXml, 'title'));
  const match = title.match(/Frontend Weekly Digest\s*#(\d+)\s*\(([^)]+)\)/i);
  if (!match) return null;

  const issue = Number(match[1]);
  const sourceUrl = extractTag(itemXml, 'link');
  const html = extractTag(itemXml, 'content:encoded') || extractTag(itemXml, 'description');
  const categories = extractLinks(html);

  if (!sourceUrl || categories.length === 0) {
    throw new Error(`第 ${issue} 期解析失败：缺少来源链接或文章目录`);
  }

  return {
    issue,
    sourceTitle: title,
    sourceUrl,
    dateText: match[2].trim(),
    categories,
  };
}

function parseRss(xml) {
  const items = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || [];
  return items
    .map(parseIssue)
    .filter(Boolean)
    .sort((a, b) => a.issue - b.issue);
}

async function fetchRss() {
  if (RSS_FILE) {
    console.log(`读取本地 RSS：${RSS_FILE}`);
    return readFileSync(resolve(ROOT, RSS_FILE), 'utf8');
  }

  console.log(`读取 RSS：${RSS_URL}`);
  const response = await fetch(RSS_URL, {
    headers: {
      Accept: 'application/rss+xml, application/xml, text/xml',
      'User-Agent': 'frontend-weekly-digest-cn/2.0 (+https://github.com/TUARAN/frontend-weekly-digest-cn)',
    },
    signal: AbortSignal.timeout(60_000),
  });

  if (!response.ok) throw new Error(`RSS 请求失败：HTTP ${response.status}`);
  return response.text();
}

function issuePath(issue) {
  return resolve(WEEKLY_DIR, String(issue), `前端周刊第${issue}期.md`);
}

function buildEditorialInput(issue) {
  return issue.categories.map(({ section, items }) => ({
    section,
    items: items.map(({ title, url }) => ({ title, url })),
  }));
}

function parseModelJson(content) {
  const cleaned = String(content || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('DeepSeek 返回里没有 JSON');
    return JSON.parse(match[0]);
  }
}

function hasCjk(value) {
  return /\p{Script=Han}/u.test(String(value || ''));
}

const BLURB_BAN = /值得关注|值得一看|值得阅读|一篇文章|需查看原文/;

export function editorialItemFailure(item) {
  const title = String(item?.zhTitle || '').trim();
  const description = String(item?.description || '').trim();
  if (!title || !description) return '空标题或简介';
  const banned = description.match(BLURB_BAN);
  if (banned) return `简介含有「${banned[0]}」`;
  if (description.length < 24 || description.length > 160) return `简介长度 ${description.length}`;
  if (!hasCjk(description)) return '简介没有中文';
  const englishWords = (title.match(/[A-Za-z]{2,}/g) || []).length;
  if (!hasCjk(title) && englishWords > 4) return '标题仍是英文长句';
  return '';
}

export function editorialItemOk(item) {
  return editorialItemFailure(item) === '';
}

export function alignEditorial(issue, editorial) {
  const source = issue.categories.flatMap((category) => category.items.map((item) => ({
    section: category.section,
    url: item.url,
  })));
  const items = Array.isArray(editorial?.items) ? editorial.items : [];
  if (items.length !== source.length) return editorial;
  return {
    ...editorial,
    items: items.map((item, index) => ({
      ...item,
      section: source[index].section,
      url: source[index].url,
    })),
  };
}

export function editorialFailureReason(issue, editorial) {
  const recommendation = String(editorial?.recommendation || '').trim();
  const conclusion = String(editorial?.conclusion || '').trim();
  if (!recommendation || !conclusion) return '缺少推荐语或结语';
  if (/值得关注|方便按主题阅读|已经按主题整理完毕/.test(`${recommendation}\n${conclusion}`)) return '推荐语或结语仍是空话';
  const urls = issue.categories.flatMap((category) => category.items.map((item) => item.url));
  const got = new Map((editorial?.items || []).filter((item) => item?.url).map((item) => [item.url, item]));
  if (got.size !== urls.length || urls.some((url) => !got.has(url))) {
    const missing = urls.find((url) => !got.has(url));
    return `条目对不上，模型 ${got.size} 条，原文 ${urls.length} 条，缺少 ${missing || '未知链接'}`;
  }
  for (const url of urls) {
    const reason = editorialItemFailure(got.get(url));
    if (reason) return `${reason}：${url}`;
  }
  return '';
}

export function validateEditorial(issue, editorial) {
  return editorialFailureReason(issue, editorial) === '';
}

function deepSeekKey() {
  const apiKey = String(process.env.DEEPSEEK_API_KEY || '').trim();
  return /^sk-[A-Za-z0-9]+$/.test(apiKey) ? apiKey : '';
}

async function requestEditorial(issue) {
  const apiKey = deepSeekKey();
  if (!apiKey) throw new Error('未提供可用的 DEEPSEEK_API_KEY');

  const system = [
    '你是一名中文前端技术周刊编辑。',
    '只根据输入的标题、分类和链接来写，不得声称读过正文，不得编造标题里没有的数字、引语、结论或版本细节。',
    '标题信息很少时，简介就停在标题已经说出的事实上。',
    '输出必须是严格 JSON，不要 Markdown 代码围栏。',
  ].join('\n');

  const user = JSON.stringify({
    task: [
      `整理“前端周刊第 ${issue.issue} 期${issue.dateText ? `（${issue.dateText}）` : ''}”。`,
      '每个条目给出中文标题 zhTitle 和一段缩略简介 description。',
      'zhTitle：句子型英文标题译成中文，保留产品名、规范名和版本号。已经很短的专名可以保留。标题和简介都不换行，标题里不要出现方括号。',
      'description：50到90个汉字，一句或两句，写清这篇文章在讲什么。不要每句都以「介绍」「探讨」「展示」开头。禁止「值得关注」「值得一看」「值得阅读」「一篇文章」「需查看原文」。',
      'recommendation：2到3段，220到420字，只概括目录里真实出现的主题。',
      'conclusion：1段，80到160字。',
      'items 必须与输入逐项对应，顺序、section、url 完全不变。',
    ],
    outputSchema: {
      recommendation: 'string',
      conclusion: 'string',
      items: [{ section: 'string', url: 'string', zhTitle: 'string', description: 'string' }],
    },
    source: buildEditorialInput(issue),
  });

  console.log(`调用 DeepSeek：${MODEL}，第 ${issue.issue} 期 ${issue.categories.reduce((sum, category) => sum + category.items.length, 0)} 篇`);
  const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.3,
      max_tokens: 8192,
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`DeepSeek 请求失败：HTTP ${response.status} ${detail}`);
  }

  const result = await response.json();
  return parseModelJson(result.choices?.[0]?.message?.content || '');
}

async function generateEditorial(issue) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const editorial = alignEditorial(issue, await requestEditorial(issue));
      const reason = editorialFailureReason(issue, editorial);
      if (!reason) return editorial;
      lastError = new Error(reason);
      console.warn(`第 ${issue.issue} 期编辑稿未通过校验，第 ${attempt} 次：${reason}`);
    } catch (error) {
      lastError = error;
      console.warn(`第 ${issue.issue} 期 DeepSeek 调用失败，第 ${attempt} 次：${error.message}`);
    }
  }
  console.warn(`第 ${issue.issue} 期没有拿到可用编辑稿：${lastError?.message || '未知错误'}`);
  return null;
}

function indexEditorialItems(editorial) {
  const map = new Map();
  for (const item of editorial?.items || []) {
    if (item?.url) map.set(item.url, item);
  }
  return map;
}

export function buildMarkdown(issue, editorial) {
  const translated = indexEditorialItems(editorial);
  const recommendation = editorial?.recommendation?.trim();
  const conclusion = editorial?.conclusion?.trim();
  if (!recommendation || !conclusion) throw new Error(`第 ${issue.issue} 期缺少推荐语或结语`);

  const sections = issue.categories.map(({ section, items }) => {
    const lines = items.map((item) => {
      const translatedItem = translated.get(item.url);
      const title = translatedItem?.zhTitle?.trim();
      const description = translatedItem?.description?.trim();
      if (!title || !description) throw new Error(`编辑稿缺少标题或简介：${item.url}`);
      return `* [${title}](${item.url})：${description}`;
    });
    return `### ${section}\n\n${lines.join('\n')}`;
  });

  return `> 📢 **宣言**：**每周整理国外前端社区值得阅读的文章，帮助你跟进技术变化，也为写作和探索新方向提供线索。**
>
> 项目地址：<https://github.com/TUARAN/frontend-weekly-digest-cn>
>
> 在线阅读：<https://frontendweekly.cn/>

![前端周刊封面](https://raw.githubusercontent.com/TUARAN/frontend-weekly-digest-cn/main/img/bannerv2.png)

---

💬 **推荐语**

${recommendation}

---

## 🗂 本期精选目录

${sections.join('\n\n')}

---

## 结语

${conclusion}

---

原刊：[${issue.sourceTitle}](${issue.sourceUrl})
`;
}

function formatChineseDate(dateText) {
  const months = {
    april: '4月',
    august: '8月',
    december: '12月',
    february: '2月',
    january: '1月',
    july: '7月',
    june: '6月',
    march: '3月',
    may: '5月',
    november: '11月',
    october: '10月',
    september: '9月',
  };
  const normalized = dateText.replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

  // Medium 偶尔会把跨月范围写成 “29 June 5 July 2026”，中间没有连字符。
  const crossMonth = normalized.match(
    /(\d{1,2})\s+([A-Za-z]+)\s*(?:-\s*)?(\d{1,2})\s+([A-Za-z]+)(?:\s+\d{4})?/,
  );
  if (crossMonth) {
    const startMonth = months[crossMonth[2].toLowerCase()];
    const endMonth = months[crossMonth[4].toLowerCase()];
    if (startMonth && endMonth) {
      return `${startMonth}${Number(crossMonth[1])}日–${endMonth}${Number(crossMonth[3])}日`;
    }
  }

  const range = normalized.match(/(\d{1,2})\s*(?:-\s*(\d{1,2})\s*)?([A-Za-z]+)(?:\s+\d{4})?/);
  if (!range) return dateText;

  const startDay = Number(range[1]);
  const endDay = Number(range[2] || range[1]);
  const month = months[range[3].toLowerCase()];
  if (!month) return dateText;

  return `${month}${startDay}日–${month}${endDay}日`;
}

function updateReadme(issue) {
  let readme = readFileSync(README_PATH, 'utf8');
  const entryPattern = new RegExp(`^- \\[第${issue.issue}期(?:（[^\\n]*?）)?\\]\\([^\\n]+\\)(?: ⭐ \\*\\*最新\\*\\*)?$`, 'm');
  if (entryPattern.test(readme)) return;

  readme = readme.replace(/ ⭐ \*\*最新\*\*/g, '');

  const marker = '### 2026年\n';
  if (!readme.includes(marker)) throw new Error('README 中未找到“### 2026年”');

  const date = formatChineseDate(issue.dateText);
  const entry = `\n- [第${issue.issue}期（${date}）](./weekly/${issue.issue}/前端周刊第${issue.issue}期.md) ⭐ **最新**\n`;
  readme = readme.replace(marker, `${marker}${entry}`);
  writeFileSync(README_PATH, readme);
}

function issueNeedsEditorial(issue) {
  const target = issuePath(issue.issue);
  if (!existsSync(target)) return true;
  return readFileSync(target, 'utf8').includes(GENERIC_BLURB);
}

export function parseStoredIssue(markdown, issueNumber) {
  const sourceMatch = markdown.match(/原刊：\[([^\]]+)\]\((https?:\/\/[^)]+)\)/);
  if (!sourceMatch) throw new Error(`第 ${issueNumber} 期缺少原刊链接`);
  const dateMatch = sourceMatch[1].match(/\(([^)]+)\)\s*$/);
  const categories = [...markdown.matchAll(/^###\s+(.+?)\n([\s\S]*?)(?=^###\s+|^##\s+|(?![\s\S]))/gm)].map((match) => ({
    section: match[1].trim(),
    items: [...match[2].matchAll(/^\*\s+\[([^\]]+)\]\((https?:\/\/[^)]+)\)：.*$/gm)].map((item) => ({
      title: item[1],
      url: item[2],
    })),
  })).filter((category) => category.items.length);
  if (!categories.length) throw new Error(`第 ${issueNumber} 期没有解析到目录`);
  return {
    issue: issueNumber,
    sourceTitle: sourceMatch[1],
    sourceUrl: sourceMatch[2],
    dateText: dateMatch?.[1] || '',
    categories,
  };
}

async function syncIssue(issue) {
  const target = issuePath(issue.issue);
  const existing = existsSync(target);
  if (existing && !readFileSync(target, 'utf8').includes(GENERIC_BLURB)) {
    console.log(`跳过第 ${issue.issue} 期：文件已存在`);
    return false;
  }

  console.log(existing ? `重写第 ${issue.issue} 期的空简介` : `生成第 ${issue.issue} 期：${issue.dateText}`);
  const editorial = await generateEditorial(issue);
  if (!editorial) throw new Error(`第 ${issue.issue} 期没有拿到 DeepSeek 编辑稿，未写入占位简介`);
  const markdown = buildMarkdown(issue, editorial);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, markdown);
  updateReadme(issue);
  console.log(`已写入 ${target}`);
  return true;
}

async function rewriteGenericFiles() {
  const files = readdirSync(WEEKLY_DIR, { recursive: true })
    .map((file) => join(WEEKLY_DIR, String(file)))
    .filter((file) => /前端周刊第\d+期\.md$/.test(file))
    .sort();
  let changed = 0;
  let failed = 0;

  for (const file of files) {
    const markdown = readFileSync(file, 'utf8');
    const issueNumber = Number(file.match(/第(\d+)期/)[1]);
    const onlyIssue = Number(process.env.ONLY_ISSUE || 0);
    const forceIssues = new Set(String(process.env.FORCE_ISSUES || '').split(',').map((item) => Number(item)).filter(Boolean));
    if (onlyIssue && issueNumber !== onlyIssue) continue;
    if (!markdown.includes(GENERIC_BLURB) && !forceIssues.has(issueNumber)) continue;
    try {
      const issue = parseStoredIssue(markdown, issueNumber);
      const editorial = await generateEditorial(issue);
      if (!editorial) throw new Error('没有拿到可用编辑稿');
      writeFileSync(file, buildMarkdown(issue, editorial));
      changed += 1;
      console.log(`已重写第 ${issueNumber} 期`);
    } catch (error) {
      failed += 1;
      console.warn(`第 ${issueNumber} 期未改：${error.message}`);
    }
  }

  console.log(`重写完成：${changed} 期，失败 ${failed} 期`);
  if (failed) process.exitCode = 1;
}

function isDirectExecution() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main() {
  if (REWRITE_GENERIC) {
    await rewriteGenericFiles();
    return;
  }

  const rss = await fetchRss();
  const issues = parseRss(rss);
  if (issues.length === 0) throw new Error('RSS 中没有识别到 Frontend Weekly Digest');

  const pending = issues.filter(issueNeedsEditorial);
  const selected = BACKFILL ? pending : pending.slice(-1);

  console.log(`RSS 含 ${issues.length} 期，待写 ${pending.length} 期，本次处理 ${selected.length} 期`);
  if (selected.length === 0) {
    console.log('没有新一期，正常结束');
    return;
  }

  for (const issue of selected) await syncIssue(issue);
}

if (isDirectExecution()) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
