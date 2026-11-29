import {publicResourceURL} from './resource-cache.js';
/** The light homepage keeps navigation in the existing client, with no state of its own. */
export function renderLightHome({
  esc,
  icon,
  deck = null,
  displayName = "决斗者",
  avatarHTML = "",
  statsHTML = "",
  friendsHTML = "",
}) {
  const cover = Number(deck?.cover ?? deck?.main?.[0]) || 0;
  const paths = [
    ["academy", "academy", "卡组学院", "固定起手 · 逐步展开", "研习", "light-academy-v1.webp"],
    ["recommended", "deck", "推荐卡组", "经典主题 · 竞技构筑", "构筑", "light-decks-v1.webp"],
    ["puzzles", "duel", "残局挑战", "固定场面 · 破解胜局", "挑战", "light-challenge-v1.webp"],
  ];
  return `<div class="light-home">
    <div class="light-home-main">
      <section class="light-home-journey" aria-labelledby="light-home-title">
        <img class="light-home-journey-art" src="${publicResourceURL('/assets/genshin-journey-v1.webp')}" alt="白龙与旅人在云海间开启冒险" fetchpriority="high">
        <span class="light-home-corner" aria-hidden="true"></span>
        <div class="light-home-journey-copy">
          <div class="light-home-kicker"><span aria-hidden="true">✦</span> 旅程起点 · 青眼</div>
          <h1 id="light-home-title">与白龙一同<br><span>踏上决斗之旅</span></h1>
          <p>从一手卡牌开始，写下你的冒险。</p>
          <div class="light-home-journey-actions">
            <button class="light-home-button light-home-button-dark" data-blue-practice><span>开始练习</span>${icon("arrow")}</button>
            <button class="light-home-button light-home-button-glass" data-blue-detail>查看构筑</button>
          </div>
        </div>
        <div class="light-home-journey-seal" aria-hidden="true"><span>✦</span><small>BLUE-EYES<br>WHITE DRAGON</small></div>
      </section>
      <div class="light-home-paths" aria-label="探索决斗内容">${paths.map(([route, glyph, title, description, tag, asset]) => `<button class="light-home-path" data-nav="${route}" aria-label="${title}：${description}"><img class="light-home-path-art" src="${publicResourceURL(`/assets/${asset}`)}" alt="" aria-hidden="true" decoding="async"><span class="light-home-path-banner" aria-hidden="true"><span class="light-home-path-emblem">${icon(glyph)}</span><span class="light-home-path-tag">${tag}</span></span><span class="light-home-path-content"><strong>${title}</strong><span>${description}</span></span><span class="light-home-path-arrow" aria-hidden="true">${icon("arrow")}</span></button>`).join("")}</div>
    </div>
    <aside class="light-home-handbook" aria-label="决斗者手札">
      <div class="light-home-profile">${avatarHTML}<div><h2>${esc(displayName)}</h2>${statsHTML}</div></div>
      <section class="light-home-current">
        <h2 class="light-home-section-title"><span aria-hidden="true">◇</span> 当前卡组</h2>
        ${deck ? `<button class="light-home-deck" data-current-detail aria-label="查看${esc(deck.name)}构筑"><span class="light-home-deck-art"><img src="${publicResourceURL(`/card-art/${cover}?width=352`)}" alt="${esc(deck.name)}卡组封面"></span><span class="light-home-deck-copy"><strong>${esc(deck.name)}</strong><small>${deck.main?.length || 0} 主卡 · ${deck.extra?.length || 0} 额外${deck.side?.length ? ` · ${deck.side.length} 副卡` : ""}</small></span><span class="light-home-deck-open" aria-hidden="true">${icon("arrow")}</span></button>` : `<div class="light-home-deck light-home-deck-empty">${icon("deck")}<span>选择一副卡组</span></div>`}
        <div class="light-home-deck-actions"><button class="light-home-button" data-edit-current ${!deck ? "disabled" : ""}>编辑</button><button class="light-home-button" data-pick-deck>更换</button></div>
      </section>
      <section class="light-home-lesson">
        ${friendsHTML}
        <button class="light-home-lesson-action" data-blue-practice><span>开始练习</span>${icon("arrow")}</button>
      </section>
      <div class="light-home-shortcuts"><button data-nav="rooms">${icon("duel")}<span>对战房间</span>${icon("arrow")}</button><button data-start-mode="player-ai">${icon("swords")}<span>AI 对战</span>${icon("arrow")}</button><button data-nav="replays">${icon("replay")}<span>回放</span>${icon("arrow")}</button></div>
    </aside>
  </div>`;
}
