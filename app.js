(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ENTITY_WIDTH = 160;
  const HEADER_HEIGHT = 28;
  const ATTR_HEIGHT = 22;
  const DIAMOND_W = 140;
  const DIAMOND_H = 70;
  const IDENT_PAD = 6;
  const MIN_VIEW_W = 200;
  const MAX_VIEW_W = 40000;
  const TYPES = ['entity', 'weak-entity', 'relationship', 'identifying-rel'];
  const LETTERING = '"JetBrains Mono", ui-monospace, Consolas, monospace';
  const SQL_TYPES = ['INT', 'SERIAL', 'VARCHAR', 'TEXT', 'DATE', 'TIMESTAMP', 'DECIMAL', 'BOOLEAN', 'FLOAT'];

  // Colors as presentation attributes, so exported files come out on white.
  const INK = '#1a1a1a';
  const PAPER = {
    shape: { fill: '#ffffff' }, hdr: { fill: '#ececec' }, rel: { fill: '#ffffff' },
    soft: { fill: '#4a4a4a' }, 'attr-box': { stroke: '#8a8a8a' }
  };

  const state = {
    elements: [],
    connections: [],
    nextId: 1,
    title: '',
    selectedId: null,
    selectedIds: [],
    selectedConnId: null,
    tool: 'select',
    connectFromId: null,
    drag: null,
    wire: null,   // a press in the Connect tool, which may turn into a drag to the other shape
    place: null,  // a press with a shape picked; the shape appears when it is let go
    marquee: null,
    pan: null,
    pinch: null,
    viewBox: { x: -100, y: -50, w: 1800, h: 1200 }
  };

  // Undo keeps whole-diagram snapshots. `last` is the current diagram; typing
  // into the same field within a moment folds into one step instead of one per key.
  const history = { undo: [], redo: [], last: null, key: null, at: 0 };

  const pointers = new Map();
  const FINGERS = window.matchMedia('(pointer: coarse)');
  let lastTap = { id: null, at: 0 };
  let statusTimer = null, holdTimer = null;
  let report = null;  // what the last import or Draw couldn't use, shown in the side panel
  let svg, elemLayer, connLayer, overlayLayer, propsTitle, propsContent, erInput, schemaOutput, titleInput, startBox;

  function init() {
    svg = document.getElementById('canvas');
    elemLayer = document.getElementById('elements-layer');
    connLayer = document.getElementById('connections-layer');
    overlayLayer = document.getElementById('overlay-layer');
    propsTitle = document.getElementById('props-title');
    propsContent = document.getElementById('props-content');
    titleInput = document.getElementById('doc-title');
    erInput = document.getElementById('er-input');
    schemaOutput = document.getElementById('schema-output');
    startBox = document.getElementById('start');

    setupToolbar();
    setupMenus();
    setupCanvasEvents();
    setupKeyboard();
    setupClipboard();
    setupResizeHandle();
    setupTextToggle();
    setupTabs();
    setupTextResize();
    setupDialog('help', 'help-btn');
    setupImport();
    setupTitle();
    // the canvas changes size with the window, and with the panel and the keyboard beside it
    if (window.ResizeObserver) new ResizeObserver(updateViewBox).observe(svg);
    else window.addEventListener('resize', updateViewBox);
    followKeyboard();
    updateViewBox();
    let draft = null;
    try { draft = localStorage.getItem('erDraft'); } catch (e) {}
    loadState();
    setupDraft(draft);
    history.last = docSnapshot();
    updateUndoButtons();
    updateThemeButton();
    showTitle();
    showDefaultProps();
    centerView();
    // boxes are sized to their lettering, so measure again once the font is in
    if (document.fonts && document.fonts.load) {
      Promise.all([document.fonts.load('12px "JetBrains Mono"'), document.fonts.load('700 13px "JetBrains Mono"')])
        .then(() => { measured.clear(); render(); }, () => {});
    }
    window.addEventListener('beforeprint', () => { if (state.elements.length) centerView(); });
  }

  // An iPhone's keyboard lies over the page instead of making it smaller. While one is up the
  // page takes just the part above it, and the tools make room (body.typing in style.css).
  function followKeyboard() {
    const seen = window.visualViewport, root = document.documentElement;
    if (!seen || !FINGERS.matches) return;
    let width = 0, full = 0, before = null, after = null;
    const look = () => {
      if (seen.scale > 1.05) return;
      if (Math.round(seen.width) !== width) { width = Math.round(seen.width); full = 0; }
      full = Math.max(full, seen.height, root.clientHeight);
      const at = document.activeElement;
      const typing = full - seen.height > 140 && !!at && at.matches('input, textarea, select');
      root.style.setProperty('--seen', typing ? seen.height + 'px' : '100dvh');
      root.style.setProperty('--seen-top', typing ? seen.offsetTop + 'px' : '0px');
      const was = document.body.classList.contains('typing');
      document.body.classList.toggle('typing', typing);
      const v = state.viewBox;
      if (!typing) {
        // back to where the canvas was, unless somebody has moved it since
        if (was && after && v.x === after.x && v.y === after.y) { v.x = before.x; v.y = before.y; requestAnimationFrame(updateViewBox); }
        after = null;
        return;
      }
      if (!was) before = { x: v.x, y: v.y };
      requestAnimationFrame(() => {
        at.scrollIntoView({ block: 'nearest' });
        if (!was) { showSelected(); after = { x: state.viewBox.x, y: state.viewBox.y }; }
      });
    };
    ['resize', 'scroll'].forEach(t => seen.addEventListener(t, look));
    ['focusin', 'focusout'].forEach(t => document.addEventListener(t, () => setTimeout(look, 60)));
  }

  // Brings the shape being edited back into a canvas that has just become smaller.
  function showSelected() {
    const el = state.selectedId === null ? null : getElement(state.selectedId);
    if (!el) return;
    updateViewBox();
    const v = state.viewBox, b = elemBox(el);
    if (b.x >= v.x && b.y >= v.y && b.x + b.w <= v.x + v.w && b.y + b.h <= v.y + v.h) return;
    v.x = b.x + b.w / 2 - v.w / 2;
    v.y = Math.min(b.y - 10, b.y + b.h / 2 - v.h / 2);
    if (b.h + 20 > v.h) v.y = b.y - 10;
    updateViewBox();
  }

  function setupResizeHandle() {
    const handle = document.getElementById('resize-handle');
    const panel = document.getElementById('side-panel');
    dragHandle(handle, () => panel.offsetWidth, (start, dx) => {
      panel.style.width = Math.max(180, Math.min(600, start - dx)) + 'px';
      updateViewBox();
    }, 'x');
  }

  function setupTextToggle() {
    const toggle = document.getElementById('text-toggle');
    const flip = () => {
      const section = document.getElementById('text-section');
      section.classList.toggle('collapsed');
      toggle.setAttribute('aria-expanded', String(!section.classList.contains('collapsed')));
    };
    toggle.addEventListener('click', flip);
    toggle.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); }
    });
  }

  function setupTextResize() {
    const handle = document.getElementById('text-resize-handle');
    const section = document.getElementById('text-section');
    dragHandle(handle, () => {
      if (section.classList.contains('collapsed')) {
        section.classList.remove('collapsed');
        document.getElementById('text-toggle').setAttribute('aria-expanded', 'true');
      }
      return section.offsetHeight;
    }, (start, d) => {
      section.style.height = Math.max(80, Math.min(500, start - d)) + 'px';
    }, 'y');
  }

  function setupDialog(id, opener) {
    const dlg = document.getElementById(id);
    document.getElementById(opener).addEventListener('click', () => dlg.showModal());
    dlg.querySelector('.dlg-close').addEventListener('click', () => dlg.close());
    // a click on the backdrop lands on the dialog element itself
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    return dlg;
  }

  function setupImport() {
    const dlg = setupDialog('import', 'import-btn');
    const box = document.getElementById('import-sql');
    const say = document.getElementById('import-say');
    dlg.addEventListener('close', () => { say.textContent = ''; });
    document.getElementById('import-go').addEventListener('click', () => {
      const problem = importSQL(box.value);
      say.textContent = problem || '';
      if (!problem) { box.value = ''; dlg.close(); }
    });
    document.getElementById('import-file').addEventListener('change', e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) readText(file, text => { box.value = text; say.textContent = ''; }, msg => { say.textContent = msg; });
    });
    document.getElementById('start-example').addEventListener('click', () => document.querySelector('.example-btn[data-sample="university"]').click());
    document.getElementById('start-import').addEventListener('click', () => dlg.showModal());
    // The whole page takes files: one dropped beside the canvas would otherwise replace the page.
    document.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
    document.addEventListener('drop', e => {
      const file = e.dataTransfer.files[0];
      if (!file) return;
      e.preventDefault();
      if (dlg.open) readText(file, text => { box.value = text; say.textContent = ''; }, msg => { say.textContent = msg; });
      else openAny(file);
    });
  }

  function setupTitle() {
    titleInput.addEventListener('input', () => { state.title = titleInput.value.slice(0, 80); saveState('title'); });
    titleInput.addEventListener('keydown', e => { if (e.key === 'Enter') titleInput.blur(); });
  }

  // Shared pointer logic for the two panel splitters (mouse, pen or touch).
  function dragHandle(handle, getStart, onMove, axis) {
    handle.addEventListener('pointerdown', e => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const origin = axis === 'x' ? e.clientX : e.clientY;
      const start = getStart();
      handle.classList.add('active');
      const move = ev => onMove(start, (axis === 'x' ? ev.clientX : ev.clientY) - origin);
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        handle.classList.remove('active');
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
  }

  // ==================== TOOLBAR ====================
  function setupToolbar() {
    document.querySelectorAll('.tbtn[data-tool]').forEach(btn => {
      btn.addEventListener('click', () => setTool(btn.dataset.tool));
    });
    document.getElementById('undo-btn').addEventListener('click', undo);
    document.getElementById('redo-btn').addEventListener('click', redo);
    document.getElementById('delete-btn').addEventListener('click', deleteSelected);
    document.getElementById('layout-btn').addEventListener('click', autoLayout);
    document.getElementById('render-btn').addEventListener('click', () => {
      // drawing it again would only undo the way things were placed
      if (state.elements.length && (erInput.value === shownText || erInput.value === writtenText)) setStatus('The diagram already shows this text.');
      else parseAndRender();
    });
    document.getElementById('export-png-btn').addEventListener('click', exportPNG);
    document.getElementById('export-svg-btn').addEventListener('click', exportSVG);
    document.getElementById('export-sql-btn').addEventListener('click', exportSQL);
    const copyBtn = document.getElementById('copy-png-btn');
    if (navigator.clipboard && navigator.clipboard.write && window.ClipboardItem) copyBtn.addEventListener('click', copyPNG);
    else copyBtn.hidden = true;
    document.getElementById('print-btn').addEventListener('click', () => window.print());
    [['export-dark', 'erExportDark'], ['export-title', 'erExportTitle']].forEach(([id, key]) => {
      const box = document.getElementById(id);
      try { box.checked = localStorage.getItem(key) === '1'; } catch (e) {}
      box.addEventListener('change', () => {
        try { localStorage.setItem(key, box.checked ? '1' : '0'); } catch (e) {}
      });
    });
    document.getElementById('save-btn').addEventListener('click', saveFile);
    document.getElementById('open-btn').addEventListener('click', () => document.getElementById('open-input').click());
    document.getElementById('open-input').addEventListener('change', openFile);
    document.querySelectorAll('.example-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const sample = ER_SAMPLES[btn.dataset.sample];
        if (!sample) return;
        erInput.value = sample.text();
        parseAndRender(sample.name);
      });
    });
    document.getElementById('theme-btn').addEventListener('click', toggleTheme);
    document.getElementById('zoom-in-btn').addEventListener('click', () => zoomAt(0.8));
    document.getElementById('zoom-out-btn').addEventListener('click', () => zoomAt(1.25));
    document.getElementById('zoom-fit-btn').addEventListener('click', centerView);
    document.getElementById('clear-btn').addEventListener('click', () => {
      if (state.elements.length === 0) return;
      if (!confirm('Clear all elements?')) return;
      state.elements = [];
      state.connections = [];
      clearSelection();
      state.nextId = 1;
      state.title = '';
      report = null;
      showTitle();
      render();
      showDefaultProps();
      saveState();
      setStatus('Canvas cleared. Undo brings it back.');
    });
  }

  // File / Export dropdowns: one open at a time, close on outside click or a choice.
  function setupMenus() {
    const menus = document.querySelectorAll('.tmenu');
    menus.forEach(m => {
      m.addEventListener('toggle', () => {
        if (m.open) menus.forEach(o => { if (o !== m) o.open = false; });
      });
      m.querySelectorAll('.tmenu-list button').forEach(b => b.addEventListener('click', () => { m.open = false; }));
    });
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('.tmenu')) closeMenus();
    });
  }

  function closeMenus() {
    document.querySelectorAll('.tmenu[open]').forEach(m => {
      if (m.contains(document.activeElement)) m.querySelector('summary').focus();
      m.open = false;
    });
  }

  function setTool(tool) {
    state.tool = tool;
    state.connectFromId = null;
    state.wire = null;
    state.place = null;
    document.querySelectorAll('.tbtn[data-tool]').forEach(b => {
      const on = b.dataset.tool === tool;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    [...svg.classList].filter(c => c.startsWith('tool-')).forEach(c => svg.classList.remove(c));
    if (tool !== 'select') svg.classList.add('tool-' + tool);
    render();
  }

  function isLightTheme() {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  // Light is data-theme="light" on <html>, dark is no attribute, saved under the
  // same 'theme' key the rest of j4den.com reads.
  function toggleTheme() {
    const next = isLightTheme() ? 'dark' : 'light';
    if (next === 'light') document.documentElement.setAttribute('data-theme', 'light');
    else document.documentElement.removeAttribute('data-theme');
    try { localStorage.setItem('theme', next); } catch (e) {}
    updateThemeButton();
  }

  function updateThemeButton() {
    const btn = document.getElementById('theme-btn');
    const light = isLightTheme();
    btn.textContent = light ? 'Dark' : 'Light';
    btn.title = light ? 'Switch to the dark theme' : 'Switch to the light theme';
  }

  function setStatus(msg, isError) {
    const box = document.getElementById('status');
    box.textContent = msg;
    box.classList.toggle('error', !!isError);
    box.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => box.classList.remove('show'), isError ? 6000 : 2500);
  }

  // ==================== CANVAS EVENTS ====================
  // Pointer events cover mouse, pen and touch. One finger pans or drags,
  // two fingers pinch-zoom.
  function setupCanvasEvents() {
    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onPointerMove);
    svg.addEventListener('pointerup', onPointerUp);
    svg.addEventListener('pointercancel', onPointerUp);
    svg.addEventListener('wheel', onCanvasWheel, { passive: false });
    svg.addEventListener('contextmenu', e => e.preventDefault());
    // onPointerDown decides where the focus goes; without this the browser takes it back to
    // the canvas a moment later, and a name typed after a double-click ran shortcuts instead
    svg.addEventListener('mousedown', e => e.preventDefault());
  }

  function screenToSVG(cx, cy) {
    const r = svg.getBoundingClientRect();
    return {
      x: state.viewBox.x + (cx - r.left) / r.width * state.viewBox.w,
      y: state.viewBox.y + (cy - r.top) / r.height * state.viewBox.h
    };
  }

  function onPointerDown(e) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { svg.setPointerCapture(e.pointerId); } catch (err) {}
    svg.focus({ preventScroll: true });

    if (pointers.size === 2) {
      // second finger: whatever the first one started becomes a pinch
      clearTimeout(holdTimer);
      if (state.drag) { state.drag = null; saveState(); }
      if (state.wire && state.wire.fresh) { state.connectFromId = null; render(); }
      state.wire = state.place = null;
      if (state.marquee) { state.marquee = null; drawMarquee(); }
      state.pan = null;
      const [a, b] = [...pointers.values()];
      state.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, vb: { ...state.viewBox } };
      return;
    }
    if (pointers.size > 2) return;

    const svgPt = screenToSVG(e.clientX, e.clientY);
    const elemG = e.target.closest('.er-element');
    const connG = e.target.closest('.er-connection');
    const placing = state.tool !== 'select' && state.tool !== 'connect';

    if (e.button === 0) {
      if (elemG) {
        const id = parseInt(elemG.dataset.id);
        if (state.tool === 'connect') {
          state.wire = { fresh: state.connectFromId === null, x: e.clientX, y: e.clientY };
          if (state.wire.fresh) handleConnectClick(id);
        } else if (e.shiftKey) {
          toggleSelected(id);
        } else {
          // pressing one of several selected keeps the group so they drag together;
          // if it turns out to be just a click, pointerup narrows down to that one
          const before = state.selectedIds;
          const inGroup = isSelected(id) && before.length > 1;
          if (!inGroup) selectElement(id);
          state.drag = {
            startX: svgPt.x, startY: svgPt.y, downX: e.clientX, downY: e.clientY, lead: id, going: false, moved: false, clickOnly: inGroup ? id : null,
            items: state.selectedIds.map(i => { const el = getElement(i); return { id: i, origX: el.x, origY: el.y }; })
          };
          // fingers have no Shift key: holding one still adds to the selection or takes away from it
          if (e.pointerType === 'touch') {
            holdTimer = setTimeout(() => {
              state.drag = null;
              setSelection(before.includes(id) ? before.filter(i => i !== id) : before.concat(id));
            }, 500);
          }
        }
        return;
      }
      if (connG && !placing) {
        selectConnection(parseInt(connG.dataset.connId));
        return;
      }
      // Empty canvas
      if (state.tool === 'select' && e.shiftKey) {
        startMarquee(svgPt);
      } else if (state.tool === 'select' || state.tool === 'connect') {
        startPan(e);
        deselectAll();
      } else {
        state.place = true;
      }
    } else if (e.button === 1 || e.button === 2) {
      startPan(e);
      e.preventDefault();
    }
  }

  function startPan(e) {
    state.pan = { startX: e.clientX, startY: e.clientY, startVB: { ...state.viewBox } };
    svg.classList.add('panning');
  }

  // Shift+drag on empty canvas draws a box; everything it touches gets selected.
  function startMarquee(pt) {
    state.marquee = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
    drawMarquee();
  }

  function marqueeRect() {
    const m = state.marquee;
    return { x: Math.min(m.x0, m.x1), y: Math.min(m.y0, m.y1), w: Math.abs(m.x1 - m.x0), h: Math.abs(m.y1 - m.y0) };
  }

  function drawMarquee() {
    let r = overlayLayer.querySelector('.marquee');
    if (!state.marquee) { if (r) r.remove(); return; }
    if (!r) r = createSVG('rect', { class: 'marquee' }, overlayLayer);
    const b = marqueeRect();
    r.setAttribute('x', b.x); r.setAttribute('y', b.y);
    r.setAttribute('width', b.w); r.setAttribute('height', b.h);
  }

  function finishMarquee() {
    const b = marqueeRect();
    state.marquee = null;
    drawMarquee();
    const hits = state.elements.filter(el => {
      const e = elemBox(el);
      return e.x < b.x + b.w && e.x + e.w > b.x && e.y < b.y + b.h && e.y + e.h > b.y;
    }).map(el => el.id);
    if (hits.length) setSelection(hits);
    else deselectAll();
  }

  // Dragging only moves the groups that changed and redraws the lines, instead
  // of rebuilding every element on every pointer event.
  function renderMoved(moved) {
    moved.forEach(el => {
      const g = elemLayer.querySelector(`.er-element[data-id="${el.id}"]`);
      if (g) g.setAttribute('transform', `translate(${el.x}, ${el.y})`);
    });
    renderConnections();
  }

  // A dashed line from the first pick to the pointer, until the second one is made.
  function drawWire(pt) {
    let l = overlayLayer.querySelector('.wire');
    const from = pt && getElement(state.connectFromId);
    if (!from) { if (l) l.remove(); return; }
    if (!l) l = createSVG('line', { class: 'wire' }, overlayLayer);
    const a = insideShape(from, pt.x, pt.y) ? pt : getEdgePt(from, pt.x, pt.y);
    l.setAttribute('x1', a.x); l.setAttribute('y1', a.y);
    l.setAttribute('x2', pt.x); l.setAttribute('y2', pt.y);
  }

  function onPointerMove(e) {
    if (state.connectFromId !== null && !state.pinch) drawWire(screenToSVG(e.clientX, e.clientY));
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (state.pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const p = state.pinch;
      const r = svg.getBoundingClientRect();
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const w = clamp(p.vb.w * p.dist / dist, MIN_VIEW_W, MAX_VIEW_W);
      const h = w * p.vb.h / p.vb.w;
      // keep the diagram point that was under the fingers under them
      const ax = p.vb.x + (p.mx - r.left) / r.width * p.vb.w;
      const ay = p.vb.y + (p.my - r.top) / r.height * p.vb.h;
      state.viewBox = { x: ax - (mx - r.left) / r.width * w, y: ay - (my - r.top) / r.height * h, w, h };
      updateViewBox();
      return;
    }
    if (state.pan) {
      const r = svg.getBoundingClientRect();
      const dx = (e.clientX - state.pan.startX) / r.width * state.pan.startVB.w;
      const dy = (e.clientY - state.pan.startY) / r.height * state.pan.startVB.h;
      state.viewBox.x = state.pan.startVB.x - dx;
      state.viewBox.y = state.pan.startVB.y - dy;
      updateViewBox();
      return;
    }
    if (state.marquee) {
      const svgPt = screenToSVG(e.clientX, e.clientY);
      state.marquee.x1 = svgPt.x; state.marquee.y1 = svgPt.y;
      drawMarquee();
      return;
    }
    if (state.drag) {
      const d = state.drag;
      // a click is allowed to shake a little
      if (!d.going && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < (e.pointerType === 'touch' ? 8 : 4)) return;
      d.going = true;
      clearTimeout(holdTimer);
      const svgPt = screenToSVG(e.clientX, e.clientY);
      const lead = d.items.find(it => it.id === d.lead);
      // The one under the pointer goes to the next 10 and the rest move by as much, so what was
      // lined up stays lined up. Straight down stays straight down, also off the 10s.
      const step = (from, by) => (Math.abs(by) < 5 ? 0 : Math.round((from + by) / 10) * 10 - from);
      const dx = step(lead.origX, svgPt.x - d.startX), dy = step(lead.origY, svgPt.y - d.startY);
      const moved = [];
      d.items.forEach(it => {
        const el = getElement(it.id);
        if (!el) return;
        const nx = it.origX + dx, ny = it.origY + dy;
        if (nx !== el.x || ny !== el.y) { el.x = nx; el.y = ny; moved.push(el); }
      });
      if (moved.length) { d.moved = true; renderMoved(moved); }
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    clearTimeout(holdTimer);
    if (state.pinch) {
      if (pointers.size < 2) state.pinch = null;
      return;
    }
    const cancelled = e.type === 'pointercancel';
    if (state.wire) {
      const w = state.wire;
      state.wire = null;
      // the second click, or the end of a drag from one shape to the other
      const over = document.elementFromPoint(e.clientX, e.clientY);
      const g = over && over.closest('#canvas .er-element');
      const id = g ? parseInt(g.dataset.id) : null;
      const dragged = Math.hypot(e.clientX - w.x, e.clientY - w.y) > 8;
      if (!cancelled && id !== null && (id !== state.connectFromId || (!w.fresh && !dragged))) handleConnectClick(id);
    }
    if (state.place) {
      const pt = screenToSVG(e.clientX, e.clientY);
      if (!cancelled) { placeElement(state.tool, pt.x, pt.y); setTool('select'); }
      state.place = null;
    }
    if (state.drag) {
      const d = state.drag;
      state.drag = null;
      // a click on one element of a group, with no drag, means "just this one"
      if (!d.moved && d.clickOnly !== null) selectElement(d.clickOnly);
      else saveState();  // a plain click leaves the snapshot alone, so no undo step
      // two clicks in a row rename; a press that turned into a drag is not a click
      const now = Date.now(), el = getElement(d.lead);
      if (d.going) lastTap = { id: null, at: 0 };
      else if (lastTap.id === d.lead && now - lastTap.at < 450) {
        lastTap = { id: null, at: 0 };
        focusNameField(attrAt(el, d.startY));
      } else lastTap = { id: d.lead, at: now };
    }
    if (state.marquee) finishMarquee();
    state.pan = null;
    svg.classList.remove('panning');
  }

  function onCanvasWheel(e) {
    e.preventDefault();
    // proportional to the scroll distance, so trackpads don't zoom ten steps per flick
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(Math.exp(clamp(delta, -100, 100) * 0.002), e.clientX, e.clientY);
  }

  // factor < 1 zooms in. Anchored on a screen point, or the canvas centre.
  function zoomAt(factor, cx, cy) {
    const r = svg.getBoundingClientRect();
    if (cx === undefined) { cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
    const pt = screenToSVG(cx, cy);
    const w = clamp(state.viewBox.w * factor, MIN_VIEW_W, MAX_VIEW_W);
    const f = w / state.viewBox.w;
    state.viewBox.x = pt.x - (pt.x - state.viewBox.x) * f;
    state.viewBox.y = pt.y - (pt.y - state.viewBox.y) * f;
    state.viewBox.w = w;
    state.viewBox.h *= f;
    updateViewBox();
  }

  // The viewBox always takes the canvas's own aspect ratio. Before, it stayed
  // 3:2 while the canvas didn't, so the browser letterboxed it and clicks
  // landed away from the cursor.
  function updateViewBox() {
    const v = state.viewBox;
    const r = svg.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) v.h = v.w * r.height / r.width;
    svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
    // the canvas goes on forever: the grid rectangle just follows the view
    const grid = document.getElementById('grid-bg');
    grid.setAttribute('x', v.x - 1); grid.setAttribute('y', v.y - 1);
    grid.setAttribute('width', v.w + 2); grid.setAttribute('height', v.h + 2);
    svg.classList.toggle('far', r.width / v.w < 0.4);
    document.getElementById('zoom-level').textContent = Math.round(r.width / v.w * 100) + '%';
  }

  function centerView() {
    const r = svg.getBoundingClientRect();
    const width = r.width || 1000, height = r.height || 700;
    if (state.elements.length === 0) {
      state.viewBox = { x: 0, y: 0, w: width, h: height };
      updateViewBox();
      return;
    }
    const b = diagramBounds();
    const pad = Math.min(60, width / 14);
    const foot = document.getElementById('title-block').offsetHeight + 12;
    // diagram units per pixel; a small diagram isn't blown up past 140%
    const k = Math.max((b.maxX - b.minX) / (width - pad * 2), (b.maxY - b.minY) / Math.max(60, height - pad * 2 - foot), 1 / 1.4);
    state.viewBox = {
      x: (b.minX + b.maxX) / 2 - width * k / 2,
      y: (b.minY + b.maxY) / 2 - (height - foot) * k / 2,
      w: width * k, h: height * k
    };
    updateViewBox();
  }

  function diagramBounds() {
    const b = boundsOf(state.elements);
    // a label can stick out past the shapes its line runs between
    connLayer.querySelectorAll('text').forEach(t => {
      const r = t.getBBox();
      b.minX = Math.min(b.minX, r.x); b.maxX = Math.max(b.maxX, r.x + r.width);
      b.minY = Math.min(b.minY, r.y); b.maxY = Math.max(b.maxY, r.y + r.height);
    });
    return b;
  }

  function boundsOf(elements) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    elements.forEach(el => {
      const b = elemBox(el);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    });
    return { minX, minY, maxX, maxY };
  }

  function isEntity(el) { return el.type === 'entity' || el.type === 'weak-entity'; }

  function entityHeight(el) {
    return HEADER_HEIGHT + Math.max((el.attributes || []).length * ATTR_HEIGHT, ATTR_HEIGHT);
  }

  // The rectangle an element actually paints, outer border included, so
  // fitting, exporting, box-selecting and aligning all agree on its edges.
  function elemBox(el) {
    const attrs = el.attributes || [];
    if (isEntity(el)) {
      const pad = el.type === 'weak-entity' ? 3 : 0;
      return { x: el.x - pad, y: el.y - pad, w: entityWidth(el) + pad * 2, h: entityHeight(el) + pad * 2 };
    }
    const dw = diamondWidth(el);
    const pad = el.type === 'identifying-rel' ? IDENT_PAD : 0;
    let widest = dw + pad * 2;
    attrs.forEach(a => { widest = Math.max(widest, relAttrWidth(a)); });
    // attribute boxes hang under the diamond, 20px each, starting 3px below it
    const bottom = attrs.length ? DIAMOND_H + 3 + attrs.length * 20 : DIAMOND_H + pad;
    return { x: el.x + dw / 2 - widest / 2, y: el.y - pad, w: widest, h: bottom + pad };
  }

  // ==================== TEXT MEASURING ====================
  const measured = new Map();
  let measureCtx = null;
  function textWidth(text, size, weight) {
    const key = size + '|' + (weight || '') + '|' + text;
    let w = measured.get(key);
    if (w === undefined) {
      if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
      measureCtx.font = `${weight || 'normal'} ${size}px ${LETTERING}`;
      w = measureCtx.measureText(String(text)).width;
      if (measured.size > 5000) measured.clear();
      measured.set(key, w);
    }
    return w;
  }

  function attrLabel(attr) {
    let dn = attr.name;
    if (attr.multivalued) dn = '{' + dn + '}';
    if (attr.derived) dn = dn + '()';
    return dn;
  }

  // Entities grow to fit long names instead of letting text spill out the side.
  function entityWidth(el) {
    let w = Math.max(ENTITY_WIDTH, textWidth(el.name, 13, 700) + 24);
    (el.attributes || []).forEach(a => { w = Math.max(w, textWidth(attrLabel(a), 12) + 22); });
    return Math.ceil(w / 10) * 10;
  }

  function relAttrWidth(attr) {
    return Math.max(textWidth(attrLabel(attr), 11) + 16, 70);
  }

  // A diamond narrows above and below its centre line, so a long name needs
  // more than its own width of room.
  function diamondWidth(el) {
    return Math.max(DIAMOND_W, Math.ceil((textWidth(el.name, 12) * 1.35 + 30) / 10) * 10);
  }

  // ==================== KEYBOARD ====================
  // Fields that hold text have their own undo, copy and paste. A tick box doesn't.
  function isTextField(t) {
    return t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'file') || t.isContentEditable;
  }

  function setupKeyboard() {
    document.addEventListener('keydown', e => {
      const t = e.target;
      const writing = isTextField(t), typing = writing || t.tagName === 'SELECT';
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (document.querySelector('dialog[open]')) return;  // dialogs close themselves on Escape; nothing else should fire

      if (mod && !e.altKey && (key === 'z' || key === 'y')) {
        if (writing) return;  // leave text fields their own undo
        e.preventDefault();
        if (key === 'y' || e.shiftKey) redo(); else undo();
        return;
      }
      if (mod && !e.altKey && !writing && (key === 'a' || key === 'd')) {
        e.preventDefault();
        if (key === 'a') setSelection(state.elements.map(el => el.id));
        else duplicateSelected();
        return;
      }
      if (key === 'Escape') {
        const menuOpen = document.querySelector('.tmenu[open]');
        closeMenus();
        if (menuOpen) return;
        if (!typing) { deselectAll(); setTool('select'); }
        else if (propsContent.contains(t) || t === titleInput) svg.focus();
        return;
      }
      // Cmd+C / Ctrl+V used to switch tools; only bare keys are shortcuts now
      if (typing || mod || e.altKey) return;
      // Space and Enter belong to whatever button has focus
      const onControl = t.tagName === 'BUTTON' || t.tagName === 'SUMMARY' || t.tagName === 'INPUT' || t.getAttribute('role') === 'button';
      if (onControl && (key === ' ' || key === 'Enter')) return;

      const tools = { v: 'select', c: 'connect', e: 'entity', w: 'weak-entity', r: 'relationship', i: 'identifying-rel' };
      const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (key === 'Delete' || key === 'Backspace') {
        if (state.selectedIds.length || state.selectedConnId !== null) { e.preventDefault(); deleteSelected(); }
      } else if (tools[key]) {
        setTool(tools[key]);
      } else if (key === ' ') {
        e.preventDefault(); centerView();
      } else if (key === '+' || key === '=') {
        zoomAt(0.8);
      } else if (key === '-' || key === '_') {
        zoomAt(1.25);
      } else if (key === ']' || key === '[') {
        cycleSelection(key === ']' ? 1 : -1);
      } else if (key === 'Enter') {
        e.preventDefault(); enterOnCanvas();
      } else if (key === 'l') {
        autoLayout();
      } else if (key === '?') {
        document.getElementById('help').showModal();
      } else if (nudge[key] && state.selectedIds.length) {
        e.preventDefault();
        const step = e.shiftKey ? 50 : 10;
        state.selectedIds.forEach(id => {
          const el = getElement(id);
          el.x += nudge[key][0] * step;
          el.y += nudge[key][1] * step;
        });
        render();
        saveState('nudge-' + state.selectedIds.join(','));
      }
    });
  }

  // Enter does with the keyboard what a click on the canvas does with the mouse.
  function enterOnCanvas() {
    if (state.tool === 'connect') {
      if (state.selectedId !== null) handleConnectClick(state.selectedId);
      else setStatus('Pick a shape with ] first');
    } else if (state.tool !== 'select') {
      const v = state.viewBox;
      const at = { x: v.x + v.w / 2, y: v.y + v.h / 2 };
      const busy = () => state.elements.map(getElementCenter).some(c => Math.abs(c.x - at.x) < 40 && Math.abs(c.y - at.y) < 40);
      while (busy()) { at.x += 40; at.y += 40; }
      placeElement(state.tool, at.x, at.y);
      setTool('select');
      focusNameField();
    } else if (state.selectedId !== null) {
      focusNameField();
    }
  }

  function cycleSelection(dir) {
    if (!state.elements.length) return;
    const cur = state.selectedIds.length ? state.selectedIds[state.selectedIds.length - 1] : null;
    const i = state.elements.findIndex(e => e.id === cur);
    const next = state.elements[(i + dir + state.elements.length) % state.elements.length];
    selectElement(next.id);
    setStatus(nameOf(next) + ' selected');
  }

  // ==================== ELEMENTS ====================
  function getElement(id) { return state.elements.find(e => e.id === id); }
  function getConnection(id) { return state.connections.find(c => c.id === id); }

  const newAttr = ERNotation.newAttr;

  function nameOf(el) { return el.name.trim() || 'Unnamed'; }

  function freshName(type) {
    const base = isEntity({ type }) ? 'Entity' : 'Rel';
    const taken = new Set(state.elements.map(el => el.name));
    let name = base;
    for (let i = 2; taken.has(name); i++) name = base + i;
    return name;
  }

  // The middle of the new shape goes where the click was.
  function placeElement(type, x, y) {
    const el = { id: state.nextId++, type, x: 0, y: 0, name: freshName(type), attributes: [] };
    if (type === 'entity') el.attributes.push(newAttr('id', true));
    if (type === 'weak-entity') el.attributes.push({ ...newAttr('no'), discriminator: true });
    const c = getElementCenter(el);
    el.x = Math.round((x - c.x) / 10) * 10;
    el.y = Math.round((y - c.y) / 10) * 10;
    state.elements.push(el);
    selectElement(el.id);
    render(); saveState();
  }

  function deleteSelected() {
    if (state.selectedIds.length) {
      const gone = new Set(state.selectedIds);
      state.connections = state.connections.filter(c => !gone.has(c.fromId) && !gone.has(c.toId));
      state.elements = state.elements.filter(e => !gone.has(e.id));
      state.selectedId = null; state.selectedIds = [];
    } else if (state.selectedConnId !== null) {
      state.connections = state.connections.filter(c => c.id !== state.selectedConnId);
      state.selectedConnId = null;
    } else {
      setStatus(`Nothing is selected. ${FINGERS.matches ? 'Tap' : 'Click'} a shape or a line first.`);
      return;
    }
    showDefaultProps(); render(); saveState();
  }

  // selectedIds is every selected element; selectedId is the single one whose
  // properties are showing, or null when several are selected at once.
  function setSelection(ids) {
    state.selectedIds = ids.filter(id => getElement(id));
    state.selectedId = state.selectedIds.length === 1 ? state.selectedIds[0] : null;
    state.selectedConnId = null;
    render();
    if (state.selectedId !== null) showElementProps(getElement(state.selectedId));
    else if (state.selectedIds.length) showMultiProps();
    else showDefaultProps();
  }

  function selectElement(id) { setSelection([id]); }

  function isSelected(id) { return state.selectedIds.includes(id); }

  function toggleSelected(id) {
    const ids = state.selectedIds.filter(i => i !== id);
    if (ids.length === state.selectedIds.length) ids.push(id);
    setSelection(ids);
  }

  function selectConnection(id) {
    state.selectedConnId = id; state.selectedId = null; state.selectedIds = [];
    render();
    const conn = getConnection(id);
    if (conn) showConnectionProps(conn);
  }

  function clearSelection() {
    state.selectedId = null; state.selectedIds = []; state.selectedConnId = null; state.connectFromId = null;
  }

  function deselectAll() {
    const had = state.selectedIds.length || state.selectedConnId !== null || state.connectFromId !== null;
    clearSelection();
    if (had) { showDefaultProps(); render(); }
  }

  // The name of the selected element, or of one of its attributes.
  function focusNameField(attr) {
    const inp = attr >= 0 ? propsContent.querySelector(`.attr-name-input[data-idx="${attr}"]`) : document.getElementById('prop-name');
    if (inp) { inp.focus(); inp.select(); }
  }

  // Which attribute of an element is drawn at height y, or -1.
  function attrAt(el, y) {
    const i = Math.floor(isEntity(el) ? (y - el.y - HEADER_HEIGHT) / ATTR_HEIGHT : (y - el.y - DIAMOND_H - 3) / 20);
    return el.attributes[i] ? i : -1;
  }

  // ==================== COPIES ====================
  // Adds copies of some elements and of the lines between them, and selects them.
  function addCopies(elements, connections, dx, dy) {
    const newId = new Map();
    const copies = elements.map(el => {
      const copy = JSON.parse(JSON.stringify(el));
      copy.id = state.nextId++;
      copy.x += dx; copy.y += dy;
      newId.set(el.id, copy.id);
      return copy;
    });
    const lines = connections.filter(c => newId.has(c.fromId) && newId.has(c.toId))
      .map(c => ({ ...c, id: state.nextId++, fromId: newId.get(c.fromId), toId: newId.get(c.toId) }));
    state.elements.push(...copies);
    state.connections.push(...lines);
    setSelection(copies.map(c => c.id));
    saveState();
  }

  const several = els => (els.length === 1 ? nameOf(els[0]) : els.length + ' elements');

  function duplicateSelected() {
    if (!state.selectedIds.length) return;
    const els = state.selectedIds.map(getElement);
    addCopies(els, state.connections, 40, 40);
    setStatus('Duplicated ' + several(els));
  }

  // Copy, cut and paste go through the real clipboard, so they work from one tab to another.
  // Other programs get the notation of what was copied.
  const CLIP_TYPE = 'application/x-er-diagram';
  let pasted = { data: '', times: 0 };

  function setupClipboard() {
    const ours = () => !isTextField(document.activeElement) && !document.querySelector('dialog[open]') && !String(window.getSelection());
    const copy = cut => e => {
      if (!ours() || !state.selectedIds.length) return;
      e.preventDefault();
      const els = state.selectedIds.map(getElement), ids = new Set(state.selectedIds);
      const data = JSON.stringify({ elements: els, connections: state.connections.filter(c => ids.has(c.fromId) && ids.has(c.toId)) });
      e.clipboardData.setData(CLIP_TYPE, data);
      e.clipboardData.setData('text/plain', ERNotation.write(describe(els)));
      // what was cut goes back to where it was, a copy goes beside it
      pasted = { data, times: cut ? -1 : 0 };
      if (cut) deleteSelected();
      setStatus((cut ? 'Cut ' : 'Copied ') + several(els));
    };
    document.addEventListener('copy', copy(false));
    document.addEventListener('cut', copy(true));
    document.addEventListener('paste', e => {
      if (!ours()) return;
      const data = e.clipboardData.getData(CLIP_TYPE), text = e.clipboardData.getData('text/plain');
      let d = null;
      try { d = data && cleanDoc(JSON.parse(data)); } catch (err) {}
      if (d && d.elements.length) {
        e.preventDefault();
        if (pasted.data !== data) pasted = { data, times: 0 };
        let dx = ++pasted.times * 40, dy = dx;
        // copied from somewhere that isn't in view: put it in the middle
        const b = boundsOf(d.elements), v = state.viewBox;
        if (b.minX + dx > v.x + v.w || b.maxX + dx < v.x || b.minY + dy > v.y + v.h || b.maxY + dy < v.y) {
          dx = Math.round((v.x + v.w / 2 - (b.minX + b.maxX) / 2) / 10) * 10;
          dy = Math.round((v.y + v.h / 2 - (b.minY + b.maxY) / 2) / 10) * 10;
        }
        addCopies(d.elements, d.connections, dx, dy);
        setStatus('Pasted ' + several(d.elements));
      } else if (HAS_TABLES.test(text)) {
        e.preventDefault();
        document.getElementById('import-sql').value = text;
        document.getElementById('import').showModal();
      }
    });
  }

  // Align and distribute use the painted boxes, so a weak entity's outer border counts.
  function alignSelected(how) {
    const els = state.selectedIds.map(id => getElement(id));
    const b = boundsOf(els);
    els.forEach(el => {
      const box = elemBox(el);
      if (how === 'left') el.x += b.minX - box.x;
      if (how === 'right') el.x += b.maxX - (box.x + box.w);
      if (how === 'center') el.x += (b.minX + b.maxX) / 2 - (box.x + box.w / 2);
      if (how === 'top') el.y += b.minY - box.y;
      if (how === 'bottom') el.y += b.maxY - (box.y + box.h);
      if (how === 'middle') el.y += (b.minY + b.maxY) / 2 - (box.y + box.h / 2);
      el.x = Math.round(el.x); el.y = Math.round(el.y);
    });
    render(); saveState();
  }

  // Even gaps between neighbours along one axis; the two on the outside stay put.
  function distributeSelected(axis) {
    const els = state.selectedIds.map(id => getElement(id));
    if (els.length < 3) return;
    const pos = axis === 'x' ? 'x' : 'y', size = axis === 'x' ? 'w' : 'h';
    const items = els.map(el => ({ el, box: elemBox(el) })).sort((a, b) => a.box[pos] - b.box[pos]);
    const first = items[0].box, last = items[items.length - 1].box;
    const span = last[pos] + last[size] - first[pos];
    const used = items.reduce((sum, it) => sum + it.box[size], 0);
    const gap = (span - used) / (items.length - 1);
    let cursor = first[pos];
    items.forEach(it => {
      it.el[pos] += Math.round(cursor - it.box[pos]);
      cursor += it.box[size] + gap;
    });
    render(); saveState();
  }

  function handleConnectClick(id) {
    if (state.connectFromId === null) {
      state.connectFromId = id; render();
      setStatus('Now pick the second shape');
    } else if (state.connectFromId !== id) {
      const conn = { id: state.nextId++, fromId: state.connectFromId, toId: id,
        arrowFrom: false, arrowTo: false, isDouble: false, label: '', dashed: false };
      state.connections.push(conn);
      state.connectFromId = null;
      selectConnection(conn.id); saveState();
      setStatus('Joined ' + nameOf(getElement(conn.fromId)) + ' and ' + nameOf(getElement(id)));
    } else {
      setStatus(isEntity(getElement(id)) ? 'That is the same shape. To relate an entity to itself, join it to a relationship twice.' : `That is the same shape. ${FINGERS.matches ? 'Tap' : 'Click'} a different one.`);
    }
  }

  // ==================== RENDERING ====================
  function render() {
    while (elemLayer.firstChild) elemLayer.removeChild(elemLayer.firstChild);
    renderConnections();
    state.elements.forEach(el => elemLayer.appendChild(renderElement(el)));
    if (state.connectFromId === null) drawWire(null);
    startBox.hidden = state.elements.length > 0;
  }

  function renderConnections() {
    while (connLayer.firstChild) connLayer.removeChild(connLayer.firstChild);
    // two lines between the same pair (an entity related to itself) are drawn side by side
    const pairs = new Map();
    state.connections.forEach(c => {
      const key = Math.min(c.fromId, c.toId) + '-' + Math.max(c.fromId, c.toId);
      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push(c);
    });
    pairs.forEach(list => list.forEach((c, i) => {
      const g = renderConnection(c, (i - (list.length - 1) / 2) * 28);
      if (g) connLayer.appendChild(g);
    }));
  }

  function renderElement(el) {
    const g = createSVG('g', {
      class: 'er-element' + (isSelected(el.id) ? ' selected' : '') +
        (el.id === state.connectFromId ? ' connect-highlight' : ''),
      'data-id': el.id, transform: `translate(${el.x}, ${el.y})`
    });
    if (isEntity(el)) renderEntityShape(g, el);
    else renderRelShape(g, el);
    return g;
  }

  function renderEntityShape(g, el) {
    const attrs = el.attributes || [];
    const bodyH = Math.max(attrs.length * ATTR_HEIGHT, ATTR_HEIGHT);
    const totalH = HEADER_HEIGHT + bodyH;
    const w = entityWidth(el);
    if (el.type === 'weak-entity')
      createSVG('rect', { class: 'shape', x: -3, y: -3, width: w + 6, height: totalH + 6, fill: PAPER.shape.fill, stroke: INK, 'stroke-width': 1.4 }, g);
    createSVG('rect', { class: 'shape', x: 0, y: 0, width: w, height: totalH, fill: PAPER.shape.fill, stroke: INK, 'stroke-width': 1.4 }, g);
    createSVG('rect', { class: 'hdr', x: 0.7, y: 0.7, width: w - 1.4, height: HEADER_HEIGHT - 0.7, fill: PAPER.hdr.fill, stroke: 'none' }, g);
    createSVG('line', { class: 'ink', x1: 0, y1: HEADER_HEIGHT, x2: w, y2: HEADER_HEIGHT, stroke: INK, 'stroke-width': 1 }, g);
    createSVG('text', { class: 'lbl', x: w / 2, y: HEADER_HEIGHT / 2 + 1, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': '13px', 'font-weight': '700', fill: INK }, g).textContent = el.name;
    attrs.forEach((attr, i) => {
      const y = HEADER_HEIGHT + 15 + i * ATTR_HEIGHT;
      const dn = attrLabel(attr);
      createSVG('text', { class: 'lbl', x: 10, y, 'font-size': '12px', fill: INK }, g).textContent = dn;
      if (attr.pk || attr.discriminator) {
        // measured, so the underline matches the word instead of guessing 7px a letter
        const line = { class: 'ink', x1: 10, y1: y + 3, x2: 10 + textWidth(dn, 12), y2: y + 3, stroke: INK, 'stroke-width': 1 };
        if (attr.discriminator && !attr.pk) line['stroke-dasharray'] = '4,2';
        createSVG('line', line, g);
      }
    });
  }

  function renderRelShape(g, el) {
    const dw = diamondWidth(el);
    const hw = dw / 2, hh = DIAMOND_H / 2;
    const pts = `${hw},0 ${dw},${hh} ${hw},${DIAMOND_H} 0,${hh}`;
    if (el.type === 'identifying-rel') {
      const op = `${hw},${-IDENT_PAD} ${dw + IDENT_PAD},${hh} ${hw},${DIAMOND_H + IDENT_PAD} ${-IDENT_PAD},${hh}`;
      createSVG('polygon', { class: 'rel', points: op, fill: PAPER.rel.fill, stroke: INK, 'stroke-width': 1.4 }, g);
    }
    createSVG('polygon', { class: 'rel', points: pts, fill: PAPER.rel.fill, stroke: INK, 'stroke-width': 1.4 }, g);
    createSVG('text', { class: 'lbl', x: hw, y: hh + 1, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
      'font-size': '12px', fill: INK }, g).textContent = el.name;
    (el.attributes || []).forEach((attr, i) => {
      const ay = DIAMOND_H + 15 + i * 20;
      // the boxes stack edge to edge, so only the first needs a tether
      if (i === 0) createSVG('line',{ class: 'ink', x1: hw, y1: DIAMOND_H, x2: hw, y2: ay - 8, stroke: INK, 'stroke-width': 1, 'stroke-dasharray': '4,3' }, g);
      const aw = relAttrWidth(attr);
      createSVG('rect', { class: 'attr-box', x: hw - aw / 2, y: ay - 12, width: aw, height: 20, fill: PAPER.shape.fill, stroke: PAPER['attr-box'].stroke, 'stroke-width': 1 }, g);
      createSVG('text', { class: 'soft', x: hw, y: ay + 1, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        'font-size': '11px', fill: PAPER.soft.fill }, g).textContent = attrLabel(attr);
    });
  }

  function getElementCenter(el) {
    if (isEntity(el)) return { x: el.x + entityWidth(el) / 2, y: el.y + entityHeight(el) / 2 };
    return { x: el.x + diamondWidth(el) / 2, y: el.y + DIAMOND_H / 2 };
  }

  function getEdgePt(el, tx, ty) {
    const c = getElementCenter(el);
    const dx = tx - c.x, dy = ty - c.y;
    if (dx === 0 && dy === 0) return c;
    if (isEntity(el)) {
      const hw = entityWidth(el) / 2 + (el.type === 'weak-entity' ? 3 : 0);
      const hh = entityHeight(el) / 2 + (el.type === 'weak-entity' ? 3 : 0);
      const t = Math.abs(dx) * hh > Math.abs(dy) * hw ? hw / Math.abs(dx) : hh / Math.abs(dy);
      return { x: c.x + dx * t, y: c.y + dy * t };
    }
    const hw = diamondWidth(el) / 2 + (el.type === 'identifying-rel' ? IDENT_PAD : 0);
    const hh = DIAMOND_H / 2 + (el.type === 'identifying-rel' ? IDENT_PAD : 0);
    const t = 1.0 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    return { x: c.x + dx * t, y: c.y + dy * t };
  }

  function insideShape(el, x, y) {
    const c = getElementCenter(el);
    if (!isEntity(el)) {
      const pad = el.type === 'identifying-rel' ? IDENT_PAD : 0;
      return Math.abs(x - c.x) / (diamondWidth(el) / 2 + pad) + Math.abs(y - c.y) / (DIAMOND_H / 2 + pad) <= 1;
    }
    const b = elemBox(el);
    return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  }

  // Where a line that starts inside el and heads for (x, y) leaves its outline.
  function leaveShape(el, from, to) {
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) {
      const t = (lo + hi) / 2;
      if (insideShape(el, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)) lo = t; else hi = t;
    }
    return { x: from.x + (to.x - from.x) * lo, y: from.y + (to.y - from.y) * lo };
  }

  function renderConnection(conn, shift) {
    const fromEl = getElement(conn.fromId), toEl = getElement(conn.toId);
    if (!fromEl || !toEl) return null;
    let fc = getElementCenter(fromEl), tc = getElementCenter(toEl);
    let fp, tp;
    if (shift) {
      // the same side of the pair whichever way each line was drawn
      const flip = conn.fromId < conn.toId ? 1 : -1;
      const len = Math.hypot(tc.x - fc.x, tc.y - fc.y) || 1;
      const ox = -(tc.y - fc.y) / len * shift * flip, oy = (tc.x - fc.x) / len * shift * flip;
      fc = { x: fc.x + ox, y: fc.y + oy }; tc = { x: tc.x + ox, y: tc.y + oy };
      fp = leaveShape(fromEl, fc, tc); tp = leaveShape(toEl, tc, fc);
    } else {
      fp = getEdgePt(fromEl, tc.x, tc.y); tp = getEdgePt(toEl, fc.x, fc.y);
    }
    const g = createSVG('g', { class: 'er-connection' + (conn.id === state.selectedConnId ? ' selected' : ''), 'data-conn-id': conn.id });
    createSVG('line', { class: 'hit', x1: fp.x, y1: fp.y, x2: tp.x, y2: tp.y, stroke: 'transparent', 'stroke-width': 14 }, g);
    if (conn.isDouble) {
      const dx = tp.x - fp.x, dy = tp.y - fp.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      const nx = -dy / len * 2.5, ny = dx / len * 2.5;
      createSVG('line', { class: 'ink', x1: fp.x + nx, y1: fp.y + ny, x2: tp.x + nx, y2: tp.y + ny, stroke: INK, 'stroke-width': 1.4 }, g);
      createSVG('line', { class: 'ink', x1: fp.x - nx, y1: fp.y - ny, x2: tp.x - nx, y2: tp.y - ny, stroke: INK, 'stroke-width': 1.4 }, g);
    } else {
      const a = { class: 'ink', x1: fp.x, y1: fp.y, x2: tp.x, y2: tp.y, stroke: INK, 'stroke-width': 1.4 };
      if (conn.dashed) a['stroke-dasharray'] = '6,4';
      createSVG('line', a, g);
    }
    if (conn.arrowTo) drawArrow(g, fp.x, fp.y, tp.x, tp.y);
    if (conn.arrowFrom) drawArrow(g, tp.x, tp.y, fp.x, fp.y);
    if (conn.label) {
      const mx = (fp.x + tp.x) / 2, my = (fp.y + tp.y) / 2;
      const dx = tp.x - fp.x, dy = tp.y - fp.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      createSVG('text', { class: 'soft', x: mx + (-dy / len * 14), y: my + (dx / len * 14),
        'text-anchor': 'middle', 'dominant-baseline': 'middle', 'font-size': '12px', fill: PAPER.soft.fill, 'font-weight': '700' }, g).textContent = conn.label;
    }
    return g;
  }

  function drawArrow(parent, fx, fy, tx, ty) {
    const dx = tx - fx, dy = ty - fy, len = Math.sqrt(dx * dx + dy * dy) || 1;
    const ux = dx / len, uy = dy / len, sz = 10;
    const bx = tx - ux * sz, by = ty - uy * sz;
    createSVG('polygon', { class: 'ink-fill', points: `${tx},${ty} ${bx - uy * sz * 0.5},${by + ux * sz * 0.5} ${bx + uy * sz * 0.5},${by - ux * sz * 0.5}`, fill: INK }, parent);
  }

  // ==================== TEXT, SQL AND LAYOUT ====================
  function linesOf(el) { return state.connections.filter(c => c.fromId === el.id || c.toId === el.id); }

  function otherEnd(conn, el) { return getElement(conn.fromId === el.id ? conn.toId : conn.fromId); }

  // The diagram as the plain description that notation.js and sql.js work with.
  // Two entities with the same name get told apart, or their lines would mix.
  function describe(some) {
    const els = some || state.elements;
    const used = new Set(), names = new Map();
    const entities = els.filter(isEntity).map(el => {
      const base = nameOf(el);
      let name = base;
      for (let i = 2; used.has(name); i++) name = base + ' ' + i;
      used.add(name);
      names.set(el.id, name);
      return { name, weak: el.type === 'weak-entity', attributes: el.attributes };
    });
    const rels = els.filter(el => !isEntity(el)).map(rel => ({
      name: nameOf(rel), identifying: rel.type === 'identifying-rel', attributes: rel.attributes,
      ends: linesOf(rel).filter(c => names.has(otherEnd(c, rel).id)).map(c => ({
        name: names.get(otherEnd(c, rel).id), one: c.fromId === rel.id ? c.arrowTo : c.arrowFrom, total: c.isDouble, role: c.label.trim()
      }))
    }));
    const loose = state.connections.filter(c => names.has(c.fromId) && names.has(c.toId)).map(c => [names.get(c.fromId), names.get(c.toId)]);
    return { entities, rels, loose };
  }

  // The other way round: elements and lines, arranged, from a description.
  // With `keep`, shapes that were there already stay where they are.
  function drawDescription(d, title, keep) {
    let nextId = 1;
    const kindAndName = el => (isEntity(el) ? 'E ' : 'R ') + el.name.trim();
    const was = new Map(keep ? state.elements.map(el => [kindAndName(el), el]) : []);
    const byName = new Map();
    const elements = d.entities.map(e => {
      const el = { id: nextId++, type: e.weak ? 'weak-entity' : 'entity', x: 0, y: 0, name: e.name, attributes: e.attributes };
      byName.set(e.name, el);
      return el;
    });
    const connections = [];
    d.rels.forEach(r => {
      const rel = { id: nextId++, type: r.identifying ? 'identifying-rel' : 'relationship', x: 0, y: 0, name: r.name, attributes: r.attributes };
      elements.push(rel);
      // an arrow points at each side that can have at most one
      r.ends.forEach((en, i) => {
        const ent = byName.get(en.name);
        connections.push({ id: nextId++, fromId: i ? rel.id : ent.id, toId: i ? ent.id : rel.id,
          arrowFrom: !i && en.one, arrowTo: !!i && en.one, isDouble: en.total, label: en.role || '', dashed: false });
      });
    });
    applyDoc(cleanDoc({ elements, connections, nextId, title: title === undefined ? state.title : title }));
    const spots = new Set(state.elements.map(kindAndName));
    if (keep && spots.size === state.elements.length && [...spots].every(k => was.has(k))) {
      state.elements.forEach(el => { const o = was.get(kindAndName(el)); el.x = o.x; el.y = o.y; });
    } else arrangeElements();
    clearSelection();
    showTitle();
    render();
    showDefaultProps();
    centerView();
  }

  function arrangeElements() {
    // lines run centre to centre, so it's the centres that line up; a relationship's
    // attributes hang below it and need the same room above
    const nodes = state.elements.map(el => {
      const b = elemBox(el), c = getElementCenter(el);
      return { id: el.id, w: b.w, h: 2 * Math.max(c.y - b.y, b.y + b.h - c.y), dx: c.x - el.x, dy: c.y - el.y };
    });
    const at = ERLayout.arrange(nodes, state.connections.map(c => [c.fromId, c.toId]));
    state.elements.forEach((el, i) => {
      const c = at.get(el.id);
      el.x = Math.round(c.x) - nodes[i].dx;
      el.y = Math.round(c.y) - nodes[i].dy;
    });
  }

  function autoLayout() {
    if (!state.elements.length) { setStatus('Nothing to arrange yet.', true); return; }
    arrangeElements();
    render(); centerView(); saveState();
    setStatus('Arranged ' + state.elements.length + ' elements. Undo puts them back.');
  }

  const HAS_TABLES = /\bcreate\s+(\w+\s+){0,3}table\b/i;

  const count = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

  function parseAndRender(title) {
    const text = erInput.value;
    if (!text.trim()) { setStatus('Type or paste some ER notation first.', true); return; }
    if (HAS_TABLES.test(text)) {
      const problem = importSQL(text);
      if (problem) setStatus(problem, true);
      return;
    }
    const d = ERNotation.parse(text);
    if (!d.entities.length) {
      setStatus('No ENTITY or WEAK lines found. ' + (d.problems[0] || ''), true);
      return;
    }
    report = d.problems.length ? { head: 'Lines that weren\'t used', lines: d.problems } : null;
    // Lines that weren't used stay in the box to be fixed; otherwise what was typed is
    // now what the diagram says, comments and all.
    shownText = d.problems.length ? null : text;
    const hadSome = state.elements.length > 0;
    drawDescription(d, title, title === undefined);
    writtenText = ERNotation.write(describe());
    saveState();
    const summary = `Drew ${count(d.entities.length, 'entity', 'entities')} and ${count(d.rels.length, 'relationship')}.`;
    if (d.problems.length) setStatus(`${summary} ${count(d.problems.length, 'line')} skipped, listed on the right.`, true);
    else setStatus(summary + (hadSome ? ' Undo brings back the old diagram.' : ''));
  }

  // Returns what went wrong, or nothing.
  function importSQL(text) {
    if (!text.trim()) return 'Paste a CREATE TABLE script first.';
    const d = ERSql.read(text);
    if (!d.entities.length) return 'No CREATE TABLE statements found in that.';
    const lines = d.problems.concat(d.notes);
    report = lines.length ? { head: 'From the import', lines } : null;
    shownText = erInput.value;  // whatever was in the text box described the old diagram
    const hadSome = state.elements.length > 0;
    drawDescription(d, '');
    saveState();
    setStatus(`Read ${count(d.tableCount, 'table')}: ${count(d.entities.length, 'entity', 'entities')} and ${count(d.rels.length, 'relationship')}.` + (hadSome ? ' Undo brings back the old diagram.' : ''));
    return '';
  }

  // ==================== PROPERTIES ====================
  // Things a grader would circle: missing keys, weak entities with no owner,
  // relationships that don't join two entities, duplicate table names.
  function diagramProblems() {
    const out = [];
    const flag = (el, text) => out.push({ id: el.id, text });
    const seen = new Map();
    state.elements.forEach(el => {
      const attrs = el.attributes || [];
      const lines = linesOf(el);
      if (el.type === 'entity' && !attrs.some(a => a.pk)) flag(el, nameOf(el) + ' has no primary key');
      if (el.type === 'weak-entity') {
        if (!attrs.some(a => a.discriminator)) flag(el, nameOf(el) + ' has no discriminator');
        if (!lines.some(c => otherEnd(c, el).type === 'identifying-rel')) flag(el, nameOf(el) + ' has no identifying relationship');
      }
      if (isEntity(el)) {
        if (state.elements.length > 1 && !lines.length) flag(el, nameOf(el) + " isn't connected to anything");
        const key = ERSql.snake(nameOf(el));
        if (seen.has(key)) flag(el, seen.get(key) + ' and ' + nameOf(el) + ' would be the same table');
        else seen.set(key, nameOf(el));
      } else {
        const ends = lines.map(c => otherEnd(c, el)).filter(isEntity);
        if (ends.length < 2) flag(el, nameOf(el) + (ends.length ? ' joins only one entity' : ' joins nothing'));
        else if (el.type === 'identifying-rel' && !ends.some(e => e.type === 'weak-entity')) flag(el, nameOf(el) + ' is identifying but has no weak entity');
      }
    });
    state.connections.forEach(c => {
      const a = getElement(c.fromId), b = getElement(c.toId);
      if (isEntity(a) && isEntity(b)) out.push({ conn: c.id, text: nameOf(a) + ' and ' + nameOf(b) + ' are joined with no relationship between them' });
      else if (!isEntity(a) && !isEntity(b)) out.push({ conn: c.id, text: nameOf(a) + ' and ' + nameOf(b) + ' are both relationships' });
    });
    return out;
  }

  // Selects whatever a check is about and brings it into view.
  function goTo(p) {
    if (p.conn !== undefined) selectConnection(p.conn); else selectElement(p.id);
    const conn = p.conn !== undefined && getConnection(p.conn);
    const els = conn ? [getElement(conn.fromId), getElement(conn.toId)] : [getElement(p.id)];
    const b = boundsOf(els), v = state.viewBox;
    if (b.minX < v.x || b.maxX > v.x + v.w || b.minY < v.y || b.maxY > v.y + v.h) {
      v.x = (b.minX + b.maxX) / 2 - v.w / 2;
      v.y = (b.minY + b.maxY) / 2 - v.h / 2;
      updateViewBox();
    }
  }

  const KEY = [
    ['<rect class="shape" x="2" y="3" width="40" height="22"/><rect class="hdr" x="2.7" y="3.7" width="38.6" height="7"/>', 'Entity'],
    ['<rect class="shape" x="2" y="2" width="40" height="24"/><rect class="shape" x="5" y="5" width="34" height="18"/>', 'Weak entity, identified through another one'],
    ['<path class="rel" d="M22 3l19 11-19 11L3 14z"/>', 'Relationship'],
    ['<path class="rel" d="M22 1l22 13-22 13L0 14z"/><path class="rel" d="M22 5l15 9-15 9-15-9z"/>', 'Identifying relationship'],
    ['<text class="lbl" x="5" y="17">name</text><path class="ink" d="M5 21h31"/>', 'Primary key'],
    ['<text class="lbl" x="5" y="17">name</text><path class="ink" d="M5 21h31" stroke-dasharray="4 2"/>', 'Discriminator of a weak entity'],
    ['<text class="lbl" x="1" y="18">{name}</text>', 'Can have several values'],
    ['<text class="lbl" x="1" y="18">name()</text>', 'Worked out from other values'],
    ['<path class="ink" d="M2 14h34"/><path class="ink-fill" d="M43 14l-10-5v10z"/>', 'At most one on this side'],
    ['<path class="ink" d="M2 11.5h40M2 16.5h40"/>', 'Every one takes part']
  ];

  // The panel is written afresh after most changes. Whoever works in it with the keyboard
  // stays on the same control, or goes to the canvas if that is gone.
  function writePanel(html) {
    const a = document.activeElement;
    const inside = propsContent.contains(a);
    const where = !inside ? '' : a.id ? '#' + a.id
      : a.dataset.idx !== undefined ? `.${a.classList[0]}[data-idx="${a.dataset.idx}"]${a.dataset.flag ? `[data-flag="${a.dataset.flag}"]` : ''}` : '';
    propsContent.innerHTML = html;
    if (inside) ((where && propsContent.querySelector(where)) || svg).focus({ preventScroll: true });
  }

  function showDefaultProps() {
    propsTitle.textContent = state.elements.length ? 'Checks' : 'Key';
    let html = '';
    if (report) {
      html += `<h4>${esc(report.head)}</h4><ul class="notes">${report.lines.slice(0, 30).map(l => `<li>${esc(l)}</li>`).join('')}</ul>` +
        (report.lines.length > 30 ? `<p>and ${report.lines.length - 30} more</p>` : '');
    }
    if (state.elements.length) {
      const problems = diagramProblems();
      const shown = problems.slice(0, 40);
      html += report ? '<h4>Checks</h4>' : '';
      html += problems.length ? `<ul class="checks">${shown.map((p, i) => `<li><button data-i="${i}">${esc(p.text)}</button></li>`).join('')}</ul>`
        : '<p>Nothing to fix.</p>';
      if (problems.length > shown.length) html += `<p>and ${problems.length - shown.length} more</p>`;
      writePanel(html + '<h4>Key</h4>' + keyHtml());
      propsContent.querySelectorAll('.checks button').forEach(b => { b.onclick = () => goTo(shown[+b.dataset.i]); });
      return;
    }
    writePanel(html + keyHtml());
  }

  function keyHtml() {
    return '<ul class="key">' + KEY.map(([art, text]) =>
      `<li><svg class="er-svg" viewBox="0 0 44 28" width="44" height="28" aria-hidden="true">${art}</svg>${text}</li>`).join('') + '</ul>' +
      (FINGERS.matches ? '<p class="key-touch">Two fingers zoom. Tap a shape twice to rename it. Hold one to select more than one.</p>' : '');
  }

  const TYPE_NAMES = { entity: 'Entity', 'weak-entity': 'Weak entity', relationship: 'Relationship', 'identifying-rel': 'Identifying relationship' };

  function showElementProps(el) {
    propsTitle.textContent = TYPE_NAMES[el.type];
    const entity = isEntity(el);
    let html = `<div class="prop-group"><label for="prop-type">Type</label>
      <select id="prop-type">
        ${TYPES.map(t => `<option value="${t}" ${el.type === t ? 'selected' : ''}>${TYPE_NAMES[t]}</option>`).join('')}
      </select></div>`;
    html += `<div class="prop-group"><label for="prop-name">Name</label><input type="text" id="prop-name" maxlength="80" autocomplete="off" autocorrect="off" enterkeyhint="done" value="${esc(el.name)}"></div>`;
    html += `<div class="prop-group"><h4>Attributes</h4><ul class="attr-list" id="attr-list">`;
    (el.attributes || []).forEach((attr, i) => {
      // a type typed in the text format (e.g. VARCHAR(40)) gets its own option
      // instead of the dropdown claiming it's "Auto"
      const types = attr.dataType && !SQL_TYPES.includes(attr.dataType) ? SQL_TYPES.concat(attr.dataType) : SQL_TYPES;
      html += `<li class="attr-item"><input type="text" value="${esc(attr.name)}" class="attr-name-input" data-idx="${i}" maxlength="80" autocomplete="off" autocapitalize="off" autocorrect="off" enterkeyhint="next" aria-label="Attribute ${i + 1} name">
        <select class="attr-type-select" data-idx="${i}" aria-label="Attribute ${i + 1} SQL type">
          <option value="" ${!attr.dataType ? 'selected' : ''}>Auto</option>
          ${types.map(t => `<option value="${esc(t)}" ${attr.dataType === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
        <div class="attr-flags">`;
      if (entity) {
        html += `<button class="attr-flag ${attr.pk ? 'active' : ''}" data-flag="pk" data-idx="${i}" aria-pressed="${!!attr.pk}" title="Primary key" aria-label="Primary key">key</button>`;
        if (el.type === 'weak-entity') html += `<button class="attr-flag ${attr.discriminator ? 'active' : ''}" data-flag="discriminator" data-idx="${i}" aria-pressed="${!!attr.discriminator}" title="Discriminator (partial key)">part</button>`;
        html += `<button class="attr-flag ${attr.multivalued ? 'active' : ''}" data-flag="multivalued" data-idx="${i}" aria-pressed="${!!attr.multivalued}" title="Can have several values" aria-label="Multivalued">{ }</button>`;
        html += `<button class="attr-flag ${attr.derived ? 'active' : ''}" data-flag="derived" data-idx="${i}" aria-pressed="${!!attr.derived}" title="Worked out from other values" aria-label="Derived">( )</button>`;
      }
      html += `</div><button class="attr-remove" data-idx="${i}" aria-label="Remove attribute ${i + 1}" title="Remove">&times;</button></li>`;
    });
    html += `</ul><button class="prop-btn" id="add-attr-btn" title="Or press Enter in the last one">Add attribute</button></div>`;
    const lines = linesOf(el);
    if (lines.length) {
      html += '<div class="prop-group"><h4>Lines</h4><ul class="line-list">' + lines.map(c => {
        const other = otherEnd(c, el);
        const one = entity ? (c.fromId === el.id ? c.arrowFrom : c.arrowTo) : (c.fromId === el.id ? c.arrowTo : c.arrowFrom);
        return `<li><button class="link" data-conn="${c.id}">${esc(nameOf(other))}</button> ${one ? 'at most one' : 'many'}${c.isDouble ? ', every one takes part' : ''}</li>`;
      }).join('') + '</ul></div>';
    }
    html += `<div class="prop-group"><button class="prop-btn" id="prop-dup-btn" title="Duplicate (Ctrl/Cmd+D)">Duplicate</button> <button class="prop-btn danger" id="prop-delete-btn">Delete</button></div>`;
    writePanel(html);

    document.getElementById('prop-type').onchange = e => { changeType(el, e.target.value); render(); showElementProps(el); saveState(); };
    document.getElementById('prop-name').oninput = e => { el.name = e.target.value; render(); saveState('name-' + el.id); };
    document.getElementById('prop-name').onkeydown = e => { if (e.key === 'Enter') svg.focus(); };
    propsContent.querySelectorAll('[data-conn]').forEach(b => { b.onclick = () => selectConnection(+b.dataset.conn); });
    document.querySelectorAll('.attr-name-input').forEach(inp => {
      inp.oninput = e => {
        const i = parseInt(e.target.dataset.idx);
        if (el.attributes[i]) { el.attributes[i].name = e.target.value; render(); saveState('attr-' + el.id + '-' + i); }
      };
      inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('add-attr-btn').click(); } };
    });
    document.querySelectorAll('.attr-type-select').forEach(sel => {
      sel.onchange = e => { const i = parseInt(e.target.dataset.idx); if (el.attributes[i]) { el.attributes[i].dataType = e.target.value; saveState(); } };
    });
    document.querySelectorAll('.attr-flag').forEach(btn => {
      btn.onclick = e => {
        const i = parseInt(e.currentTarget.dataset.idx), f = e.currentTarget.dataset.flag;
        if (el.attributes[i]) {
          el.attributes[i][f] = !el.attributes[i][f];
          if (f === 'pk' && el.attributes[i].pk) el.attributes[i].discriminator = false;
          if (f === 'discriminator' && el.attributes[i].discriminator) el.attributes[i].pk = false;
          render(); showElementProps(el); saveState();
        }
      };
    });
    document.querySelectorAll('.attr-remove').forEach(btn => {
      btn.onclick = e => { el.attributes.splice(parseInt(e.currentTarget.dataset.idx), 1); render(); showElementProps(el); saveState(); };
    });
    document.getElementById('add-attr-btn').onclick = () => {
      if (!el.attributes) el.attributes = [];
      el.attributes.push(newAttr('attr'));
      render(); showElementProps(el); saveState();
      const inputs = document.querySelectorAll('.attr-name-input');
      if (inputs.length) { inputs[inputs.length - 1].focus(); inputs[inputs.length - 1].select(); }
    };
    document.getElementById('prop-dup-btn').onclick = duplicateSelected;
    document.getElementById('prop-delete-btn').onclick = deleteSelected;
  }

  // A key of a strong entity is a partial key of a weak one, and a relationship has neither:
  // left behind, such a mark would show with no button to take it off.
  function changeType(el, type) {
    el.type = type;
    el.attributes.forEach(a => {
      const key = a.pk || a.discriminator;
      a.pk = key && type === 'entity';
      a.discriminator = key && type === 'weak-entity';
      if (!isEntity(el)) a.multivalued = a.derived = false;
    });
  }

  function showMultiProps() {
    const n = state.selectedIds.length;
    const few = n < 3 ? 'disabled' : '';
    propsTitle.textContent = n + ' selected';
    writePanel(`
      <div class="prop-group"><h4>Align</h4>
        <div class="btn-row">
          <button class="prop-btn" data-align="left">Left</button><button class="prop-btn" data-align="center">Center</button><button class="prop-btn" data-align="right">Right</button>
        </div>
        <div class="btn-row">
          <button class="prop-btn" data-align="top">Top</button><button class="prop-btn" data-align="middle">Middle</button><button class="prop-btn" data-align="bottom">Bottom</button>
        </div>
      </div>
      <div class="prop-group"><h4>Space out evenly</h4>
        <div class="btn-row">
          <button class="prop-btn" data-dist="x" ${few}>Horizontally</button><button class="prop-btn" data-dist="y" ${few}>Vertically</button>
        </div>
        ${few ? '<p>Needs three or more.</p>' : ''}
      </div>
      <div class="prop-group"><button class="prop-btn" id="multi-dup" title="Duplicate (Ctrl/Cmd+D)">Duplicate</button> <button class="prop-btn danger" id="multi-del">Delete all</button></div>
      <p>${FINGERS.matches ? 'Hold a shape to add or remove it.' : '<kbd>Shift</kbd>+click adds or removes one.'}</p>`);
    propsContent.querySelectorAll('[data-align]').forEach(b => { b.onclick = () => alignSelected(b.dataset.align); });
    propsContent.querySelectorAll('[data-dist]').forEach(b => { b.onclick = () => distributeSelected(b.dataset.dist); });
    document.getElementById('multi-dup').onclick = duplicateSelected;
    document.getElementById('multi-del').onclick = deleteSelected;
  }

  function showConnectionProps(conn) {
    const fe = getElement(conn.fromId), te = getElement(conn.toId);
    propsTitle.textContent = 'Line';
    const name = el => esc(nameOf(el));
    let html = '<div class="prop-group">';
    html += `<label class="check"><input type="checkbox" id="ca-from" ${conn.arrowFrom ? 'checked' : ''}> At most one ${name(fe)} (arrow)</label>`;
    html += `<label class="check"><input type="checkbox" id="ca-to" ${conn.arrowTo ? 'checked' : ''}> At most one ${name(te)} (arrow)</label>`;
    html += `<label class="check"><input type="checkbox" id="c-dbl" ${conn.isDouble ? 'checked' : ''}> Total participation (double line)</label></div>`;
    html += `<div class="prop-group"><label for="c-lbl">Label</label><input type="text" id="c-lbl" maxlength="60" autocomplete="off" enterkeyhint="done" value="${esc(conn.label || '')}"></div>`;
    const direct = isEntity(fe) && isEntity(te);
    if (direct) html += '<div class="prop-group"><p>Two entities need a relationship between them.</p><button class="prop-btn" id="c-rel">Put one on this line</button></div>';
    html += `<div class="prop-group"><button class="prop-btn" id="c-swap">Swap ends</button> <button class="prop-btn danger" id="c-del">Delete</button></div>`;
    writePanel(html);

    document.getElementById('ca-from').onchange = e => { conn.arrowFrom = e.target.checked; render(); saveState(); };
    document.getElementById('ca-to').onchange = e => { conn.arrowTo = e.target.checked; render(); saveState(); };
    document.getElementById('c-dbl').onchange = e => { conn.isDouble = e.target.checked; render(); saveState(); };
    document.getElementById('c-lbl').oninput = e => { conn.label = e.target.value; render(); saveState('label-' + conn.id); };
    document.getElementById('c-swap').onclick = () => {
      const t = conn.fromId; conn.fromId = conn.toId; conn.toId = t;
      const ta = conn.arrowFrom; conn.arrowFrom = conn.arrowTo; conn.arrowTo = ta;
      render(); showConnectionProps(conn); saveState();
    };
    document.getElementById('c-del').onclick = deleteSelected;
    if (direct) document.getElementById('c-rel').onclick = () => putRelationshipOn(conn);
  }

  function putRelationshipOn(conn) {
    const a = getElementCenter(getElement(conn.fromId)), b = getElementCenter(getElement(conn.toId));
    const rel = { id: state.nextId++, type: 'relationship', x: 0, y: 0, name: freshName('relationship'), attributes: [] };
    rel.x = Math.round(((a.x + b.x) / 2 - diamondWidth(rel) / 2) / 10) * 10;
    rel.y = Math.round(((a.y + b.y) / 2 - DIAMOND_H / 2) / 10) * 10;
    state.elements.push(rel);
    state.connections = state.connections.filter(c => c !== conn).concat(
      { ...conn, toId: rel.id, arrowTo: false },
      { ...conn, id: state.nextId++, fromId: rel.id, arrowFrom: false, isDouble: false, label: '' });
    selectElement(rel.id);
    saveState();
    focusNameField();
  }

  // ==================== TABS ====================
  function setupTabs() {
    const tabBtns = document.querySelectorAll('.tab-btn');
    const renderBtn = document.getElementById('render-btn');
    tabBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        tabBtns.forEach(b => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        document.getElementById('pane-' + btn.dataset.tab).classList.add('active');
        renderBtn.hidden = btn.dataset.tab !== 'er';
      });
    });
    document.querySelectorAll('.copy-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.target);
        if (!target || !target.value) return;
        const done = () => {
          btn.textContent = 'Copied';
          btn.classList.add('copied');
          setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('copied'); }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(target.value).then(done, () => setStatus('Copy was blocked. Select the text and copy it by hand.', true));
        } else {
          target.select();
          try { document.execCommand('copy'); done(); } catch (e) {}
        }
      });
    });
  }

  // ==================== KEEPING THE TEXT IN STEP ====================
  // writtenText is the notation for the diagram as it stands. shownText is what the box
  // held when it last matched the diagram; anything else in there is somebody's typing,
  // which is never overwritten.
  let writtenText = '', shownText = '';

  function syncOutputs() {
    const d = describe();
    const text = state.elements.length ? ERNotation.write(d) : '';
    schemaOutput.value = state.elements.length ? ERSql.write(d, state.title) : '';
    if (text !== writtenText) {
      const typing = erInput.value !== shownText;
      writtenText = text;
      if (!typing) shownText = erInput.value = text;
    }
    showDraft();
  }

  function showDraft() {
    const draft = erInput.value !== shownText && erInput.value !== writtenText;
    document.getElementById('draft-note').hidden = !draft;
    try {
      if (draft) localStorage.setItem('erDraft', erInput.value);
      else localStorage.removeItem('erDraft');
    } catch (e) {}
  }

  function setupDraft(saved) {
    erInput.addEventListener('input', showDraft);
    document.getElementById('draft-drop').addEventListener('click', () => {
      shownText = erInput.value = writtenText;
      showDraft();
    });
    if (saved && saved !== writtenText) { erInput.value = saved; showDraft(); }
  }

  // ==================== HELPERS ====================
  function createSVG(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    if (parent) parent.appendChild(el);
    return el;
  }

  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ==================== SAVE / LOAD / UNDO ====================
  function docSnapshot() {
    return JSON.stringify({ elements: state.elements, connections: state.connections, nextId: state.nextId, title: state.title });
  }

  function showTitle() {
    if (titleInput.value !== state.title) titleInput.value = state.title;
    const n = state.elements.filter(isEntity).length;
    document.getElementById('doc-count').textContent = count(n, 'entity', 'entities') + ', ' + count(state.elements.length - n, 'relationship');
  }

  function saveState(key) {
    const snap = docSnapshot();
    if (snap !== history.last) {
      const now = Date.now();
      const merge = key && key === history.key && now - history.at < 1500;
      if (!merge && history.last !== null) {
        history.undo.push(history.last);
        if (history.undo.length > 100) history.undo.shift();
      }
      history.redo = [];
      history.last = snap;
      history.key = key || null;
      history.at = now;
    }
    try { localStorage.setItem('erDiagram', snap); } catch (e) {}
    showTitle();
    syncOutputs();
    updateUndoButtons();
    // nothing selected means the checks are on show, and they may have changed
    if (!state.selectedIds.length && state.selectedConnId === null) showDefaultProps();
  }

  function undo() {
    if (!history.undo.length) return;
    history.redo.push(history.last);
    restore(history.undo.pop());
  }

  function redo() {
    if (!history.redo.length) return;
    history.undo.push(history.last);
    restore(history.redo.pop());
  }

  function restore(snap) {
    history.last = snap;
    history.key = null;
    applyDoc(JSON.parse(snap));
    report = null;  // it was about an import that has just been taken back
    state.connectFromId = null;
    state.drag = state.wire = null;
    // keep the selection if the things still exist, re-pointing the props panel at the new copies
    const kept = state.selectedIds.filter(id => getElement(id));
    if (kept.length) setSelection(kept);
    else if (state.selectedConnId !== null && getConnection(state.selectedConnId)) selectConnection(state.selectedConnId);
    else { clearSelection(); showDefaultProps(); render(); }
    try { localStorage.setItem('erDiagram', snap); } catch (e) {}
    showTitle();
    syncOutputs();
    updateUndoButtons();
  }

  function updateUndoButtons() {
    document.getElementById('undo-btn').disabled = !history.undo.length;
    document.getElementById('redo-btn').disabled = !history.redo.length;
  }

  function applyDoc(d) {
    state.elements = d.elements;
    state.connections = d.connections;
    state.nextId = d.nextId;
    state.title = d.title || '';
  }

  // Anything loaded from storage or a file goes through here, so a hand-edited
  // or foreign JSON file can't put odd types or shapes into the state.
  function cleanDoc(d) {
    if (!d || !Array.isArray(d.elements)) return null;
    const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v) : 0);
    const str = (v, max) => String(v == null ? '' : v).slice(0, max);
    const ids = new Set();
    const elements = [];
    d.elements.forEach(e => {
      if (!e || !TYPES.includes(e.type) || !Number.isInteger(e.id) || ids.has(e.id)) return;
      ids.add(e.id);
      elements.push({
        id: e.id, type: e.type, x: num(e.x), y: num(e.y), name: str(e.name, 80),
        attributes: (Array.isArray(e.attributes) ? e.attributes : []).slice(0, 200).filter(a => a).map(a => ({
          name: str(a.name, 80), pk: !!a.pk, discriminator: !!a.discriminator,
          multivalued: !!a.multivalued, derived: !!a.derived,
          dataType: /^[A-Za-z][\w(), ]{0,30}$/.test(a.dataType || '') ? a.dataType : ''
        }))
      });
    });
    const connections = [];
    (Array.isArray(d.connections) ? d.connections : []).forEach(c => {
      if (!c || !Number.isInteger(c.id) || ids.has(c.id) || !ids.has(c.fromId) || !ids.has(c.toId)) return;
      ids.add(c.id);
      connections.push({ id: c.id, fromId: c.fromId, toId: c.toId, arrowFrom: !!c.arrowFrom, arrowTo: !!c.arrowTo,
        isDouble: !!c.isDouble, label: str(c.label, 60), dashed: !!c.dashed });
    });
    const maxId = ids.size ? Math.max(...ids) : 0;
    const nextId = Number.isInteger(d.nextId) && d.nextId > maxId ? d.nextId : maxId + 1;
    return { elements, connections, nextId, title: str(d.title, 80) };
  }

  function loadState() {
    try {
      const d = cleanDoc(JSON.parse(localStorage.getItem('erDiagram')));
      if (d) { applyDoc(d); showTitle(); render(); syncOutputs(); }
    } catch (e) {}
  }

  function fileName(ext) {
    const slug = state.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
    return (slug || 'er-diagram') + '.' + ext;
  }

  function saveFile() {
    if (!state.elements.length) { setStatus('Nothing to save yet.', true); return; }
    const doc = { format: 'er-diagram', version: 1, title: state.title, elements: state.elements, connections: state.connections, nextId: state.nextId };
    download(fileName('json'), new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    setStatus('Saved ' + fileName('json'));
  }

  function readText(file, ok, fail) {
    if (file.size > 5 * 1024 * 1024) { fail('That file is too big (5 MB is the most).'); return; }
    const reader = new FileReader();
    reader.onload = () => ok(reader.result);
    reader.onerror = () => fail("Couldn't read " + file.name);
    reader.readAsText(file);
  }

  function openFile(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) openAny(file);
  }

  // A saved diagram, a SQL script or a file of ER notation, told apart by what's in it.
  function openAny(file) {
    readText(file, text => {
      let d = null;
      try { d = cleanDoc(JSON.parse(text)); } catch (err) {}
      if (d && d.elements.length) {
        report = null;
        applyDoc(d);
        clearSelection();
        showTitle(); render(); showDefaultProps(); centerView(); saveState();
        setStatus('Opened ' + file.name);
      } else if (HAS_TABLES.test(text)) {
        const problem = importSQL(text);
        if (problem) setStatus(problem, true);
      } else if (/^\s*(ENTITY|WEAK)\s/im.test(text)) {
        erInput.value = text;
        parseAndRender('');
      } else {
        setStatus(file.name + " isn't a saved diagram, a SQL script or ER notation.", true);
      }
    }, msg => setStatus(msg, true));
  }

  // ==================== EXPORT ====================
  // Mirrors the :root:not([data-theme="light"]) .er-svg rules in style.css. The two dark
  // looks differ in the paper and the headers, which come from the page as it is.
  function darkInk() {
    const css = getComputedStyle(document.documentElement);
    const paper = css.getPropertyValue('--bg').trim(), head = css.getPropertyValue('--grid-major').trim();
    return {
      paper,
      marks: {
        shape: { fill: paper, stroke: '#b0b0b0' },
        hdr: { fill: head },
        rel: { fill: paper, stroke: '#b0b0b0' },
        ink: { stroke: '#b0b0b0' },
        'ink-fill': { fill: '#b0b0b0' },
        lbl: { fill: '#fafafa' },
        soft: { fill: '#b0b0b0' },
        'attr-box': { fill: paper, stroke: '#6a6a6a' }
      }
    };
  }

  // Images come out light unless the Export menu box is ticked and dark is showing.
  function exportInDark() {
    return document.getElementById('export-dark').checked && !isLightTheme();
  }

  // Images carry their lettering with them, so they look the same where it isn't installed.
  let fontFace = null;
  function loadFontFace() {
    if (!fontFace) {
      fontFace = fetch('fonts/jetbrains-mono.woff2').then(res => (res.ok ? res.arrayBuffer() : Promise.reject(new Error('font')))).then(buf => {
        let bin = '';
        new Uint8Array(buf).forEach(b => { bin += String.fromCharCode(b); });
        return `@font-face{font-family:"JetBrains Mono";font-weight:100 800;src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2")}`;
      }).catch(() => { fontFace = null; return ''; });
    }
    return fontFace;
  }

  function drawTitleBlock(parent, right, top, dark) {
    const ink = dark ? dark.marks.ink.stroke : INK, soft = dark ? dark.marks.soft.fill : PAPER.soft.fill;
    const title = state.title || 'Untitled';
    const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const w1 = Math.max(150, textWidth(title, 14, 700) + 24), w2 = 110, h = 44, x = right - w1 - w2;
    const g = createSVG('g', {}, parent);
    createSVG('rect', { x, y: top, width: w1 + w2, height: h, fill: 'none', stroke: ink, 'stroke-width': 1.4 }, g);
    createSVG('line', { x1: x + w1, y1: top, x2: x + w1, y2: top + h, stroke: ink, 'stroke-width': 1 }, g);
    [[x, 'Title', title, 14, 700], [x + w1, 'Date', date, 12, 400]].forEach(([cx, small, big, size, weight]) => {
      createSVG('text', { x: cx + 8, y: top + 13, 'font-size': '10px', fill: soft }, g).textContent = small;
      createSVG('text', { x: cx + 8, y: top + 33, 'font-size': size + 'px', 'font-weight': weight, fill: ink }, g).textContent = big;
    });
    return w1 + w2;
  }

  // A trimmed copy of the canvas: no grid, no selection, fitted to the diagram.
  function buildExportSVG(scale, face) {
    let b = { minX: 0, minY: 0, maxX: 800, maxY: 600 };
    if (state.elements.length) b = diagramBounds();
    const pad = 40;
    let ew = b.maxX - b.minX + pad * 2, eh = b.maxY - b.minY + pad * 2;
    const c = svg.cloneNode(true);
    c.removeAttribute('class'); c.removeAttribute('id'); c.removeAttribute('tabindex'); c.removeAttribute('role'); c.removeAttribute('aria-label');
    ['#grid-bg', 'defs', '#overlay-layer'].forEach(sel => { const n = c.querySelector(sel); if (n) n.remove(); });
    c.querySelectorAll('.selected,.connect-highlight').forEach(e => { e.classList.remove('selected'); e.classList.remove('connect-highlight'); });
    const dark = exportInDark() && darkInk();
    if (dark) {
      Object.keys(dark.marks).forEach(cls => {
        c.querySelectorAll('.' + cls).forEach(node => {
          Object.entries(dark.marks[cls]).forEach(([k, v]) => node.setAttribute(k, v));
        });
      });
    }
    if (document.getElementById('export-title').checked) {
      ew = Math.max(ew, drawTitleBlock(c, b.minX - pad + ew - 14, b.maxY + pad, dark) + 28);
      eh += 58;
    }
    // browsers give up on canvases much past 16,000 pixels a side
    scale = Math.min(scale, 16000 / Math.max(ew, eh), Math.sqrt(1.5e8 / (ew * eh)));
    c.setAttribute('viewBox', `${b.maxX + pad - ew} ${b.minY - pad} ${ew} ${eh}`);
    c.setAttribute('width', ew * scale); c.setAttribute('height', eh * scale);
    c.setAttribute('font-family', LETTERING);
    if (face) c.insertBefore(createSVG('style', {}), c.firstChild).textContent = face;
    const bgColor = dark ? dark.paper : 'white';
    const vb = c.getAttribute('viewBox').split(' ');
    const bg = createSVG('rect', { x: vb[0], y: vb[1], width: ew, height: eh, fill: bgColor });
    c.insertBefore(bg, c.firstChild);
    return { node: c, w: ew * scale, h: eh * scale, bg: bgColor };
  }

  async function exportSVG() {
    if (!state.elements.length) { setStatus('Nothing to export yet.', true); return; }
    const out = buildExportSVG(1, await loadFontFace());
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(out.node);
    download(fileName('svg'), new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    setStatus('Exported ' + fileName('svg'));
  }

  async function makePNG() {
    const out = buildExportSVG(2, await loadFontFace());
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(out.node)], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('That didn\'t work. Try SVG.')); img.src = url; });
      if (img.decode) await img.decode().catch(() => {});
      const cvs = document.createElement('canvas');
      cvs.width = Math.round(out.w); cvs.height = Math.round(out.h);
      const ctx = cvs.getContext('2d');
      ctx.fillStyle = out.bg; ctx.fillRect(0, 0, cvs.width, cvs.height);
      ctx.drawImage(img, 0, 0, cvs.width, cvs.height);
      const png = await new Promise(ok => cvs.toBlob(ok, 'image/png'));
      if (!png) throw new Error('This diagram is too large for a PNG. Try SVG.');
      return png;
    } finally { URL.revokeObjectURL(url); }
  }

  async function exportPNG() {
    if (!state.elements.length) { setStatus('Nothing to export yet.', true); return; }
    try {
      download(fileName('png'), await makePNG());
      setStatus('Exported ' + fileName('png'));
    } catch (e) { setStatus(e.message, true); }
  }

  async function copyPNG() {
    if (!state.elements.length) { setStatus('Nothing to copy yet.', true); return; }
    try {
      // the promise goes in whole: Safari only allows it inside the click
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': makePNG() })]);
      setStatus('Copied the picture');
    } catch (e) { setStatus('The browser blocked copying. Export a PNG instead.', true); }
  }

  function exportSQL() {
    const sql = schemaOutput.value;
    if (!sql) { setStatus('Nothing to export yet.', true); return; }
    const name = state.title ? fileName('sql') : 'schema.sql';
    download(name, new Blob([sql + '\n'], { type: 'text/plain;charset=utf-8' }));
    setStatus('Exported ' + name);
  }

  window.ERApp = { state, render, saveState, setTool, deselectAll, setSelection, showDefaultProps, updateViewBox, getElementCenter,
    elemBox, undo, redo, describe, importSQL, cleanDoc, duplicateSelected, alignSelected, distributeSelected, autoLayout, diagramProblems };
  document.addEventListener('DOMContentLoaded', init);
})();
