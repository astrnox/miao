/*
 * Meowdoku screenshot detector (pure pixel analysis, no DOM).
 *
 * Input image: { width, height, data } where data is RGBA bytes
 * (the same shape as ImageData).
 *
 * Pipeline:
 *   1. locate()   - find the colored square-like board inside the screenshot
 *   2. geometry() - find cell boundaries from the gaps / grid lines between
 *                   cells; this yields the board size directly, without any
 *                   fixed upper or lower bound
 *   3. analyze()  - sample each cell's color at its four inner corners
 *                   (avoids centered cat icons), merge equal colors into
 *                   regions (connected components, or pure color groups when
 *                   a region is split into several pieces), and score the
 *                   candidate board sizes
 *   4. detect()   - convenience wrapper (tries several dilation radii)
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
    colorThreshold: 16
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

  // ------------------------------------------------------------------
  // 1. Locate the board
  // ------------------------------------------------------------------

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
    if (ratio2 < 0.75 || ratio2 > 1.33) {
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

  // ------------------------------------------------------------------
  // 2. Geometry: detect gaps / lines between cells
  // ------------------------------------------------------------------

  /**
   * Find runs of gap columns (or rows): columns whose chromatic pixel count
   * is very low because they lie in the empty space between cells.
   * Only internal runs (between cell columns) are kept.
   */
  function findGapRuns(counts, otherSize, len) {
    var thr = otherSize * 0.12;
    var runs = [];
    var i = 0;
    while (i < len) {
      if (counts[i] <= thr) {
        var start = i;
        while (i < len && counts[i] <= thr) i++;
        var end = i - 1;
        if (start > 0 && end < len - 1) {
          runs.push({ start: start, end: end, width: end - start + 1 });
        }
      } else {
        i++;
      }
    }
    return runs;
  }

  /**
   * Fit a regular grid (origin + pitch) from the internal gap centers.
   * Returns { x0, pitch, gap } or null when the gaps are not periodic.
   */
  function fitAxis(runs, span, offset, n) {
    if (!runs.length) return null;
    var centers = [];
    var gapSum = 0;
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      // continuous centre of the gap run in image coordinates
      centers.push(offset + (r.start + r.end + 1) / 2);
      gapSum += r.width;
    }
    var gap = gapSum / runs.length;
    var x0;
    var pitch;
    if (n === 2) {
      // only one internal boundary: use the measured gap width to infer margins
      pitch = (span + gap) / n;
      x0 = offset - gap / 2;
    } else {
      var cnt = centers.length; // n - 1
      var kbar = (1 + cnt) / 2;
      var bbar = 0;
      for (i = 0; i < cnt; i++) bbar += centers[i];
      bbar /= cnt;
      var num = 0;
      var den = 0;
      for (i = 0; i < cnt; i++) {
        var k = i + 1;
        num += (k - kbar) * (centers[i] - bbar);
        den += (k - kbar) * (k - kbar);
      }
      pitch = num / den;
      if (!(pitch > 0)) return null;
      x0 = bbar - pitch * kbar;
      for (i = 0; i < cnt; i++) {
        if (Math.abs(centers[i] - (x0 + (i + 1) * pitch)) > pitch * 0.25) return null;
      }
    }
    if (!(pitch > 0)) return null;
    return { x0: x0, pitch: pitch, gap: gap };
  }

  /**
   * Detect cell boundaries from thin grid lines (cells touch, no gaps). A line
   * is a column/row where most pixels differ from the interpolation of their
   * two neighbours. Works for any number of cells.
   */
  function geometryFromLines(image, bbox, options) {
    var o = optsWith(options);
    var W = image.width;
    var H = image.height;
    var data = image.data;
    var bx = bbox.x;
    var by = bbox.y;
    var bw = bbox.w;
    var bh = bbox.h;
    if (bw < 16 || bh < 16) return null;
    var minX = 2;
    var maxX = bw - 3;
    var minY = 2;
    var maxY = bh - 3;
    if (maxX <= minX || maxY <= minY) return null;

    var colScore = new Int32Array(bw);
    var rowScore = new Int32Array(bh);
    var x, y;
    for (x = minX; x <= maxX; x++) {
      var cnt = 0;
      for (y = 0; y < bh; y++) {
        var pL = ((by + y) * W + bx + x - 1) * 4;
        var pC = pL + 4;
        var pR = pC + 4;
        if (data[pC + 3] < 128) continue;
        var rr = data[pC] - (data[pL] + data[pR]) / 2;
        var gg = data[pC + 1] - (data[pL + 1] + data[pR + 1]) / 2;
        var bb = data[pC + 2] - (data[pL + 2] + data[pR + 2]) / 2;
        if (rr * rr + gg * gg + bb * bb > 144) cnt++;
      }
      colScore[x] = cnt;
    }
    for (y = minY; y <= maxY; y++) {
      var cntY = 0;
      for (x = 0; x < bw; x++) {
        var pT = ((by + y - 1) * W + bx + x) * 4;
        var pM = pT + W * 4;
        var pB = pM + W * 4;
        if (data[pM + 3] < 128) continue;
        var rr2 = data[pM] - (data[pT] + data[pB]) / 2;
        var gg2 = data[pM + 1] - (data[pT + 1] + data[pB + 1]) / 2;
        var bb2 = data[pM + 2] - (data[pT + 2] + data[pB + 2]) / 2;
        if (rr2 * rr2 + gg2 * gg2 + bb2 * bb2 > 144) cntY++;
      }
      rowScore[y] = cntY;
    }

    var xBands = collectLineBands(colScore, bh, bw);
    var yBands = collectLineBands(rowScore, bw, bh);
    if (xBands.length < 2 || yBands.length < 2) return null;
    var fx = fitLineCenters(xBands, bx, bw, o);
    var fy = fitLineCenters(yBands, by, bh, o);
    if (!fx || !fy) return null;
    if (fx.n !== fy.n || fx.n < 2) return null;
    var ratio = fx.pitch / fy.pitch;
    if (ratio < 0.5 || ratio > 2) return null;
    return {
      n: fx.n,
      x0: fx.x0,
      y0: fy.x0,
      pitchX: fx.pitch,
      pitchY: fy.pitch,
      gapX: 0,
      gapY: 0,
      source: 'lines'
    };
  }

  function collectLineBands(scores, otherSize, len) {
    var threshold = otherSize * 0.45;
    var bands = [];
    var i = 2;
    var end = len - 3;
    while (i <= end) {
      if (scores[i] >= threshold) {
        var start = i;
        var peak = scores[i];
        while (i <= end && scores[i] >= threshold) {
          if (scores[i] > peak) peak = scores[i];
          i++;
        }
        var stop = i - 1;
        var width = stop - start + 1;
        if (width <= Math.max(6, Math.round(len * 0.03))) {
          bands.push({
            start: start,
            end: stop,
            center: (start + stop + 1) / 2,
            peak: peak
          });
        }
      } else {
        i++;
      }
    }
    return bands;
  }

  function fitLineCenters(bands, offset, span, o) {
    if (bands.length < 2) return null;
    var centers = [];
    for (var i = 0; i < bands.length; i++) centers.push(offset + bands[i].center);
    var diffs = [];
    for (i = 1; i < centers.length; i++) diffs.push(centers[i] - centers[i - 1]);
    diffs.sort(function (a, b) {
      return a - b;
    });
    var median = diffs[Math.floor(diffs.length / 2)];
    if (!(median > 0)) return null;
    for (i = 0; i < diffs.length; i++) {
      if (diffs[i] < median * 0.7 || diffs[i] > median * 1.3) return null;
    }
    // Linear fit of line centers vs index
    var cnt = centers.length;
    var ibar = (cnt - 1) / 2;
    var bbar = 0;
    for (i = 0; i < cnt; i++) bbar += centers[i];
    bbar /= cnt;
    var num = 0;
    var den = 0;
    for (i = 0; i < cnt; i++) {
      num += (i - ibar) * (centers[i] - bbar);
      den += (i - ibar) * (i - ibar);
    }
    var pitch = num / den;
    if (!(pitch > 0)) return null;
    var c0 = bbar - pitch * ibar;
    for (i = 0; i < cnt; i++) {
      if (Math.abs(centers[i] - (c0 + i * pitch)) > pitch * 0.25) return null;
    }
    var n = Math.round(span / pitch);
    if (n < 2) return null;
    var k0 = Math.round((c0 - offset) / pitch);
    var x0 = c0 - k0 * pitch;
    if (x0 < offset - pitch * 0.6 || x0 > offset + pitch * 0.6) return null;
    if (Math.abs((offset + span - x0) / pitch - n) > 1.1) return null;
    return { n: n, x0: x0, pitch: pitch };
  }

  /**
   * Derive the board grid (size, origin, pitch) from gaps between cells.
   * The number of gap bands directly gives the board size, so any N works.
   */
  function geometry(image, bbox, options) {
    var o = optsWith(options);
    var data = image.data;
    var W = image.width;
    var bx = bbox.x;
    var by = bbox.y;
    var bw = bbox.w;
    var bh = bbox.h;
    var colCounts = new Int32Array(bw);
    var rowCounts = new Int32Array(bh);
    var colored = 0;
    for (var y = 0; y < bh; y++) {
      var off = ((by + y) * W + bx) * 4;
      for (var x = 0; x < bw; x++) {
        var p = off + x * 4;
        if (data[p + 3] < 128) continue;
        if (isChromatic(data[p], data[p + 1], data[p + 2], o)) {
          colCounts[x]++;
          rowCounts[y]++;
          colored++;
        }
      }
    }
    if (colored < 50) return null;
    var colRuns = findGapRuns(colCounts, bh, bw);
    var rowRuns = findGapRuns(rowCounts, bw, bh);
    if (colRuns.length && colRuns.length === rowRuns.length) {
      var n = colRuns.length + 1;
      if (n >= 2) {
        var gx = fitAxis(colRuns, bw, bx, n);
        var gy = fitAxis(rowRuns, bh, by, n);
        if (gx && gy) {
          var ratio = gx.pitch / gy.pitch;
          if (
            ratio >= 0.5 && ratio <= 2 &&
            Math.abs((bx + bw - gx.x0) / gx.pitch - n) <= 0.6 &&
            Math.abs((by + bh - gy.x0) / gy.pitch - n) <= 0.6
          ) {
            return {
              n: n,
              x0: gx.x0,
              y0: gy.x0,
              pitchX: gx.pitch,
              pitchY: gy.pitch,
              gapX: gx.gap,
              gapY: gy.gap,
              source: 'gaps'
            };
          }
        }
      }
    }
    return geometryFromLines(image, bbox, o);
  }

  // ------------------------------------------------------------------
  // 3. Cell sampling & region building
  // ------------------------------------------------------------------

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
    var dr0 = bestRec.r / bestRec.count;
    var dg0 = bestRec.g / bestRec.count;
    var db0 = bestRec.b / bestRec.count;
    // Confidence = share of samples that agree with the dominant color within
    // a tolerance that absorbs JPEG noise and anti-aliasing.
    var near = 0;
    var tol2 = 30 * 30;
    hist.forEach(function (rec) {
      var rr = rec.r / rec.count - dr0;
      var gg = rec.g / rec.count - dg0;
      var bb = rec.b / rec.count - db0;
      if (rr * rr + gg * gg + bb * bb <= tol2) near += rec.count;
    });
    return {
      r: Math.round(dr0),
      g: Math.round(dg0),
      b: Math.round(db0),
      conf: near / total
    };
  }

  /** Sample every cell using an explicit grid {x0,y0,pitchX,pitchY}. */
  function sampleGridGeom(image, grid, n) {
    var cells = new Array(n * n);
    for (var r = 0; r < n; r++) {
      for (var c = 0; c < n; c++) {
        cells[r * n + c] = sampleCell(
          image,
          grid.x0 + c * grid.pitchX,
          grid.y0 + r * grid.pitchY,
          grid.x0 + (c + 1) * grid.pitchX,
          grid.y0 + (r + 1) * grid.pitchY
        );
      }
    }
    return cells;
  }

  function gridFromBbox(bbox, n) {
    return {
      x0: bbox.x,
      y0: bbox.y,
      pitchX: bbox.w / n,
      pitchY: bbox.h / n
    };
  }

  /** Backwards-compatible sampling from bbox + n. */
  function sampleGrid(image, bbox, n) {
    return sampleGridGeom(image, gridFromBbox(bbox, n), n);
  }

  function meanConf(cells) {
    var s = 0;
    for (var i = 0; i < cells.length; i++) s += cells[i].conf;
    return cells.length ? s / cells.length : 0;
  }

  /**
   * Merge cell colors into regions. Returns two maps:
   *  - connected: equal-colored cells that touch form one region
   *  - identity : equal-colored cells form one region even when separated
   *                (matches apps whose rule is "one cat per color")
   */
  function buildRegionMaps(cells, n, colorThreshold) {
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
    var avgConf = 0;
    for (i = 0; i < m; i++) avgConf += cells[i].conf;
    avgConf = m ? avgConf / m : 0;

    // --- connected map ---
    var connBoard = [];
    for (var r0 = 0; r0 < n; r0++) {
      var row0 = new Array(n).fill(-1);
      connBoard.push(row0);
    }
    var connRegions = [];
    var queue = new Int32Array(m);
    for (var r2 = 0; r2 < n; r2++) {
      for (var c2 = 0; c2 < n; c2++) {
        if (connBoard[r2][c2] !== -1) continue;
        var id = connRegions.length;
        var root = find(r2 * n + c2);
        var head = 0;
        var tail = 0;
        queue[tail++] = r2 * n + c2;
        connBoard[r2][c2] = id;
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
          if (cr > 0 && connBoard[cr - 1][cc] === -1 && find((cr - 1) * n + cc) === root) {
            connBoard[cr - 1][cc] = id;
            queue[tail++] = (cr - 1) * n + cc;
          }
          if (cr < n - 1 && connBoard[cr + 1][cc] === -1 && find((cr + 1) * n + cc) === root) {
            connBoard[cr + 1][cc] = id;
            queue[tail++] = (cr + 1) * n + cc;
          }
          if (cc > 0 && connBoard[cr][cc - 1] === -1 && find(cr * n + cc - 1) === root) {
            connBoard[cr][cc - 1] = id;
            queue[tail++] = cr * n + cc - 1;
          }
          if (cc < n - 1 && connBoard[cr][cc + 1] === -1 && find(cr * n + cc + 1) === root) {
            connBoard[cr][cc + 1] = id;
            queue[tail++] = cr * n + cc + 1;
          }
        }
        connRegions.push({
          id: id,
          color: [Math.round(sumR / count), Math.round(sumG / count), Math.round(sumB / count)],
          count: count
        });
      }
    }

    // --- color identity map ---
    var idRoot = new Map();
    var idBoard = [];
    for (var r3 = 0; r3 < n; r3++) idBoard.push(new Array(n).fill(-1));
    var idSums = [];
    for (var r4 = 0; r4 < n; r4++) {
      for (var c4 = 0; c4 < n; c4++) {
        var idx = r4 * n + c4;
        var rootId = find(idx);
        var rid = idRoot.get(rootId);
        if (rid === undefined) {
          rid = idSums.length;
          idRoot.set(rootId, rid);
          idSums.push({ r: 0, g: 0, b: 0, count: 0 });
        }
        idBoard[r4][c4] = rid;
        var acc = idSums[rid];
        acc.r += cells[idx].r;
        acc.g += cells[idx].g;
        acc.b += cells[idx].b;
        acc.count++;
      }
    }
    var idRegions = [];
    for (var k = 0; k < idSums.length; k++) {
      var s = idSums[k];
      idRegions.push({
        id: k,
        color: [Math.round(s.r / s.count), Math.round(s.g / s.count), Math.round(s.b / s.count)],
        count: s.count
      });
    }

    return {
      connected: { board: connBoard, regions: connRegions, regionCount: connRegions.length },
      identity: { board: idBoard, regions: idRegions, regionCount: idRegions.length },
      avgConf: avgConf
    };
  }

  // ------------------------------------------------------------------
  // 3b. Color-count estimate (used when no cell gaps are visible)
  // ------------------------------------------------------------------

  function estimateColorCount(image, bbox, options) {
    var o = optsWith(options);
    var W = image.width;
    var data = image.data;
    var side = Math.min(bbox.w, bbox.h);
    var step = Math.max(1, Math.floor(side / 180));
    var hist = new Map();
    var total = 0;
    for (var y = bbox.y; y < bbox.y + bbox.h; y += step) {
      var off = y * W * 4;
      for (var x = bbox.x; x < bbox.x + bbox.w; x += step) {
        var p = off + x * 4;
        if (data[p + 3] < 128) continue;
        var r = data[p];
        var g = data[p + 1];
        var b = data[p + 2];
        if (!isChromatic(r, g, b, o)) continue;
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
    if (total < 50) return 0;
    var minBin = Math.max(2, Math.floor(total * 0.0004));
    var entries = [];
    hist.forEach(function (rec) {
      if (rec.count >= minBin) {
        entries.push({
          r: rec.r / rec.count,
          g: rec.g / rec.count,
          b: rec.b / rec.count,
          count: rec.count
        });
      }
    });
    if (!entries.length) return 0;
    var parent = new Int32Array(entries.length);
    for (var i = 0; i < entries.length; i++) parent[i] = i;
    function find(a) {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    }
    var thr2 = o.colorThreshold * o.colorThreshold;
    for (var a = 0; a < entries.length; a++) {
      for (var b = a + 1; b < entries.length; b++) {
        var dr = entries[a].r - entries[b].r;
        var dg = entries[a].g - entries[b].g;
        var db = entries[a].b - entries[b].b;
        if (dr * dr + dg * dg + db * db <= thr2) {
          var ra = find(a);
          var rb = find(b);
          if (ra !== rb) parent[rb] = ra;
        }
      }
    }
    var sums = new Map();
    for (i = 0; i < entries.length; i++) {
      var rt = find(i);
      sums.set(rt, (sums.get(rt) || 0) + entries[i].count);
    }
    var count = 0;
    var minCluster = total * 0.0008;
    sums.forEach(function (v) {
      if (v >= minCluster) count++;
    });
    return count;
  }

  // ------------------------------------------------------------------
  // 4. Analyze a board rectangle
  // ------------------------------------------------------------------

  function analyze(image, bbox, options) {
    var o = optsWith(options);
    var rect = clampRect(bbox, image.width, image.height);
    if (rect.w < 16 || rect.h < 16) {
      return { ok: false, error: '棋盘范围太小' };
    }

    var geom = null;
    try {
      geom = geometry(image, rect, o);
    } catch (e) {
      geom = null;
    }

    var candidates = [];
    var chosen = null;
    var tried = {};
    var colorCountEstimate = 0;

    function evaluate(n) {
      if (tried[n] || n < 2) return null;
      tried[n] = true;
      var useGeom = !!(geom && geom.n === n);
      var grid = useGeom ? geom : gridFromBbox(rect, n);
      var cells = sampleGridGeom(image, grid, n);
      var maps = buildRegionMaps(cells, n, o.colorThreshold);
      var picked;
      var mode;
      if (maps.connected.regionCount === n) {
        picked = maps.connected;
        mode = 'connected';
      } else if (maps.identity.regionCount === n) {
        picked = maps.identity;
        mode = 'color';
      } else {
        var dc = Math.abs(maps.connected.regionCount - n);
        var di = Math.abs(maps.identity.regionCount - n);
        if (dc <= di) {
          picked = maps.connected;
          mode = 'connected';
        } else {
          picked = maps.identity;
          mode = 'color';
        }
      }
      var diff = Math.abs(picked.regionCount - n);
      var exact = diff === 0;
      var avg = maps.avgConf;
      var score = (exact ? 10000 : 0) + (useGeom && exact ? 5000 : 0) - diff * 80 + avg * 100;
      var cand = {
        n: n,
        grid: grid,
        board: picked.board,
        regions: picked.regions,
        regionCount: picked.regionCount,
        avgConf: avg,
        exact: exact,
        mode: mode,
        score: score,
        geometry: useGeom
      };
      candidates.push({
        n: n,
        regionCount: picked.regionCount,
        avgConf: Math.round(avg * 1000) / 1000,
        score: Math.round(score * 10) / 10,
        exact: exact,
        mode: mode,
        geometry: useGeom
      });
      if (
        !chosen ||
        cand.score > chosen.score ||
        (cand.score === chosen.score && cand.avgConf > chosen.avgConf)
      ) {
        chosen = cand;
      }
      return cand;
    }

    function reliable(cand) {
      return !!(cand && cand.exact && cand.avgConf >= 0.5);
    }

    if (o.n) {
      evaluate(Math.round(o.n));
    } else {
      // 1) Gap-derived size is exact when available.
      if (geom) {
        var cg = evaluate(geom.n);
        if (reliable(cg)) return finish(chosen, rect, candidates);
      }
      // 2) Estimate the number of distinct region colors (works without gaps).
      if (!geom) {
        colorCountEstimate = estimateColorCount(image, rect, o);
        if (colorCountEstimate < 2) return { ok: false, error: '未检测到规则网格' };
      } else {
        colorCountEstimate = 0;
      }
      var order = [];
      if (colorCountEstimate >= 2) {
        order.push(colorCountEstimate);
        for (var d = 1; d <= 2; d++) {
          order.push(colorCountEstimate - d);
          order.push(colorCountEstimate + d);
        }
      }
      for (var oi = 0; oi < order.length; oi++) {
        var c = evaluate(order[oi]);
        if (reliable(c)) return finish(chosen, rect, candidates);
      }
      // 3) Fallback: widen the search. The only natural bound is pixel size:
      //    a cell cannot be smaller than 4px, so no fixed cap is imposed.
      var maxN = Math.max(2, Math.floor(Math.min(rect.w, rect.h) / 4));
      var center = colorCountEstimate >= 2 ? colorCountEstimate : geom ? geom.n : 2;
      var started = Date.now();
      for (var span = 1; span <= maxN; span++) {
        var opts2 = [center + span, center - span];
        for (var oi2 = 0; oi2 < opts2.length; oi2++) {
          var cand2 = evaluate(opts2[oi2]);
          if (reliable(cand2)) return finish(chosen, rect, candidates);
          if (Date.now() - started > 1200) break;
        }
        if (Date.now() - started > 1200) break;
      }
      // If still nothing was evaluated (no geometry, no colors), sweep upward.
      if (!candidates.length) {
        for (var n0 = 2; n0 <= maxN; n0++) {
          var cand3 = evaluate(n0);
          if (reliable(cand3)) return finish(chosen, rect, candidates);
          if (Date.now() - started > 1200) break;
        }
      }
    }

    return finish(chosen, rect, candidates);
  }

  function finish(chosen, rect, candidates) {
    if (!chosen) return { ok: false, error: '无法识别棋盘' };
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
      candidates: candidates || [],
      grid: chosen.grid,
      mode: chosen.mode
    };
  }

  function radiusCandidates(image, options) {
    if (options && options.dilationRadius) {
      return [Math.max(1, Math.min(20, Math.round(options.dilationRadius)))];
    }
    // Try small radii first: they bridge the gaps between cells without
    // merging nearby UI strips (palette rows, buttons) into the board.
    var list = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 20];
    return list;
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
    var cache = {};
    var imgArea = Math.max(1, image.width * image.height);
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
      var b = loc.bbox;
      var key = b.x + ',' + b.y + ',' + b.w + ',' + b.h;
      var base = cache[key];
      if (base === undefined) {
        try {
          base = analyze(image, b, opts);
        } catch (err) {
          base = { ok: false, error: '识别过程出错：' + (err && err.message ? err.message : err) };
        }
        cache[key] = base;
      }
      if (!base.ok) {
        lastError = base.error || lastError;
        continue;
      }
      // Per-radius wrapper so warnings / reliability reflect this location.
      var res = {
        ok: true,
        bbox: b,
        n: base.n,
        board: base.board,
        regions: base.regions,
        regionCount: base.regionCount,
        avgConf: base.avgConf,
        confidence: base.confidence,
        reliable: base.reliable,
        warnings: (loc.warnings || []).concat(base.warnings || []),
        candidates: base.candidates,
        grid: base.grid,
        mode: base.mode,
        dilationRadius: radii[i]
      };
      var exact = res.regionCount === res.n;
      var strongGrid = !!(base.grid && base.grid.source && exact && base.avgConf >= 0.8);
      if (loc.warnings && loc.warnings.length) {
        if (strongGrid) res.warnings = (base.warnings || []).slice();
        else res.reliable = false;
      }
      var minSide = Math.min(b.w, b.h);
      var squareFrac = (minSide * minSide) / imgArea;
      var aspectPenalty = (Math.abs(b.w - b.h) / Math.max(b.w, b.h)) * 5000;
      // Among reliable exact results, a larger square-like board bbox
      // (complete board vs a partial fragment) wins; the smaller radius wins
      // ties when several radii merge extra UI into a taller bbox.
      var score =
        (res.reliable ? 1000000 : 0) +
        (exact ? 100000 : 0) +
        (base.grid && base.grid.source ? 50000 : 0) +
        res.confidence * 100 -
        Math.abs(res.regionCount - res.n) * 1000 +
        squareFrac * 20000 -
        aspectPenalty -
        radii[i];
      if (score > bestScore) {
        bestScore = score;
        best = res;
      }
    }
    if (!best) return { ok: false, error: lastError };
    return best;
  }

  return {
    locate: locate,
    geometry: geometry,
    analyze: analyze,
    detect: detect,
    sampleGrid: sampleGrid,
    buildRegionMaps: buildRegionMaps
  };
});
