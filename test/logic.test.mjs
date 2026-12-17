/* Pure logic of the Client half: line lookup, message format, sent-comment rule. */
import test from 'node:test'
import assert from 'node:assert/strict'

let definition
globalThis.window = { __ModuleLoader__: { load(value) { definition = value } } }
await import('../client.js')
const noop = () => {}
const react = { createElement: noop, Fragment: 'fragment', useCallback: f => f, useEffect: noop, useLayoutEffect: noop, useRef: value => ({ current: value }), useState: value => [value, noop] }
const plugin = definition.factory(name => name === 'react' ? react : undefined)
const {
  nextCommentIndex, locateSelection, formatComment, parseComment, summaryOf, rangeLabel, commentRule, elide,
  sessionFileAddress, searchableText, findSpan, normalize,
} = plugin.__test

const source = [
  '---',
  'title: Field notes',
  '---',
  '# Notes on the release checklist',                           // 4
  '',
  'We checked the **draft** against the list in the appendix.', // 6
  'The [full checklist](https://example.com/list?x=1) has 12 items,',
  'and every item is ticked.',                                  // 8
  '',
  '1. First note about the `backup` queue.',                  // 10
  '2. Second note about the schedule.',
  '',
  'We checked **the draft** against the list in the appendix.', // 13
  '',
  '我们核对了草稿和附录里的清单，并补上了缺的两项。',               // 15
].join('\n')

test('module shape', () => {
  assert.equal(definition.id, '@local/dsh-doc-comment')
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')
})

test('exact source selection', () => {
  assert.deepEqual(locateSelection(source, 'and every item is ticked.'), { start: 8, end: 8, approx: false })
  assert.deepEqual(locateSelection(source, '1. First note about the `backup` queue.\n2. Second note'), { start: 10, end: 11, approx: false })
})

test('rendered selection loses markup', () => {
  // Bold markers and the link destination are not in the rendered text.
  const rendered = 'draft against the list in the appendix. The full checklist has 12 items, and every item is ticked'
  assert.deepEqual(locateSelection(source, rendered, { rendered: true }), { start: 6, end: 8, approx: false })
  assert.deepEqual(locateSelection(source, '核对了草稿和附录里的清单', { rendered: true }), { start: 15, end: 15, approx: false })
})

test('repeated text: the preceding text decides, else the position hint', () => {
  // What the rendered view showed just before each occurrence.
  assert.deepEqual(locateSelection(source, 'We checked the draft against the list', { context: 'Notes on the release checklist\n', hint: 0.9, rendered: true }), { start: 6, end: 6, approx: false })
  assert.deepEqual(locateSelection(source, 'We checked the draft against the list', { context: 'Second note about the schedule.\n', hint: 0.1, rendered: true }), { start: 13, end: 13, approx: false })
  // Without a telling context the hint picks one and the answer is marked approximate.
  assert.deepEqual(locateSelection(source, 'We checked the draft against the list', { hint: 0.1 }), { start: 6, end: 6, approx: true })
  assert.deepEqual(locateSelection(source, 'We checked the draft against the list', { hint: 0.85 }), { start: 13, end: 13, approx: true })
  assert.equal(locateSelection(source, 'We checked the draft against the list').approx, true)
})

test('list numbers break the whole match; the ends still locate it', () => {
  const rendered = 'First note about the backup queue.\nSecond note about the schedule.'
  assert.deepEqual(locateSelection(source, rendered, { rendered: true }), { start: 10, end: 11, approx: true })
})

test('missing text', () => {
  assert.equal(locateSelection(source, 'not in the file at all'), null)
  assert.equal(locateSelection(source, '  '), null)
  assert.equal(locateSelection('', 'x'), null)
})

