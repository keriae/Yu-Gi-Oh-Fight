/** Native FightClient.Academy puzzle directory and independent detail page.
 * Pure templates: the host retains selection/search/scroll state and binds
 * focus/hover to data-puzzle-select, clicks to data-puzzle-view, and only the
 * detail's data-puzzle-start to starting a challenge.
 */
const string = (value) => String(value ?? "");
const escapeHTML = (value) => string(value).replace(/[&<>"']/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const fallbackIcon = (name) => name === "close"
  ? '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>'
  : name === "arrow"
    ? '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>'
    : '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 3 4 1 9 10-3 3L4 8Zm16 0-4 1-5 5m-2 4-2 2 3 3m-5-3 5 5m4-5 5 5m-4-1-2 2m-4-2 2 2"/></svg>';
const helpersOf = (helpers = {}) => ({ ...helpers, esc: helpers.esc || escapeHTML, icon: helpers.icon || fallbackIcon });
const titleOf = (item) => string(item?.name).trim() || "未命名残局";
const isLight = (helpers, options) => (options.theme ?? helpers.theme) === "light";
const descriptionOf = (item) => string(item?.description).trim();
const illustrationOf = (light) => light ? "/assets/light-challenge-v1.webp" : "/assets/puzzle.webp";

/** The native page exposes only the resource's parent-directory label. */
export function puzzleSource(item) {
  const source = item?.source_label ?? item?.source;
  const label = typeof source === "string" ? source : source?.label;
  return string(label).trim() || "Puzzle";
}
function lightSubtitle(item) {
  const firstLine = descriptionOf(item).split(/\r?\n/).map(line => line.trim()).find(Boolean);
  if (firstLine && firstLine !== titleOf(item)) return firstLine;
  const source = puzzleSource(item);
  return source === "Puzzle" ? "残局题库 · 查看题目" : source;
}
function lightRecordInfo(item, h) {
  return `<details class="puzzle-record-info"><summary>记录信息</summary><p>资源来源 · ${h.esc(puzzleSource(item))}</p></details>`;
}

const isAcademy = (item) => Boolean(item?.academy_id) || item?.category === "学院固定场景" ||
  puzzleSource(item).replace(/\\/g, "/").split("/").includes("Academy");

/** Name-only, trimmed, case-insensitive search. Does not mutate catalog items. */
export function filterPuzzles(items, query = "") {
  const needle = string(query).trim().toLocaleLowerCase();
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && typeof item.id === "string" && item.id.trim() && !isAcademy(item))
    .filter((item) => !needle || titleOf(item).toLocaleLowerCase().includes(needle))
    .sort((left, right) => titleOf(left).localeCompare(titleOf(right)) || string(left.id).localeCompare(string(right.id)));
}

/** Classic preview exposes illustration, selected name and source only.
 * Light preview includes the resource's authored description.
 */
export function renderPuzzlePreview(item, helpers = {}, options = {}) {
  const h = helpersOf(helpers), light = isLight(h, options), description = descriptionOf(item);
  const title = item ? titleOf(item) : options.empty
    ? "尚未添加残局" : string(options.query).trim() ? "暂无残局预览" : "选择一个残局";
  const reading = item ? light
    ? `${description ? `<div class="puzzle-description-heading"><span>题目说明</span></div><p class="puzzle-authored-description puzzle-preview-description">${h.esc(description)}</p>` : '<p class="puzzle-preview-help">此题未附题目说明，可进入挑战查看初始场面。</p>'}${lightRecordInfo(item, h)}`
    : `<div class="puzzle-source-label">资源来源</div><p class="puzzle-preview-source">${h.esc(puzzleSource(item))}</p>`
    : light ? `<p class="puzzle-preview-help">${options.empty ? "当前题库还没有可用的残局。" : string(options.query).trim() ? "没有符合当前名称的残局，调整搜索后再选择题目。" : "从左侧选择题目，查看原有说明与挑战内容。"}</p>` : "";
  return `<div class="puzzle-preview-art${light ? " puzzle-preview-art--light" : ""}"><img src="${illustrationOf(light)}" alt="残局挑战"></div>
    <div class="puzzle-preview-copy" data-puzzle-preview-reading="${item ? h.esc(item.id) : ""}" aria-live="polite">
      <h2 class="puzzle-preview-name" title="${h.esc(title)}">${h.esc(title)}</h2>
      ${item ? h.progressHTML?.(item) || "" : ""}
      ${reading}
    </div>
    <div class="puzzle-preview-action"><button type="button" class="primary" data-puzzle-view="${item ? h.esc(item.id) : ""}" ${item ? "" : 'disabled title="先从左侧目录选择一个可用的残局。"'}>查看挑战  →</button></div>`;
}

/** options: {query, selectedId, theme}. Theme may also be supplied by helpers.
 * Row focus/hover selects; row click opens detail.
 * The host should clear its selectedId when filterPuzzles no longer contains it.
 */
export function renderPuzzleDirectory(items, helpers = {}, options = {}) {
  const h = helpersOf(helpers), light = isLight(h, options), all = filterPuzzles(items), filtered = filterPuzzles(all, options.query);
  const selected = filtered.find((item) => item.id === options.selectedId) || null;
  const title = all.length ? "没有符合条件的残局" : "尚未添加残局";
  const rows = filtered.length ? filtered.map((item) => {
    const active = item.id === selected?.id, id = h.esc(item.id), name = h.esc(titleOf(item));
    return `<button type="button" class="puzzle-directory-row ${active ? "selected" : ""}" data-puzzle-select="${id}" data-puzzle-view="${id}" data-puzzle-focus-key="${id}" aria-label="${name}，查看挑战" aria-current="${active ? "true" : "false"}">
      <span class="puzzle-row-icon">${h.icon("swords")}</span><span class="puzzle-row-name" title="${name}">${name}</span>
      <span class="puzzle-row-source${light ? " puzzle-row-subtitle" : ""}">${h.esc(light ? lightSubtitle(item) : puzzleSource(item))}</span><span class="puzzle-row-arrow">${h.icon("arrow")}</span>
    </button>`;
  }).join("") : `<div class="puzzle-directory-empty"><span>${h.icon("swords")}</span><strong>${h.esc(title)}</strong>${all.length ? '<button type="button" class="text-action" data-puzzle-clear>清除搜索  →</button>' : ""}</div>`;
  return `<section class="puzzle-directory${light ? " puzzle-directory--light" : ""}" aria-label="残局挑战目录">
    <div class="page-heading"><h1>残局挑战</h1></div>
    <div class="puzzle-directory-search"><input type="search" id="puzzle-filter" data-puzzle-query value="${h.esc(options.query || "")}" placeholder="搜索残局名称" aria-label="搜索残局名称" autocomplete="off"><button type="button" class="icon-button" data-puzzle-clear aria-label="清除搜索">${h.icon("close")}</button></div>
    <div class="puzzle-directory-list" id="puzzle-directory-list" data-puzzle-directory-scroll role="navigation" aria-label="Puzzle directory navigation">${rows}</div>
    <aside class="panel puzzle-directory-preview" id="puzzle-preview" aria-label="残局预览">${renderPuzzlePreview(selected, h, { query: options.query, empty: all.length === 0, theme: options.theme })}</aside>
  </section>`;
}

/** Independent native detail: shared art left, reading panel right, start below.
 * options.starting may be set during the host's asynchronous start request.
 */
export function renderPuzzleDetail(item, helpers = {}, options = {}) {
  const h = helpersOf(helpers), light = isLight(h, options);
  if (!item) return '<section class="puzzle-detail"><div class="puzzle-detail-missing"><p>此残局暂不可用</p><button type="button" class="text-action" data-puzzle-back>返回残局库  →</button></div></section>';
  const id = h.esc(item.id), name = h.esc(titleOf(item)), description = descriptionOf(item);
  return `<section class="puzzle-detail${light ? " puzzle-detail--light" : ""}" data-puzzle-detail="${id}" aria-label="残局挑战详情">
    <div class="puzzle-detail-heading"><button type="button" class="text-action" data-puzzle-back>返回残局库  →</button></div>
    <div class="panel puzzle-detail-visual" aria-label="Challenge preview"><img src="${illustrationOf(light)}" alt="残局挑战"><span class="puzzle-detail-shade"></span><span class="puzzle-detail-icon">${h.icon("swords")}</span></div>
    <aside class="panel puzzle-detail-info"><div class="puzzle-detail-reading" data-puzzle-reading="${id}" aria-label="Puzzle information reading">
      <h1 class="puzzle-detail-name" title="${name}">${name}</h1>
      ${h.progressHTML?.(item) || ""}
      ${description ? `<div class="puzzle-description-heading"><span>题目说明</span></div><p class="puzzle-authored-description">${h.esc(description)}</p>` : ""}
      ${light ? lightRecordInfo(item, h) : `<div class="puzzle-detail-source"><div class="puzzle-source-label">资源来源</div><p>${h.esc(puzzleSource(item))}</p></div>`}
    </div></aside>
    <button type="button" class="primary puzzle-start" data-puzzle-start="${id}" ${options.starting ? 'disabled aria-busy="true"' : ""}>${options.starting ? "正在开始…" : "开始挑战  →"}</button>
  </section>`;
}
