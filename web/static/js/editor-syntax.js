/* Progressive enhancement for #ed. No file contents, selections or edit events are modified.
 * Integration: bind(ed, filename) after value/selection; refresh() after programmatic edits;
 * dispose() BEFORE replacing editor DOM, closing, or logout. bind returns the same scoped hooks.
 */
(function (global) {
  'use strict';
  const doc = global.document;
  const workerURL = new URL('./editor-syntax-worker.js', doc.currentScript?.src || new URL('/static/js/editor-syntax.js', doc.baseURI)).href;
  const MAX_CHARS = 200000, MAX_RUNS = 24000, DEBOUNCE_MS = 16, TIMEOUT_MS = 2000;
  const extensions = Object.freeze({
    json: 'json', mcmeta: 'json', jsonc: 'javascript', yaml: 'yaml', yml: 'yaml', toml: 'toml',
    ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'properties', lang: 'properties',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', mts: 'typescript', cts: 'typescript',
    java: 'java', py: 'python', pyw: 'python', sh: 'bash', bash: 'bash', zsh: 'bash',
    ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', sql: 'sql',
    xml: 'markup', html: 'markup', htm: 'markup', xhtml: 'markup', svg: 'markup',
    css: 'css', md: 'markdown', markdown: 'markdown', go: 'go', rs: 'rust', lua: 'lua', dockerfile: 'docker'
  });
  const labels = Object.freeze({ json: 'JSON', yaml: 'YAML', toml: 'TOML', ini: 'INI / config',
    properties: 'Properties', javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java',
    python: 'Python', bash: 'Shell', powershell: 'PowerShell', sql: 'SQL', markup: 'XML / HTML',
    css: 'CSS', markdown: 'Markdown', go: 'Go', rust: 'Rust', lua: 'Lua', docker: 'Dockerfile', plain: 'Plain text' });
  const kinds = new Set(['', 'comment', 'string', 'number', 'keyword', 'property', 'tag',
    'function', 'operator', 'punctuation', 'variable']);
  let active = null, nextGeneration = 0;

  function languageFor(filename) {
    const name = String(filename || '').split(/[\\/]/).pop().toLowerCase();
    if (/^dockerfile(?:\.|$)/.test(name)) return 'docker';
    if (/^\.env(?:\.|$)/.test(name)) return 'properties';
    if (['.bashrc', '.bash_profile', '.zshrc'].includes(name)) return 'bash';
    const extension = name.includes('.') ? name.split('.').pop() : '';
    return Object.prototype.hasOwnProperty.call(extensions, extension) ? extensions[extension] : 'plain';
  }

  function bind(ed, filename) {
    active?.dispose();
    if (!ed || ed.tagName !== 'TEXTAREA' || !ed.parentNode) return null;
    const generation = ++nextGeneration, language = languageFor(filename);
    const parent = ed.parentNode, oldWrap = ed.getAttribute('wrap');
    const focused = doc.activeElement === ed, top = ed.scrollTop, left = ed.scrollLeft;
    const wrapper = doc.createElement('div'), mirror = doc.createElement('pre'), gutter = doc.createElement('pre'), status = doc.createElement('div');
    // #ed stays the only editable source; NPMotion already skips #ed / .np-editor-workspace.
    wrapper.className = 'np-syntax-editor';
    mirror.className = 'np-syntax-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    gutter.className = 'np-syntax-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    status.className = 'np-syntax-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    parent.insertBefore(wrapper, ed);
    wrapper.appendChild(mirror);
    wrapper.appendChild(ed);
    wrapper.appendChild(gutter);
    parent.insertBefore(status, wrapper.nextSibling);
    ed.classList.add('np-syntax-input');
    ed.setAttribute('wrap', 'off');
    if (focused) ed.focus({ preventScroll: true });
    ed.scrollTop = top; ed.scrollLeft = left;
    const forced = global.matchMedia?.('(forced-colors: active)');
    let disposed = false, composing = false, failed = '', version = 0, lastLineCount = -1, lastDetail = '';
    let worker = null, inflight = null, debounce = null, watchdog = null, ready = false;
    const styled = global.getComputedStyle(mirror).getPropertyValue('--np-syntax-ready').trim() === '1';

    function cursorPos() {
      const pos = Number.isInteger(ed.selectionStart) ? ed.selectionStart : 0;
      const before = ed.value.slice(0, pos);
      const lines = before.split('\n');
      return { line: lines.length, col: lines[lines.length - 1].length + 1 };
    }
    function updateGutter() {
      if (disposed) return;
      const count = ed.value ? ed.value.split('\n').length : 1;
      if (count !== lastLineCount) {
        lastLineCount = count;
        const nums = new Array(count);
        for (let i = 0; i < count; i++) nums[i] = i + 1;
        gutter.textContent = nums.join('\n') + '\n';
      }
    }
    function message(detail) {
      if (detail !== undefined) lastDetail = detail;
      const { line, col } = cursorPos();
      const text = `${labels[language]}${lastDetail ? ' · ' + lastDetail : ''} · Ln ${line}, Col ${col} · Spaces: 2 · UTF-8`;
      if (status.textContent !== text) status.textContent = text;
    }
    function updateCursor() {
      if (disposed) return;
      message();
    }
    function plain() {
      wrapper.classList.remove('np-syntax-colored');
      mirror.textContent = '';
    }
    function sync() {
      if (disposed) return;
      // Use the native text viewport, excluding both scrollbars (including after resize).
      mirror.style.width = ed.clientWidth + 'px';
      mirror.style.height = ed.clientHeight + 'px';
      mirror.scrollTop = ed.scrollTop;
      mirror.scrollLeft = ed.scrollLeft;
      gutter.style.height = ed.clientHeight + 'px';
      gutter.scrollTop = ed.scrollTop;
    }
    function toggleWrap() {
      if (disposed) return false;
      const wrapped = wrapper.classList.toggle('np-syntax-wrapped');
      ed.setAttribute('wrap', wrapped ? 'soft' : 'off');
      sync();
      return wrapped;
    }
    function stopWorker() {
      global.clearTimeout(watchdog); watchdog = null;
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate(); worker = null;
      }
      inflight = null;
    }
    function fail(reason) {
      if (disposed) return;
      failed = reason; ready = false;
      global.clearTimeout(debounce); debounce = null;
      stopWorker(); plain(); message('Plain text — ' + reason);
    }
    function render(runs, text) {
      if (!Array.isArray(runs) || runs.length > MAX_RUNS) throw new Error('invalid runs');
      const fragment = doc.createDocumentFragment();
      let start = 0;
      for (const run of runs) {
        if (!Array.isArray(run) || run.length !== 2 || !Number.isSafeInteger(run[0]) ||
            run[0] <= start || run[0] > text.length || !kinds.has(run[1])) throw new Error('invalid run');
        const node = doc.createElement('span');
        node.className = run[1] ? 'np-syntax-' + run[1] : '';
        node.textContent = text.slice(start, run[0]);
        fragment.appendChild(node);
        start = run[0];
      }
      if (start !== text.length) throw new Error('incomplete runs');
      // A zero-width sentinel gives empty/trailing blank lines their native line box.
      fragment.appendChild(doc.createTextNode('\u200b'));
      mirror.replaceChildren(fragment);
      sync();
      wrapper.classList.add('np-syntax-colored');
    }
    function request() {
      if (disposed || !ready || inflight || composing || failed) return;
      ready = false;
      const text = ed.value;
      if (text.length > MAX_CHARS) { refresh(); return; }
      try {
        if (!worker) {
          worker = new global.Worker(workerURL);
          worker.onerror = worker.onmessageerror = () => fail('coloring unavailable');
          worker.onmessage = event => {
            if (disposed || !inflight) return;
            const data = event.data || {}, job = inflight;
            if (data.generation !== generation || data.version !== job.version) return;
            global.clearTimeout(watchdog); watchdog = null; inflight = null;
            if (job.version === version && job.text === ed.value && !composing) {
              if (data.error) { fail('coloring complexity limit'); return; }
              try { render(data.runs, job.text); }
              catch (_) { fail('invalid coloring result'); return; }
            }
            request();
          };
        }
        inflight = { version, text };
        // Includes worker startup/import time. Never reset this deadline on further input.
        watchdog = global.setTimeout(() => fail('coloring timed out'), TIMEOUT_MS);
        worker.postMessage({ generation, version, language, text });
      } catch (_) { fail('coloring unavailable'); }
    }
    function refresh(clearMirror = true) {
      if (disposed) return;
      version++; ready = false;
      global.clearTimeout(debounce); debounce = null;
      if (clearMirror) plain();
      updateGutter(); sync();
      if (ed.value.length > MAX_CHARS) {
        plain(); stopWorker(); message('Plain text — coloring disabled above 200,000 characters'); return;
      }
      if (language === 'plain') { plain(); message('No syntax coloring'); return; }
      if (forced?.matches) { plain(); stopWorker(); message('Plain text — high contrast'); return; }
      if (!styled) { plain(); message('Plain text — syntax stylesheet unavailable'); return; }
      if (failed) { plain(); message('Plain text — ' + failed); return; }
      if (composing) { plain(); }
      message('Syntax');
      if (!composing) debounce = global.setTimeout(() => { debounce = null; ready = true; request(); }, DEBOUNCE_MS);
    }
    function onInput() { refresh(false); }
    function compositionStart() { composing = true; refresh(true); }
    function compositionEnd() { composing = false; refresh(true); }
    function dispose() {
      if (disposed) return;
      disposed = true;
      global.clearTimeout(debounce);
      stopWorker(); observer?.disconnect();
      forced?.removeEventListener?.('change', refresh);
      ed.removeEventListener('input', onInput);
      ed.removeEventListener('scroll', sync);
      ed.removeEventListener('keyup', updateCursor);
      ed.removeEventListener('click', updateCursor);
      ed.removeEventListener('compositionstart', compositionStart);
      ed.removeEventListener('compositionend', compositionEnd);
      ed.classList.remove('np-syntax-input');
      if (oldWrap === null) ed.removeAttribute('wrap'); else ed.setAttribute('wrap', oldWrap);
      const wasFocused = doc.activeElement === ed, y = ed.scrollTop, x = ed.scrollLeft;
      if (ed.parentNode === wrapper && wrapper.parentNode) wrapper.parentNode.insertBefore(ed, wrapper);
      wrapper.remove(); status.remove();
      if (wasFocused) ed.focus({ preventScroll: true });
      ed.scrollTop = y; ed.scrollLeft = x;
      if (active === controller) active = null;
    }
    const observer = typeof global.ResizeObserver === 'function' ? new global.ResizeObserver(sync) : null;
    observer?.observe(ed);
    ed.addEventListener('input', onInput);
    ed.addEventListener('scroll', sync, { passive: true });
    ed.addEventListener('keyup', updateCursor);
    ed.addEventListener('click', updateCursor);
    ed.addEventListener('compositionstart', compositionStart);
    ed.addEventListener('compositionend', compositionEnd);
    forced?.addEventListener?.('change', refresh);
    const controller = Object.freeze({ refresh, dispose, toggleWrap });
    active = controller;
    refresh();
    return controller;
  }
  global.NPEditorSyntax = Object.freeze({ bind, languageFor,
    refresh: () => active?.refresh(), dispose: () => active?.dispose(), toggleWrap: () => active?.toggleWrap(),
    limits: Object.freeze({ maxChars: MAX_CHARS, maxRuns: MAX_RUNS, debounceMs: DEBOUNCE_MS, timeoutMs: TIMEOUT_MS })
  });
})(window);
