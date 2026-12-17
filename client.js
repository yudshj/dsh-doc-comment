/*
 * Doc comment, Client half.
 *
 * A header button in the right Sidebar's document tab watches text selections
 * made in that tab's body (Markdown, Code, Plain text, and the CodeMirror
 * source view). A selection opens a popover for one comment; Enter or the
 * button inserts the file, line range, selected text, and comment into the
 * Session's composer as one atomic quote (`inputActions.insertQuote` with a
 * summary), the same card the diff review uses. Sent comments render as the
 * same compact card through a UserText rule.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-doc-comment',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React
    const h = React.createElement
    const NS = 'docComment'
    const HIGHLIGHT = 'dshdc-selection'

    const zh = {
      'action.label': '批注',
      'action.hint': '批注并添加到输入框：先选中文字，或直接点这里批注整个文件',
      'popover.title': '添加批注',
      'popover.placeholder': '想怎么改？',
      'popover.placeholder.file': '对整个文件的修改意见',
      'popover.hint': 'Enter 添加到输入框 · Shift+Enter 换行',
      'popover.add': '添加到输入框',
      'popover.addReference': '只引用，不写批注',
      'popover.close': '关闭',
      'popover.locating': '正在定位行号…',
      'popover.wholeFile': '整个文件',
      'notice.added': '已添加到输入框',
      'error.insert': '没能放进输入框：对话正在发送，或当前不可编辑。',
      'sent.selected': '选中内容',
      'sent.comment': '批注',
      'sent.jump': '点击跳到文件中的这个位置',
      'sent.jump.file': '点击打开这个文件',
    }
    const en = {
      'action.label': 'Comment',
      'action.hint': 'Comment and add to chat: select text first, or click to comment on the whole file',
      'popover.title': 'Add comment',
      'popover.placeholder': 'What should change?',
      'popover.placeholder.file': 'What should change in this file?',
      'popover.hint': 'Enter adds to chat · Shift+Enter for a new line',
      'popover.add': 'Add to chat',
      'popover.addReference': 'Quote without a comment',
      'popover.close': 'Close',
      'popover.locating': 'Finding lines…',
      'popover.wholeFile': 'Whole file',
      'notice.added': 'Added to chat',
      'error.insert': 'Could not add to the composer: a message is being sent, or the conversation cannot be edited.',
      'sent.selected': 'Selected text',
      'sent.comment': 'Comment',
      'sent.jump': 'Click to go to this place in the file',
      'sent.jump.file': 'Click to open this file',
    }

    // ── Pure helpers (exported as `__test`) ─────────────────────────────────

    /** Headings of comments already in a draft; a quote's lines carry a `> ` prefix there. */
    const HEADING_RE = /(?:^|\n)(?:> )?## Doc Comment (\d+)/g
    /** Longest selected text sent verbatim; a longer one keeps its ends. */
    const MAX_SELECTED = 6000
    const SIGNIFICANT = /[\p{L}\p{N}]/u

    /** @returns the number the next comment takes in this draft. */
    function nextCommentIndex(draft) {
      let max = 0
      for (const match of String(draft ?? '').matchAll(HEADING_RE)) max = Math.max(max, Number(match[1]))
      return max + 1
    }

    function fileName(path) {
      const text = String(path ?? '')
      const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
      return cut === -1 ? text : text.slice(cut + 1)
    }

    /** One display line of at most `max` characters. */
    function clip(text, max) {
      const line = String(text ?? '').replace(/\s+/g, ' ').trim()
      return line.length <= max ? line : `${line.slice(0, Math.max(1, max - 1))}…`
    }

    /** Keep the head and tail of a very long selection; the line range still names all of it. */
    function elide(text) {
      if (text.length <= MAX_SELECTED) return text
      const head = text.slice(0, 4000)
      const tail = text.slice(-1500)
      return `${head}\n[… ${text.length - head.length - tail.length} characters omitted …]\n${tail}`
    }

    function lineStartsOf(source) {
      const starts = [0]
      for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) starts.push(i + 1)
      return starts
    }

    /** @returns the 1-based line holding a source offset. */
    function lineAt(starts, offset) {
      let low = 0
      let high = starts.length - 1
      while (low < high) {
        const mid = (low + high + 1) >> 1
        if (starts[mid] <= offset) low = mid
        else high = mid - 1
      }
      return low + 1
    }

    function allIndexes(haystack, needle, limit = 200) {
      const found = []
      if (needle.length === 0) return found
      for (let at = haystack.indexOf(needle); at !== -1 && found.length < limit; at = haystack.indexOf(needle, at + 1)) found.push(at)
      return found
    }

    /** Source offsets the rendered Markdown never shows: link destinations, reference definitions, HTML tags. */
    function markdownMask(source) {
      const mask = new Uint8Array(source.length)
      const hide = (from, to) => { for (let i = from; i < to; i++) mask[i] = 1 }
      for (const match of source.matchAll(/\]\((?:[^()\n]|\([^()\n]*\))*\)/g)) hide(match.index + 1, match.index + match[0].length)
      for (const match of source.matchAll(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm)) hide(match.index, match.index + match[0].length)
      for (const match of source.matchAll(/<\/?[a-zA-Z][^<>\n]*>/g)) hide(match.index, match.index + match[0].length)
      return mask
    }

    /** Letters and digits only, lower-cased, with the source offset of each kept character. */
    function normalize(text, mask) {
      const chars = []
      const map = []
      for (let i = 0; i < text.length;) {
        const code = text.codePointAt(i)
        const size = code > 0xffff ? 2 : 1
        if (!(mask && mask[i])) {
          const char = String.fromCodePoint(code)
          if (SIGNIFICANT.test(char)) {
            const lower = char.toLowerCase()
            for (let k = 0; k < lower.length; k++) {
              chars.push(lower[k])
              map.push(i)
            }
          }
        }
        i += size
      }
      return { norm: chars.join(''), map }
    }

    function nearest(positions, total, hint) {
      if (hint === null || hint === undefined || positions.length === 1) return positions[0]
      const wanted = hint * total
      return positions.reduce((best, at) => Math.abs(at - wanted) < Math.abs(best - wanted) ? at : best)
    }

    /** Length of the common ending of two strings. */
    function commonSuffix(left, right) {
      let size = 0
      while (size < left.length && size < right.length && left[left.length - 1 - size] === right[right.length - 1 - size]) size++
      return size
    }

    /**
     * Choose among repeats of the selected text: the one preceded by what preceded the selection in the view,
     * else the one nearest the position hint.
     * @returns `{ at, sure }`; `sure` is false when the preceding text did not single one out.
     */
    function choose(positions, total, hint, score) {
      if (positions.length === 1) return { at: positions[0], sure: true }
      const scored = positions.map(at => ({ at, value: score(at) })).sort((a, b) => b.value - a.value)
      if (scored[0].value >= 8 && scored[0].value > scored[1].value) return { at: scored[0].at, sure: true }
      return { at: nearest(positions, total, hint), sure: false }
    }

    /**
     * Find the source lines of a selection.
     * @param source - the file's text.
     * @param selected - selected text, as the view showed it.
     * @param options - `context`: the view's text just before the selection and `hint`: where the selection
     *   starts in the view, 0 to 1, both to choose among repeats;
     *   `rendered`: the selection comes from rendered Markdown, so markup is absent from it.
     * @returns `{ start, end, approx }` with 1-based lines, or null when the text is not found.
     */
    function locateSelection(source, selected, options = {}) {
      const text = String(selected ?? '').replace(/\r\n?/g, '\n').trim()
      const file = String(source ?? '').replace(/\r\n?/g, '\n')
      if (text === '' || file === '') return null
      const hint = options.hint ?? null
      const context = normalize(String(options.context ?? ''), null).norm.slice(-80)
      const starts = lineStartsOf(file)
      const exact = allIndexes(file, text)
      if (exact.length > 0) {
        const { at, sure } = choose(exact, file.length, hint,
          from => commonSuffix(normalize(file.slice(Math.max(0, from - 320), from), null).norm, context))
        return { start: lineAt(starts, at), end: lineAt(starts, at + text.length - 1), approx: !sure }
      }
      const haystack = normalize(file, options.rendered ? markdownMask(file) : null)
      const needle = normalize(text, null).norm
      if (needle.length < 2) return null
      const before = from => commonSuffix(haystack.norm.slice(Math.max(0, from - 80), from), context)
      const hits = allIndexes(haystack.norm, needle)
      if (hits.length > 0) {
        const { at, sure } = choose(hits, haystack.norm.length, hint, before)
        return {
          start: lineAt(starts, haystack.map[at]),
          end: lineAt(starts, haystack.map[at + needle.length - 1]),
          approx: !sure,
        }
      }
      // Markup the mask does not know (math, list numbers) breaks the whole match; the two ends still locate it.
      const size = Math.min(24, needle.length)
      if (size < 6) return null
      const heads = allIndexes(haystack.norm, needle.slice(0, size))
      if (heads.length === 0) return null
      const { at } = choose(heads, haystack.norm.length, hint, before)
      const start = lineAt(starts, haystack.map[at])
      const tailAt = haystack.norm.indexOf(needle.slice(-size), at)
      const end = tailAt !== -1 && tailAt - at <= needle.length * 3 + 400
        ? lineAt(starts, haystack.map[tailAt + size - 1])
        : start + (text.match(/\n/g)?.length ?? 0)
      return { start, end: Math.max(start, Math.min(end, starts.length)), approx: true }
    }

    /** `L12`, `L12–15`, or `≈L12–15`; empty without lines. */
    function rangeLabel(lines) {
      if (!lines) return ''
      return `${lines.approx ? '≈' : ''}L${lines.start}${lines.end === lines.start ? '' : `–${lines.end}`}`
    }

    /** `dsh-resource://file/session/<id>/<path>`: the address the right Sidebar opens a Session's file by. */
    function sessionFileAddress(sessionId, path) {
      const encode = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
      const normalized = String(path).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      return `dsh-resource://file/session/${encode(String(sessionId))}/${normalized.split('/').map(encode).join('/')}`
    }

    /** The part of a sent selection a view can still show: an elided selection keeps only its beginning. */
    function searchableText(selected) {
      const cut = String(selected ?? '').search(/\n\[… \d+ characters omitted …\]\n/)
      return cut === -1 ? String(selected ?? '') : selected.slice(0, cut)
    }

    /**
     * Find a selection in normalized view text, by its whole text or else by its two ends.
     * @param norm - the view's text through {@link normalize}.
     * @param selected - the selected text as it was sent.
     * @param ratio - where the selection is expected, 0 to 1, to choose among repeats; null takes the first.
     * @returns `{ from, to, repeats }` in offsets of `norm` (`to` exclusive), or null when it is not there.
     */
    function findSpan(norm, selected, ratio) {
      // A selection made in the Code view carries what the rendered text never shows: link destinations and
      // tags, and at line starts the list, heading, and quote markers.
      const plain = selected.replace(/^[ \t]*(?:[-*+]|\d+[.)]|#{1,6}|>)[ \t]+/gm, '')
      for (const candidate of plain === selected ? [selected] : [selected, plain]) {
        const needle = normalize(candidate, markdownMask(candidate)).norm
        if (needle.length < 2) continue
        const hits = allIndexes(norm, needle)
        if (hits.length > 0) {
          const at = nearest(hits, norm.length, ratio)
          return { from: at, to: at + needle.length, repeats: hits.length }
        }
        const size = Math.min(24, needle.length)
        if (size < 6) continue
        const heads = allIndexes(norm, needle.slice(0, size))
        if (heads.length === 0) continue
        const at = nearest(heads, norm.length, ratio)
        const tailAt = norm.indexOf(needle.slice(-size), at)
        return { from: at, to: tailAt !== -1 && tailAt - at <= needle.length * 3 + 400 ? tailAt + size : at + size, repeats: heads.length }
      }
      return null
    }

    function fenceFor(text) {
      return '`'.repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), match => match[0].length + 1)))
    }

    /**
     * The text the model reads; the composer sends it as one Markdown blockquote.
     * @param input - `index`, `path`, `lines` or null, `view` (`rendered` | `source` | `other` | `file`), `selected`, `comment`.
     */
    function formatComment({ index, path, lines, view, selected, comment }) {
      const rows = [`## Doc Comment ${index}`, `File: ${path}`]
      if (lines) rows.push(`Lines: ${lines.start === lines.end ? lines.start : `${lines.start}-${lines.end}`}${lines.approx ? ' (approximate)' : ''}`)
      if (selected) {
        const fence = fenceFor(selected)
        rows.push(view === 'rendered' ? 'Selected text (from the rendered Markdown, markup not shown):' : view === 'source' ? 'Selected source:' : 'Selected text:')
        rows.push(`${fence}text`, selected, fence)
      }
      if (comment) rows.push('Comment:', comment)
      return rows.join('\n')
    }

    /** Read back what {@link formatComment} wrote; null for any other quote. */
    function parseComment(inner) {
      const rows = String(inner ?? '').split('\n')
      const head = /^## Doc Comment (\d+)$/.exec(rows[0] ?? '')
      const file = /^File: (.+)$/.exec(rows[1] ?? '')
      if (!head || !file) return null
      let at = 2
      let lines = null
      const range = /^Lines: (\d+)(?:-(\d+))?( \(approximate\))?$/.exec(rows[at] ?? '')
      if (range) {
        lines = { start: Number(range[1]), end: Number(range[2] ?? range[1]), approx: range[3] !== undefined }
        at++
      }
      let selected = ''
      if (/^Selected /.test(rows[at] ?? '')) {
        const fence = /^(`{3,})text$/.exec(rows[at + 1] ?? '')
        if (!fence) return null
        const close = rows.indexOf(fence[1], at + 2)
        if (close === -1) return null
        selected = rows.slice(at + 2, close).join('\n')
        at = close + 1
      }
      let comment = ''
      if (rows[at] === 'Comment:') comment = rows.slice(at + 1).join('\n')
      else if (at < rows.length) return null
      return { index: Number(head[1]), path: file[1], lines, selected, comment }
    }

    /** The composer card: file and range as the label, the comment as the body. */
    function summaryOf(path, lines, selected, comment) {
      const name = fileName(path)
      const range = rangeLabel(lines)
      const snippet = clip(selected, 80)
      const detail = [range, snippet === '' ? '' : `“${snippet}”`].filter(Boolean).join(' · ')
      return {
        label: range === '' ? name : `${name} ${range}`,
        title: path,
        ...(detail === '' ? {} : { detail }),
        body: comment !== '' ? comment : snippet === '' ? '' : `“${clip(selected, 40)}”`,
      }
    }

    /** Sent comments: a blockquote that starts with the comment heading becomes one `doc-comment` node. */
    const commentRule = {
      id: 'doc-comment',
      // Before the quote rule (-10), which offers the same range as a plain quote.
      order: -20,
      match(text, from) {
        for (const match of text.matchAll(/^ {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gmu)) {
          if (match.index < from) continue
          if (!/^ {0,3}> ?## Doc Comment \d+/.test(match[0])) continue
          const parsed = parseComment(match[0].replace(/\r\n?/gu, '\n').replace(/^ {0,3}>[ \t]?/gmu, ''))
          if (parsed === null) continue
          return {
            id: 'doc-comment',
            start: match.index,
            end: match.index + match[0].length,
            data: {
              index: parsed.index, path: parsed.path,
              start: parsed.lines?.start ?? 0, end: parsed.lines?.end ?? 0, approx: parsed.lines?.approx ?? false,
              selected: parsed.selected, comment: parsed.comment,
            },
          }
        }
        return undefined
      },
    }

    // ── DOM capture ─────────────────────────────────────────────────────────

    /** The document tab that holds an element of its header. */
    function frameOf(element) {
      return element?.closest?.('[data-textpreview-url]') ?? null
    }

    /** The 1-based source line of a node in the Plain text view or the Code view; null elsewhere. */
    function domLineOf(body, node) {
      const element = node.nodeType === 1 ? node : node.parentElement
      if (!element || !body.contains(element)) return null
      const plain = element.closest('[data-textpreview-line]')
      if (plain && body.contains(plain)) {
        const line = Number(plain.getAttribute('data-textpreview-line'))
        return line > 0 ? line : null
      }
      const content = element.closest('[data-code-block-content]')
      if (content && content.closest('[data-code-preview]')) {
        const row = element.closest('.line')
        if (!row) return null
        const index = Array.prototype.indexOf.call(content.querySelectorAll('pre .line'), row)
        return index >= 0 ? index + 1 : null
      }
      return null
    }

    /** The CodeMirror source view keeps only visible lines in the DOM; its state has the whole selection. */
    function codeMirrorSelection(body, domText) {
      try {
        const content = body.querySelector('.cm-content')
        if (!content) return null
        const tile = content.cmView ?? content.cmTile
        const view = tile?.view ?? tile?.rootView?.view ?? tile?.root?.view
        const state = view?.state
        const main = state?.selection?.main
        if (!main || main.empty) return null
        const text = state.sliceDoc(main.from, main.to)
        // The editor's selection must be the one on screen, not an earlier one.
        const probe = domText.replace(/\s+/g, ' ').trim().slice(0, 120)
        if (probe === '' || !text.replace(/\s+/g, ' ').includes(probe)) return null
        return { text, start: state.doc.lineAt(main.from).number, end: state.doc.lineAt(main.to).number }
      } catch (_error) {
        return null
      }
    }

    /**
     * Read the selection inside one document tab.
     * @returns the selected text, its view kind, a retained range, and lines when the DOM names them; null without a usable selection.
     */
    function captureSelection(frame) {
      const body = frame.querySelector('[data-textpreview-body]')
      if (!body) return null
      const selection = body.ownerDocument.getSelection()
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
      const range = selection.getRangeAt(0)
      if (!body.contains(range.commonAncestorContainer)) return null
      const raw = selection.toString().replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
      if (raw.trim() === '') return null
      const renderer = frame.getAttribute('data-document-preview') ?? ''
      const view = renderer.endsWith('/markdown') ? 'rendered'
        : renderer.endsWith('/code') || renderer.endsWith('/text') ? 'source' : 'other'
      let text = view === 'source' ? raw.replace(/^\n+/, '').replace(/\s+$/, '') : raw.trim()
      let lines = null
      if (view === 'source') {
        const editor = codeMirrorSelection(body, raw)
        if (editor) {
          const trimmed = editor.text.replace(/\s+$/, '')
          const lead = /^\n*/.exec(trimmed)[0].length
          text = trimmed.slice(lead)
          lines = { start: editor.start + lead, end: editor.start + lead + (text.match(/\n/g)?.length ?? 0), approx: false }
        } else {
          const first = domLineOf(body, range.startContainer)
          if (first !== null) {
            const start = first + /^\n*/.exec(raw)[0].length
            lines = { start, end: start + (text.match(/\n/g)?.length ?? 0), approx: false }
          }
        }
      }
      let hint = null
      let context = ''
      try {
        const before = body.ownerDocument.createRange()
        before.selectNodeContents(body)
        before.setEnd(range.startContainer, range.startOffset)
        const preceding = before.toString()
        const total = body.textContent.length
        if (total > 0) hint = Math.min(1, preceding.length / total)
        context = preceding.slice(-240)
      } catch (_error) {
        hint = null
      }
      const signature = `${text.length}:${hint}:${text.slice(0, 64)}`
      return { kind: 'selection', text, view, range: range.cloneRange(), lines, hint, context, signature }
    }

    /**
     * Find sent text in a rendered document.
     * @param body - the document tab's body.
     * @param selected - the selected text as it was sent.
     * @param ratio - expected position, 0 to 1, among repeats.
     * @returns `{ range, repeats }`, or null while the body does not hold the text.
     */
    function rangeInDom(body, selected, ratio) {
      const doc = body.ownerDocument
      const walker = doc.createTreeWalker(body, 4)
      const chars = []
      const nodes = []
      const offsets = []
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const piece = normalize(node.data, null)
        for (let i = 0; i < piece.norm.length; i++) {
          chars.push(piece.norm[i])
          nodes.push(node)
          offsets.push(piece.map[i])
        }
      }
      const span = findSpan(chars.join(''), selected, ratio)
      if (span === null) return null
      const last = span.to - 1
      const range = doc.createRange()
      range.setStart(nodes[span.from], offsets[span.from])
      range.setEnd(nodes[last], offsets[last] + (nodes[last].data.codePointAt(offsets[last]) > 0xffff ? 2 : 1))
      return { range, repeats: span.repeats }
    }

    /** Scroll the nearest scrolling ancestor so a range's first line sits in the upper third of it. */
    function scrollToRange(range) {
      const view = range.startContainer.ownerDocument.defaultView
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect()
      for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
        const overflow = view.getComputedStyle(element).overflowY
        if ((overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight + 1) {
          const box = element.getBoundingClientRect()
          element.scrollTop += rect.top - box.top - Math.min(140, element.clientHeight / 3)
          return
        }
      }
      range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    }

    /** The visible part of the page: fixed boxes are laid out in the layout viewport, and an on-screen keyboard shrinks only the visual one. */
    function boundsOf(doc) {
      const visual = doc.defaultView.visualViewport
      if (visual) return { left: visual.offsetLeft, top: visual.offsetTop, right: visual.offsetLeft + visual.width, bottom: visual.offsetTop + visual.height }
      return { left: 0, top: 0, right: doc.documentElement.clientWidth, bottom: doc.documentElement.clientHeight }
    }

    /** The line boxes a range covers. */
    function rectsOf(range) {
      return range ? Array.from(range.getClientRects()).filter(rect => rect.width > 0 || rect.height > 0) : []
    }

    // ── Icons ───────────────────────────────────────────────────────────────

    function CommentIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M4.5 2.75h7A2.25 2.25 0 0 1 13.75 5v4.5a2.25 2.25 0 0 1-2.25 2.25H8.4l-2.6 2.1a.4.4 0 0 1-.65-.31v-1.79H4.5A2.25 2.25 0 0 1 2.25 9.5V5A2.25 2.25 0 0 1 4.5 2.75Z',
          stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M5.25 6h5.5M5.25 8.5h3.5', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }))
    }

    function ArrowRightIcon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 8h9.5M8.5 4l4 4-4 4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function CloseIcon() {
      return h('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 3l6 6M9 3l-6 6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
    }

    // ── Styles ──────────────────────────────────────────────────────────────

    const SURFACE = [
      'background: var(--dsw-alias-bg-layer-1);',
      'color: var(--dsw-alias-label-primary);',
      'box-shadow: var(--dsw-elevation-panel, 0 0 0 0.5px var(--dsw-alias-border-l2), 0 8px 28px rgb(0 0 0 / 18%));',
      'border-radius: var(--dsw-radius-lg, 12px);',
      'font-family: var(--dsw-font-family, inherit);',
      'font-size: 13px;',
      'line-height: 18px;',
      '-webkit-app-region: no-drag;',
    ].join('')
    const HOVER = 'var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent))'
    const ACCENT = 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))'
    const CSS_TEXT = `
.dshdc-tool { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; margin-inline-end: 2px; padding: 6px; color: var(--dsw-alias-label-secondary); line-height: 1; background: transparent; border: none; border-radius: var(--dsw-radius-sm, 6px); cursor: pointer; }
.dshdc-tool svg { width: 15px; height: 15px; }
.dshdc-tool[aria-expanded='true'], .dshdc-tool:focus-visible { color: var(--dsw-alias-label-primary); background: ${HOVER}; }
@media (hover: hover) { .dshdc-tool:hover { color: var(--dsw-alias-label-primary); background: ${HOVER}; } }
.dshdc-pop { position: fixed; z-index: 100; box-sizing: border-box; display: flex; flex-direction: column; gap: 8px; width: min(340px, calc(100vw - 16px)); padding: 10px 12px 12px; ${SURFACE} }
.dshdc-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dshdc-name { flex: 0 1 auto; min-width: 0; overflow: hidden; color: ${ACCENT}; white-space: nowrap; text-overflow: ellipsis; }
.dshdc-range { flex: 1 0 auto; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dshdc-close { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; color: var(--dsw-alias-label-secondary); background: transparent; border: none; border-radius: var(--dsw-radius-sm, 6px); cursor: pointer; }
.dshdc-close:focus-visible { background: ${HOVER}; }
@media (hover: hover) { .dshdc-close:hover { color: var(--dsw-alias-label-primary); background: ${HOVER}; } }
.dshdc-snippet { display: -webkit-box; max-height: 54px; margin: 0; padding-inline-start: 8px; overflow: hidden; color: var(--dsw-alias-label-secondary); border-inline-start: 2px solid var(--dsw-alias-border-l2); overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
.dshdc-input { box-sizing: border-box; width: 100%; min-height: 58px; max-height: 180px; padding: 6px 8px; color: inherit; font: inherit; background: var(--dsw-alias-bg-base); border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); outline: none; resize: none; field-sizing: content; }
.dshdc-input:focus { border-color: ${ACCENT}; }
.dshdc-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.7; }
.dshdc-error { color: var(--dsw-alias-state-error-primary); }
.dshdc-foot { display: flex; align-items: center; gap: 8px; }
.dshdc-hint { flex: 1 1 auto; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.dshdc-add { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; color: #fff; background: ${ACCENT}; border: none; border-radius: 50%; cursor: pointer; }
.dshdc-add:disabled { opacity: 0.4; cursor: default; }
.dshdc-add:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
@media (hover: hover) { .dshdc-add:hover:not(:disabled) { filter: brightness(1.08); } }
.dshdc-pill { position: fixed; z-index: 100; display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 12px; border: none; cursor: pointer; user-select: none; touch-action: manipulation; -webkit-tap-highlight-color: transparent; ${SURFACE} border-radius: 999px; }
.dshdc-pill:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
@media (hover: hover) { .dshdc-pill:hover { color: ${ACCENT}; } }
.dshdc-note { position: fixed; z-index: 100; padding: 6px 12px; pointer-events: none; ${SURFACE} border-radius: 999px; }
@media (pointer: coarse) {
  .dshdc-pill { min-height: 40px; padding: 0 16px; font-size: 15px; }
  .dshdc-input { font-size: 16px; line-height: 22px; }
  .dshdc-add { width: 36px; height: 36px; }
  .dshdc-close { width: 32px; height: 32px; }
}
.dshdc-chip { display: inline-flex; align-items: baseline; gap: 4px; box-sizing: border-box; max-width: min(80%, 320px); color: ${ACCENT}; vertical-align: baseline; cursor: pointer; }
.dshdc-chip > svg { flex: none; align-self: center; }
.dshdc-chip:focus-visible { outline: 1.5px solid ${ACCENT}; outline-offset: 2px; border-radius: 4px; }
.dshdc-chip-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dshdc-chip-body { color: var(--dsw-alias-label-secondary); }
.dshdc-card { position: fixed; cursor: auto; user-select: text; inset: auto; box-sizing: border-box; width: max-content; max-width: min(420px, calc(100vw - 16px)); max-height: min(360px, calc(100vh - 16px)); margin: 0; padding: 8px 10px; overflow: auto; border: 0; text-align: start; white-space: normal; ${SURFACE} }
.dshdc-card:popover-open { display: flex; flex-direction: column; gap: 4px; }
@supports not selector(:popover-open) { .dshdc-card { display: none; } }
.dshdc-card-path { color: ${ACCENT}; overflow-wrap: anywhere; }
.dshdc-card-meta { color: var(--dsw-alias-label-secondary); }
.dshdc-card-quote { padding-inline-start: 8px; color: var(--dsw-alias-label-secondary); border-inline-start: 2px solid var(--dsw-alias-border-l2); white-space: pre-wrap; overflow-wrap: anywhere; }
.dshdc-card-body { white-space: pre-wrap; overflow-wrap: anywhere; }
.dshdc-card-hint { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
`

    // ── Header button and popover ───────────────────────────────────────────

    /**
     * @param services - `remote`: the Client Remote once available, read when a view does not name source lines.
     * @returns the `sidebar.right.tab.document.actions` entry.
     */
    function createAction(services) {
      /** Read the whole file page by page; a later page's failure keeps the pages before it. */
      async function readSource(sessionId, path, signal) {
        const remote = services.remote
        if (!remote) return null
        const parts = []
        let offset = 1
        for (let page = 0; page < 400; page++) {
          const result = await remote.workspaceFiles.read(sessionId, path, { offset }, signal)
          if (signal.aborted) return null
          if (!result || !result.ok) break
          const value = result.value
          if (value.lines > 0) parts.push(value.text)
          if (value.eof || !(value.lines > 0)) break
          offset = value.offset + value.lines
        }
        return parts.length === 0 ? null : parts.join('\n')
      }

      return function DocCommentAction({ absolutePath, sessionId, inputActions, useInput, useDocumentPortal, t }) {
        const Portal = useDocumentPortal()
        const buttonRef = useRef(null)
        const popRef = useRef(null)
        const inputRef = useRef(null)
        const anchorRef = useRef(null)
        const serial = useRef(0)
        const abortRef = useRef(null)
        const handledRef = useRef('')
        const busyRef = useRef(false)
        const [target, setTarget] = useState(null)
        const [comment, setComment] = useState('')
        const [error, setError] = useState('')
        const [busy, setBusy] = useState(false)
        const [tint, setTint] = useState('')
        // A selection made without a mouse (touch handles, pen, keyboard) waits behind a small button.
        const [pill, setPill] = useState(null)
        const [notice, setNotice] = useState(null)
        // The text a sent comment's card jumped to, marked for a moment.
        const [flash, setFlash] = useState(null)
        const flashTimer = useRef(undefined)
        const pillRef = useRef(null)
        const pressRef = useRef(null)
        const noticeTimer = useRef(undefined)
        const index = useInput(state => nextCommentIndex(state.draft))
        const live = useRef({})
        live.current = { target, comment, index, absolutePath, sessionId, pill }

        const readTint = useCallback(() => {
          const button = buttonRef.current
          if (!button) return
          // The accent of links and of the composer's send button; the brand token is near black in some themes.
          const computed = button.ownerDocument.defaultView.getComputedStyle(button)
          setTint(computed.getPropertyValue('--dsw-alias-state-business-primary').trim() || computed.getPropertyValue('--dsw-alias-brand-primary').trim())
        }, [])

        const open = useCallback((capture) => {
          abortRef.current?.abort()
          const id = ++serial.current
          const next = { ...capture, id, locating: false, pending: null }
          if (next.kind === 'selection' && next.lines === null && next.view !== 'other' && services.remote) {
            const controller = new AbortController()
            abortRef.current = controller
            const now = live.current
            next.locating = true
            next.pending = readSource(now.sessionId, now.absolutePath, controller.signal)
              .then(source => source === null ? null : locateSelection(source, next.text, { hint: next.hint, context: next.context, rendered: next.view === 'rendered' }))
              .catch(() => null)
            void next.pending.then((lines) => {
              setTarget(current => current !== null && current.id === id ? { ...current, lines, locating: false } : current)
            })
          }
          handledRef.current = next.signature ?? ''
          anchorRef.current = null
          busyRef.current = false
          readTint()
          setBusy(false)
          setComment('')
          setError('')
          setPill(null)
          setTarget(next)
        }, [readTint])

        const close = useCallback((restoreSelection) => {
          const current = live.current.target
          abortRef.current?.abort()
          if (restoreSelection && current?.range) {
            try {
              const selection = current.range.startContainer.ownerDocument.getSelection()
              selection.removeAllRanges()
              selection.addRange(current.range)
            } catch (_error) {
              // The document was re-rendered; there is nothing left to select.
            }
          }
          if (restoreSelection && current?.kind === 'file') buttonRef.current?.focus({ preventScroll: true })
          busyRef.current = false
          setBusy(false)
          setComment('')
          setError('')
          setTarget(null)
        }, [])

        const submit = useCallback(async () => {
          const current = live.current.target
          if (current === null || busyRef.current) return
          const body = live.current.comment.trim()
          if (current.kind === 'file' && body === '') return
          let lines = current.lines
          if (current.locating && current.pending) {
            busyRef.current = true
            setBusy(true)
            lines = await Promise.race([current.pending, new Promise((resolve) => { setTimeout(() => { resolve(null) }, 1500) })])
            busyRef.current = false
            if (live.current.target?.id !== current.id) return
          }
          const now = live.current
          const text = formatComment({
            index: now.index, path: now.absolutePath, lines, view: current.view, selected: elide(current.text), comment: body,
          })
          let inserted = false
          try {
            inserted = inputActions.insertQuote(text, summaryOf(now.absolutePath, lines, current.text, body)) === true
          } catch (_error) {
            inserted = false
          }
          if (!inserted) {
            setBusy(false)
            setError(t('error.insert'))
            inputRef.current?.focus({ preventScroll: true })
            return
          }
          // A phone shows the document over the conversation, so the card's arrival is said here too.
          const rect = popRef.current?.getBoundingClientRect()
          if (rect) {
            clearTimeout(noticeTimer.current)
            setNotice({ id: ++serial.current, left: rect.left, top: rect.top })
            noticeTimer.current = setTimeout(() => { setNotice(null) }, 1600)
          }
          close(false)
        }, [inputActions, close, t])
        useEffect(() => () => { clearTimeout(noticeTimer.current) }, [])

        // A mouse selection finished inside this tab's body opens the popover; a press elsewhere dismisses an empty one.
        useEffect(() => {
          const doc = buttonRef.current?.ownerDocument
          if (!doc) return undefined
          let mounted = true
          let settle
          const inside = node => popRef.current?.contains(node) === true || buttonRef.current?.contains(node) === true
            || pillRef.current?.contains(node) === true
          const byMouse = event => event.pointerType !== 'touch' && event.pointerType !== 'pen'
          // A drag that began in this tab may be released anywhere, so the press decides.
          let pressed = false
          let dragging = false
          const onPointerUp = (event) => {
            if (!byMouse(event)) return
            const began = pressed
            pressed = false
            dragging = false
            if (event.button !== 0 || !began || inside(event.target)) return
            const frame = frameOf(buttonRef.current)
            if (!frame) return
            const x = event.clientX
            setTimeout(() => {
              if (!mounted) return
              const now = live.current
              if (now.target !== null && now.comment.trim() !== '') return
              const capture = captureSelection(frame)
              // One popover per selection: a click that leaves the selection in place does not reopen it.
              if (capture === null || capture.signature === handledRef.current) return
              open({ ...capture, x })
            }, 0)
          }
          const onPointerCancel = (event) => {
            if (!byMouse(event)) return
            pressed = false
            dragging = false
          }
          const onPointerDown = (event) => {
            const within = inside(event.target)
            if (byMouse(event)) {
              dragging = event.button === 0
              pressed = dragging && !within && frameOf(buttonRef.current)?.contains(event.target) === true
            }
            const now = live.current
            if (now.target === null || within || now.comment.trim() !== '') return
            // Shift-click extends a selection, so the document gets its selection back first.
            close(event.shiftKey)
          }
          // A long press, selection handles, a pen, and the keyboard end a selection without a release this
          // page sees, and the reader may still be adjusting it: once it holds still, a button offers the
          // comment and leaves the selection and the focus where they are.
          const onSelectionChange = () => {
            const selection = doc.getSelection()
            if (live.current.target === null && (!selection || selection.isCollapsed)) handledRef.current = ''
            clearTimeout(settle)
            settle = setTimeout(() => {
              if (!mounted || dragging || live.current.target !== null) return
              const frame = frameOf(buttonRef.current)
              const capture = frame ? captureSelection(frame) : null
              if (capture === null || capture.signature === handledRef.current) {
                setPill(null)
                return
              }
              setPill(current => current !== null && current.capture.signature === capture.signature
                ? current : { id: ++serial.current, capture })
            }, 350)
          }
          doc.addEventListener('pointerup', onPointerUp, true)
          doc.addEventListener('pointercancel', onPointerCancel, true)
          doc.addEventListener('pointerdown', onPointerDown, true)
          doc.addEventListener('selectionchange', onSelectionChange)
          return () => {
            mounted = false
            clearTimeout(settle)
            doc.removeEventListener('pointerup', onPointerUp, true)
            doc.removeEventListener('pointercancel', onPointerCancel, true)
            doc.removeEventListener('pointerdown', onPointerDown, true)
            doc.removeEventListener('selectionchange', onSelectionChange)
            abortRef.current?.abort()
          }
        }, [open, close])

        // Focus leaves the document for the comment field, so the commented range keeps its own highlight;
        // the text a sent card jumped to is marked the same way.
        const targetId = target?.id
        const flashId = flash?.id
        useEffect(() => {
          const ranges = [live.current.target?.range, flash?.range].filter(Boolean)
          const view = ranges[0]?.startContainer.ownerDocument.defaultView
          if (ranges.length === 0 || !view?.CSS?.highlights || typeof view.Highlight !== 'function') return undefined
          let highlight = view.CSS.highlights.get(HIGHLIGHT)
          if (!highlight) {
            highlight = new view.Highlight()
            view.CSS.highlights.set(HIGHLIGHT, highlight)
          }
          for (const range of ranges) highlight.add(range)
          return () => {
            for (const range of ranges) highlight.delete(range)
            if (highlight.size === 0) view.CSS.highlights.delete(HIGHLIGHT)
          }
        }, [targetId, flashId])

        // A sent comment's card asks for its place in this file. Code and Plain text land on the line through
        // the tab's own `line` parameter; rendered Markdown has no source lines, so the sent text is found in
        // the rendered document, loading further pages while it is not there yet.
        useEffect(() => {
          let cancelled = false
          let timer
          let abort = null
          const reveal = (request) => {
            const now = live.current
            if (request.taken || request.path !== now.absolutePath || request.sessionId !== now.sessionId) return
            request.taken = true
            clearTimeout(timer)
            abort?.abort()
            const text = searchableText(request.selected)
            if (text.trim() === '') return
            // Among repeats, the one nearest the line's place in the source.
            let ratio = null
            let settled = !(request.start > 0) || !services.remote
            if (!settled) {
              abort = new AbortController()
              readSource(now.sessionId, now.absolutePath, abort.signal).then((source) => {
                if (source === null || source === '') return
                const starts = lineStartsOf(source)
                ratio = starts[Math.min(request.start, starts.length) - 1] / source.length
              }).catch(() => {}).finally(() => { settled = true })
            }
            let tries = 0
            let pages = 0
            const attempt = () => {
              if (cancelled) return
              tries++
              const again = () => { if (tries < 60) timer = setTimeout(attempt, 150) }
              const frame = frameOf(buttonRef.current)
              const body = frame?.querySelector('[data-textpreview-body]')
              const renderer = frame?.getAttribute('data-document-preview') ?? ''
              if (!body || renderer === '' || (!settled && tries < 20)) {
                again()
                return
              }
              if (!renderer.endsWith('/markdown')) return
              const found = rangeInDom(body, text, ratio)
              if (found === null) {
                const more = frame.querySelector('[data-textpreview-more]')
                if (more && !more.disabled && pages < 40) {
                  pages++
                  more.click()
                }
                again()
                return
              }
              scrollToRange(found.range)
              readTint()
              setFlash({ id: ++serial.current, range: found.range })
              clearTimeout(flashTimer.current)
              flashTimer.current = setTimeout(() => { setFlash(null) }, 2600)
            }
            attempt()
          }
          services.listeners.add(reveal)
          const pending = services.pending
          if (pending !== null && Date.now() - pending.at < 8000) reveal(pending)
          return () => {
            cancelled = true
            services.listeners.delete(reveal)
            clearTimeout(timer)
            clearTimeout(flashTimer.current)
            abort?.abort()
          }
        }, [readTint])

        // Below the selection's last line, or above its first when the viewport ends there.
        const place = useCallback(() => {
          const element = popRef.current
          const current = live.current.target
          if (!element || current === null) return
          const bounds = boundsOf(element.ownerDocument)
          const width = element.offsetWidth
          const height = element.offsetHeight
          let anchor = anchorRef.current
          const rects = rectsOf(current.range)
          if (rects.length > 0) {
            const last = rects.reduce((best, rect) => rect.bottom > best.bottom ? rect : best)
            anchor = { top: Math.min(...rects.map(rect => rect.top)), bottom: last.bottom, left: (current.x ?? last.left) - 24 }
          } else if (current.kind === 'file' && buttonRef.current) {
            const rect = buttonRef.current.getBoundingClientRect()
            anchor = { top: rect.top, bottom: rect.bottom, left: rect.right - width }
          }
          if (!anchor) return
          anchorRef.current = anchor
          const left = Math.max(bounds.left + 8, Math.min(anchor.left, bounds.right - width - 8))
          let top = anchor.bottom + 8
          if (top + height > bounds.bottom - 8) {
            const above = anchor.top - height - 8
            top = above >= bounds.top + 8 ? above : bounds.bottom - height - 8
          }
          element.style.left = `${Math.round(left)}px`
          element.style.top = `${Math.round(Math.max(bounds.top + 8, top))}px`
          element.style.visibility = 'visible'
        }, [])

        // The button stays under the selection's end, clear of a touch handle, and never leaves the viewport;
        // it does not go above the selection, where a phone shows its own selection menu.
        const placePill = useCallback(() => {
          const element = pillRef.current
          const current = live.current.pill
          if (!element || current === null) return
          const rects = rectsOf(current.capture.range)
          if (rects.length === 0) return
          const view = element.ownerDocument.defaultView
          const bounds = boundsOf(element.ownerDocument)
          const last = rects.reduce((best, rect) => rect.bottom > best.bottom ? rect : best)
          const gap = view.matchMedia?.('(pointer: coarse)').matches ? 28 : 8
          const left = Math.max(bounds.left + 8, Math.min(last.left, bounds.right - element.offsetWidth - 8))
          const top = Math.max(bounds.top + 8, Math.min(last.bottom + gap, bounds.bottom - element.offsetHeight - 12))
          element.style.left = `${Math.round(left)}px`
          element.style.top = `${Math.round(top)}px`
          element.style.visibility = 'visible'
        }, [])

        const locating = target?.locating
        const pillId = pill?.id
        useLayoutEffect(() => { place() }, [place, targetId, locating, error, comment])
        useLayoutEffect(() => { placePill() }, [placePill, pillId])
        useEffect(() => {
          if (targetId !== undefined) inputRef.current?.focus({ preventScroll: true })
        }, [targetId])
        useEffect(() => {
          if (targetId === undefined && pillId === undefined) return undefined
          const view = buttonRef.current?.ownerDocument.defaultView
          if (!view) return undefined
          const update = () => {
            place()
            placePill()
          }
          view.addEventListener('scroll', update, true)
          view.addEventListener('resize', update)
          view.visualViewport?.addEventListener('resize', update)
          view.visualViewport?.addEventListener('scroll', update)
          return () => {
            view.removeEventListener('scroll', update, true)
            view.removeEventListener('resize', update)
            view.visualViewport?.removeEventListener('resize', update)
            view.visualViewport?.removeEventListener('scroll', update)
          }
        }, [targetId, pillId, place, placePill])

        const onDocumentKey = useCallback((event) => {
          if (event.key !== 'Escape' || live.current.target === null) return
          // Escape that cancels an input-method candidate belongs to the input method.
          if (event.isComposing || event.keyCode === 229) return
          // The document tab's navigator also listens for Escape; this layer takes it.
          event.preventDefault()
          event.stopPropagation()
          close(true)
        }, [close])

        const onInputKey = (event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            event.stopPropagation()
            void submit()
            return
          }
          const field = event.currentTarget
          // With nothing selected in the field, Copy still means the text the reader selected in the document.
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && field.selectionStart === field.selectionEnd && target?.text) {
            event.preventDefault()
            void navigator.clipboard?.writeText(target.text).catch(() => {})
          }
        }

        const onButton = () => {
          if (live.current.target !== null) {
            // A written comment is closed only by Escape or the close button.
            if (live.current.comment.trim() !== '') inputRef.current?.focus({ preventScroll: true })
            else close(true)
            return
          }
          const frame = frameOf(buttonRef.current)
          // A tap can clear the selection before the click arrives; the press remembered it.
          const held = pressRef.current
          pressRef.current = null
          const capture = (frame ? captureSelection(frame) : null) ?? (held !== null && Date.now() - held.at < 1500 ? held.capture : null)
          open(capture ?? { kind: 'file', text: '', view: 'file', range: null, lines: null, hint: null, context: '', signature: '' })
        }
        const onButtonPress = () => {
          const frame = frameOf(buttonRef.current)
          const capture = (frame ? captureSelection(frame) : null) ?? live.current.pill?.capture ?? null
          pressRef.current = capture === null ? null : { capture, at: Date.now() }
        }

        const button = h('button', {
          ref: buttonRef, type: 'button', className: 'dshdc-tool', title: t('action.hint'), 'aria-label': t('action.label'),
          'aria-haspopup': 'dialog', 'aria-expanded': target === null ? 'false' : 'true', 'data-doc-comment-tool': '',
          // Keep the document's selection when the button takes the press.
          onMouseDown: (event) => { event.preventDefault() },
          onPointerDown: onButtonPress,
          onClick: onButton,
        }, h(CommentIcon, { size: 15 }))
        // One element shape in every state, so opening the popover never remounts the button.
        if (target === null && pill === null && notice === null && flash === null) return h(React.Fragment, null, button, null)
        const highlightStyle = target === null && flash === null ? null
          : h('style', { key: 'highlight' }, `::highlight(${HIGHLIGHT}) { background-color: color-mix(in srgb, ${tint || 'Highlight'} 30%, transparent); }`)

        const pillButton = target !== null || pill === null ? null : h('button', {
          key: `pill-${pill.id}`, ref: pillRef, type: 'button', className: 'dshdc-pill', 'data-doc-comment-pill': '',
          title: t('action.hint'), style: { left: 0, top: 0, visibility: 'hidden' },
          onMouseDown: (event) => { event.preventDefault() },
          onClick: () => { if (live.current.pill !== null) open(live.current.pill.capture) },
        }, h(CommentIcon, { size: 15 }), t('action.label'))
        const note = notice === null ? null : h('div', {
          key: `note-${notice.id}`, className: 'dshdc-note', role: 'status', style: { left: notice.left, top: notice.top },
        }, t('notice.added'))
        if (target === null) return h(React.Fragment, null, button, h(Portal, { onKeyDownCapture: onDocumentKey }, highlightStyle, pillButton, note))

        const whole = target.kind === 'file'
        const empty = comment.trim() === ''
        const addLabel = t(empty && !whole ? 'popover.addReference' : 'popover.add')
        const range = whole ? t('popover.wholeFile') : target.locating ? t('popover.locating') : rangeLabel(target.lines)
        return h(React.Fragment, null, button, h(Portal, { onKeyDownCapture: onDocumentKey },
          highlightStyle,
          note,
          h('div', {
            key: target.id, ref: popRef, className: 'dshdc-pop', role: 'dialog', 'aria-label': t('popover.title'),
            'data-doc-comment-popover': '', style: { left: 0, top: 0, visibility: 'hidden' },
          },
          h('div', { className: 'dshdc-head' },
            h('span', { className: 'dshdc-name', title: absolutePath }, fileName(absolutePath)),
            h('span', { className: 'dshdc-range' }, range),
            h('button', { type: 'button', className: 'dshdc-close', 'aria-label': t('popover.close'), onClick: () => { close(true) } }, h(CloseIcon))),
          whole ? null : h('div', { className: 'dshdc-snippet' }, clip(target.text, 400)),
          h('textarea', {
            ref: inputRef, className: 'dshdc-input', rows: 2, value: comment, readOnly: busy,
            placeholder: t(whole ? 'popover.placeholder.file' : 'popover.placeholder'), 'aria-label': t('popover.title'),
            onChange: (event) => { setComment(event.target.value); if (error !== '') setError('') },
            onKeyDown: onInputKey,
          }),
          error === '' ? null : h('div', { className: 'dshdc-error', role: 'alert' }, error),
          h('div', { className: 'dshdc-foot' },
            h('span', { className: 'dshdc-hint' }, t('popover.hint')),
            h('button', {
              type: 'button', className: 'dshdc-add', disabled: busy || (whole && empty), onClick: () => { void submit() },
              title: addLabel, 'aria-label': addLabel, 'data-doc-comment-add': '',
            }, h(ArrowRightIcon))))))
      }
    }

    // ── Sent comment ────────────────────────────────────────────────────────

    /**
     * @param services - `jump`: open the file in the right Sidebar at the comment's place.
     * @returns the `conversation.user.text.node` renderer of a sent comment: file and range, then the comment,
     *   as the composer showed it. Hover shows all of it; a click goes to the file.
     */
    function createSentComment(services) {
      return function SentComment({ node, sessionId, t }) {
        const data = node.data
        const chipRef = useRef(null)
        const cardRef = useRef(null)
        const timer = useRef(undefined)
        const lines = data.start > 0 ? { start: data.start, end: data.end, approx: data.approx } : null
        const range = rangeLabel(lines)
        const name = fileName(data.path)
        const show = useCallback(() => {
          clearTimeout(timer.current)
          const card = cardRef.current
          const chip = chipRef.current
          if (!card || !chip || typeof card.showPopover !== 'function') return
          try {
            if (!card.matches(':popover-open')) card.showPopover()
            const bounds = boundsOf(card.ownerDocument)
            const rect = chip.getBoundingClientRect()
            const left = Math.max(bounds.left + 8, Math.min(rect.left, bounds.right - card.offsetWidth - 8))
            let top = rect.bottom + 6
            if (top + card.offsetHeight > bounds.bottom - 8) top = Math.max(bounds.top + 8, rect.top - card.offsetHeight - 6)
            card.style.left = `${Math.round(left)}px`
            card.style.top = `${Math.round(top)}px`
          } catch (_error) {
            // Without the Popover API the chip still names the file, range, and comment.
          }
        }, [])
        const hideNow = useCallback(() => {
          clearTimeout(timer.current)
          try {
            if (cardRef.current?.matches(':popover-open')) cardRef.current.hidePopover()
          } catch (_error) {
            // Nothing is open.
          }
        }, [])
        const leave = () => {
          clearTimeout(timer.current)
          timer.current = setTimeout(hideNow, 120)
        }
        useEffect(() => () => { clearTimeout(timer.current) }, [])
        const jump = (event) => {
          // Text in the card can be selected and copied without leaving the conversation.
          if (cardRef.current?.contains(event.target)) return
          const opened = services.jump({ sessionId, path: data.path, start: data.start, end: data.end, selected: data.selected })
          // Without a right Sidebar the card is all there is to show.
          if (opened) hideNow()
          else show()
        }
        const onKey = (event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          jump(event)
        }
        const body = data.comment !== '' ? data.comment : data.selected === '' ? '' : `“${clip(data.selected, 40)}”`
        const hint = t(lines === null ? 'sent.jump.file' : 'sent.jump')
        return h('span', {
          ref: chipRef, className: 'dshdc-chip', 'data-doc-comment': data.index, role: 'link', tabIndex: 0, 'aria-description': hint,
          onMouseEnter: show, onMouseLeave: leave, onClick: jump, onKeyDown: onKey,
        },
        h(CommentIcon, { size: 16 }),
        h('span', { className: 'dshdc-chip-text' }, range === '' ? name : `${name} ${range}`, body === '' ? null : ' ',
          body === '' ? null : h('span', { className: 'dshdc-chip-body' }, clip(body, 200))),
        h('span', { ref: cardRef, popover: 'manual', className: 'dshdc-card', 'data-doc-comment-card': '' },
          h('span', { className: 'dshdc-card-path' }, data.path),
          range === '' ? null : h('span', { className: 'dshdc-card-meta' }, range),
          data.selected === '' ? null : h('span', { className: 'dshdc-card-meta' }, t('sent.selected')),
          data.selected === '' ? null : h('span', { className: 'dshdc-card-quote' }, data.selected),
          data.comment === '' ? null : h('span', { className: 'dshdc-card-meta' }, t('sent.comment')),
          data.comment === '' ? null : h('span', { className: 'dshdc-card-body' }, data.comment),
          h('span', { className: 'dshdc-card-hint' }, hint)))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const services = {
          remote: null,
          open: null,
          /** Document tabs waiting to show the place a sent comment names. */
          listeners: new Set(),
          /** The latest jump, for a tab that mounts because of it. */
          pending: null,
          /**
           * Open a sent comment's file in the right Sidebar and ask its tab to show the commented text.
           * @returns false when there is no right Sidebar to open it in.
           */
          jump(request) {
            if (services.open === null) return false
            const pending = { ...request, at: Date.now(), taken: false }
            services.pending = pending
            try {
              services.open(request.sessionId, request.path, request.start)
            } catch (_error) {
              services.pending = null
              return false
            }
            for (const listener of [...services.listeners]) listener(pending)
            return true
          },
        }
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'doc-comment: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-doc-comment-style', '')
          style.textContent = CSS_TEXT
          document.head.append(style)
          return () => { style.remove() }
        }, 'doc-comment: styles')
        // Line lookup for the Markdown view reads the source; without the Remote the card carries no lines.
        ctx.inject(['remote', 'remote.workspaceFiles'], (inner) => {
          inner.effect(() => {
            services.remote = inner.remote
            return () => { services.remote = null }
          }, 'doc-comment: file reader')
        })
        ctx.inject(['sidebarRight'], (inner) => {
          inner.effect(() => {
            services.open = (sessionId, path, line) => {
              inner.sidebarRight.openResource(sessionFileAddress(sessionId, path), line > 0 ? { params: { line } } : {})
            }
            return () => { services.open = null }
          }, 'doc-comment: file opener')
        })
        const Action = createAction(services)
        ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
          name: 'sidebar.right.tab.document.actions', id: 'doc-comment', order: -10, locale: NS,
          label: () => ctx.locale.bind(NS)('action.label'),
        }, Action))
        ctx.inject(['uiConversation'], (inner) => {
          inner.effect(() => inner.uiConversation.userText.register(commentRule), 'doc-comment: sent comment rule')
          inner.slots.inject('conversation.user.text.node', () => inner.slots.register({
            name: 'conversation.user.text.node', key: 'doc-comment', locale: NS,
          }, createSentComment(services)))
        })
      },
      __test: {
        nextCommentIndex, locateSelection, formatComment, parseComment, summaryOf, rangeLabel, commentRule, elide, clip, fileName,
        sessionFileAddress, searchableText, findSpan, normalize,
      },
    }
  },
})
