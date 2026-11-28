/** Native puzzle navigation and safe authored-content template regressions. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../../clients/web/puzzle-view.js", import.meta.url), "utf8");
const { filterPuzzles, renderPuzzleDirectory, renderPuzzlePreview, renderPuzzleDetail, puzzleSource } =
  await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const item = (id, name = id, description = "题目说明") => ({ id, name, description, source: "Puzzle" });

test("directory name search is trimmed, case-insensitive and independent of authored description", () => {
  const puzzles = [item("second", "Sample2", "sample1 的解答关键词"), item("first", "sample1")];
  assert.deepEqual(filterPuzzles(puzzles, "  SAMPLE1  ").map((value) => value.id), ["first"]);
  assert.deepEqual(filterPuzzles(puzzles, "解答关键词"), []);
  assert.deepEqual(filterPuzzles(puzzles).map((value) => value.id), ["first", "second"]);
  assert.deepEqual(puzzles.map((value) => value.id), ["second", "first"]);
});

test("ordinary puzzle directory excludes academy lessons while retaining the public resource source", () => {
  const ordinary = item("puzzle-sample1", "sample1");
  const items = [ordinary, { ...item("ryzeal"), category: "学院固定场景" },
    { ...item("maliss"), academy_id: "maliss" }, { ...item("demo"), source: "Puzzle/Academy" }];
  assert.deepEqual(filterPuzzles(items), [ordinary]);
  assert.equal(puzzleSource(ordinary), "Puzzle");
  assert.equal(puzzleSource({ source_label: "扩展残局", source: "Other" }), "扩展残局");
  assert.equal(puzzleSource({}), "Puzzle");
});

test("directory rows select on focus and open independent detail without starting a duel", () => {
  const html = renderPuzzleDirectory([item("puzzle-sample1", "sample1")], {}, { selectedId: "puzzle-sample1" });
  assert.match(html, /data-puzzle-select="puzzle-sample1"/);
  assert.match(html, /data-puzzle-view="puzzle-sample1"/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, /Puzzle directory navigation/);
  assert.match(html, /查看挑战/);
  assert.doesNotMatch(html, /data-puzzle-start|data-puzzle-id|开始挑战/);
  assert.doesNotMatch(html, /题目说明/);
});

test("filtering away the selected row clears preview and disables view without auto-selection", () => {
  const html = renderPuzzleDirectory([item("one", "sample1"), item("two", "sample2")], {},
    { query: "sample2", selectedId: "one" });
  assert.match(html, /暂无残局预览/);
  assert.match(html, /data-puzzle-view="" disabled/);
  assert.doesNotMatch(html, /aria-current="true"/);
  assert.doesNotMatch(html, /data-puzzle-select="one"/);
});

test("empty directories and empty searches have distinct native messages and recovery", () => {
  const empty = renderPuzzleDirectory([]);
  assert.match(empty, /尚未添加残局/);
  assert.doesNotMatch(empty, /没有符合条件的残局/);
  const missing = renderPuzzleDirectory([item("one")], {}, { query: "missing" });
  assert.match(missing, /没有符合条件的残局/);
  assert.match(missing, /清除搜索/);
});

test("directory preview keeps description for detail and detail offers independent start and return", () => {
  const puzzle = item("puzzle-sample1", "sample1", "第一行\n第二行");
  const preview = renderPuzzlePreview(puzzle);
  assert.match(preview, /资源来源/);
  assert.doesNotMatch(preview, /第一行|题目说明|data-puzzle-start/);
  const detail = renderPuzzleDetail(puzzle);
  assert.match(detail, /Challenge preview/);
  assert.match(detail, /Puzzle information reading/);
  assert.match(detail, /题目说明/);
  assert.match(detail, /第一行\n第二行/);
  assert.match(detail, /data-puzzle-start="puzzle-sample1"/);
  assert.match(detail, /data-puzzle-back/);
  assert.match(detail, /开始挑战/);
  assert.match(renderPuzzleDetail(puzzle, {}, { starting: true }), /disabled aria-busy="true"/);
  assert.doesNotMatch(renderPuzzleDetail(null), /data-puzzle-start/);
});

test("names, IDs, authored descriptions, source and search never inject executable markup", () => {
  const malicious = { id: 'x" onclick="attack()', name: '<img src=x onerror="attack()">',
    description: '<script>attack()</script>\n解答说明', source: '<iframe src=x>' };
  const html = renderPuzzleDirectory([malicious], {}, { query: '\"<svg/onload=attack()>' }) +
    renderPuzzlePreview(malicious) + renderPuzzleDetail(malicious);
  assert.doesNotMatch(html, /<script>|<iframe|<img src=x| onclick="attack/);
  assert.match(html, /&lt;script&gt;attack\(\)&lt;\/script&gt;/);
  assert.match(html, /&lt;iframe src=x&gt;/);
  assert.match(html, /x&quot; onclick=&quot;attack\(\)/);
});
