import {publicResourceURL,cardImageURL} from './resource-cache.js';
/** Pure view templates for FightClient.Academy. No state, requests or listeners.
 * The host supplies esc/imageCard and binds the data-* actions below.
 */
const text = (value) => String(value ?? "");
const defaultEscape = (value) =>
  text(value).replace(/[&<>"']/g, (character) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character],
  );
const list = (value) => Array.isArray(value) ? value : [];
const codes = (value) => list(value).filter((code) => Number.isInteger(code) && code > 0 && code <= 0xffffffff);
const nonempty = (value, fallback) => text(value).trim() ? text(value) : fallback;
const twoDigits = (value) => String(value).padStart(2, "0");

function viewHelpers(helpers = {}) {
  const esc = helpers.esc || defaultEscape;
  return {
    ...helpers,
    esc,
    imageCard: helpers.imageCard || ((code) => `<button class="card-image" data-card="${code}" aria-label="查看卡片 ${code}"><img src="${cardImageURL(code,{width:352})}" alt="卡片 ${code}" loading="lazy" decoding="async"></button>`),
  };
}

export function academyCategory(deck) {
  return nonempty(deck?.category, "当前精选");
}

function availability(deck, helpers, key, fallback) {
  const provided = helpers[key];
  if (typeof provided === "function") return Boolean(provided(deck));
  if (typeof provided === "boolean") return provided;
  const field = key === "canPractice" ? "practice_available" : "replay_available";
  if (typeof deck?.[field] === "boolean") return deck[field];
  return fallback;
}

function canPractice(deck, helpers) {
  return availability(deck, helpers, "canPractice", codes(deck?.starter_hand).length > 0 && Boolean(deck?.puzzle_file || deck?.puzzle_source));
}

function canReplay(deck, helpers) {
  // Resource paths alone do not establish that this web host can play a replay.
  return availability(deck, helpers, "canReplay", false);
}

function coverCode(deck) {
  return codes([deck?.cover, ...codes(deck?.starter_cards), ...codes(deck?.main)])[0] || 0;
}

function goalText(deck, fallback = "按展开路线完成固定起手练习。") {
  const board = typeof deck?.end_board === "string" ? deck.end_board : deck?.end_board?.text;
  return nonempty(board, nonempty(deck?.description, fallback));
}

function moduleLabel(label, esc, className = "") {
  return `<div class="section-label academy-module-label ${className}">${esc(label)}</div>`;
}

export function renderAcademyTile(deck, helpers = {}) {
  const h = viewHelpers(helpers), id = h.esc(deck.id), hand = codes(deck.starter_hand);
  const selected = helpers.selected === true || helpers.selectedId === deck.id;
  const metadata = academyCategory(deck) + (text(deck.difficulty).trim() ? " · " + deck.difficulty : "");
  return `<button class="panel deck-tile academy-tile ${selected ? "selected" : ""}" data-library-select="${id}" data-deck-detail="${id}" data-tutorial="${id}" data-academy="1" data-deck-name="${h.esc(deck.name)}" title="${h.esc(deck.name)} · 点击查看完整教程">
    <div class="deck-cover"><img src="${publicResourceURL(`/card-art/${coverCode(deck)}?width=352`)}" alt="${h.esc(deck.name)}" loading="lazy"><span class="academy-step-badge">${list(deck.steps).length} 步骤</span></div>
    <div class="deck-caption"><strong>${h.esc(deck.name)}</strong><small>${h.esc(metadata)}</small><small class="deck-count-line"><span>${hand.length} 张固定起手</span><span class="academy-tutorial-link">查看教程  →</span></small></div>
  </button>`;
}

export function renderAcademyPreview(deck, helpers = {}) {
  const h = viewHelpers(helpers);
  if (!deck) return '<div class="academy-empty-preview empty"><span>暂无教学预览</span></div>';
  const id = h.esc(deck.id), hand = codes(deck.starter_hand), practice = canPractice(deck, h), replay = canReplay(deck, h);
  const metadata = `${list(deck.steps).length} 个步骤  ·  ${academyCategory(deck)}${text(deck.difficulty).trim() ? "  ·  " + deck.difficulty : ""}`;
  return `<div class="preview-reader academy-preview-reader" data-academy-reading="${id}">
    <div class="academy-preview-cover"><img src="${publicResourceURL(`/card-art/${coverCode(deck)}?width=352`)}" alt="${h.esc(deck.name)}"></div>
    <h2 class="academy-preview-name">${h.esc(deck.name)}</h2>
    <p class="muted academy-preview-meta">${h.esc(metadata)}</p>
    ${h.progressHTML?.(deck) || ""}
    <section class="academy-preview-goal">${moduleLabel("学习目标", h.esc)}<p>${h.esc(goalText(deck))}</p></section>
    <section class="academy-preview-guide">${moduleLabel(hand.length === 5 ? "固定五张起手" : `${hand.length} 张固定起手`, h.esc)}<div class="mini-hand">${hand.slice(0, 5).map((code) => h.imageCard(code)).join("")}</div></section>
  </div>
  <div class="preview-bottom academy-preview-actions">
    <button class="primary full-width" data-preview-practice data-practice="${id}" ${practice ? "" : 'disabled title="此教学的固定起手练习资源暂不可用。"'}>${practice ? "开始固定起手练习  →" : "练习资源暂不可用"}</button>
    <div class="button-row"><button class="text-action" data-preview-guide data-tutorial="${id}">完整教程  →</button><button class="text-action" data-preview-replay data-academy-replay="${id}" ${replay ? "" : 'disabled title="此教学的展开演示资源暂不可用。"'}>${replay ? "展开演示  →" : "演示暂不可用"}</button></div>
  </div>`;
}

function cardName(code, h) {
  const provided = h.cardName?.(code);
  return nonempty(provided, `卡片 ${code}`);
}

function tutorialCards(value, h) {
  const cards = codes(value);
  if (!cards.length) return "";
  return `<div class="academy-tutorial-card-row" style="--tutorial-card-count:${Math.min(5, cards.length)}"><div class="academy-tutorial-card-track">${cards.map((code) => `<div class="academy-tutorial-card">${h.imageCard(code)}<button class="academy-tutorial-card-name text-action" data-card="${code}" data-user-content title="${h.esc(cardName(code, h))}">${h.esc(cardName(code, h))}</button></div>`).join("")}</div></div>`;
}

function tutorialChapter(deck, step, h) {
  const steps = list(deck.steps);
  if (step < 0) {
    const hand = codes(deck.starter_hand);
    return `<div class="academy-tutorial-chapter-content academy-tutorial-overview">
      ${moduleLabel(hand.length === 5 ? "固定五张起手" : `${hand.length} 张固定起手`, h.esc)}
      ${tutorialCards(hand, h)}
      ${moduleLabel("构筑思路", h.esc)}<p class="academy-tutorial-prose">${h.esc(nonempty(deck.description, "此教学暂未提供构筑说明，可从左侧展开路线查看操作步骤。"))}</p>
    </div>`;
  }
  if (step < steps.length) {
    const chapter = steps[step] || {};
    return `<div class="academy-tutorial-chapter-content academy-tutorial-step">
      <div class="academy-tutorial-progress">步骤 ${twoDigits(step + 1)} / ${twoDigits(steps.length)}</div>
      <h2 class="academy-tutorial-step-title">${h.esc(chapter.title)}</h2>
      <p class="muted academy-tutorial-involved">涉及 ${codes(chapter.card_codes).length} 张卡片</p>
      ${tutorialCards(chapter.card_codes, h)}
      <p class="academy-tutorial-prose">${h.esc(nonempty(chapter.text, "此步骤暂未提供文字说明，可查看涉及卡片并继续阅读展开路线。"))}</p>
    </div>`;
  }
  const cautions = list(deck.cautions).filter((value) => typeof value === "string" && value.trim());
  return `<div class="academy-tutorial-chapter-content academy-tutorial-end">
    ${moduleLabel("终场目标", h.esc)}<p class="academy-tutorial-prose">${h.esc(nonempty(typeof deck.end_board === "string" ? deck.end_board : deck.end_board?.text, "完成展开路线后，可结合终场卡片检查场面。"))}</p>
    ${cautions.length ? `${moduleLabel("注意事项", h.esc)}<div class="academy-tutorial-cautions">${cautions.map((value, index) => `<div class="academy-tutorial-caution"><span>${twoDigits(index + 1)}</span><p>${h.esc(value)}</p></div>`).join("")}</div>` : ""}
    ${codes(deck.end_board?.codes).length ? `${moduleLabel("终场卡片", h.esc)}${tutorialCards(deck.end_board.codes, h)}` : ""}
  </div>`;
}

/** Standalone native tutorial page. step=-1 is overview; steps.length is end.
 * Hosts should retain route/chapter scroll positions under deck.id and step.
 */
export function renderAcademyTutorial(deck, helpers = {}, options = {}) {
  const h = viewHelpers(helpers);
  if (!deck) return '<div class="empty">暂无教学</div>';
  const steps = list(deck.steps), requested = Number(options.step ?? -1);
  const step = Math.max(-1, Math.min(steps.length, Number.isFinite(requested) ? Math.trunc(requested) : -1));
  const id = h.esc(deck.id), practice = canPractice(deck, h), replay = canReplay(deck, h);
  const chapters = [
    { label: "起手与构筑", marker: "00", step: -1 },
    ...steps.map((item, index) => ({ label: item?.title || `步骤 ${index + 1}`, marker: twoDigits(index + 1), step: index })),
    { label: "终场与注意事项", marker: "✓", step: steps.length },
  ];
  return `<div class="academy-tutorial" data-academy-id="${id}" data-academy-step="${step}">
    <div class="page-heading"><h1>${h.esc(deck.name)}</h1><button class="academy-tutorial-back" data-tutorial-back>返回</button></div>
    <div class="academy-tutorial-workspace">
      <aside class="academy-tutorial-route panel">${moduleLabel("展开路线", h.esc)}
        <div class="academy-tutorial-segments" aria-hidden="true">${chapters.map((chapter) => `<span class="${chapter.step === step ? "active" : ""}"></span>`).join("")}</div>
        <div class="academy-tutorial-route-reader">${chapters.map((chapter) => `<button class="academy-tutorial-route-row ${chapter.step === step ? "selected" : ""}" data-tutorial-step="${chapter.step}" ${chapter.step === step ? 'aria-current="step"' : ""}><span class="academy-tutorial-marker">${chapter.marker}</span><span class="academy-tutorial-route-title">${h.esc(chapter.label)}</span></button>`).join("")}</div>
        <div class="academy-tutorial-route-actions"><button data-tutorial-prev ${step < 0 ? "disabled" : ""}>上一步</button><button data-tutorial-next ${step >= steps.length ? "disabled" : ""}>下一步</button></div>
      </aside>
      <section class="academy-tutorial-chapter panel"><div class="academy-tutorial-chapter-reader" data-tutorial-reading="${step}">${tutorialChapter(deck, step, h)}</div></section>
      <aside class="academy-tutorial-summary panel">${moduleLabel("教学构筑", h.esc)}<button class="text-action academy-tutorial-inspect" data-preview-detail data-tutorial-deck="${id}">查看 →</button>
        <div class="academy-tutorial-summary-reader"><img src="${publicResourceURL(`/card-art/${coverCode(deck)}?width=352`)}" alt="${h.esc(deck.name)}"><h2>${h.esc(deck.name)}</h2><p class="academy-tutorial-summary-counts">主 ${codes(deck.main).length}  ·  额 ${codes(deck.extra).length}  ·  副 ${codes(deck.side).length}</p>${h.progressHTML?.(deck) || ""}${text(deck.regulation).trim() ? `<p class="muted academy-tutorial-regulation">${h.esc(deck.regulation)}</p>` : ""}${moduleLabel("终场目标", h.esc)}<p class="academy-tutorial-summary-goal">${h.esc(nonempty(typeof deck.end_board === "string" ? deck.end_board : deck.end_board?.text, "按教学步骤完成展开。"))}</p></div>
      </aside>
    </div>
    <div class="academy-tutorial-actions"><button data-copy-academy="${id}">复制到我的卡组</button><button class="primary" data-preview-practice data-practice="${id}" ${practice ? "" : 'disabled title="此教学的固定起手练习资源暂不可用。"'}>${practice ? "开始固定起手练习  →" : "练习资源暂不可用"}</button><button data-preview-replay data-academy-replay="${id}" ${replay ? "" : 'disabled title="此教学的展开演示资源暂不可用。"'}>${replay ? "观看展开演示" : "演示资源暂不可用"}</button></div>
  </div>`;
}
