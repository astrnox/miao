(function () {
  'use strict';

  var S = window.MeowdokuSolver;
  var D = window.MeowdokuDetector;

  var MAX_WORK = 1000;
  var CANVAS_FONT = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", sans-serif';

  var NEW_REGION_COLORS = [
    [255, 179, 102],
    [111, 196, 255],
    [255, 138, 193],
    [146, 224, 144],
    [186, 156, 255],
    [255, 214, 102],
    [98, 211, 199],
    [255, 143, 125],
    [158, 183, 255],
    [210, 157, 255],
    [125, 214, 165],
    [255, 177, 225]
  ];

  var els = {
    uploadSection: document.getElementById('uploadSection'),
    uploadError: document.getElementById('uploadError'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('fileInput'),
    workspace: document.getElementById('workspace'),
    sizePill: document.getElementById('sizePill'),
    regionPill: document.getElementById('regionPill'),
    confPill: document.getElementById('confPill'),
    changeImageBtn: document.getElementById('changeImageBtn'),
    notice: document.getElementById('notice'),
    previewHint: document.getElementById('previewHint'),
    originalWrap: document.getElementById('originalWrap'),
    originalCanvas: document.getElementById('originalCanvas'),
    downloadBtn: document.getElementById('downloadBtn'),
    sizeInput: document.getElementById('sizeInput'),
    redetectBtn: document.getElementById('redetectBtn'),
    cropBtn: document.getElementById('cropBtn'),
    toolHint: document.getElementById('toolHint'),
    boardCanvas: document.getElementById('boardCanvas'),
    palette: document.getElementById('palette'),
    addRegionBtn: document.getElementById('addRegionBtn'),
    solveBtn: document.getElementById('solveBtn'),
    resetEditsBtn: document.getElementById('resetEditsBtn'),
    result: document.getElementById('result'),
    resultStatus: document.getElementById('resultStatus'),
    copyBtn: document.getElementById('copyBtn'),
    coordList: document.getElementById('coordList'),
    previewDetails: document.getElementById('previewDetails'),
    editDetails: document.getElementById('editDetails'),
    solveStateHint: document.getElementById('solveStateHint')
  };

  var state = {
    img: null,
    origW: 0,
    origH: 0,
    work: null,
    rectWork: null,
    n: null,
    board: null,
    regions: [],
    selectedRegion: 0,
    solution: null,
    solveRes: null,
    avgConf: 0,
    confidence: 0,
    reliable: false,
    detectWarnings: [],
    errorMessage: '',
    busy: '',
    autoSnapshot: null,
    tool: 'paint',
    cropDrag: null,
    painting: false,
    paintStroke: null,
    origView: { cssW: 0, cssH: 0 }
  };

  var busySeq = 0;

  // ---------- small helpers ----------

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function rgbCss(c) {
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
  }

  function luminance(c) {
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  }

  function colorDistance(a, b) {
    var dr = a[0] - b[0];
    var dg = a[1] - b[1];
    var db = a[2] - b[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function regionLetter(id) {
    if (id < 26) return String.fromCharCode(65 + id);
    return String(id + 1);
  }

  function copyRect(r) {
    return { x: r.x, y: r.y, w: r.w, h: r.h };
  }

  function deepBoard(board) {
    return board.map(function (row) {
      return row.slice();
    });
  }

  function deepRegions(regions) {
    return regions.map(function (r) {
      return { color: r.color.slice(), count: r.count };
    });
  }

  function countCells() {
    var counts = new Array(state.regions.length).fill(0);
    if (!state.board) return counts;
    for (var r = 0; r < state.n; r++) {
      for (var c = 0; c < state.n; c++) {
        var id = state.board[r][c];
        if (id >= 0 && id < counts.length) counts[id]++;
      }
    }
    return counts;
  }

  function activeRegionCount() {
    var counts = countCells();
    var n = 0;
    for (var i = 0; i < counts.length; i++) if (counts[i] > 0) n++;
    return n;
  }

  // ---------- setup ----------

  function init() {
    if (window.MeowdokuAndroid) {
      var apkLink = document.getElementById('webOnlyApk');
      if (apkLink) apkLink.hidden = true;
    }
    if (els.previewDetails) {
      els.previewDetails.open = window.innerWidth >= 900;
      els.previewDetails.addEventListener('toggle', function () {
        if (els.previewDetails.open) renderOriginal();
      });
    }
    bindEvents();
    renderAll();
  }

  /**
   * Show a busy notice, let the browser paint it, then run heavy work.
   * A token prevents stale detection results from overwriting newer ones.
   */
  function runBusy(label, work) {
    var seq = ++busySeq;
    state.busy = label || '处理中…';
    renderAll();
    setTimeout(function () {
      if (seq !== busySeq) return;
      try {
        work();
      } catch (err) {
        state.errorMessage = '处理出错：' + (err && err.message ? err.message : err);
      }
      state.busy = '';
      renderAll();
    }, 30);
  }

  function resetBoardState() {
    state.rectWork = null;
    state.n = null;
    state.board = null;
    state.regions = [];
    state.selectedRegion = 0;
    state.solution = null;
    state.solveRes = null;
    state.avgConf = 0;
    state.confidence = 0;
    state.reliable = false;
    state.detectWarnings = [];
    state.errorMessage = '';
    state.autoSnapshot = null;
    state.cropDrag = null;
    state.painting = false;
    state.paintStroke = null;
    setTool('paint');
  }

  function setTool(tool) {
    state.tool = tool;
    var cropping = tool === 'crop';
    if (cropping) {
      if (els.editDetails) els.editDetails.open = true;
      if (els.previewDetails) els.previewDetails.open = true;
    }
    els.cropBtn.setAttribute('aria-pressed', cropping ? 'true' : 'false');
    els.originalCanvas.classList.toggle('cropping', cropping);
    els.toolHint.textContent = cropping
      ? '在原图上按住并拖拽，框出完整的棋盘区域，松开后自动重新识别'
      : '识别不准时，可先在原图上拖拽框出棋盘';
    els.boardCanvas.style.cursor = cropping ? 'default' : state.board ? 'pointer' : 'default';
  }

  // ---------- image loading ----------

  function showUploadError(msg) {
    if (els.workspace && !els.workspace.hidden) {
      state.errorMessage = msg || '';
      renderAll();
      return;
    }
    if (!els.uploadError) return;
    if (msg) {
      els.uploadError.textContent = msg;
      els.uploadError.hidden = false;
    } else {
      els.uploadError.hidden = true;
      els.uploadError.textContent = '';
    }
  }

  function loadImgElement(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('图片解码失败'));
      };
      img.src = url;
    });
  }

  function loadFile(file) {
    if (!file) return;
    showUploadError('');
    if (file.type && file.type.indexOf('image/') !== 0) {
      showUploadError('请选择图片文件（PNG、JPG、WebP 等）。');
      return;
    }
    var p;
    if (typeof createImageBitmap === 'function') {
      p = createImageBitmap(file).catch(function () {
        return loadImgElement(file);
      });
    } else {
      p = loadImgElement(file);
    }
    p.then(function (bmp) {
      initWithBitmap(bmp);
    }).catch(function (err) {
      showUploadError('无法读取这张图片：' + (err && err.message ? err.message : '未知错误'));
    });
  }

  function initWithBitmap(bmp) {
    if (!bmp || !bmp.width || !bmp.height) {
      showUploadError('图片尺寸无效。');
      return;
    }
    state.img = bmp;
    state.origW = bmp.width;
    state.origH = bmp.height;

    var scale = Math.min(1, MAX_WORK / Math.max(state.origW, state.origH));
    var ww = Math.max(1, Math.round(state.origW * scale));
    var wh = Math.max(1, Math.round(state.origH * scale));
    var c = document.createElement('canvas');
    c.width = ww;
    c.height = wh;
    var cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(bmp, 0, 0, ww, wh);
    var imgData = cx.getImageData(0, 0, ww, wh);
    state.work = { width: ww, height: wh, data: imgData.data };

    resetBoardState();
    els.uploadSection.hidden = true;
    els.workspace.hidden = false;
    els.sizeInput.value = '';

    var work = state.work;
    runBusy('正在识别棋盘…', function () {
      var res = null;
      try {
        res = D.detect(work);
      } catch (err) {
        res = { ok: false, error: '识别过程出错：' + (err && err.message ? err.message : err) };
      }
      if (res && res.ok) {
        applyDetection(res);
      } else {
        state.errorMessage = ((res && res.error) || '未能在截图中找到棋盘') + '。请点击「框选棋盘范围」，在原图上拖拽框出完整棋盘。';
        setTool('crop');
      }
    });
  }

  // ---------- detection results ----------

  function applyDetection(res) {
    state.errorMessage = '';
    state.rectWork = copyRect(res.bbox);
    state.n = res.n;
    state.board = deepBoard(res.board);
    state.regions = res.regions.map(function (r) {
      return { color: r.color.slice(), count: r.count };
    });
    state.selectedRegion = 0;
    state.avgConf = res.avgConf || 0;
    state.confidence = res.confidence || 0;
    state.reliable = !!res.reliable;
    state.detectWarnings = (res.warnings || []).filter(function (w) {
      // These two are recomputed live from the editable board.
      return w.indexOf('自动识别到') !== 0 && w.indexOf('部分格子的颜色置信度') !== 0;
    });
    state.solution = null;
    state.solveRes = null;
    state.autoSnapshot = {
      rect: copyRect(state.rectWork),
      n: state.n,
      board: deepBoard(state.board),
      regions: deepRegions(state.regions),
      avgConf: state.avgConf,
      confidence: state.confidence,
      reliable: state.reliable,
      detectWarnings: state.detectWarnings.slice()
    };
    setTool('paint');
    maybeAutoSolve();
  }

  function resample() {
    if (!state.work || !state.rectWork) return;
    if (state.busy) return;
    var raw = (els.sizeInput.value || '').trim();
    var options = {};
    if (raw !== '') {
      var n = Number(raw);
      if (!Number.isInteger(n) || n < 2) {
        state.errorMessage = '棋盘边长请输入大于等于 2 的整数；留空则自动识别。';
        renderAll();
        return;
      }
      var maxN = Math.max(2, Math.floor(Math.min(state.rectWork.w, state.rectWork.h) / 4));
      if (n > maxN) {
        state.errorMessage = '棋盘边长 ' + n + ' 超过这张截图能分辨的范围（最多约 ' + maxN + ' 列）。';
        renderAll();
        return;
      }
      options.n = n;
    }
    var work = state.work;
    var rect = state.rectWork;
    runBusy('正在重新采样…', function () {
      var res = null;
      try {
        res = D.analyze(work, rect, options);
      } catch (err) {
        res = { ok: false, error: '识别过程出错：' + (err && err.message ? err.message : err) };
      }
      if (res && res.ok) {
        applyDetection(res);
      } else {
        state.errorMessage = (res && res.error) || '重新采样失败';
      }
    });
  }

  // ---------- rendering ----------

  function renderAll() {
    renderOriginal();
    renderBoard();
    renderPalette();
    updateStatusUI();
    renderResult();
    updateButtons();
  }

  function updateButtons() {
    var hasRect = !!(state.work && state.rectWork);
    var busy = !!state.busy;
    els.sizeInput.disabled = !hasRect || busy;
    els.redetectBtn.disabled = !hasRect || busy;
    els.addRegionBtn.disabled = !state.board || busy;
    els.solveBtn.disabled = !state.board || busy;
    els.resetEditsBtn.disabled = !state.autoSnapshot || busy;
    els.cropBtn.disabled = !state.img || busy;
    els.downloadBtn.disabled = !(state.solution && state.img);
    els.changeImageBtn.disabled = busy;
    els.palette.classList.toggle('is-busy', busy);
  }

  function renderOriginal() {
    var canvas = els.originalCanvas;
    if (!state.img) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var wrapW = Math.max(220, els.originalWrap.clientWidth - 24);
    var maxH = Math.max(220, Math.min(window.innerHeight * (window.innerWidth < 560 ? 0.5 : 0.68), 760));
    var s = Math.min(wrapW / state.origW, maxH / state.origH);
    var cssW = Math.max(1, Math.round(state.origW * s));
    var cssH = Math.max(1, Math.round(state.origH * s));

    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    state.origView = { cssW: cssW, cssH: cssH };

    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(state.img, 0, 0, cssW, cssH);

    if (state.rectWork && state.n && state.work) {
      var sx = cssW / state.work.width;
      var sy = cssH / state.work.height;
      var rect = {
        x: state.rectWork.x * sx,
        y: state.rectWork.y * sy,
        w: state.rectWork.w * sx,
        h: state.rectWork.h * sy
      };
      drawGridLines(ctx, rect, state.n);

      if (state.solution) {
        var cw = rect.w / state.n;
        var ch = rect.h / state.n;
        for (var r = 0; r < state.n; r++) {
          var col = state.solution[r];
          if (col === undefined || col < 0 || col >= state.n) continue;
          drawCat(ctx, rect.x + (col + 0.5) * cw, rect.y + (r + 0.5) * ch, Math.min(cw, ch) * 0.66);
        }
      }
    }

    if (state.cropDrag) {
      var d = state.cropDrag;
      var x = Math.min(d.x0, d.x1) * cssW;
      var y = Math.min(d.y0, d.y1) * cssH;
      var w = Math.abs(d.x1 - d.x0) * cssW;
      var h = Math.abs(d.y1 - d.y0) * cssH;
      ctx.save();
      ctx.fillStyle = 'rgba(91, 75, 232, 0.14)';
      ctx.strokeStyle = '#5b4be8';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }
  }

  function drawGridLines(ctx, rect, n) {
    var cw = rect.w / n;
    var ch = rect.h / n;
    var base = Math.max(1, Math.min(cw, ch) / 55);
    ctx.save();
    ctx.lineCap = 'round';
    for (var pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass === 0 ? 'rgba(255,255,255,0.9)' : 'rgba(68,53,180,0.75)';
      ctx.lineWidth = pass === 0 ? 3 * base : 1.4 * base;
      ctx.beginPath();
      for (var i = 0; i <= n; i++) {
        var x = rect.x + i * cw;
        ctx.moveTo(x, rect.y);
        ctx.lineTo(x, rect.y + rect.h);
        var y = rect.y + i * ch;
        ctx.moveTo(rect.x, y);
        ctx.lineTo(rect.x + rect.w, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawCat(ctx, cx, cy, size) {
    var s = size / 100;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s, s);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    ctx.beginPath();
    ctx.moveTo(-31, -6);
    ctx.lineTo(-35, -44);
    ctx.lineTo(-10, -28);
    ctx.quadraticCurveTo(0, -32, 10, -28);
    ctx.lineTo(35, -44);
    ctx.lineTo(31, -6);
    ctx.bezierCurveTo(43, 8, 39, 39, 0, 41);
    ctx.bezierCurveTo(-39, 39, -43, 8, -31, -6);
    ctx.closePath();
    ctx.fillStyle = '#2a2347';
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-13, 4, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(13, 4, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#2a2347';
    ctx.beginPath();
    ctx.arc(-12, 5, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(14, 5, 2.6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ff9ec4';
    ctx.beginPath();
    ctx.moveTo(-4, 15);
    ctx.lineTo(4, 15);
    ctx.lineTo(0, 20);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function renderBoard() {
    var canvas = els.boardCanvas;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var wrapW = canvas.parentElement ? canvas.parentElement.clientWidth : 360;
    var cap = Math.min(460, Math.max(200, window.innerHeight * 0.6));
    var css = Math.max(180, Math.min(cap, wrapW || 320));
    canvas.style.width = css + 'px';
    canvas.style.height = css + 'px';
    canvas.width = Math.round(css * dpr);
    canvas.height = Math.round(css * dpr);

    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, css, css);

    if (!state.board || !state.n) {
      ctx.fillStyle = '#f4f1fb';
      ctx.fillRect(0, 0, css, css);
      ctx.fillStyle = '#8a84a3';
      ctx.font = '500 14px ' + CANVAS_FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(state.busy || '等待棋盘识别…', css / 2, css / 2);
      return;
    }

    var n = state.n;
    var cw = css / n;
    var ch = css / n;

    // cell fills
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        var rid = state.board[r][c];
        var col = state.regions[rid] ? state.regions[rid].color : [232, 230, 242];
        ctx.fillStyle = rgbCss(col);
        ctx.fillRect(c * cw - 0.3, r * ch - 0.3, cw + 0.6, ch + 0.6);
      }
    }

    // thin cell grid
    ctx.strokeStyle = 'rgba(35,31,58,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var i = 1; i < n; i++) {
      ctx.moveTo(i * cw, 0);
      ctx.lineTo(i * cw, css);
      ctx.moveTo(0, i * ch);
      ctx.lineTo(css, i * ch);
    }
    ctx.stroke();

    // region boundaries
    ctx.strokeStyle = 'rgba(35,31,58,0.55)';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (r = 0; r < n; r++) {
      for (c = 0; c < n; c++) {
        if (r === 0 || state.board[r - 1][c] !== state.board[r][c]) {
          ctx.moveTo(c * cw, r * ch);
          ctx.lineTo((c + 1) * cw, r * ch);
        }
        if (c === 0 || state.board[r][c - 1] !== state.board[r][c]) {
          ctx.moveTo(c * cw, r * ch);
          ctx.lineTo(c * cw, (r + 1) * ch);
        }
        if (c === n - 1) {
          ctx.moveTo((c + 1) * cw, r * ch);
          ctx.lineTo((c + 1) * cw, (r + 1) * ch);
        }
        if (r === n - 1) {
          ctx.moveTo(c * cw, (r + 1) * ch);
          ctx.lineTo((c + 1) * cw, (r + 1) * ch);
        }
      }
    }
    ctx.stroke();

    // region letters (top-left of each cell)
    if (cw >= 22) {
      var fontSize = Math.max(10, Math.min(13, Math.round(cw * 0.2)));
      ctx.font = '700 ' + fontSize + 'px ' + CANVAS_FONT;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      for (r = 0; r < n; r++) {
        for (c = 0; c < n; c++) {
          var id = state.board[r][c];
          var color = state.regions[id] ? state.regions[id].color : [232, 230, 242];
          var light = luminance(color) > 150;
          var label = regionLetter(id);
          var x = c * cw + cw * 0.08;
          var y = r * ch + ch * 0.07;
          ctx.lineWidth = 3;
          ctx.strokeStyle = light ? 'rgba(255,255,255,0.75)' : 'rgba(20,16,40,0.55)';
          ctx.strokeText(label, x, y);
          ctx.fillStyle = light ? '#2a2347' : '#ffffff';
          ctx.fillText(label, x, y);
        }
      }
    }

    // solution cats
    if (state.solution) {
      for (r = 0; r < n; r++) {
        var solC = state.solution[r];
        if (solC === undefined || solC < 0 || solC >= n) continue;
        drawCat(ctx, (solC + 0.5) * cw, (r + 0.5) * ch, Math.min(cw, ch) * 0.68);
      }
    }
  }

  function renderPalette() {
    els.palette.innerHTML = '';
    if (!state.board) return;
    var counts = countCells();
    for (var id = 0; id < state.regions.length; id++) {
      var reg = state.regions[id];
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (id === state.selectedRegion ? ' selected' : '');
      btn.setAttribute('aria-pressed', id === state.selectedRegion ? 'true' : 'false');
      btn.setAttribute('data-region', String(id));

      var sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = rgbCss(reg.color);
      var label = document.createElement('span');
      label.className = 'chip-label';
      label.textContent = '区域 ' + regionLetter(id);
      var cnt = document.createElement('span');
      cnt.className = 'chip-count';
      cnt.textContent = String(counts[id] || 0);

      btn.appendChild(sw);
      btn.appendChild(label);
      btn.appendChild(cnt);
      (function (regionId) {
        btn.addEventListener('click', function () {
          selectRegion(regionId);
        });
      })(id);
      els.palette.appendChild(btn);
    }
  }

  function updateStatusUI() {
    var hasBoard = !!state.board;
    if (els.solveStateHint) {
      if (state.busy) els.solveStateHint.textContent = state.busy;
      else if (hasBoard && state.solution && state.solveRes && state.solveRes.status === 'unique') els.solveStateHint.textContent = '已自动识别并求解';
      else if (hasBoard && !state.reliable) els.solveStateHint.textContent = '识别结果可能有误，可在下方手动修正';
      else if (hasBoard) els.solveStateHint.textContent = '识别已完成';
      else els.solveStateHint.textContent = '识别完成后会自动求解';
    }
    if (hasBoard) {
      var counts = countCells();
      var active = 0;
      for (var i = 0; i < counts.length; i++) if (counts[i] > 0) active++;
      els.sizePill.textContent = '棋盘 ' + state.n + ' × ' + state.n;
      els.regionPill.textContent = '区域 ' + active + ' / ' + state.n;
      els.regionPill.className = 'pill ' + (active === state.n ? 'ok' : 'warn');
      els.confPill.textContent = '置信度 ' + state.confidence + '%';
      els.confPill.className = 'pill ' + (state.reliable || state.confidence >= 50 ? '' : 'warn');
    } else {
      els.sizePill.textContent = '棋盘 —';
      els.regionPill.textContent = '区域 —';
      els.regionPill.className = 'pill';
      els.confPill.textContent = '置信度 —';
      els.confPill.className = 'pill';
    }

    if (state.busy) {
      els.notice.textContent = state.busy;
      els.notice.className = 'notice info';
      els.notice.hidden = false;
      return;
    }

    var msgs = [];
    var kind = 'warn';
    if (state.errorMessage) {
      msgs.push(state.errorMessage);
      kind = 'error';
    }
    if (hasBoard) {
      var activeCount = activeRegionCount();
      if (activeCount !== state.n) {
        msgs.push(
          '当前区域数 ' + activeCount + ' 与棋盘边长 ' + state.n + ' 不一致：每行、每列、每个区域各一只猫，区域数必须等于 ' +
            state.n + '。可以「新增区域」拆分，或选一个区域后涂抹其他格子来合并。'
        );
      }
      if (!state.reliable && state.avgConf && state.avgConf < 0.5) {
        msgs.push('颜色识别置信度偏低（' + Math.round(state.avgConf * 100) + '%），请对照原图校对区域。');
      }
      for (var w = 0; w < state.detectWarnings.length; w++) msgs.push(state.detectWarnings[w]);
    }
    if (msgs.length) {
      els.notice.textContent = msgs.join(' ');
      els.notice.className = 'notice' + (kind === 'error' ? ' error' : '');
      els.notice.hidden = false;
    } else {
      els.notice.hidden = true;
      els.notice.textContent = '';
      els.notice.className = 'notice';
    }
  }

  // ---------- editing ----------

  function compactRegions(preferOldId) {
    var counts = countCells();
    var map = new Map();
    var newRegions = [];
    for (var oldId = 0; oldId < state.regions.length; oldId++) {
      var count = counts[oldId] || 0;
      if (count > 0 || oldId === preferOldId) {
        map.set(oldId, newRegions.length);
        newRegions.push({ color: state.regions[oldId].color.slice(), count: count });
      }
    }
    var newBoard = state.board.map(function (row) {
      return row.map(function (id) {
        return map.has(id) ? map.get(id) : 0;
      });
    });
    state.board = newBoard;
    state.regions = newRegions;
    state.selectedRegion = map.has(preferOldId) ? map.get(preferOldId) : 0;
    return state.selectedRegion;
  }

  function selectRegion(id) {
    if (!state.board || !state.regions[id]) return;
    if (id === state.selectedRegion) return;
    compactRegions(id);
    invalidateSolution();
    renderAll();
  }

  function hslToRgb(h, s, v) {
    var i = Math.floor(h * 6);
    var f = h * 6 - i;
    var p = v * (1 - s);
    var q = v * (1 - f * s);
    var t = v * (1 - (1 - f) * s);
    var r, g, b;
    switch (i % 6) {
      case 0: r = v; g = t; b = p; break;
      case 1: r = q; g = v; b = p; break;
      case 2: r = p; g = v; b = t; break;
      case 3: r = p; g = q; b = v; break;
      case 4: r = t; g = p; b = v; break;
      default: r = v; g = p; b = q; break;
    }
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  function farFromExisting(cand, minDist) {
    for (var j = 0; j < state.regions.length; j++) {
      if (colorDistance(cand, state.regions[j].color) < minDist) return false;
    }
    return true;
  }

  function nextRegionColor() {
    for (var i = 0; i < NEW_REGION_COLORS.length; i++) {
      if (farFromExisting(NEW_REGION_COLORS[i], 55)) return NEW_REGION_COLORS[i].slice();
    }
    // Unlimited palette: generate new hues with the golden angle.
    var base = state.regions.length;
    var fallback = null;
    for (var attempt = 0; attempt < 40; attempt++) {
      var hue = ((base + attempt) * 0.61803398875 + 0.11) % 1;
      var sat = 0.5 + ((base + attempt) % 4) * 0.07;
      var val = 0.86;
      var cand = hslToRgb(hue, sat, val);
      if (!fallback) fallback = cand;
      if (farFromExisting(cand, 40)) return cand;
    }
    return fallback;
  }

  function addRegion() {
    if (!state.board) return;
    compactRegions(null);
    state.regions.push({ color: nextRegionColor(), count: 0 });
    state.selectedRegion = state.regions.length - 1;
    invalidateSolution();
    renderAll();
  }

  function invalidateSolution() {
    state.solution = null;
    state.solveRes = null;
  }

  function boardCellFromEvent(ev) {
    if (!state.board || !state.n) return null;
    var rect = els.boardCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var x = (ev.clientX - rect.left) / rect.width;
    var y = (ev.clientY - rect.top) / rect.height;
    if (x < 0 || y < 0 || x >= 1 || y >= 1) return null;
    return {
      r: Math.min(state.n - 1, Math.floor(y * state.n)),
      c: Math.min(state.n - 1, Math.floor(x * state.n))
    };
  }

  function paintCell(cell) {
    var key = cell.r + ',' + cell.c;
    if (state.paintStroke.has(key)) return;
    state.paintStroke.add(key);
    if (state.board[cell.r][cell.c] === state.selectedRegion) return;
    state.board[cell.r][cell.c] = state.selectedRegion;
    renderBoard();
  }

  function finishPaintStroke() {
    if (!state.painting && !state.paintStroke) return;
    state.painting = false;
    state.paintStroke = null;
    compactRegions(state.selectedRegion);
    invalidateSolution();
    renderAll();
  }

  // ---------- crop selection ----------

  function origNormFromEvent(ev) {
    var rect = els.originalCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: clamp((ev.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((ev.clientY - rect.top) / rect.height, 0, 1)
    };
  }

  function handleCropSelection(d) {
    if (!state.work) return;
    var nx0 = Math.min(d.x0, d.x1);
    var nx1 = Math.max(d.x0, d.x1);
    var ny0 = Math.min(d.y0, d.y1);
    var ny1 = Math.max(d.y0, d.y1);
    var rect = {
      x: nx0 * state.work.width,
      y: ny0 * state.work.height,
      w: (nx1 - nx0) * state.work.width,
      h: (ny1 - ny0) * state.work.height
    };
    if (rect.w < 32 || rect.h < 32) {
      renderOriginal();
      return;
    }
    var work = state.work;
    runBusy('正在识别框选区域…', function () {
      var res = null;
      try {
        res = D.detect(work, { rect: rect });
      } catch (err) {
        res = { ok: false, error: '识别过程出错：' + (err && err.message ? err.message : err) };
      }
      if (res && res.ok) {
        applyDetection(res);
      } else {
        state.errorMessage = ((res && res.error) || '框选区域内未能识别出棋盘') + '。请重新框选，确保框内包含完整棋盘。';
      }
    });
  }

  // ---------- solving ----------

  function computeSolution() {
    if (!state.board) return;
    var res;
    try {
      res = S.solve(state.board, { limit: 2 });
    } catch (err) {
      res = { status: 'invalid', error: err && err.message ? err.message : String(err), solutions: [] };
    }
    state.solveRes = res;
    state.solution = res.solutions && res.solutions.length ? res.solutions[0].slice() : null;
  }

  /**
   * When recognition is reliable, solve immediately so the user does not have
   * to verify the board or press a button; only open the correction panel when
   * the result is uncertain.
   */
  function maybeAutoSolve() {
    if (!state.board) return;
    if (state.reliable) {
      computeSolution();
      var st = state.solveRes && state.solveRes.status;
      if (st !== 'unique' && els.editDetails) els.editDetails.open = true;
      return;
    }
    // Even if a soft warning was raised, an exact region count plus a unique
    // solution is strong enough to show the answer straight away.
    if (activeRegionCount() === state.n) {
      computeSolution();
      if (state.solveRes && state.solveRes.status === 'unique') {
        state.reliable = true;
        state.detectWarnings = [];
        return;
      }
    }
    if (els.editDetails) els.editDetails.open = true;
  }

  function solveCurrent() {
    if (!state.board || state.busy) return;
    computeSolution();
    if (state.solveRes && state.solveRes.status === 'unique' && els.editDetails) {
      els.editDetails.open = false;
    }
    renderAll();
    if (!els.result.hidden) {
      try {
        els.result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } catch (e) {
        /* ignore */
      }
    }
  }

  function renderResult() {
    var res = state.solveRes;
    if (!res) {
      els.result.hidden = true;
      els.resultStatus.textContent = '';
      els.resultStatus.className = 'result-status';
      els.coordList.innerHTML = '';
      els.copyBtn.hidden = true;
      return;
    }
    els.result.hidden = false;
    var text = '';
    var tone = '';
    if (res.status === 'unique') {
      text = '已找到唯一解';
      tone = 'ok';
    } else if (res.status === 'multiple') {
      text = '检测到多个解（至少 2 个）——区域识别可能不完全准确，下面显示其中一个解。';
      tone = 'warn';
    } else if (res.status === 'none') {
      text = '无解：请检查区域标注是否正确。' + (res.error ? '（' + res.error + '）' : '');
      tone = 'error';
    } else if (res.status === 'invalid') {
      text = '无法求解：' + (res.error || '棋盘数据不合法');
      tone = 'error';
    } else if (res.status === 'timeout') {
      text = '求解超时：' + (res.error || '区域标注可能有误，或题目较复杂');
      tone = 'warn';
    } else {
      text = '求解状态：' + res.status;
    }
    els.resultStatus.textContent = text;
    els.resultStatus.className = 'result-status' + (tone ? ' ' + tone : '');
    els.result.className = 'result' + (tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : '');

    els.coordList.innerHTML = '';
    var hasCoords = !!(state.solution && (res.status === 'unique' || res.status === 'multiple' || res.status === 'timeout'));
    els.copyBtn.hidden = !hasCoords;
    els.copyBtn.textContent = '复制坐标';
    if (hasCoords) {
      var label = document.createElement('span');
      label.className = 'hint';
      label.textContent = '猫的位置：';
      els.coordList.appendChild(label);
      for (var r = 0; r < state.n; r++) {
        var c = state.solution[r];
        if (c === undefined) continue;
        var chip = document.createElement('span');
        chip.className = 'coord';
        chip.textContent = '第 ' + (r + 1) + ' 行 · 第 ' + (c + 1) + ' 列';
        els.coordList.appendChild(chip);
      }
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (e) {
      /* ignore */
    }
    document.body.removeChild(ta);
  }

  function copyCoordinates() {
    if (!state.solution || !state.n) return;
    var parts = [];
    for (var r = 0; r < state.n; r++) {
      if (state.solution[r] === undefined) continue;
      parts.push('第' + (r + 1) + '行第' + (state.solution[r] + 1) + '列');
    }
    var text = parts.join('、');
    var done = function () {
      els.copyBtn.textContent = '已复制';
      setTimeout(function () {
        els.copyBtn.textContent = '复制坐标';
      }, 1500);
    };
    if (window.MeowdokuAndroid && typeof window.MeowdokuAndroid.copyText === 'function') {
      try {
        window.MeowdokuAndroid.copyText(text);
        done();
        return;
      } catch (e) {
        /* fall through to web clipboard */
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        fallbackCopy(text);
        done();
      });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  // ---------- reset / download ----------

  function resetEdits() {
    var snap = state.autoSnapshot;
    if (!snap) return;
    state.errorMessage = '';
    state.rectWork = copyRect(snap.rect);
    state.n = snap.n;
    state.board = deepBoard(snap.board);
    state.regions = deepRegions(snap.regions);
    state.selectedRegion = 0;
    state.avgConf = snap.avgConf;
    state.confidence = snap.confidence;
    state.reliable = snap.reliable;
    state.detectWarnings = snap.detectWarnings.slice();
    state.solution = null;
    state.solveRes = null;
    setTool('paint');
    maybeAutoSolve();
    renderAll();
  }

  function downloadAnswer() {
    if (!state.solution || !state.img || !state.rectWork || !state.n) return;
    var maxSide = 1800;
    var k = Math.min(1, maxSide / Math.max(state.origW, state.origH));
    var w = Math.max(1, Math.round(state.origW * k));
    var h = Math.max(1, Math.round(state.origH * k));
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var ctx = c.getContext('2d');
    ctx.drawImage(state.img, 0, 0, w, h);

    var rect = {
      x: (state.rectWork.x / state.work.width) * w,
      y: (state.rectWork.y / state.work.height) * h,
      w: (state.rectWork.w / state.work.width) * w,
      h: (state.rectWork.h / state.work.height) * h
    };
    drawGridLines(ctx, rect, state.n);
    var cw = rect.w / state.n;
    var ch = rect.h / state.n;
    for (var r = 0; r < state.n; r++) {
      var col = state.solution[r];
      if (col === undefined || col < 0 || col >= state.n) continue;
      drawCat(ctx, rect.x + (col + 0.5) * cw, rect.y + (r + 0.5) * ch, Math.min(cw, ch) * 0.66);
    }
    if (window.MeowdokuAndroid && typeof window.MeowdokuAndroid.saveImage === 'function') {
      try {
        window.MeowdokuAndroid.saveImage(c.toDataURL('image/png'));
        return;
      } catch (e) {
        /* fall through to browser download */
      }
    }
    c.toBlob(function (blob) {
      if (!blob) return;
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'meowdoku-answer.png';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 2000);
    }, 'image/png');
  }

  // ---------- events ----------

  function bindEvents() {
    els.dropzone.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        els.fileInput.click();
      }
    });

    els.fileInput.addEventListener('change', function () {
      var f = els.fileInput.files && els.fileInput.files[0];
      els.fileInput.value = '';
      if (f) loadFile(f);
    });

    els.changeImageBtn.addEventListener('click', function () {
      els.fileInput.click();
    });

    els.dropzone.addEventListener('dragenter', function (ev) {
      ev.preventDefault();
      els.dropzone.classList.add('dragover');
    });
    els.dropzone.addEventListener('dragover', function (ev) {
      ev.preventDefault();
      els.dropzone.classList.add('dragover');
    });
    els.dropzone.addEventListener('dragleave', function () {
      els.dropzone.classList.remove('dragover');
    });

    window.addEventListener('dragover', function (ev) {
      ev.preventDefault();
    });
    window.addEventListener('drop', function (ev) {
      ev.preventDefault();
      els.dropzone.classList.remove('dragover');
      var dt = ev.dataTransfer;
      if (!dt) return;
      var files = dt.files;
      if (files && files.length) {
        for (var i = 0; i < files.length; i++) {
          if (!files[i].type || files[i].type.indexOf('image/') === 0) {
            loadFile(files[i]);
            return;
          }
        }
      }
    });

    window.addEventListener('paste', function (ev) {
      var cd = ev.clipboardData;
      if (!cd) return;
      var items = cd.items;
      if (items) {
        for (var i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.indexOf('image/') === 0) {
            var f = items[i].getAsFile();
            if (f) {
              ev.preventDefault();
              loadFile(f);
              return;
            }
          }
        }
      }
      if (cd.files && cd.files.length) {
        ev.preventDefault();
        loadFile(cd.files[0]);
      }
    });

    els.sizeInput.addEventListener('change', resample);
    els.sizeInput.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        els.sizeInput.blur();
      }
    });
    els.redetectBtn.addEventListener('click', resample);
    els.copyBtn.addEventListener('click', copyCoordinates);

    els.cropBtn.addEventListener('click', function () {
      setTool(state.tool === 'crop' ? 'paint' : 'crop');
    });

    els.resetEditsBtn.addEventListener('click', resetEdits);
    els.addRegionBtn.addEventListener('click', addRegion);
    els.solveBtn.addEventListener('click', solveCurrent);
    els.downloadBtn.addEventListener('click', downloadAnswer);

    // Original canvas: drag a rectangle to crop the board.
    var oc = els.originalCanvas;
    oc.addEventListener('pointerdown', function (ev) {
      if (state.tool !== 'crop' || !state.img || state.busy) return;
      var p = origNormFromEvent(ev);
      if (!p) return;
      ev.preventDefault();
      try {
        oc.setPointerCapture(ev.pointerId);
      } catch (e) {
        /* ignore */
      }
      state.cropDrag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      renderOriginal();
    });
    oc.addEventListener('pointermove', function (ev) {
      if (!state.cropDrag) return;
      var p = origNormFromEvent(ev);
      if (!p) return;
      state.cropDrag.x1 = p.x;
      state.cropDrag.y1 = p.y;
      renderOriginal();
    });
    function endCrop(ev) {
      if (!state.cropDrag) return;
      var d = state.cropDrag;
      state.cropDrag = null;
      try {
        if (ev && ev.pointerId !== undefined) oc.releasePointerCapture(ev.pointerId);
      } catch (e) {
        /* ignore */
      }
      handleCropSelection(d);
    }
    oc.addEventListener('pointerup', endCrop);
    oc.addEventListener('pointercancel', function () {
      state.cropDrag = null;
      renderOriginal();
    });

    // Board canvas: paint region assignment.
    var bc = els.boardCanvas;
    bc.addEventListener('pointerdown', function (ev) {
      if (state.tool !== 'paint' || !state.board || state.busy) return;
      var cell = boardCellFromEvent(ev);
      if (!cell) return;
      ev.preventDefault();
      try {
        bc.setPointerCapture(ev.pointerId);
      } catch (e) {
        /* ignore */
      }
      state.painting = true;
      state.paintStroke = new Set();
      invalidateSolution();
      paintCell(cell);
    });
    bc.addEventListener('pointermove', function (ev) {
      if (!state.painting) return;
      var cell = boardCellFromEvent(ev);
      if (cell) paintCell(cell);
    });
    bc.addEventListener('pointerup', function () {
      finishPaintStroke();
    });
    bc.addEventListener('pointercancel', function () {
      finishPaintStroke();
    });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      if (!state.img) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        renderOriginal();
        renderBoard();
      }, 120);
    });
  }

  init();
})();
