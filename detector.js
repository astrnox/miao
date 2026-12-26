/*
 * Meowdoku screenshot detector (pure pixel analysis, no DOM).
 *
 * Input image: { width, height, data } where data is RGBA bytes
 * (the same shape as ImageData).
 *
 * Pipeline:
 *   1. locate()  - find the colored square-like board inside the screenshot
 *   2. analyze() - try candidate board sizes, sample each cell's color at its
 *                  four inner corners (avoids centered cat icons), merge equal
 *                  colors into connected regions, pick the size whose region
 *                  count equals the board size
 *   3. detect()  - convenience wrapper (tries several dilation radii)
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MeowdokuDetector = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULTS = {
    chromaThreshold: 18,
    minBrightness: 48,
    colorThreshold: 24,
    minSize: 4,
    maxSize: 12
  };

  function optsWith(options) {
    var o = {};
    for (var k in DEFAULTS) o[k] = DEFAULTS[k];
    if (options) {
      for (var key in options) {
        if (options[key] !== undefined && options[key] !== null) o[key] = options[key];
      }
    }
    return o;
  }

  function isChromatic(r, g, b, o) {
    var mx = Math.max(r, g, b);
    var mn = Math.min(r, g, b);
    return mx >= o.minBrightness && mx - mn >= o.chromaThreshold;
  }

  function clampInt(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function clampRect(rect, w, h) {
    var x = clampInt(Math.round(rect.x), 0, w - 1);
    var y = clampInt(Math.round(rect.y), 0, h - 1);
    var x2 = clampInt(Math.round(rect.x + rect.w), x + 1, w);
    var y2 = clampInt(Math.round(rect.y + rect.h), y + 1, h);
    return { x: x, y: y, w: x2 - x, h: y2 - y };
  }

  /**
   * Build chromatic mask inside rect, dilate it to bridge thin gaps (grid
   * lines / borders), then find the largest connected colored component.
   */
  function locate(image, options) {
    var o = optsWith(options);
    var w = image.width;
    var h = image.height;
    var data = image.data;
    var bounds = options && options.rect ? clampRect(options.rect, w, h) : { x: 0, y: 0, w: w, h: h };
    var bx = bounds.x;
    var by = bounds.y;
    var bw = bounds.w;
    var bh = bounds.h;

    var mask = new Uint8Array(bw * bh);
    var colored = 0;
    for (var y = 0; y < bh; y++) {
      var rowOff = (by + y) * w + bx;
      var mOff = y * bw;
      for (var x = 0; x < bw; x++) {
        var p = (rowOff + x) * 4;
        if (data[p + 3] < 128) continue;
        if (isChromatic(data[p], data[p + 1], data[p + 2], o)) {
          mask[mOff + x] = 1;
          colored++;
        }
      }
    }
    if (colored < 100) {
      return { ok: false, error: '没有在图片中找到彩色棋盘区域' };
    }

    // Separable dilation (max filter) to connect cells separated by grid lines.
    var radius = options && options.dilationRadius
      ? Math.max(1, Math.round(options.dilationRadius))
      : Math.max(2, Math.round(Math.max(w, h) * 0.005));
    radius = Math.min(radius, 20);
    var rowDil = new Uint8Array(bw * bh);
    var prefix = new Int32Array(Math.max(bw, bh) + 1);
    for (var ry = 0; ry < bh; ry++) {
      prefix[0] = 0;
      for (var rx = 0; rx < bw; rx++) prefix[rx + 1] = prefix[rx] + mask[ry * bw + rx];
      for (rx = 0; rx < bw; rx++) {
        var lo = Math.max(0, rx - radius);
        var hi = Math.min(bw - 1, rx + radius);
        rowDil[ry * bw + rx] = prefix[hi + 1] - prefix[lo] > 0 ? 1 : 0;
      }
    }
    var dilated = new Uint8Array(bw * bh);
    for (var cx = 0; cx < bw; cx++) {
      prefix[0] = 0;
      for (var cy = 0; cy < bh; cy++) prefix[cy + 1] = prefix[cy] + rowDil[cy * bw + cx];
      for (cy = 0; cy < bh; cy++) {
        var lo2 = Math.max(0, cy - radius);
        var hi2 = Math.min(bh - 1, cy + radius);
        dilated[cy * bw + cx] = prefix[hi2 + 1] - prefix[lo2] > 0 ? 1 : 0;
      }
    }

    // Connected components (4-neighbour) over the dilated mask.
    var labels = new Int32Array(bw * bh).fill(-1);
    var queue = new Int32Array(bw * bh);
    var comps = [];
    for (var i = 0; i < bw * bh; i++) {
      if (!dilated[i] || labels[i] !== -1) continue;
      var id = comps.length;
      var head = 0;
      var tail = 0;
      queue[tail++] = i;
      labels[i] = id;
      var colorPixels = 0;
      var minX = bw;
      var minY = bh;
      var maxX = -1;
      var maxY = -1;
      while (head < tail) {
        var cur = queue[head++];
        var px = cur % bw;
        var py = (cur - px) / bw;
        if (mask[cur]) {
          colorPixels++;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
        if (px > 0) {
          var n1 = cur - 1;
          if (dilated[n1] && labels[n1] === -1) { labels[n1] = id; queue[tail++] = n1; }
        }
        if (px < bw - 1) {
          var n2 = cur + 1;
          if (dilated[n2] && labels[n2] === -1) { labels[n2] = id; queue[tail++] = n2; }
        }
        if (py > 0) {
          var n3 = cur - bw;
          if (dilated[n3] && labels[n3] === -1) { labels[n3] = id; queue[tail++] = n3; }
        }
        if (py < bh - 1) {
          var n4 = cur + bw;
          if (dilated[n4] && labels[n4] === -1) { labels[n4] = id; queue[tail++] = n4; }
        }
      }
      comps.push({
        id: id,
        colored: colorPixels,
        minX: minX,
        minY: minY,
        maxX: maxX,
        maxY: maxY
      });
    }

    // Pick the largest colored component whose bounding box is roughly
    // square; page gradients / banners with extreme aspect ratios are skipped.
    var best = null;
    var bestSquare = null;
    var minArea = Math.max(100, Math.round(w * h * 0.0005));
    for (var ci = 0; ci < comps.length; ci++) {
      var comp = comps[ci];
      if (comp.colored < minArea || comp.maxX < 0) continue;
      if (!best || comp.colored > best.colored) best = comp;
      var cw = comp.maxX - comp.minX + 1;
      var ch = comp.maxY - comp.minY + 1;
      var ratio = cw / ch;
      if (ratio >= 0.62 && ratio <= 1.6) {
        if (!bestSquare || comp.colored > bestSquare.colored) bestSquare = comp;
      }
    }
    best = bestSquare || best;
    if (!best || best.colored < 100 || best.maxX < 0) {
      return { ok: false, error: '没有在图片中找到彩色棋盘区域' };
    }

    // Trim noisy edges using row / column projections of this component.
    var proj = trimProjection(labels, mask, best.id, bw, bh, best.minX, best.minY, best.maxX, best.maxY);
    var rx0 = best.minX + proj.x0;
    var rx1 = best.minX + proj.x1;
    var ry0 = best.minY + proj.y0;
    var ry1 = best.minY + proj.y1;

    var bbox = {
      x: bx + rx0,
      y: by + ry0,
      w: rx1 - rx0 + 1,
      h: ry1 - ry0 + 1
    };
    if (bbox.w < 48 || bbox.h < 48) {
      return { ok: false, error: '识别到的棋盘区域太小' };
    }
    var warnings = [];
    var ratio2 = bbox.w / bbox.h;
    if (ratio2 < 0.82 || ratio2 > 1.22) {
      warnings.push('识别到的棋盘不是正方形（宽高比 ' + ratio2.toFixed(2) + '），可手动框选棋盘');
    }
    return { ok: true, bbox: bbox, warnings: warnings, components: comps.length };
  }

  function trimProjection(labels, mask, compId, bw, bh, minX, minY, maxX, maxY) {
    var cw = maxX - minX + 1;
    var ch = maxY - minY + 1;
    var cols = new Int32Array(cw);
    var rows = new Int32Array(ch);
    for (var y = minY; y <= maxY; y++) {
      for (var x = minX; x <= maxX; x++) {
        var idx = y * bw + x;
        if (labels[idx] === compId && mask[idx]) {
          cols[x - minX]++;
          rows[y - minY]++;
        }
      }
    }
    var maxC = 0;
    var maxR = 0;
    for (var i = 0; i < cw; i++) if (cols[i] > maxC) maxC = cols[i];
    for (var j = 0; j < ch; j++) if (rows[j] > maxR) maxR = rows[j];
    var tC = Math.max(1, Math.floor(maxC * 0.05));
    var tR = Math.max(1, Math.floor(maxR * 0.05));
    var x0 = 0;
    var x1 = cw - 1;
    var y0 = 0;
    var y1 = ch - 1;
    while (x0 < x1 && cols[x0] < tC) x0++;
    while (x1 > x0 && cols[x1] < tC) x1--;
    while (y0 < y1 && rows[y0] < tR) y0++;
    while (y1 > y0 && rows[y1] < tR) y1--;
    return { x0: x0, x1: x1, y0: y0, y1: y1 };
  }

  /**
   * Sample the dominant fill color of one cell using four corner patches
   * inside the cell. Centered cat icons / labels do not reach the patches.
   */
  function sampleCell(image, x0, y0, x1, y1) {
    var W = image.width;
    var H = image.height;
    var data = image.data;
    var cw = x1 - x0;
    var ch = y1 - y0;
    var ix = cw * 0.10;
    var iy = ch * 0.10;
    var pw = Math.max(1, cw * 0.16);
    var ph = Math.max(1, ch * 0.16);
    var corners = [
      [x0 + ix, y0 + iy],
      [x1 - ix - pw, y0 + iy],
      [x0 + ix, y1 - iy - ph],
      [x1 - ix - pw, y1 - iy - ph]
    ];
    var hist = new Map();
    var total = 0;
    for (var k = 0; k < 4; k++) {
      var ax = Math.round(corners[k][0]);
      var ay = Math.round(corners[k][1]);
      var bx = Math.round(corners[k][0] + pw);
      var by = Math.round(corners[k][1] + ph);
      if (ax < 0) ax = 0;
      if (ay < 0) ay = 0;
      if (bx > W) bx = W;
      if (by > H) by = H;
      if (bx <= ax || by <= ay) continue;
      var step = Math.max(1, Math.ceil(Math.max(bx - ax, by - ay) / 10));
      for (var y = ay; y < by; y += step) {
        var off = (y * W) * 4;
        for (var x = ax; x < bx; x += step) {
          var p = off + x * 4;
          if (data[p + 3] < 128) continue;
          var r = data[p];
          var g = data[p + 1];
          var b = data[p + 2];
          var key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          var rec = hist.get(key);
          if (rec) {
            rec.count++;
            rec.r += r;
            rec.g += g;
            rec.b += b;
          } else {
            hist.set(key, { count: 1, r: r, g: g, b: b });
          }
          total++;
        }
      }
    }
    if (total === 0) {
      return { r: 255, g: 255, b: 255, conf: 0 };
    }
    var bestRec = null;
    hist.forEach(function (rec) {
      if (!bestRec || rec.count > bestRec.count) bestRec = rec;
    });
    return {
      r: Math.round(bestRec.r / bestRec.count),
      g: Math.round(bestRec.g / bestRec.count),
      b: Math.round(bestRec.b / bestRec.count),
      conf: bestRec.count / total
    };
  }

  function sampleGrid(image, bbox, n) {
    var cells = new Array(n * n);
    var cw = bbox.w / n;
    var ch = bbox.h / n;
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        cells[r * n + c] = sampleCell(
          image,
          bbox.x + c * cw,
          bbox.y + r * ch,
          bbox.x + (c + 1) * cw,
          bbox.y + (r + 1) * ch
        );
      }
    }
    return cells;
  }

  /**
   * Merge cell colors into connected regions.
   * Same-colored cells are merged only when colour distance <= threshold;
   * regions are the 4-connected components of those merged cells.
   */
  function buildRegions(cells, n, colorThreshold) {
    var m = n * n;
    var parent = new Int32Array(m);
    for (var i = 0; i < m; i++) parent[i] = i;
    function find(a) {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    }
    function union(a, b) {
      var ra = find(a);
      var rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    }
    var thr2 = colorThreshold * colorThreshold;
    for (var a = 0; a < m; a++) {
      for (var b = a + 1; b < m; b++) {
        var dr = cells[a].r - cells[b].r;
        var dg = cells[a].g - cells[b].g;
        var db = cells[a].b - cells[b].b;
        if (dr * dr + dg * dg + db * db <= thr2) union(a, b);
      }
    }

    var board = [];
    for (var r = 0; r < n; r++) {
      var row = new Array(n).fill(-1);
      board.push(row);
    }
    var regions = [];
    var queue = new Int32Array(m);
    var confSum = 0;
    for (var i2 = 0; i2 < m; i2++) confSum += cells[i2].conf;

    for (var r2 = 0; r2 < n; r2++) {
      for (var c2 = 0; c2 < n; c2++) {
        if (board[r2][c2] !== -1) continue;
        var id = regions.length;
        var root = find(r2 * n + c2);
        var head = 0;
        var tail = 0;
        queue[tail++] = r2 * n + c2;
        board[r2][c2] = id;
        var sumR = 0;
        var sumG = 0;
        var sumB = 0;
        var count = 0;
        while (head < tail) {
          var cur = queue[head++];
          var cr = Math.floor(cur / n);
          var cc = cur % n;
          var cell = cells[cur];
          sumR += cell.r;
          sumG += cell.g;
          sumB += cell.b;
          count++;
          if (cr > 0 && board[cr - 1][cc] === -1 && find((cr - 1) * n + cc) === root) {
            board[cr - 1][cc] = id;
            queue[tail++] = (cr - 1) * n + cc;
          }
          if (cr < n - 1 && board[cr + 1][cc] === -1 && find((cr + 1) * n + cc) === root) {
            board[cr + 1][cc] = id;
            queue[tail++] = (cr + 1) * n + cc;
          }
          if (cc > 0 && board[cr][cc - 1] === -1 && find(cr * n + cc - 1) === root) {
            board[cr][cc - 1] = id;
            queue[tail++] = cr * n + cc - 1;
          }
          if (cc < n - 1 && board[cr][cc + 1] === -1 && find(cr * n + cc + 1) === root) {
            board[cr][cc + 1] = id;
            queue[tail++] = cr * n + cc + 1;
          }
        }
        regions.push({
          id: id,
          color: [Math.round(sumR / count), Math.round(sumG / count), Math.round(sumB / count)],
          count: count
        });
      }
    }
    return {
      board: board,
      regions: regions,
      regionCount: regions.length,
      avgConf: m ? confSum / m : 0
    };
  }

  function meanConf(cells) {
    var s = 0;
    for (var i = 0; i < cells.length; i++) s += cells[i].conf;
    return cells.length ? s / cells.length : 0;
  }

  /**
   * Analyze one exact board rectangle. If options.n is given, use it;
   * otherwise try every size in [minSize, maxSize] and pick the best.
   */
  function analyze(image, bbox, options) {
    var o = optsWith(options);
    var rect = clampRect(bbox, image.width, image.height);
    if (rect.w < 30 || rect.h < 30) {
      return { ok: false, error: '棋盘范围太小' };
    }

    var candidates = [];
    var chosen = null;

    if (o.n) {
      var fixedN = Math.round(o.n);
      var cells = sampleGrid(image, rect, fixedN);
      var built = buildRegions(cells, fixedN, o.colorThreshold);
      chosen = {
        n: fixedN,
        board: built.board,
        regions: built.regions,
        regionCount: built.regionCount,
        avgConf: built.avgConf,
        score: 0
      };
    } else {
      var lo = Math.max(2, Math.round(o.minSize));
      var hi = Math.max(lo, Math.round(o.maxSize));
      for (var n = lo; n <= hi; n++) {
        var cellsN = sampleGrid(image, rect, n);
        var builtN = buildRegions(cellsN, n, o.colorThreshold);
        var diff = Math.abs(builtN.regionCount - n);
        var avg = meanConf(cellsN);
        var score = (builtN.regionCount === n ? 1000 : 0) - diff * 120 + avg * 150;
        var cand = {
          n: n,
          board: builtN.board,
          regions: builtN.regions,
          regionCount: builtN.regionCount,
          avgConf: avg,
          score: score
        };
        candidates.push({
          n: n,
          regionCount: builtN.regionCount,
          avgConf: Math.round(avg * 1000) / 1000,
          score: Math.round(score * 10) / 10
        });
        if (
          !chosen ||
          cand.score > chosen.score ||
          (cand.score === chosen.score && cand.avgConf > chosen.avgConf)
        ) {
          chosen = cand;
        }
      }
    }

    var warnings = [];
    var reliable = true;
    if (chosen.regionCount !== chosen.n) {
      reliable = false;
      warnings.push(
        '自动识别到 ' + chosen.regionCount + ' 个区域，与 ' + chosen.n + '×' + chosen.n + ' 棋盘应有的 ' + chosen.n + ' 个区域不一致，请校对棋盘大小或区域'
      );
    }
    if (chosen.avgConf < 0.5) {
      reliable = false;
      warnings.push('部分格子的颜色置信度较低（' + Math.round(chosen.avgConf * 100) + '%），请核对识别结果');
    }

    return {
      ok: true,
      bbox: rect,
      n: chosen.n,
      board: chosen.board,
      regions: chosen.regions,
      regionCount: chosen.regionCount,
      avgConf: chosen.avgConf,
      confidence: Math.round(chosen.avgConf * 100),
      reliable: reliable,
      warnings: warnings,
      candidates: candidates
    };
  }

  function radiusCandidates(image, options) {
    if (options && options.dilationRadius) {
      return [Math.max(1, Math.min(20, Math.round(options.dilationRadius)))];
    }
    var base = Math.max(2, Math.round(Math.max(image.width, image.height) * 0.005));
    var list = [base, Math.max(6, Math.round(base * 1.8)), Math.max(10, base * 3), 16];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var v = Math.max(1, Math.min(20, Math.round(list[i])));
      if (out.indexOf(v) === -1) out.push(v);
    }
    out.sort(function (a, b) {
      return a - b;
    });
    return out;
  }

  /**
   * Locate the board inside the whole image (or an optional crop rect) and
   * analyze it. Several dilation radii are tried because cell gaps scale with
   * the screenshot's pixel density; the best reliable result wins.
   */
  function detect(image, options) {
    var radii = radiusCandidates(image, options);
    var best = null;
    var bestScore = -Infinity;
    var lastError = '没有在图片中找到彩色棋盘区域';
    for (var i = 0; i < radii.length; i++) {
      var opts = {};
      if (options) {
        for (var k in options) opts[k] = options[k];
      }
      opts.dilationRadius = radii[i];
      var loc = locate(image, opts);
      if (!loc.ok) {
        lastError = loc.error || lastError;
        continue;
      }
      var res = analyze(image, loc.bbox, opts);
      if (!res.ok) {
        lastError = res.error || lastError;
        continue;
      }
      res.warnings = (loc.warnings || []).concat(res.warnings || []);
      if (loc.warnings && loc.warnings.length) res.reliable = false;
      res.dilationRadius = radii[i];
      var score =
        (res.reliable ? 1000000 : 0) +
        (res.regionCount === res.n ? 100000 : 0) +
        res.confidence * 100 -
        Math.abs(res.regionCount - res.n) * 1000 -
        radii[i];
      if (score > bestScore) {
        bestScore = score;
        best = res;
      }
      if (res.reliable && res.confidence >= 80 && (!loc.warnings || loc.warnings.length === 0)) {
        break;
      }
    }
    if (!best) return { ok: false, error: lastError };
    return best;
  }

  return {
    locate: locate,
    analyze: analyze,
    detect: detect,
    sampleGrid: sampleGrid,
    buildRegions: buildRegions
  };
});
