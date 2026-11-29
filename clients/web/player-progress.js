/** Server-owned player progress; these views never write completion or wins. */
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;

export function renderPlayerStats(player, esc = escapeHTML, {showWinRate = true} = {}) {
  if (!player?.stats) return "";
  const stats = player.stats.by_mode?.match || {}, wins = count(stats.wins),
    settled = wins + count(stats.losses) + count(stats.draws),
    rate = settled ? `${Math.round(wins / settled * 100)}%` : "—";
  return `<div class="player-stat-chips" aria-label="我的匹配战绩">
    <span><small>匹配</small><strong>${esc(count(stats.duels))}</strong></span>
    <span><small>胜利</small><strong>${esc(wins)}</strong></span>
    ${showWinRate ? `<span><small>匹配胜率</small><strong>${esc(rate)}</strong></span>` : ""}
  </div>`;
}

export function renderChallengeProgress(player, kind, id, esc = escapeHTML) {
  if (!player || !["academy", "puzzles"].includes(kind) || !id) return "";
  const progress = Object.hasOwn(player.progress?.[kind] || {}, id) ? player.progress[kind][id] : null,
    completed = progress?.completed === true,
    attempts = count(progress?.attempts),
    status = completed ? "已完成" : attempts ? "继续挑战" : kind === "academy" ? "尚未练习" : "尚未挑战";
  return `<div class="player-challenge-progress ${completed ? "is-complete" : ""}" data-player-progress="${esc(kind)}:${esc(id)}" aria-label="${esc(status)}${attempts ? `，已尝试 ${attempts} 次` : ""}"><span class="player-progress-status"><span aria-hidden="true">${completed ? "✓" : "◇"}</span>${esc(status)}</span>${attempts ? `<small>已尝试 ${esc(attempts)} 次</small>` : ""}</div>`;
}
