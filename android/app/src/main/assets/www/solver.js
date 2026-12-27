/*
 * Meowdoku solver (pure logic, no DOM).
 *
 * Rules:
 *  - N x N board divided into N colored regions.
 *  - Exactly one cat per row, per column, per region.
 *  - No two cats may touch, including diagonally.
 *
 * Board input: square matrix of region ids, e.g.
 *   [[0, 0, 1], [0, 1, 1], [2, 2, 1]]  (any 3x3, 3 distinct regions)
 *
 * The search uses constraint propagation (singletons, column / region
 * line-locks, adjacency) plus MRV branching, so there is no size cap and it
 * stays fast on large boards.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MeowdokuSolver = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Compile a raw region matrix into integer ids and validate its shape.
   * Returns { ok, n, regionCount, reg, error }.
   */
  function compileBoard(board) {
    if (!Array.isArray(board) || board.length === 0) {
      return { ok: false, error: '棋盘数据为空' };
    }
    var n = board.length;
    if (n < 2) {
      return { ok: false, error: '棋盘边长至少为 2' };
    }
    var idMap = new Map();
    var reg = new Int32Array(n * n);
    for (var r = 0; r < n; r++) {
      var row = board[r];
      if (!Array.isArray(row) || row.length !== n) {
        return { ok: false, error: '棋盘必须是 N×N 方阵（第 ' + (r + 1) + ' 行长度不符）' };
      }
      for (var c = 0; c < n; c++) {
        var v = row[c];
        if (v === null || v === undefined || v === '') {
          return { ok: false, error: '存在未标注区域的格子（第 ' + (r + 1) + ' 行第 ' + (c + 1) + ' 列）' };
        }
        var id = idMap.get(v);
        if (id === undefined) {
          id = idMap.size;
          idMap.set(v, id);
        }
        reg[r * n + c] = id;
      }
    }
    var regionCount = idMap.size;
    if (regionCount !== n) {
      return {
        ok: false,
        n: n,
        regionCount: regionCount,
        reg: reg,
        error: '区域数 ' + regionCount + ' 与棋盘边长 ' + n + ' 不一致：每行/列/区域各一只猫，区域数必须等于 ' + n
      };
    }
    return { ok: true, n: n, regionCount: regionCount, reg: reg };
  }

  function normalizeGivens(n, givens) {
    var list = [];
    if (!givens) return { ok: true, list: list };
    for (var i = 0; i < givens.length; i++) {
      var g = givens[i];
      var r, c;
      if (Array.isArray(g)) {
        r = g[0];
        c = g[1];
      } else if (g && typeof g === 'object') {
        r = g.row;
        c = g.col;
      } else {
        return { ok: false, error: '提示猫格式无效' };
      }
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= n || c >= n) {
        return { ok: false, error: '提示猫坐标越界' };
      }
      list.push({ row: r, col: c });
    }
    return { ok: true, list: list };
  }

  /**
   * Solve a Meowdoku puzzle.
   *
   * @param {Array<Array>} board  N×N region ids
   * @param {Object} [options]
   * @param {Array<{row:number,col:number}>} [options.givens] pre-placed cats
   * @param {number} [options.limit=2] stop after this many solutions
   * @param {number} [options.maxNodes=300000]
   * @param {number} [options.timeLimitMs=2000]
   * @returns {{status:string, solutions:number[][], nodes:number, ms:number, error?:string, n?:number, regionCount?:number}}
   *   status: 'unique' | 'multiple' | 'none' | 'invalid' | 'timeout'
   */
  function solve(board, options) {
    options = options || {};
    var t0 = Date.now();
    var compiled = compileBoard(board);
    if (!compiled.ok) {
      return {
        status: 'invalid',
        solutions: [],
        nodes: 0,
        ms: Date.now() - t0,
        error: compiled.error,
        n: compiled.n,
        regionCount: compiled.regionCount
      };
    }
    var n = compiled.n;
    var reg = compiled.reg;
    var limit = options.limit > 0 ? options.limit : 2;
    var maxNodes = options.maxNodes > 0 ? options.maxNodes : 300000;
    var timeLimitMs = options.timeLimitMs > 0 ? options.timeLimitMs : 2000;

    var givens = normalizeGivens(n, options.givens);
    if (!givens.ok) {
      return { status: 'invalid', solutions: [], nodes: 0, ms: Date.now() - t0, error: givens.error, n: n, regionCount: n };
    }

    // Per-cell region (already flat reg) and helper state.
    function newState() {
      return {
        assign: new Int16Array(n).fill(-1),
        dom: new Uint8Array(n * n),
        usedCol: new Uint8Array(n),
        usedReg: new Uint8Array(n)
      };
    }

    function cloneState(st) {
      return {
        assign: st.assign.slice(),
        dom: st.dom.slice(),
        usedCol: st.usedCol.slice(),
        usedReg: st.usedReg.slice()
      };
    }

    function assignCell(st, r, c) {
      if (st.assign[r] !== -1) return st.assign[r] === c;
      if (st.usedCol[c]) return false;
      var rid = reg[r * n + c];
      if (st.usedReg[rid]) return false;
      if (r > 0 && st.assign[r - 1] >= 0 && Math.abs(c - st.assign[r - 1]) < 2) return false;
      if (r < n - 1 && st.assign[r + 1] >= 0 && Math.abs(c - st.assign[r + 1]) < 2) return false;

      st.assign[r] = c;
      st.usedCol[c] = 1;
      st.usedReg[rid] = 1;

      var x;
      for (x = 0; x < n; x++) st.dom[r * n + x] = 0;
      for (var r2 = 0; r2 < n; r2++) {
        if (st.assign[r2] !== -1) continue;
        var base = r2 * n;
        st.dom[base + c] = 0;
        for (var c2 = 0; c2 < n; c2++) {
          if (reg[base + c2] === rid) st.dom[base + c2] = 0;
        }
        if (Math.abs(r2 - r) === 1) {
          if (c > 0) st.dom[base + c - 1] = 0;
          if (c < n - 1) st.dom[base + c + 1] = 0;
        }
      }
      return true;
    }

    /**
     * Constraint propagation. Returns false on contradiction.
     * Handles:
     *  - singleton rows -> forced placement
     *  - column / region candidate exhaustion & singleton
     *  - row/column/region line-locks (a row or column confined to a region,
     *    or a region confined to a row or column)
     */
    function propagate(st) {
      var changed = true;
      while (changed) {
        changed = false;
        var r, c, k, r2, c2;

        // 1. prune invalid cells and assign singleton rows
        for (r = 0; r < n; r++) {
          if (st.assign[r] !== -1) continue;
          var base = r * n;
          var cnt = 0;
          var only = -1;
          for (c = 0; c < n; c++) {
            if (!st.dom[base + c]) continue;
            var rid = reg[base + c];
            var bad = false;
            if (st.usedCol[c] || st.usedReg[rid]) bad = true;
            else if (r > 0 && st.assign[r - 1] >= 0 && Math.abs(c - st.assign[r - 1]) < 2) bad = true;
            else if (r < n - 1 && st.assign[r + 1] >= 0 && Math.abs(c - st.assign[r + 1]) < 2) bad = true;
            if (bad) {
              st.dom[base + c] = 0;
              changed = true;
              continue;
            }
            cnt++;
            only = c;
          }
          if (cnt === 0) return false;
          if (cnt === 1) {
            if (!assignCell(st, r, only)) return false;
            changed = true;
          }
        }
        if (changed) continue;

        // 2. column constraints + column line-locks
        for (c = 0; c < n; c++) {
          if (st.usedCol[c]) continue;
          var cntC = 0;
          var onlyRow = -1;
          var colRegMask = new Uint8Array(n);
          var regSeen = 0;
          for (r = 0; r < n; r++) {
            if (st.assign[r] !== -1) continue;
            if (st.dom[r * n + c]) {
              cntC++;
              onlyRow = r;
              var cr = reg[r * n + c];
              if (!colRegMask[cr]) {
                colRegMask[cr] = 1;
                regSeen++;
              }
            }
          }
          if (cntC === 0) return false;
          if (cntC === 1) {
            if (!assignCell(st, onlyRow, c)) return false;
            changed = true;
            continue;
          }
          if (regSeen === 1) {
            var colRegion = 0;
            for (k = 0; k < n; k++) if (colRegMask[k]) colRegion = k;
            // This column's cat belongs to colRegion: remove that region from
            // every other column.
            for (r2 = 0; r2 < n; r2++) {
              if (st.assign[r2] !== -1) continue;
              for (c2 = 0; c2 < n; c2++) {
                if (c2 !== c && reg[r2 * n + c2] === colRegion && st.dom[r2 * n + c2]) {
                  st.dom[r2 * n + c2] = 0;
                  changed = true;
                }
              }
            }
          }
        }
        if (changed) continue;

        // 3. region constraints + region line-locks
        for (k = 0; k < n; k++) {
          if (st.usedReg[k]) continue;
          var cntK = 0;
          var onlyR = -1;
          var onlyC = -1;
          var lockRow = -2;
          var lockCol = -2;
          for (r = 0; r < n; r++) {
            if (st.assign[r] !== -1) continue;
            for (c = 0; c < n; c++) {
              if (reg[r * n + c] === k && st.dom[r * n + c]) {
                cntK++;
                onlyR = r;
                onlyC = c;
                if (lockRow === -2) lockRow = r;
                else if (lockRow !== r) lockRow = -1;
                if (lockCol === -2) lockCol = c;
                else if (lockCol !== c) lockCol = -1;
              }
            }
          }
          if (cntK === 0) return false;
          if (cntK === 1) {
            if (!assignCell(st, onlyR, onlyC)) return false;
            changed = true;
            continue;
          }
          if (lockRow >= 0) {
            // Region confined to one row: that row must use this region.
            var fixRow = lockRow;
            for (c2 = 0; c2 < n; c2++) {
              if (reg[fixRow * n + c2] !== k && st.dom[fixRow * n + c2]) {
                st.dom[fixRow * n + c2] = 0;
                changed = true;
              }
            }
          }
          if (lockCol >= 0) {
            // Region confined to one column: that column must use this region.
            for (r2 = 0; r2 < n; r2++) {
              if (st.assign[r2] !== -1) continue;
              if (reg[r2 * n + lockCol] !== k && st.dom[r2 * n + lockCol]) {
                st.dom[r2 * n + lockCol] = 0;
                changed = true;
              }
            }
          }
        }
        if (changed) continue;

        // 4. row line-locks: a row whose candidates all belong to one region
        //    reserves that region for itself.
        for (r = 0; r < n; r++) {
          if (st.assign[r] !== -1) continue;
          var rowReg = -2;
          for (c = 0; c < n; c++) {
            if (!st.dom[r * n + c]) continue;
            var rr = reg[r * n + c];
            if (rowReg === -2) rowReg = rr;
            else if (rowReg !== rr) {
              rowReg = -1;
              break;
            }
          }
          if (rowReg >= 0) {
            for (r2 = 0; r2 < n; r2++) {
              if (r2 === r || st.assign[r2] !== -1) continue;
              for (c2 = 0; c2 < n; c2++) {
                if (reg[r2 * n + c2] === rowReg && st.dom[r2 * n + c2]) {
                  st.dom[r2 * n + c2] = 0;
                  changed = true;
                }
              }
            }
          }
        }
      }
      return true;
    }

    var solutions = [];
    var nodes = 0;
    var timedOut = false;

    function record(st) {
      var sol = new Array(n);
      for (var i = 0; i < n; i++) sol[i] = st.assign[i];
      solutions.push(sol);
    }

    function search(st) {
      if (++nodes > maxNodes) {
        timedOut = true;
        return true;
      }
      if ((nodes & 63) === 0 && Date.now() - t0 > timeLimitMs) {
        timedOut = true;
        return true;
      }
      if (!propagate(st)) return false;

      var bestR = -1;
      var bestCount = Infinity;
      var bestCands = null;
      for (var r = 0; r < n; r++) {
        if (st.assign[r] !== -1) continue;
        var cands = [];
        for (var c = 0; c < n; c++) {
          if (st.dom[r * n + c]) cands.push(c);
        }
        if (cands.length === 0) return false;
        if (cands.length < bestCount) {
          bestCount = cands.length;
          bestR = r;
          bestCands = cands;
          if (bestCount === 1) break;
        }
      }
      if (bestR === -1) {
        record(st);
        return solutions.length >= limit;
      }
      for (var i = 0; i < bestCands.length; i++) {
        var child = cloneState(st);
        if (!assignCell(child, bestR, bestCands[i])) continue;
        if (search(child)) return true;
        if (solutions.length >= limit) return true;
      }
      return false;
    }

    // Build initial domains: start with all cells allowed, then apply givens.
    var init = newState();
    init.dom.fill(1);
    var givenOk = true;
    for (var gi = 0; gi < givens.list.length; gi++) {
      var g = givens.list[gi];
      if (!assignCell(init, g.row, g.col)) {
        givenOk = false;
        break;
      }
    }
    if (!givenOk) {
      return {
        status: 'none',
        solutions: [],
        nodes: 0,
        ms: Date.now() - t0,
        error: '提示猫冲突：不满足每行/列/区域一只或互不相邻',
        n: n,
        regionCount: n
      };
    }

    search(init);

    var ms = Date.now() - t0;
    if (solutions.length === 0) {
      return {
        status: timedOut ? 'timeout' : 'none',
        solutions: [],
        nodes: nodes,
        ms: ms,
        error: timedOut ? '求解超时，区域标注可能有误' : undefined,
        n: n,
        regionCount: n
      };
    }
    if (solutions.length >= 2) {
      return { status: 'multiple', solutions: solutions, nodes: nodes, ms: ms, n: n, regionCount: n };
    }
    if (timedOut) {
      return { status: 'timeout', solutions: solutions, nodes: nodes, ms: ms, error: '求解超时，未能验证唯一性', n: n, regionCount: n };
    }
    return { status: 'unique', solutions: solutions, nodes: nodes, ms: ms, n: n, regionCount: n };
  }

  /**
   * Check a candidate solution against the rules.
   * @param {Array<Array>} board
   * @param {number[]} cols  column index for each row (0-based)
   */
  function verifySolution(board, cols) {
    var compiled = compileBoard(board);
    if (!compiled.ok) return { ok: false, error: compiled.error };
    var n = compiled.n;
    var reg = compiled.reg;
    if (!cols || cols.length !== n) return { ok: false, error: '解的长度不正确' };
    var usedCol = new Uint8Array(n);
    var usedReg = new Uint8Array(n);
    for (var r = 0; r < n; r++) {
      var c = cols[r];
      if (!Number.isInteger(c) || c < 0 || c >= n) return { ok: false, error: '列坐标越界' };
      if (usedCol[c]) return { ok: false, error: '第 ' + (r + 1) + ' 行与之前某行同列' };
      usedCol[c] = 1;
      var rid = reg[r * n + c];
      if (usedReg[rid]) return { ok: false, error: '区域 ' + rid + ' 出现两只猫' };
      usedReg[rid] = 1;
      if (r > 0 && Math.abs(c - cols[r - 1]) < 2) {
        return { ok: false, error: '第 ' + r + ' 行与第 ' + (r + 1) + ' 行的猫相邻' };
      }
    }
    return { ok: true };
  }

  return {
    solve: solve,
    verifySolution: verifySolution,
    compileBoard: compileBoard
  };
});
