import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  GENERIC_BLURB,
  buildMarkdown,
  editorialItemOk,
  parseStoredIssue,
  validateEditorial,
} from './weekly-sync.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

test('rejects the generic blurb and accepts a concrete Chinese blurb', () => {
  assert.equal(editorialItemOk({
    zhTitle: 'Astro 7.5',
    description: GENERIC_BLURB,
  }), false)
  assert.equal(editorialItemOk({
    zhTitle: 'Astro 7.5 发布了哪些变化',
    description: '这篇说明 Astro 7.5 的版本变化，适合想知道这次升级动了哪些能力的人。',
  }), true)
  assert.equal(editorialItemOk({
    zhTitle: 'The Most Impactful Cognitive Shifts in WCAG',
    description: '这篇还是英文标题，不应该通过标题校验，因为句子太长。',
  }), false)
})

test('stored weekly markdown keeps every link', () => {
  const file = resolve(root, 'weekly/496/前端周刊第496期.md')
  const issue = parseStoredIssue(readFileSync(file, 'utf8'), 496)
  const count = issue.categories.reduce((sum, category) => sum + category.items.length, 0)
  assert.equal(issue.issue, 496)
  assert.equal(count, 28)
  assert.match(issue.sourceUrl, /^https:\/\//)
  assert.equal(issue.categories[0].items[0].url, 'https://astro.build/blog/astro-750/')
})

test('markdown writer requires a real blurb for every link', () => {
  const issue = {
    issue: 1,
    sourceTitle: 'Frontend Weekly Digest #1 (1 January 2026)',
    sourceUrl: 'https://example.com/1',
    dateText: '1 January 2026',
    categories: [{
      section: '🧭 Web Dev',
      items: [{ title: 'Astro 7.5', url: 'https://astro.build/blog/astro-750/' }],
    }],
  }
  const editorial = {
    recommendation: '这一期主要在看 Astro 7.5 把内容站的构建流程又收紧了一步。',
    conclusion: '先看和当前项目有关的那几篇，再决定要不要跟进版本升级。',
    items: [{
      section: '🧭 Web Dev',
      url: 'https://astro.build/blog/astro-750/',
      zhTitle: 'Astro 7.5',
      description: '说明 Astro 7.5 这次版本更新改了哪些构建和内容能力。',
    }],
  }
  assert.equal(validateEditorial(issue, editorial), true)
  const markdown = buildMarkdown(issue, editorial)
  assert.ok(markdown.includes('[Astro 7.5](https://astro.build/blog/astro-750/)：说明 Astro 7.5'))
  assert.equal(markdown.includes(GENERIC_BLURB), false)
  assert.throws(() => buildMarkdown(issue, null), /推荐语或结语/)
})