test('format and parse round trip', () => {
  const selected = 'a ```fenced``` word\nsecond line'
  const text = formatComment({ index: 2, path: '/w/notes.md', lines: { start: 6, end: 8, approx: true }, view: 'rendered', selected, comment: '改得更礼貌\n第二行' })
  assert.match(text, /^## Doc Comment 2\nFile: \/w\/notes\.md\nLines: 6-8 \(approximate\)\nSelected text \(from the rendered Markdown, markup not shown\):\n````text\n/)
  assert.deepEqual(parseComment(text), { index: 2, path: '/w/notes.md', lines: { start: 6, end: 8, approx: true }, selected, comment: '改得更礼貌\n第二行' })
  const whole = formatComment({ index: 1, path: '/w/a.md', lines: null, view: 'file', selected: '', comment: 'shorten' })
  assert.equal(whole, '## Doc Comment 1\nFile: /w/a.md\nComment:\nshorten')
  assert.deepEqual(parseComment(whole), { index: 1, path: '/w/a.md', lines: null, selected: '', comment: 'shorten' })
  const reference = formatComment({ index: 1, path: '/w/a.md', lines: { start: 3, end: 3, approx: false }, view: 'source', selected: 'x = 1', comment: '' })
  assert.deepEqual(parseComment(reference), { index: 1, path: '/w/a.md', lines: { start: 3, end: 3, approx: false }, selected: 'x = 1', comment: '' })
  assert.equal(parseComment('just a quote'), null)
})

test('numbering continues from the draft', () => {
  assert.equal(nextCommentIndex(''), 1)
  assert.equal(nextCommentIndex('hi\n\n> ## Doc Comment 1\n> File: /a\n\n> ## Doc Comment 4\n> File: /b'), 5)
})

test('summary and labels', () => {
  assert.equal(rangeLabel({ start: 3, end: 3, approx: false }), 'L3')
  assert.equal(rangeLabel({ start: 3, end: 9, approx: true }), '≈L3–9')
  assert.deepEqual(summaryOf('/w/notes.md', { start: 6, end: 8, approx: false }, 'some text', '改一下'), {
    label: 'notes.md L6–8', title: '/w/notes.md', detail: 'L6–8 · “some text”', body: '改一下',
  })
  assert.deepEqual(summaryOf('/w/notes.md', null, '', 'x'), { label: 'notes.md', title: '/w/notes.md', body: 'x' })
})

test('sent comment rule', () => {
  const quoted = text => text.split('\n').map(line => `> ${line}`).join('\n')
  const first = quoted(formatComment({ index: 1, path: '/w/a.md', lines: { start: 2, end: 3, approx: false }, view: 'source', selected: 'sel', comment: 'do it' }))
  const message = `please fix\n\n${first}\n\n> an ordinary quote\n\nthanks`
  const node = commentRule.match(message, 0)
  assert.equal(node.id, 'doc-comment')
  assert.equal(message.slice(node.start, node.end), first)
  assert.deepEqual(node.data, { index: 1, path: '/w/a.md', start: 2, end: 3, approx: false, selected: 'sel', comment: 'do it' })
  assert.equal(commentRule.match(message, node.end), undefined)
  assert.equal(commentRule.match('> an ordinary quote', 0), undefined)
})

test('long selections keep their ends', () => {
  const long = 'a'.repeat(5000) + 'b'.repeat(5000)
  const cut = elide(long)
  assert.ok(cut.length < 6000)
  assert.match(cut, /\[… 4500 characters omitted …\]/)
  assert.equal(elide('short'), 'short')
})

test('file address of a sent comment', () => {
  assert.equal(sessionFileAddress('session-1', '/w/my notes/a#1.md'), 'dsh-resource://file/session/session-1//w/my%20notes/a%231.md')
  assert.equal(sessionFileAddress('s', 'C:\\w\\a.md'), 'dsh-resource://file/session/s/C:/w/a.md')
  assert.equal(sessionFileAddress('s', './docs/a.md'), 'dsh-resource://file/session/s/docs/a.md')
})

test('sent text is found again in a rendered view', () => {
  // What the rendered document reads as: no markup, no list numbers, no link destinations.
  const view = normalize('Notes on the release checklist We checked the draft against the list in the appendix. '
    + 'The full checklist has 12 items, and every item is ticked. First note about the backup queue. '
    + 'Second note about the schedule. We checked the draft against the list in the appendix.', null).norm
  const at = text => view.indexOf(normalize(text, null).norm)
  // A selection made in the Code view carries markup the rendered text lacks.
  const linked = findSpan(view, 'The [full checklist](https://example.com/list?x=1) has 12 items,\nand every item', null)
  assert.deepEqual(linked, { from: at('The full checklist'), to: at('and every item') + 'andeveryitem'.length, repeats: 1 })
  const numbered = findSpan(view, '1. First note about the `backup` queue.\n2. Second note about the schedule.', null)
  assert.equal(numbered.from, at('First note about'))
  assert.equal(numbered.to, at('Second note about the schedule.') + 'secondnoteabouttheschedule'.length)
  // Repeats: the first without a hint, the nearest with one.
  const first = findSpan(view, 'We checked the draft against the list', null)
  const second = findSpan(view, 'We checked the draft against the list', 0.95)
  assert.equal(first.repeats, 2)
  assert.equal(first.from, at('We checked'))
  assert.ok(second.from > first.from)
  assert.equal(findSpan(view, 'nothing like this is in the view', null), null)
})

test('an elided selection is searched by its beginning', () => {
  const long = 'a'.repeat(5000) + 'b'.repeat(5000)
  assert.equal(searchableText(elide(long)), 'a'.repeat(4000))
  assert.equal(searchableText('short'), 'short')
})
