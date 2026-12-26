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
   * Returns { ok, n, regionCount, reg, regionOf, error }.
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

    var givenCol = new Int32Array(n).fill(-1);
    for (var gi = 0; gi < givens.list.length; gi++) {
      var g = givens.list[gi];
      if (givenCol[g.row] !== -1 && givenCol[g.row] !== g.col) {
        return { status: 'none', solutions: [], nodes: 0, ms: Date.now() - t0, error: '提示猫冲突：同一行出现两只猫', n: n, regionCount: n };
      }
      givenCol[g.row] = g.col;
    }

    // Check conflicting givens.
    var givenCats = [];
    for (var r0 = 0; r0 < n; r0++) {
      if (givenCol[r0] >= 0) givenCats.push({ row: r0, col: givenCol[r0] });
    }
    for (var a = 0; a < givenCats.length; a++) {
      for (var b = a + 1; b < givenCats.length; b++) {
        var ga = givenCats[a];
        var gb = givenCats[b];
        var conflict = false;
        var reason = '';
        if (ga.col === gb.col) {
          conflict = true;
          reason = '同一列出现两只猫';
        } else if (reg[ga.row * n + ga.col] === reg[gb.row * n + gb.col]) {
          conflict = true;
          reason = '同一区域出现两只猫';
        } else if (Math.abs(ga.row - gb.row) <= 1 && Math.abs(ga.col - gb.col) <= 1) {
          conflict = true;
          reason = '两只提示猫相邻';
        }
        if (conflict) {
          return {
            status: 'none',
            solutions: [],
            nodes: 0,
            ms: Date.now() - t0,
            error: '提示猫冲突：' + reason,
            n: n,
            regionCount: n
          };
        }
      }
    }

    var usedCol = new Uint8Array(n);
    var usedReg = new Uint8Array(n);
    var assign = new Int32Array(n).fill(-1);
    var solutions = [];
    var nodes = 0;
    var timedOut = false;

    // Forward-check buffers, reused between calls.
    var rowHas = new Uint8Array(n);
    var colHas = new Uint8Array(n);
    var regHas = new Uint8Array(n);

    function forwardCheck(row, col, placedRow) {
      // After placing a cat at (row, col), verify every unassigned row, every
      // unused column and every unused region still has at least one legal cell.
      var r, c;
      for (r = row + 1; r < n; r++) rowHas[r] = 0;
      for (c = 0; c < n; c++) colHas[c] = 0;
      for (var k = 0; k < n; k++) regHas[k] = 0;

      for (r = row + 1; r < n; r++) {
        var forced = givenCol[r];
        for (c = 0; c < n; c++) {
          if (forced >= 0 && c !== forced) continue;
          if (usedCol[c]) continue;
          var rid = reg[r * n + c];
          if (usedReg[rid]) continue;
          if (r === placedRow + 1 && Math.abs(c - col) < 2) continue;
          rowHas[r] = 1;
          colHas[c] = 1;
          regHas[rid] = 1;
        }
      }
      for (r = row + 1; r < n; r++) {
        if (!rowHas[r]) return false;
      }
      for (c = 0; c < n; c++) {
        if (!usedCol[c] && !colHas[c]) return false;
      }
      for (var k2 = 0; k2 < n; k2++) {
        if (!usedReg[k2] && !regHas[k2]) return false;
      }
      return true;
    }

    function recordSolution() {
      var sol = new Array(n);
      for (var i = 0; i < n; i++) sol[i] = assign[i];
      solutions.push(sol);
    }

    function dfs(row, prevCol) {
      if (row === n) {
        recordSolution();
        return solutions.length >= limit;
      }
      if (++nodes > maxNodes) {
        timedOut = true;
        return true;
      }
      if ((nodes & 2047) === 0 && Date.now() - t0 > timeLimitMs) {
        timedOut = true;
        return true;
      }

      var forced = givenCol[row];
      for (var c = 0; c < n; c++) {
        if (forced >= 0 && c !== forced) continue;
        if (usedCol[c]) continue;
        if (row > 0 && Math.abs(c - prevCol) < 2) continue;
        var rid = reg[row * n + c];
        if (usedReg[rid]) continue;

        assign[row] = c;
        usedCol[c] = 1;
        usedReg[rid] = 1;

        var stop = false;
        if (forwardCheck(row, c, row)) {
          stop = dfs(row + 1, c);
        }

        assign[row] = -1;
        usedCol[c] = 0;
        usedReg[rid] = 0;

        if (stop) return true;
      }
      return false;
    }

    dfs(0, -1);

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
      // Found one solution but could not prove uniqueness in time.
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
