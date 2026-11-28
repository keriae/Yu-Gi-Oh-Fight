import {cardImageURL} from './resource-cache.js';
/**
 * Replay directory ported from FightClient.Academy.RenderReplays.
 * Records play stored, viewer-specific field snapshots and show their public
 * results and logs. No duel response API is used here.
 */
import { replayDecks, replayHasGodView, replayVideoType, recordReplayVideo } from "./replay-video.js";
import { cardFacts, renderNativeCardHints } from "./native-deck-detail.js";
import {renderNativeDuelControls,bindNativeDuelControls,setNativeDuelControlLabel} from "./duel-controls.js";
import {createDuelPresentationClock,DEFAULT_DUEL_PRESENTATION_SPEED} from "./duel-presentation-sync.js";
import {createSettingsDraft,renderNativeSettings,bindNativeSettings} from "./settings-native.js";
import {mountDuelCutins} from "./duel-cutins.js";
import {resolveDuelSceneId} from "./duel-scenes.js";
import {icon} from "./ui-icons.js";
const escapeHTML = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
const replayIcon = icon("replay");
const replayMoreIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 14 6-6 6 6"/></svg>';
const modes = {
  cpu: "人机对战",
  match: "匹配对战",
  ai: "AI 对战",
  "ai-vs-ai": "AI 对战",
  puzzle: "残局挑战",
};
const playerRoleOf = (player, mode) => player.cpu || mode === "cpu" && player.ai ? " · 电脑" : player.ai ? " · AI 分身" : "";
const titleOf = (item) =>
  (typeof item?.name === "string" && item.name.trim()) ||
  (item?.players || [])
    .map((player, index) => player.name || `玩家 ${index + 1}`)
    .join(" vs ") ||
  "决斗记录";
const timestampOf = (item) => Number(item?.recorded_at) || 0;
const pinnedBadge = (item) => item?.pinned === true ? '<span class="replay-browser-pin-badge">已保留</span>' : "";
let dialogSequence = 0;
const validFrames = (record) =>
  Array.isArray(record?.frames)
    ? record.frames.filter(
        (frame) => Array.isArray(frame?.players) && frame.players.length >= 2,
      )
    : [];
function dateOf(timestamp) {
  const date = new Date(Number(timestamp) * 1000);
  if (!Number(timestamp) || !Number.isFinite(date.getTime()))
    return "时间未记录";
  const pad = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}  ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function resultOf(record, userId) {
  const winner = (record?.players || []).find(
    (player) => player.id === record.winner,
  );
  if (winner)
    return `${winner.name || "玩家"} 获胜${winner.id === userId ? " · 胜利" : ""}`;
  return record?.status === "error"
    ? "决斗中断"
    : record?.status === "finished"
      ? "决斗结束"
      : "决斗记录";
}
function lightModeOf(mode) {
  return mode === "ai-vs-ai" ? "AI 观战" : mode === "practice" ? "固定起手练习" : modes[mode] || "决斗";
}
function lightResultOf(record, userId) {
  const interruption = record?.end_reason === "timeout" ? "对局超时，已中断" : record?.end_reason === "server_restart" ? "服务器重启，对局已中断" : null;
  if (interruption && ["finished", "error"].includes(record?.status))
    return {tone: "interrupted", label: "已中断", text: interruption};
  if (record?.status === "error")
    return {tone: "interrupted", label: "已中断", text: "决斗中断"};
  const players = record?.players || [],
    winner = players.find(player => player.id != null && player.id === record?.winner);
  if (winner) {
    const ownGame = record.mode !== "ai-vs-ai" && userId != null && players.some(player => player.id === userId),
      ownWin = winner.id === userId;
    return {
      tone: ownGame ? ownWin ? "win" : "loss" : "complete",
      label: ownGame ? ownWin ? "胜利" : "落败" : "已结束",
      text: `${winner.name || "玩家"} 获胜`,
    };
  }
  return {
    tone: "complete",
    label: record?.status === "finished" ? "已结束" : "决斗记录",
    text: record?.status === "finished" ? "决斗结束" : "决斗记录",
  };
}
function lightReplayRow(item, userId) {
  const title = titleOf(item), result = lightResultOf(item, userId),
    players = (item.players || []).map((player, index) => player.name || `玩家 ${index + 1}`).join(" vs "),
    mode = lightModeOf(item.mode), date = dateOf(timestampOf(item));
  return `<button type="button" role="option" class="replay-browser-row replay-browser-row--light" data-replay-id="${escapeHTML(item.id)}" aria-label="${escapeHTML(`${title}，${item.pinned ? "已保留，" : ""}${mode}，${result.text}，${date}`)}" data-user-content-attributes="aria-label" aria-selected="false" tabindex="-1"><span class="replay-browser-row-icon">${replayIcon}</span><strong data-user-content title="${escapeHTML(title)}">${pinnedBadge(item)}${escapeHTML(title)}</strong><span class="replay-browser-outcome" data-result="${result.tone}">${result.label}</span><span class="replay-browser-row-match" data-user-content>${escapeHTML(players !== title ? players : result.text)}</span><span class="replay-browser-row-details"><span>${escapeHTML(mode)}</span><span>${Number(item.turns) || 0} 回合</span><time>${escapeHTML(date)}</time></span><span class="replay-browser-selection-corners" aria-hidden="true"></span></button>`;
}
function logsOf(record) {
  return (Array.isArray(record?.log) ? record.log : []).filter(item=>typeof item === "string");
}

function emptyState(title, detail = "", action = "", caption = "重试  →") {
  return `<div class="replay-browser-empty"><span>${replayIcon}</span><strong>${escapeHTML(title)}</strong>${detail ? `<p>${escapeHTML(detail)}</p>` : ""}${action ? `<button type="button" data-replay-action="${action}" class="replay-browser-text-action">${caption}</button>` : ""}</div>`;
}

/**
 * mountReplayBrowser(host, {api, userId, record?, onClose?, onCard?, onError?, loadScene?})
 * api is the application's authenticated request function. onCard receives a
 * visible card and its field reference. loadScene defaults to a lazy Three.js
 * module import and may be supplied by the host for shared module loading.
 * Supplying record opens a single teaching replay immediately, without fetching
 * the replay directory. onClose returns to its tutorial. record.steps may map
 * chapters to raw record.frames indexes using frame_index; invalid mappings are
 * ignored. initialStep selects a mapped chapter, initialFrame a raw frame.
 * directoryMemory is a caller-owned, account-scoped UI object. Directory query,
 * sorting, selection, proportional scroll and focus survive a remount; recorded
 * frames, playback state and credentials are never written to it. Teaching
 * replays ignore it. Returns {directoryMemory, ready, refresh(), seek(), jumpStep(), dispose()}.
 */
export function mountReplayBrowser(host, options = {}) {
  if (!host || typeof host.appendChild !== "function")
    throw new TypeError("需要回放页容器");
  if (typeof options.api !== "function")
    throw new TypeError("需要已认证的请求函数");
  const doc = host.ownerDocument || document,
    root = doc.createElement("section"),
    stage = host.closest?.(".client-stage"),
    singleRecord = options.record != null;
  const lightTheme = () => doc.documentElement?.dataset?.theme === "light";
  const directoryMemory = singleRecord ? null : options.directoryMemory && typeof options.directoryMemory === "object" && !Array.isArray(options.directoryMemory) ? options.directoryMemory : {};
  root.className = "replay-browser";
  root.setAttribute("aria-label", singleRecord ? "教学演示" : "回放目录");
  root.innerHTML = `<div class="replay-browser-directory">
    <div class="replay-browser-search"><input type="search" aria-label="搜索回放名称" placeholder="搜索回放名称" autocomplete="off"><button type="button" data-replay-action="clear" aria-label="清除搜索" hidden>×</button></div>
    <button type="button" class="replay-browser-sort" data-replay-action="sort" title="当前按对局时间排序；点击切换为名称升序。">时间 · 最新优先</button>
    <div class="replay-browser-list" role="listbox" aria-label="回放目录导航"></div>
    <aside class="replay-browser-preview" aria-label="回放预览" aria-live="polite"></aside>
  </div>
  <div class="replay-browser-player native-duel native-replay" role="region" aria-label="回放播放" hidden>
    <div class="replay-browser-scene"></div>
    <div class="replay-browser-player-top"><button type="button" data-replay-action="close">← ${singleRecord ? "返回教程" : "返回回放目录"}</button><span class="replay-browser-play-title" data-user-content></span><span class="replay-browser-readonly">${singleRecord ? "教学演示" : "回放"} · 只读</span></div>
    <div class="replay-browser-player-hud" aria-live="off"></div>
    ${renderNativeDuelControls({condition:"Replay",paused:true})}
    <aside class="native-log-drawer panel replay-native-log" hidden><header><h2>回放日志</h2><button type="button" data-replay-action="close-log" aria-label="收起回放日志">×</button></header><div class="native-log-reader" tabindex="0"></div><footer><span>Tab · 回放日志</span><button type="button" data-replay-action="latest-log">最新记录</button></footer></aside>
    <aside class="replay-browser-card" hidden></aside>
    <div class="replay-browser-player-loading" role="status"></div>
    <div class="replay-browser-controls">
      <div class="replay-browser-progress"><span class="replay-browser-step"></span><input type="range" min="0" max="0" value="0" step="1" aria-label="回放进度"><span class="replay-browser-truncated" hidden>部分早期片段未保留</span><button type="button" data-replay-action="tools" aria-expanded="false">播放工具</button></div>
    <div class="replay-browser-play-buttons" hidden><button type="button" data-replay-action="previous" aria-label="上一步">← 上一步</button><button type="button" data-replay-action="toggle" class="replay-browser-primary">播放</button><button type="button" data-replay-action="next" aria-label="下一步">下一步 →</button><label>播放速度<select aria-label="播放速度"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select></label><label class="replay-browser-chapter" hidden>教学章节<select class="replay-browser-chapter-select" aria-label="跳转教学章节"></select></label><button type="button" data-replay-action="video">导出视频</button><button type="button" data-replay-action="cancel-video" hidden>取消导出</button><span class="replay-browser-last-log" data-user-content></span></div>
    </div>
  </div><section class="replay-browser-dialog-layer" role="dialog" aria-modal="true" tabindex="-1" hidden><form class="replay-browser-dialog"></form></section><span class="replay-browser-announcement" role="status" aria-live="polite"></span>`;
  host.appendChild(root);
  const find = (selector) => root.querySelector(selector);
  const directory = find(".replay-browser-directory"),
    search = find('input[type="search"]'),
    clear = find('[data-replay-action="clear"]'),
    sort = find(".replay-browser-sort"),
    list = find(".replay-browser-list"),
    preview = find(".replay-browser-preview"),
    player = find(".replay-browser-player"),
    sceneHost = find(".replay-browser-scene"),
    playerTitle = find(".replay-browser-play-title"),
    hud = find(".replay-browser-player-hud"),
    cardPanel = find(".replay-browser-card"),
    loading = find(".replay-browser-player-loading"),
    stepLabel = find(".replay-browser-step"),
    progress = find('input[type="range"]'),
    truncated = find(".replay-browser-truncated"),
    speedSelect = find("select"),
    chapterLabel = find(".replay-browser-chapter"),
    chapterSelect = find(".replay-browser-chapter-select"),
    playButton = find('[data-replay-action="toggle"]'),
    previousButton = find('[data-replay-action="previous"]'),
    nextButton = find('[data-replay-action="next"]'),
    lastLog = find(".replay-browser-last-log"),
    announcement = find(".replay-browser-announcement"),
    dialog = find(".replay-browser-dialog-layer"),
    dialogForm = find(".replay-browser-dialog"),
    dialogTitleId = `replay-dialog-${++dialogSequence}`;
  let disposed = false,
    items = [],
    query = typeof directoryMemory?.query === "string" ? directoryMemory.query : "",
    sortByTime = directoryMemory?.sortByTime !== false,
    listLoading = true,
    listError = null,
    selectedId = typeof directoryMemory?.selectedId === "string" ? directoryMemory.selectedId : null,
    record = null,
    retention = { recent_limit: 10, pinned_limit: 10, pinned_count: 0 },
    pinOperation = null,
    pinError = null,
    detailLoading = false,
    detailError = null,
    listVersion = 0,
    detailVersion = 0,
    playbackVersion = 0,
    cardVersion = 0,
    frames = [],
    chapters = [],
    rawFrameIndexes = [],
    frameIndex = 0,
    playing = false,
    naturalEnd = false,
    speed = 1,
    timer = null,
    scene = null,
    dialogState = null,
    dialogVersion = 0,
    exportVersion = 0,
    exporting = false,
    cutins = null,
    godView = false,
    videoExport = null,
    videoFinisher = null,
    videoVersion = 0,
    deckCardVersion = 0,
    presentationClock=null,nativeControls=null,settingsDispose=null,logOpen=false,toolsOpen=false,
    singleClosed = false,
    renderedListCondition = null,
    renderedListReady = false,
    renderedPreviewId = null,
    restoringFocus = false;
  const downloads = new Map();
  const listCondition = () => JSON.stringify([query.trim(), sortByTime]);
  const ratio = node => Math.max(0, Math.min(1, Number(node?.scrollTop) / Math.max(1, (Number(node?.scrollHeight) || 0) - (Number(node?.clientHeight) || 0)) || 0));
  const restoreRatio = (node, value) => { if (node) node.scrollTop = Math.max(0, Math.min(1, Number(value) || 0)) * Math.max(0, (Number(node.scrollHeight) || 0) - (Number(node.clientHeight) || 0)); };
  function storeDirectoryFields() {
    if (!directoryMemory || disposed) return;
    directoryMemory.query = query; directoryMemory.sortByTime = sortByTime; directoryMemory.selectedId = selectedId;
  }
  function rememberList() {
    if (directoryMemory && !directory.hidden && renderedListReady && renderedListCondition === listCondition()) directoryMemory.list = { condition: renderedListCondition, y: ratio(list) };
  }
  function rememberPreview() {
    if (directoryMemory && !directory.hidden && renderedPreviewId && renderedPreviewId === selectedId) directoryMemory.preview = { id: renderedPreviewId, y: ratio(preview.querySelector(".replay-browser-reader")) };
  }
  function rememberFocus() {
    if (!directoryMemory || directory.hidden || !dialog.hidden || disposed) return;
    const active = doc.activeElement;
    if (active === search) directoryMemory.focus = { kind: "search", start: active.selectionStart, end: active.selectionEnd };
    else if (active === sort) directoryMemory.focus = { kind: "sort" };
    else if (list.contains(active) && active.dataset?.replayId) directoryMemory.focus = { kind: "row", id: active.dataset.replayId };
    else if (preview.contains(active) && active.dataset?.replayAction) directoryMemory.focus = { kind: "action", action: active.dataset.replayAction };
  }
  function captureDirectory() {
    if (!directoryMemory || disposed) return;
    rememberList(); rememberPreview(); rememberFocus(); storeDirectoryFields();
  }
  function restoreDirectoryFocus() {
    if (!directoryMemory?.focus || disposed || directory.hidden || !dialog.hidden || listLoading || detailLoading) return;
    const active = doc.activeElement;
    if (active && active !== doc.body && active.isConnected !== false) return;
    const focus = directoryMemory.focus;
    const node = focus.kind === "search" ? search : focus.kind === "sort" ? sort : focus.kind === "row" ? rows().find(row => row.dataset.replayId === focus.id) || rows().find(row => row.dataset.replayId === selectedId) : focus.kind === "action" && ["play", "god", "video", "export", "rename", "delete", "pin", "retry"].includes(focus.action) ? preview.querySelector(`[data-replay-action="${focus.action}"]`) : null;
    if (!node || node.disabled) return;
    const more = node.closest?.(".replay-browser-more-actions");
    if (more) more.open = true;
    restoringFocus = true;
    try { node.focus?.({ preventScroll: true }); if (focus.kind === "search" && Number.isInteger(focus.start)) try { node.setSelectionRange?.(focus.start, focus.end); } catch {} }
    finally { restoringFocus = false; }
  }
  function rendererOptions(frame) {
    const player=Number(frame?.board?.viewer_side)===1?1:0;
    const values=typeof options.rendererOptions==="function"?options.rendererOptions({condition:"Replay",player}):options.rendererOptions||{};
    return {...values,
      scene_id:resolveDuelSceneId(lightTheme()?"light":"classic",values.scene_id??frame?.scene_id),
      scene_enabled:values.scene_3d??frame?.scene_enabled};
  }
  function offerDownload(blob,name) {
    const url=URL.createObjectURL(blob),anchor=doc.createElement('a');
    const cleanup=setTimeout(()=>{URL.revokeObjectURL(url);downloads.delete(url);},10000);
    downloads.set(url,cleanup);anchor.href=url;anchor.download=name;anchor.hidden=true;
    root.appendChild(anchor);anchor.click();anchor.remove();
  }
  function cancelVideo() {
    videoVersion++;
    if(videoFinisher){clearTimeout(videoFinisher);videoFinisher=null;}
    videoExport?.capture?.cancel();videoExport=null;
    if(!disposed){renderControls();renderPreview();}
  }
  async function exportVideo() {
    if(disposed||videoExport||!record||!validFrames(record).length)return;
    const playback=scene?null:openPlayback(godView,{autoplay:false}),version=++videoVersion;
    videoExport={capture:null,version};
    try {
      renderControls();renderPreview();
      await options.onAudioResume?.();
      if(disposed||version!==videoVersion)return;
      if(playback)await playback;
      if(disposed||version!==videoVersion)return;
      if(!scene||player.hidden){cancelVideo();return;}
      pause();showFrame(0,true);changeSpeed(1);
      const capture=recordReplayVideo(scene.canvas,{getFrame:()=>{
        const frame=frames[frameIndex],values=scene?.presentedLifePoints;
        return values?{...frame,players:frame.players.map((p,index)=>({...p,lp:values[index]??p.lp})),life_point_popups:scene?.lifePointPopups}:frame;
      },audioStream:options.audioStream?.(),fps:30});
      videoExport={capture,version};announcement.textContent='正在导出完整回放视频…';
      renderControls();renderPreview();
      playing=true;presentationClock?.setPaused(false);renderControls();scheduleNext();
      const result=await capture.ready;
      if(disposed||version!==videoVersion)return;
      videoExport=null;renderControls();renderPreview();
      const name=titleOf(record).replace(/[\\/:*?"<>|]/g,'-');
      offerDownload(result.blob,`${name}.${result.extension}`);
      announcement.textContent='回放视频已导出';
    } catch(error) {
      if(disposed||version!==videoVersion)return;
      cancelVideo();announcement.textContent=error.message||'视频导出失败';options.onError?.(error);
    }
  }
  function openDeck(index) {
    const deck=replayDecks(record)[index];if(!deck)return;
    closeDialog(false,true);pause();deckCardVersion++;
    const name=record.players[index]?.name||`玩家 ${index+1}`;
    dialogState={kind:'deck',focus:doc.activeElement};dialog.hidden=false;
    dialog.setAttribute('aria-label',`${name} · 录像构筑`);
    dialogForm.innerHTML=`<div class="replay-deck-header"><h3><span data-user-content>${escapeHTML(name)}</span> · 录像构筑</h3><button type="button" data-replay-action="dialog-cancel">关闭</button></div><div class="replay-deck-layout"><div class="replay-deck-parts">${[['main','主卡组'],['extra','额外卡组'],['side','副卡组']].filter(([key])=>deck[key].length||key==='main').map(([key,label])=>`<h4>${label} · ${deck[key].length}</h4><div class="replay-deck-grid">${deck[key].map(code=>`<button type="button" data-replay-deck-card="${code}" aria-label="查看卡片 ${code}"><img src="${cardImageURL(code,{width:352})}" alt="" loading="lazy" decoding="async"></button>`).join('')}</div>`).join('')}</div><aside class="replay-deck-inspector">点击卡片查看详情</aside></div>`;
    dialogForm.querySelector('[data-replay-action="dialog-cancel"]')?.focus();
  }
  async function inspectDeckCard(code) {
    const pane=dialogForm.querySelector('.replay-deck-inspector');if(!pane||!code)return;
    const version=++deckCardVersion;pane.innerHTML='<p>正在读取卡片…</p>';
    try {
      const card=await options.api(`/api/cards/${code}`);
      if(disposed||dialog.hidden||version!==deckCardVersion)return;
      const facts = cardFacts(card, options.typeName, escapeHTML);
      pane.innerHTML=`<h3 data-user-content>${escapeHTML(card.name)}</h3><img src="${cardImageURL(code)}" alt="${escapeHTML(card.name)}"><p>${facts.type}<br>${facts.parameters}</p><p data-user-content>${escapeHTML(card.desc||card.description||'')}</p>`;
    } catch(error){if(version===deckCardVersion&&!dialog.hidden)pane.textContent=error.message;}
  }

  function visibleItems() {
    const needle = query.trim().toLocaleLowerCase();
    return items
      .filter(
        (item) => !needle || titleOf(item).toLocaleLowerCase().includes(needle),
      )
      .sort((a, b) =>
        sortByTime
          ? timestampOf(b) - timestampOf(a) ||
            String(a.id).localeCompare(String(b.id))
          : titleOf(a).localeCompare(titleOf(b), "zh-CN") ||
            timestampOf(b) - timestampOf(a),
      );
  }
  function rows() {
    return Array.from(list.querySelectorAll("[data-replay-id]"));
  }
  function highlightRows() {
    const buttons = rows();
    buttons.forEach((button, index) => {
      const selected = button.dataset.replayId === selectedId;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected || (!selectedId && index === 0) ? 0 : -1;
    });
  }
  function renderList() {
    if (disposed) return;
    rememberList();
    const focusId = list.contains(doc.activeElement)
      ? doc.activeElement.dataset?.replayId
      : null;
    clear.hidden = !query;
    sort.textContent = sortByTime ? "时间 · 最新优先" : "名称 · 升序";
    sort.title = sortByTime
      ? "当前按对局时间排序；点击切换为名称升序。"
      : "当前按名称升序排列；点击切换为最新优先。";
    list.setAttribute("aria-busy", String(listLoading));
    if (listLoading) list.innerHTML = emptyState("正在读取回放…");
    else if (listError)
      list.innerHTML = emptyState("回放读取失败", listError, "refresh");
    else {
      const visible = visibleItems();
      if (!visible.length)
        list.innerHTML = emptyState(
          items.length ? "没有符合条件的回放" : "暂无回放",
          items.length ? "" : "完成一场决斗后，记录会保存在这里。",
          items.length ? "clear" : "",
          "清除搜索  →",
        );
      else
        list.innerHTML = `<div class="replay-browser-list-heading${lightTheme() ? " replay-browser-list-heading--light" : ""}" aria-hidden="true"><span>${lightTheme() ? "决斗记录" : "回放名称"}</span><span>${lightTheme() ? `${visible.length} 场` : "格式"}</span></div>${visible
          .map((item) => {
            if (lightTheme()) return lightReplayRow(item, options.userId);
            const title = titleOf(item),
              format = Number(item.frame_count) > 0 ? "WEB" : "JSON";
            return `<button type="button" role="option" class="replay-browser-row" data-replay-id="${escapeHTML(item.id)}" aria-label="${escapeHTML(title + "，" + (item.pinned ? "已保留，" : "") + dateOf(timestampOf(item)))}" data-user-content-attributes="aria-label" aria-selected="false" tabindex="-1"><span class="replay-browser-row-icon">${replayIcon}</span><strong data-user-content title="${escapeHTML(title)}">${pinnedBadge(item)}${escapeHTML(title)}</strong><span class="replay-browser-tag">${format}</span><time>${escapeHTML(dateOf(timestampOf(item)))}</time><span class="replay-browser-selection-corners" aria-hidden="true"></span></button>`;
          })
          .join("")}`;
      if (!singleRecord) list.innerHTML = `<p class="replay-browser-retention-summary">自动保留最近 ${retention.recent_limit} 场 · 手动保留 ${retention.pinned_count} / ${retention.pinned_limit} 场</p>${list.innerHTML}`;
    }
    highlightRows();
    renderedListCondition = listCondition(); renderedListReady = !listLoading && !listError;
    if (renderedListReady) restoreRatio(list, directoryMemory?.list?.condition === renderedListCondition ? directoryMemory.list.y : 0);
    if (focusId) {
      restoringFocus = true;
      try { rows().find((button) => button.dataset.replayId === focusId)?.focus({ preventScroll: true }); }
      finally { restoringFocus = false; }
    }
  }
  function selectedItem() {
    return items.find((item) => String(item.id) === selectedId);
  }
  function retentionState(item) {
    const pinned = (typeof record?.pinned === "boolean" ? record.pinned : item?.pinned) === true;
    return { pinned, recent: typeof record?.recent === "boolean" ? record.recent : item?.recent, full: !pinned && retention.pinned_count >= retention.pinned_limit };
  }
  function retentionControls(item) {
    if (singleRecord) return "";
    const { pinned, recent, full } = retentionState(item),
      busy = pinOperation?.id === selectedId,
      warning = pinned && recent === false ? "取消保留后会立即清理这场回放，战绩仍保留。" : `最近 ${retention.recent_limit} 场自动保留；手动保留的回放不随新对局清理，战绩始终保留。`;
    return `<section class="replay-browser-retention-controls" aria-label="回放保留"><div><span>${pinned ? "已手动保留" : recent === false ? "超出最近对局" : "自动保留"}</span><button type="button" data-replay-action="pin" aria-pressed="${pinned}" ${pinOperation || full ? "disabled" : ""}>${busy ? "正在保存…" : pinned ? "取消保留" : "保留此回放"}</button></div><p>${warning}</p>${full ? `<p class="replay-browser-retention-limit">已保留 ${retention.pinned_limit} 场，请先取消其它回放的保留。</p>` : ""}${pinError?.id === selectedId ? `<p class="replay-browser-retention-error" role="alert">${escapeHTML(pinError.message)}</p>` : ""}</section>`;
  }
  function lightPreview(item, title, recordedFrames, logs, moreOpen) {
    const result = lightResultOf(record, options.userId), decks = replayDecks(record),
      hasGodView = replayHasGodView(record),
      videoSupported = !!replayVideoType(),
      videoReason = !recordedFrames.length ? "此记录没有可播放的场地过程" : !videoSupported ? "当前浏览器不支持视频导出" : videoExport ? "正在导出视频…" : "导出完整回放视频";
    return `<h2 class="replay-browser-divider"><span>◇</span>对局记录</h2><div class="replay-browser-reader replay-browser-reader--light"><div class="replay-browser-overview"><span class="replay-browser-mode">${escapeHTML(lightModeOf(record.mode || item.mode))}</span><time>${escapeHTML(dateOf(timestampOf(item) || timestampOf(record)))}</time></div><h3 data-user-content title="${escapeHTML(title)}">${escapeHTML(title)}</h3><div class="replay-browser-result-banner" data-result="${result.tone}"><span class="replay-browser-outcome" data-result="${result.tone}">${result.label}</span><p data-user-content>${escapeHTML(result.text)}</p><span>${Number(record.turn) || Number(item.turns) || 0} 回合</span></div><div class="replay-browser-players">${(record.players || []).map((p, index) => `<button type="button" class="replay-browser-player-row" data-replay-deck="${index}" ${decks[index] ? "" : "disabled"} title="${decks[index] ? "查看录像中的构筑" : "此玩家的构筑未记录"}"><span class="replay-browser-player-number">${String(index + 1).padStart(2, "0")}</span><div><strong data-user-content>${escapeHTML(p.name || "玩家 " + (index + 1))}</strong><small>LP ${escapeHTML(p.lp ?? "—")}${playerRoleOf(p, record.mode || item.mode)} · ${decks[index] ? "查看构筑 →" : "构筑未记录"}</small></div></button>`).join("")}</div>${retentionControls(item)}${record.frames_truncated ? '<p class="replay-browser-record-note">部分早期片段未保留，初始状态与后续记录仍可查看。</p>' : ""}${!recordedFrames.length ? '<p class="replay-browser-record-note">此记录保存了对局结果与日志，未保存可播放的场地过程。</p>' : '<p class="replay-browser-record-note">回放沿用当时玩家可见的场地信息。</p>'}<details class="replay-browser-logs" ${!recordedFrames.length ? "open" : ""}><summary>对局日志 · ${logs.length} 条</summary>${logs.length ? `<ol>${logs.map(text => `<li data-user-content>${escapeHTML(text)}</li>`).join("")}</ol>` : "<p>此记录没有日志。</p>"}</details><details class="replay-browser-record-data"><summary>记录信息</summary><div><span>${recordedFrames.length ? "WEB" : "JSON"} 格式${recordedFrames.length ? ` · ${recordedFrames.length} 个记录步骤` : ""}</span><span>存储位置 · 当前服务器</span></div></details></div><div class="replay-browser-preview-actions replay-browser-preview-actions--light">${recordedFrames.length ? `<button type="button" class="replay-browser-primary" data-replay-action="play">${recordedFrames.length > 1 ? "播放回放  →" : "查看场地  →"}</button>` : "<span>日志与结果已保存在此记录中</span>"}<details class="replay-browser-more-actions" ${moreOpen ? "open" : ""}><summary>更多操作${replayMoreIcon}</summary><div class="replay-browser-more-list"><button type="button" data-replay-action="god" ${hasGodView ? "" : "disabled"} title="${hasGodView ? "查看双方全部场地信息" : "上帝视角需要包含双方信息的离线记录"}"><span>上帝视角</span>${hasGodView ? "" : "<small>需离线记录</small>"}</button><button type="button" data-replay-action="video" ${recordedFrames.length && videoSupported && !videoExport ? "" : "disabled"} title="${escapeHTML(videoReason)}"><span>${videoExport ? "正在导出视频…" : "导出视频"}</span>${!recordedFrames.length || !videoSupported ? `<small>${escapeHTML(videoReason)}</small>` : ""}</button><button type="button" class="replay-browser-export" data-replay-action="export" ${exporting ? "disabled" : ""}>${exporting ? "正在导出…" : "导出 JSON"}</button><button type="button" data-replay-action="rename">重命名</button><button type="button" class="replay-browser-danger" data-replay-action="delete">删除…</button></div></details></div>`;
  }
  function renderPreview() {
    if (disposed) return;
    const moreOpen = renderedPreviewId === selectedId && preview.querySelector(".replay-browser-more-actions")?.open === true;
    rememberPreview(); renderedPreviewId = null;
    preview.setAttribute("aria-busy", String(detailLoading));
    if (!selectedId) {
      preview.innerHTML = emptyState(
        items.length === 0
          ? "暂无录像预览"
          : query.trim()
            ? "暂无匹配录像预览"
            : "尚未选中录像",
      );
      return;
    }
    const item = selectedItem() || {},
      title = titleOf({ ...item, ...record, name: record?.name || item.name });
    if (detailLoading) {
      preview.innerHTML = emptyState("正在读取录像", title);
      return;
    }
    if (detailError) {
      preview.innerHTML = emptyState("录像读取失败", detailError, "retry");
      return;
    }
    if (!record) {
      preview.innerHTML = emptyState("尚未选中录像");
      return;
    }
    const recordedFrames = validFrames(record),
      logs = logsOf(record),
      format = recordedFrames.length ? "WEB" : "JSON";
    preview.innerHTML = lightTheme() ? lightPreview(item, title, recordedFrames, logs, moreOpen) : `<h2 class="replay-browser-divider"><span>◇</span>对局记录</h2><div class="replay-browser-reader"><h3 data-user-content title="${escapeHTML(title)}">${escapeHTML(title)}</h3><div class="replay-browser-meta"><time>${escapeHTML(dateOf(timestampOf(item) || timestampOf(record)))}</time><span class="replay-browser-tag">${format}</span></div><p class="replay-browser-source">存储位置 · 当前服务器</p><div class="replay-browser-players">${(record.players || []).map((p, index) => `<button type="button" class="replay-browser-player-row" data-replay-deck="${index}" ${replayDecks(record)[index] ? "" : "disabled"}><span class="replay-browser-player-number">${String(index + 1).padStart(2, "0")}</span><div><strong data-user-content>${escapeHTML(p.name || "玩家 " + (index + 1))}</strong><small>LP ${escapeHTML(p.lp ?? "—")}${playerRoleOf(p, record.mode || item.mode)} · ${replayDecks(record)[index] ? "查看构筑 →" : "构筑未记录"}</small></div></button>`).join("")}</div><p class="replay-browser-result">${escapeHTML(resultOf(record, options.userId))}</p><p class="replay-browser-record-info">${escapeHTML(modes[record.mode] || "决斗")} · ${Number(record.turn) || Number(item.turns) || 0} 回合${recordedFrames.length ? " · " + recordedFrames.length + " 个记录步骤" : ""}</p>${retentionControls(item)}${record.frames_truncated ? '<p class="replay-browser-record-note">部分早期片段未保留，初始状态与后续记录仍可查看。</p>' : ""}${!recordedFrames.length ? '<p class="replay-browser-record-note">此记录保存了对局结果与日志，未保存可播放的场地过程。</p>' : '<p class="replay-browser-record-note">回放沿用当时玩家可见的场地信息。</p>'}<details class="replay-browser-logs" ${!recordedFrames.length ? "open" : ""}><summary>对局日志 · ${logs.length} 条</summary>${logs.length ? `<ol>${logs.map((text) => `<li data-user-content>${escapeHTML(text)}</li>`).join("")}</ol>` : "<p>此记录没有日志。</p>"}</details></div><div class="replay-browser-preview-actions">${recordedFrames.length ? `<button type="button" class="replay-browser-primary" data-replay-action="play">${recordedFrames.length > 1 ? "播放回放  →" : "查看场地  →"}</button>` : "<span>日志与结果已保存在此记录中</span>"}<button type="button" data-replay-action="god" ${replayHasGodView(record) ? "" : "disabled"}>${replayHasGodView(record) ? "上帝视角" : "上帝视角 · 需离线记录"}</button><button type="button" data-replay-action="video" ${recordedFrames.length && replayVideoType() && !videoExport ? "" : "disabled"}>${videoExport ? "正在导出视频…" : "导出视频"}</button><button type="button" class="replay-browser-export" data-replay-action="export" ${exporting ? "disabled" : ""}>${exporting ? "正在导出…" : "导出 JSON"}</button><div class="replay-browser-file-actions"><button type="button" data-replay-action="rename">重命名</button><button type="button" class="replay-browser-danger" data-replay-action="delete">删除…</button></div></div>`;
    renderedPreviewId = selectedId;
    const pinButton = singleRecord ? null : preview.querySelector('[data-replay-action="pin"]');
    if (pinButton) pinButton.disabled = !!pinOperation || retentionState(item).full;
    restoreRatio(preview.querySelector(".replay-browser-reader"), directoryMemory?.preview?.id === selectedId ? directoryMemory.preview.y : 0);
    restoreDirectoryFocus();
  }
  async function toggleReplayPin() {
    if (disposed || singleRecord || !selectedId || !record || pinOperation) return;
    const item = selectedItem(), { pinned, full } = retentionState(item);
    if (full) return;
    const operation = { id: selectedId, pinned: !pinned, record };
    pinOperation = operation;
    pinError = null;
    renderPreview();
    try {
      const result = await options.api(`/api/replays/${encodeURIComponent(operation.id)}`, "PUT", { pinned: operation.pinned });
      if (disposed || pinOperation !== operation) return;
      if (!result || result.pinned !== operation.pinned || (result.deleted === true && operation.pinned))
        throw new Error("保留状态未保存，请重试。");
      listVersion++;
      if (result.deleted === true) {
        items = items.filter(item => item.id !== operation.id);
        if (selectedId === operation.id) clearSelection();
        announcement.textContent = "已取消保留，旧回放已清理，战绩仍保留";
      } else {
        items = items.map(item => item.id === operation.id ? { ...item, pinned: result.pinned, ...(typeof result.recent === "boolean" ? { recent: result.recent } : {}) } : item);
        if (selectedId === operation.id) {
          detailVersion++;
          detailLoading = false;
          detailError = null;
          record = { ...(record || operation.record), ...result };
        }
        announcement.textContent = operation.pinned ? "回放已手动保留" : "已取消手动保留";
      }
      retention.pinned_count = items.filter(item => item.pinned === true).length;
      renderList();
      renderPreview();
      await refresh();
    } catch (error) {
      if (disposed || pinOperation !== operation || error?.name === "AbortError") return;
      pinError = { id: operation.id, message: error?.message || "保留状态未保存，请重试。" };
      announcement.textContent = pinError.message;
      options.onError?.(error);
    } finally {
      if (!disposed && pinOperation === operation) {
        pinOperation = null;
        renderPreview();
      }
    }
  }
  function closeDialog(restoreFocus = true, force = false) {
    if (dialogState?.busy && !force) return;
    dialogVersion++;
    settingsDispose?.();settingsDispose=null;
    dialogState = null;
    dialog.hidden = true;
    dialogForm.innerHTML = "";
    dialog.setAttribute("aria-busy", "false");
    if (restoreFocus && !disposed)
      rows()
        .find((button) => button.dataset.replayId === selectedId)
        ?.focus();
  }
  function openDialog(type) {
    if (disposed || !selectedId || !record || dialogState?.busy) return;
    const item = selectedItem(),
      name = titleOf({ ...item, ...record, name: record.name || item?.name });
    dialogState = {
      type,
      id: selectedId,
      name,
      busy: false,
      version: ++dialogVersion,
    };
    dialog.hidden = false;
    dialog.setAttribute("aria-labelledby", dialogTitleId);
    dialog.setAttribute("aria-busy", "false");
    dialogForm.innerHTML = `<h2 id="${dialogTitleId}">${type === "rename" ? "重命名回放" : "删除回放"}</h2>${type === "rename" ? `<label>新名称<input type="text" data-replay-name aria-label="回放新名称" maxlength="80" required value="${escapeHTML(name)}" autocomplete="off"></label>` : `<p>删除回放“${escapeHTML(name)}”？</p><p class="replay-browser-delete-note">这份记录会从你的回放目录中移除，删除后无法恢复。</p>`}<p class="replay-browser-dialog-error" role="alert" hidden></p><div class="replay-browser-dialog-buttons"><button type="button" data-replay-action="dialog-cancel">取消</button><button type="submit" data-replay-action="dialog-confirm" class="${type === "delete" ? "replay-browser-danger" : "replay-browser-primary"}">${type === "rename" ? "保存名称" : "确认删除"}</button></div>`;
    const input = dialogForm.querySelector("[data-replay-name]");
    if (type === "rename") {
      input.value = name;
      input.focus();
      input.select?.();
    } else
      dialogForm.querySelector('[data-replay-action="dialog-cancel"]').focus();
  }
  function dialogBusy(busy) {
    if (!dialogState) return;
    dialogState.busy = busy;
    dialog.setAttribute("aria-busy", String(busy));
    for (const element of dialogForm.querySelectorAll("button,input"))
      element.disabled = busy;
    const confirm = dialogForm.querySelector(
      '[data-replay-action="dialog-confirm"]',
    );
    confirm.textContent = busy
      ? dialogState.type === "delete"
        ? "正在删除…"
        : "正在保存…"
      : dialogState.type === "delete"
        ? "确认删除"
        : "保存名称";
  }
  async function confirmDialog() {
    const operation = dialogState;
    if (disposed || !operation || operation.busy) return;
    const name =
        operation.type === "rename"
          ? dialogForm.querySelector("[data-replay-name]").value.trim()
          : null,
      errorNode = dialogForm.querySelector(".replay-browser-dialog-error");
    if (operation.type === "rename" && (!name || name.length > 80)) {
      errorNode.hidden = false;
      errorNode.textContent = name
        ? "回放名称不能超过 80 个字符。"
        : "请输入回放名称。";
      return;
    }
    errorNode.hidden = true;
    dialogBusy(true);
    try {
      const result = await options.api(
        `/api/replays/${encodeURIComponent(operation.id)}`,
        operation.type === "rename" ? "PUT" : "DELETE",
        operation.type === "rename" ? { name } : {},
      );
      if (
        disposed ||
        dialogState !== operation ||
        operation.version !== dialogVersion
      )
        return;
      if (operation.type === "delete" && result?.deleted !== true)
        throw new Error("删除未完成，请重试。");
      if (operation.type === "rename") {
        items = items.map((item) =>
          item.id === operation.id ? { ...item, name } : item,
        );
        if (selectedId === operation.id)
          record = { ...record, ...result, name };
        announcement.textContent = "回放名称已保存";
      } else {
        items = items.filter((item) => item.id !== operation.id);
        if (selectedId === operation.id) clearSelection();
        announcement.textContent = "回放已删除";
      }
      closeDialog(false, true);
      renderList();
      renderPreview();
      await refresh();
      if (!disposed)
        rows()
          .find((button) => button.dataset.replayId === selectedId)
          ?.focus();
    } catch (error) {
      if (
        disposed ||
        dialogState !== operation ||
        operation.version !== dialogVersion
      )
        return;
      if (error?.name === "AbortError") {
        closeDialog(false, true);
        return;
      }
      dialogBusy(false);
      errorNode.hidden = false;
      errorNode.textContent = error?.message || "操作未完成，请重试。";
      options.onError?.(error);
    }
  }
  async function exportRecord() {
    if (disposed || !selectedId || !record || exporting) return;
    const id = selectedId,
      version = ++exportVersion,
      fallback = titleOf({ ...selectedItem(), ...record });
    let downloadURL = null;
    exporting = true;
    renderPreview();
    try {
      const result = await options.api(
        `/api/replays/${encodeURIComponent(id)}`,
      );
      if (disposed || version !== exportVersion) return;
      if (!result || typeof result !== "object")
        throw new Error("回放内容为空，请重试。");
      const name =
          (titleOf(result) || fallback)
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
            .slice(0, 80) || "replay",
        blob = new Blob([JSON.stringify(result, null, 2)], {
          type: "application/json;charset=utf-8",
        }),
        url = URL.createObjectURL(blob),
        anchor = doc.createElement("a");
      downloadURL = url;
      downloads.set(url, null);
      const cleanup = setTimeout(() => {
        URL.revokeObjectURL(url);
        downloads.delete(url);
      }, 1000);
      downloads.set(url, cleanup);
      anchor.href = url;
      anchor.download = `${name}-${id}.json`;
      anchor.hidden = true;
      root.appendChild(anchor);
      anchor.click();
      anchor.remove();
      announcement.textContent = "回放 JSON 已导出";
    } catch (error) {
      if (downloadURL && downloads.has(downloadURL)) {
        clearTimeout(downloads.get(downloadURL));
        URL.revokeObjectURL(downloadURL);
        downloads.delete(downloadURL);
      }
      if (disposed || version !== exportVersion || error?.name === "AbortError")
        return;
      announcement.textContent = error?.message || "导出未完成，请重试。";
      options.onError?.(error);
    } finally {
      if (!disposed && version === exportVersion) {
        exporting = false;
        renderPreview();
      }
    }
  }
  function clearSelection() {
    closePlayback(false);
    selectedId = null;
    record = null;
    detailError = null;
    detailLoading = false;
    detailVersion++;
    if (directoryMemory) directoryMemory.preview = { id: null, y: 0 };
    storeDirectoryFields();
  }
  async function selectRecord(id, force = false) {
    if (disposed || (!force && selectedId === id)) return;
    if (!visibleItems().some((item) => String(item.id) === id)) return;
    captureDirectory(); closePlayback(false);
    if (directoryMemory && selectedId !== id) directoryMemory.preview = { id, y: 0 };
    selectedId = id;
    storeDirectoryFields();
    record = null;
    detailError = null;
    detailLoading = true;
    const version = ++detailVersion;
    highlightRows();
    renderPreview();
    try {
      const result = await options.api(
        `/api/replays/${encodeURIComponent(id)}`,
      );
      if (disposed || version !== detailVersion || id !== selectedId) return;
      record = result;
      detailLoading = false;
      renderPreview();
    } catch (error) {
      if (disposed || version !== detailVersion || error?.name === "AbortError")
        return;
      detailLoading = false;
      detailError = error?.message || "请稍后重试。";
      renderPreview();
      options.onError?.(error);
    }
  }
  async function refresh() {
    if (disposed || singleRecord) return;
    captureDirectory();
    const version = ++listVersion;
    listLoading = true;
    listError = null;
    renderList();
    try {
      const result = await options.api("/api/replays");
      if (disposed || version !== listVersion) return;
      items = (Array.isArray(result?.items) ? result.items : [])
        .filter((item) => item?.id != null)
        .map((item) => ({ ...item, id: String(item.id) }));
      const policy = result?.retention;
      retention = {
        recent_limit: Number.isInteger(policy?.recent_limit) && policy.recent_limit > 0 ? policy.recent_limit : 10,
        pinned_limit: Number.isInteger(policy?.pinned_limit) && policy.pinned_limit > 0 ? policy.pinned_limit : 10,
        pinned_count: Number.isInteger(policy?.pinned_count) && policy.pinned_count >= 0 ? policy.pinned_count : items.filter(item => item.pinned === true).length,
      };
      listLoading = false;
      if (selectedId && !visibleItems().some((item) => item.id === selectedId))
        clearSelection();
      const current = selectedItem();
      if (record && current) for (const key of ["pinned", "recent"]) if (typeof current[key] === "boolean") record[key] = current[key];
      renderList();
      renderPreview();
      if (selectedId && !record && !detailLoading) await selectRecord(selectedId, true);
      storeDirectoryFields(); restoreDirectoryFocus();
    } catch (error) {
      if (disposed || version !== listVersion || error?.name === "AbortError")
        return;
      listLoading = false;
      listError = error?.message || "请稍后重试。";
      renderList();
      options.onError?.(error);
    }
  }
  function stopTimer() {
    if (timer !== null) {
      presentationClock?.clearTimeout(timer);
      timer = null;
    }
  }
  function pause({natural=false}={}) {
    playing = false;
    presentationClock?.setPaused(!natural);
    naturalEnd=natural;
    if(!videoExport&&!natural)options.onAudioReset?.();
    stopTimer();
    renderControls();
  }
  function renderControls() {
    if (disposed || player.hidden) return;
    progress.max = String(Math.max(0, frames.length - 1));
    progress.value = String(frameIndex);
    progress.disabled = frames.length < 2 || !scene;
    stepLabel.textContent = `${frames.length ? frameIndex + 1 : 0} / ${frames.length} 步`;
    playButton.textContent = playing
      ? "暂停"
      : frameIndex === frames.length - 1
        ? "重新播放"
        : "播放";
    playButton.disabled = frames.length < 2 || !scene;
    previousButton.disabled = frameIndex === 0 || !scene;
    nextButton.disabled = frameIndex >= frames.length - 1 || !scene;
    speedSelect.disabled = !scene || frames.length < 2;
    const videoButton=player.querySelector('[data-replay-action="video"]'),cancelButton=player.querySelector('[data-replay-action="cancel-video"]');
    if(videoButton){videoButton.disabled=!scene||!!videoExport||!replayVideoType();videoButton.hidden=!!videoExport;}
    if(cancelButton)cancelButton.hidden=!videoExport;
    if(videoExport){progress.disabled=true;previousButton.disabled=true;nextButton.disabled=true;speedSelect.disabled=true;}
    chapterLabel.hidden = !chapters.length;
    chapterSelect.disabled = !scene;
    const currentChapter = chapters.filter((chapter) => chapter.frame <= frameIndex).at(-1);
    chapterSelect.value = currentChapter ? String(currentChapter.step) : "";
    nativeControls?.update({paused:!playing,accelerated:speed!==1});
    const nativePlay=player.querySelector('[data-duel-playback]'),nativePlayLabel=playing?'暂停回放':frameIndex===frames.length-1?'重新播放':'继续回放';
    setNativeDuelControlLabel(nativePlay,nativePlayLabel);
    for(const name of['playback','speed']){const button=player.querySelector(`[data-duel-${name}]`);if(button)button.disabled=!scene||frames.length<2||!!videoExport;}
    const tools=player.querySelector('.replay-browser-play-buttons'),toggle=player.querySelector('[data-replay-action="tools"]');
    if(tools)tools.hidden=!toolsOpen;
    toggle?.setAttribute('aria-expanded',String(toolsOpen));
    renderLog();options.onRender?.();
  }
  function renderLog() {
    const drawer=player.querySelector('.replay-native-log'),reader=drawer?.querySelector('.native-log-reader');if(!drawer||!reader)return;
    drawer.hidden=!logOpen;
    const logs=logsOf(frames[frameIndex]),signature=JSON.stringify(logs);
    if(reader.logSignature!==signature){const follow=reader.scrollHeight-reader.clientHeight-(reader.scrollTop||0)<30,position=reader.scrollTop||0;reader.logSignature=signature;reader.innerHTML=logs.length?logs.map(text=>`<p data-user-content>${escapeHTML(text)}</p>`).join(''):'<p>暂无回放日志</p>';reader.scrollTop=follow?reader.scrollHeight:position;}
    const button=player.querySelector('[data-duel-log]');button?.classList.toggle('latched',logOpen);button?.setAttribute('aria-pressed',String(logOpen));
    if(button){const glyph=logOpen?11:1,symbol=button.querySelector('.native-hud-glyph'),label=logOpen?'收起回放日志':'查看回放日志';button.dataset.glyph=String(glyph);setNativeDuelControlLabel(button,label);symbol?.style.setProperty('--glyph-x',String(glyph%4));symbol?.style.setProperty('--glyph-y',String(Math.floor(glyph/4)));}
  }
  async function openPlaybackSettings() {
    if(disposed||!scene||player.hidden)return;
    pause();closeDialog(false,true);
    const state=createSettingsDraft(options.getPreferences?.()||{});state.category='graphics';state.condition='Replay';
    const marker=dialogState={kind:'settings',focus:doc.activeElement};dialog.hidden=false;dialog.setAttribute('aria-label','回放设置');dialogForm.innerHTML='<div class="replay-native-settings"></div>';
    const host=dialogForm.querySelector('.replay-native-settings');
    const paint=()=>{host.innerHTML=renderNativeSettings(state);host.querySelectorAll('[data-native-category="general"],[data-native-category="ai"],[data-native-category="data"],[data-native-category="about"],[data-native-condition],[data-native-appearance]').forEach(button=>button.remove());options.onRender?.();};
    paint();settingsDispose=bindNativeSettings(host,state,{render:paint,onFullscreen:options.onFullscreen,onSave:async()=>{if(!options.savePreferences)return false;await options.savePreferences(state.serverPayload());if(disposed||dialogState!==marker)return false;scene?.update({...frames[frameIndex],...rendererOptions(frames[frameIndex]),prompt:null,selected_cards:[],playback_speed:1});closeDialog();return true;},onCancel:()=>closeDialog()});
  }
  async function openAttachedEffects() {
    if(disposed||!scene||player.hidden)return;
    pause();closeDialog(false,true);
    const effects=frames[frameIndex]?.attached_effects||[],version=playbackVersion;
    const marker=dialogState={kind:'effects',focus:doc.activeElement};dialog.hidden=false;dialog.setAttribute('aria-label','已附加效果');dialogForm.innerHTML='<h2>已附加效果</h2><p>正在读取…</p><button type="button" data-replay-action="dialog-cancel">关闭</button>';
    try{const cards=await Promise.all(effects.map(effect=>options.api(`/api/cards/${Number(effect.code)}`)));if(disposed||version!==playbackVersion||dialogState!==marker)return;dialogForm.innerHTML='<h2>已附加效果</h2>'+cards.map(card=>`<article class="replay-native-effect"><h3 data-user-content>${escapeHTML(card.name)}</h3><p data-user-content>${escapeHTML(card.desc||card.description||'')}</p></article>`).join('')+(cards.length?'':'<p>暂无附加效果</p>')+'<button type="button" data-replay-action="dialog-cancel">关闭</button>';options.onRender?.();}catch(error){if(disposed||version!==playbackVersion||dialogState!==marker)return;dialogForm.innerHTML=`<h2>已附加效果</h2><p>${escapeHTML(error.message||'卡片读取失败')}</p><button type="button" data-replay-action="dialog-cancel">关闭</button>`;}
  }
  function changeSpeed(value) {
    value=Number(value);if(!Number.isFinite(value)||value<=0||value>5||!scene)return;
    speed=value;presentationClock?.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED*speed);
    speedSelect.innerHTML=[...new Set([.5,1,2,4,speed])].sort((a,b)=>a-b).map(value=>`<option value="${value}">${value}×</option>`).join('');speedSelect.value=String(speed);renderControls();
  }
  function toggleAcceleration() {
    const configured=Number(rendererOptions(frames[frameIndex]).presentation?.speed)||2;
    changeSpeed(speed===1?Math.min(5,Math.max(1,configured)):1);
  }
  function replayPortrait(player) {
    if(options.renderPortrait)return options.renderPortrait(player);
    const face=player.appearance?.face?.image,frame=player.appearance?.frame?.image;
    return `<div class="avatar portrait">${face?`<img src="${escapeHTML(face)}" alt="${escapeHTML(player.name||'玩家')}">`:icon('user')}${frame?`<img class="portrait-frame" src="${escapeHTML(frame)}" alt="">`:''}</div>`;
  }
  function showFrame(index, seek = false) {
    if (disposed || !scene || !frames.length) return;
    naturalEnd=false;
    if(announcement.textContent==="回放已播放完毕")announcement.textContent="";
    if(seek)options.onAudioReset?.();
    frameIndex = Math.max(
      0,
      Math.min(frames.length - 1, Math.floor(Number(index) || 0)),
    );
    const frame = frames[frameIndex];
    const render=rendererOptions(frame);
    const shown={...frame,...render,prompt:null,selected_cards:[],playback_speed:1,
      scene_enabled:render.scene_3d??frame.scene_enabled,
      animations_enabled:!seek&&frame.animations_enabled!==false};
    // Never expose prompt responses or interactive selections in replay mode.
    scene.update(
      shown,
      { seek },
    );
    cutins?.update(shown,{seek,presentation:render.presentation});
    options.onFrame?.(shown,{seek,player:Number(shown.board?.viewer_side??shown.viewer_side??0),record});
    scene.canvas?.setAttribute(
      "aria-label",
      `只读回放场地，第${frame.turn || 1}回合，${frame.phase || ""}。方向键切换卡片，回车查看。`,
    );
    const viewer = Number(frame.board?.viewer_side) === 1 ? 1 : 0;
    const presentedLP=scene.presentedLifePoints;
    hud.innerHTML =
      (frame.players || [])
        .map(
          (p, index) =>
            `<div class="native-lp ${index === viewer ? "near" : "far"}">${replayPortrait(p)}<div><strong data-user-content>${escapeHTML(p.name || "玩家 " + (index + 1))}</strong><span><small>LP</small><b data-replay-lp="${index}">${escapeHTML(presentedLP?.[index]??p.lp ?? "—")}</b></span></div></div>`,
        )
        .join("") +
      `<div class="native-turn">回合 ${Number(frame.turn) || 1}　${escapeHTML(frame.phase || "准备对战")}</div>`;
    const log = logsOf(frame).at(-1) || "";
    lastLog.textContent = log;
    lastLog.title = log;
    cardVersion++;
    cardPanel.hidden = true;
    cardPanel.innerHTML = "";
    cardPanel.zoneInspection = null;
    renderControls();
  }
  function scheduleNext({waiting=false}={}) {
    stopTimer();
    if (!playing || disposed || !scene) return;
    if (frameIndex >= frames.length - 1) {
      pause({natural:true});
      announcement.textContent = "回放已播放完毕";
      if(videoExport?.capture&&!videoFinisher) {
        const finish=()=>{
          videoFinisher=null;if(!videoExport?.capture)return;
          const pending=Math.max(Number(scene?.pendingPresentationDuration)||0,Number(scene?.pendingLifePointDuration)||0)/presentationClock.speed;
          if(pending>0||cutins?.busy)videoFinisher=setTimeout(finish,Math.max(250,pending)+400);else videoExport.capture.stop();
        };
        // Scene getters use presentation time; these recording-tail timers
        // use wall time, including their minimum wait and capture padding.
        videoFinisher=setTimeout(finish,Math.max(400,
          (Number(scene?.pendingPresentationDuration)||0)/presentationClock.speed,
          (Number(scene?.pendingLifePointDuration)||0)/presentationClock.speed)+400);
      }
      return;
    }
    timer = presentationClock.setTimeout(() => {
      timer = null;
      if (!playing || disposed || presentationClock.paused) return;
      if(Number(scene?.pendingPresentationDuration)>0||cutins?.busy){scheduleNext({waiting:true});return;}
      showFrame(frameIndex + 1);
      scheduleNext();
    }, Math.max(waiting?50:1000,Number(scene?.pendingPresentationDuration)||0));
  }
  function togglePlayback() {
    if (!scene || frames.length < 2) return;
    if (playing) {
      pause();
      return;
    }
    if (frameIndex >= frames.length - 1) showFrame(0, true);
    playing = true;
    presentationClock?.setPaused(false);
    renderControls();
    scheduleNext();
  }
  async function inspectCard(card, reference) {
    if (disposed || player.hidden) return;
    if (!Number(card?.code)) {
      announcement.textContent = "此卡片在当时不可见";
      return;
    }
    if (options.onCard) {
      pause();
      options.onCard(card, { ...reference, replay: true });
      return;
    }
    const version = ++cardVersion,
      playVersion = playbackVersion,
      code = Number(card.code);
    pause();
    cardPanel.hidden = false;
    cardPanel.innerHTML = "<p>正在读取卡片…</p>";
    try {
      const detail = await options.api(`/api/cards/${code}`);
      if (
        disposed ||
        version !== cardVersion ||
        playVersion !== playbackVersion ||
        player.hidden
      )
        return;
      const facts = cardFacts(detail, options.typeName, escapeHTML);
      cardPanel.innerHTML = `<button type="button" data-replay-action="close-card" aria-label="关闭卡片详情">×</button><h3 data-user-content>${escapeHTML(detail.name || card.name || "卡片")}</h3><img src="${cardImageURL(code)}" alt="${escapeHTML(detail.name || card.name || "卡片")}"><p>${facts.type}<br>${facts.parameters}</p>${renderNativeCardHints(card,escapeHTML)}<p data-user-content>${escapeHTML(detail.desc || detail.description || "")}</p>`;
    } catch (error) {
      if (
        disposed ||
        version !== cardVersion ||
        playVersion !== playbackVersion ||
        error?.name === "AbortError"
      )
        return;
      cardPanel.innerHTML = `<button type="button" data-replay-action="close-card" aria-label="关闭卡片详情">×</button><p>${escapeHTML(error?.message || "卡片读取失败")}</p>`;
    }
  }
  function inspectZone(reference) {
    if (disposed || player.hidden || !frames[frameIndex]) return;
    if(reference.zone==='grave' && frames[frameIndex].board?.cannot_check_grave===true) {
      announcement.textContent='现在不能查看此处的卡片。';
      return;
    }
    const frame = frames[frameIndex],
      p = frame.players?.[Number(reference.player)],
      cards = p?.zones?.[reference.zone];
    if (!Array.isArray(cards)) return;
    pause();
    cardVersion++;
    const labels = {
      deck: "卡组",
      extra: "额外卡组",
      grave: "墓地",
      banished: "除外区",
    };
    cardPanel.hidden = false;
    cardPanel.zoneInspection={frame:frameIndex,playback:playbackVersion,cards,reference:{...reference}};
    cardPanel.innerHTML = `<button type="button" data-replay-action="close-card" aria-label="关闭区域详情">×</button><h3>${escapeHTML(p.name)} · ${escapeHTML(labels[reference.zone] || "场地区域")}</h3><p>${cards.length} 张</p><div class="replay-browser-zone-cards">${cards.map((card,index) => (Number(card.code) > 0 ? `<button type="button" data-replay-visible-card="${Number(card.code)}" data-replay-visible-index="${index}" title="${escapeHTML(card.name || "查看卡片")}"><img src="${cardImageURL(Number(card.code),{width:352})}" alt="${escapeHTML(card.name || "卡片")}" decoding="async"></button>` : '<img src="/card-back.svg" alt="当时不可见的卡片">')).join("")}</div>`;
  }
  async function openPlayback(god = false, {autoplay = true} = {}) {
    const source = record;
    if (disposed || singleClosed || !source) return;
    if (!singleRecord && !validFrames(source).length) return;
    captureDirectory(); closePlayback(false);
    godView=god&&replayHasGodView(source);
    frames = validFrames(godView?{frames:source.omniscient_frames}:source);
    rawFrameIndexes = (Array.isArray(source.frames) ? source.frames : [])
      .flatMap((frame, index) => Array.isArray(frame?.players) && frame.players.length >= 2 ? [index] : []);
    chapters = (Array.isArray(source.steps) ? source.steps : []).flatMap((step, index) => {
      const raw = step?.frame_index;
      if (!Number.isInteger(raw) || raw < 0) return [];
      const frame = rawFrameIndexes.indexOf(raw);
      return frame < 0 ? [] : [{step: index, frame, title: step.title || step.name || `步骤 ${index + 1}`}];
    }).sort((a, b) => a.frame - b.frame || a.step - b.step);
    chapterSelect.innerHTML = '<option value="">选择章节</option>' + chapters.map((chapter) => `<option value="${chapter.step}">${escapeHTML(chapter.title)}</option>`).join("");
    const initialChapter = chapters.find((chapter) => chapter.step === options.initialStep),
      initialRaw = Number.isInteger(options.initialFrame) ? rawFrameIndexes.indexOf(options.initialFrame) : -1;
    frameIndex = initialChapter?.frame ?? (initialRaw >= 0 ? initialRaw : 0);
    const version = ++playbackVersion;
    stage?.classList.toggle("in-replay", true);
    directory.hidden = true;
    player.hidden = false;
    speed=1;speedSelect.value='1';logOpen=false;toolsOpen=false;
    presentationClock=createDuelPresentationClock({...(options.now?{now:options.now}:{}),setTimeout,clearTimeout});
    presentationClock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED);presentationClock.setPaused(true);
    nativeControls=bindNativeDuelControls(player,{condition:'Replay',onSettings:openPlaybackSettings,onLog:()=>{logOpen=!logOpen;renderControls();},onEffects:openAttachedEffects,onInfo:held=>scene?.setInfoHeld?.(held),onPlayback:()=>{options.onAudioResume?.();togglePlayback();},onSpeed:toggleAcceleration});
    playerTitle.textContent = titleOf({
      ...selectedItem(),
      ...source,
      name: source.name || selectedItem()?.name,
    });
    truncated.hidden = !source.frames_truncated;
    loading.hidden = false;
    if (!frames.length) {
      loading.textContent = "此教学演示没有可播放的场地片段，请返回教程。";
      renderControls();
      find('[data-replay-action="close"]').focus();
      return;
    }
    loading.textContent = "正在加载回放场地…";
    renderControls();
    try {
      const module = await (options.loadScene?.() || import("./duel-scene.js"));
      if (disposed || version !== playbackVersion || player.hidden) return;
      const dismiss = () => {
        cardVersion++;
        cardPanel.hidden = true;
      };
      const initialRender=rendererOptions(frames[frameIndex]);
      scene = module.mountDuelScene(sceneHost, {
        ...initialRender,
        presentationClock,
        playerId: options.userId,
        sceneId: initialRender.scene_id,
        onLifePointsChange:(values,details)=>{
          if(disposed||version!==playbackVersion||player.hidden)return;
          values.forEach((value,index)=>{
            const label=hud.querySelector(`[data-replay-lp="${index}"]`);if(!label)return;
            label.textContent=String(value);
            const detail=details?.[index];
            label.style.transform=`scale(${detail?.scale||1})`;
            label.style.color=detail?.color||'';
          });
        },
        onSound: (name,event) => {
          if(disposed||version!==playbackVersion||player.hidden||(!playing&&!videoExport&&!naturalEnd))return;
          options.onSound?.(name,{...event,condition:'Replay',replay_id:record?.id,frame_index:frameIndex,viewer_side:Number(frames[frameIndex]?.board?.viewer_side??frames[frameIndex]?.viewer_side??0)});
        },
        onCard: inspectCard,
        onZone: inspectZone,
        onBackground: (ui) => {
          if (ui.source === "pointer") dismiss();
        },
        onContextMenu: dismiss,
      });
      if(options.loadSummonItems) {
        if(disposed||version!==playbackVersion||player.hidden){scene?.dispose();scene=null;return;}
        cutins=(options.mountCutins||mountDuelCutins)(player,{presentationClock,frameLimit:()=>rendererOptions(frames[frameIndex]).frame_limit ?? 60,loadItems:options.loadSummonItems,onError:options.onError,onStart:(event,item)=>{
          if(disposed||version!==playbackVersion||player.hidden)return;
          options.onCutin?.(event,item,frames[frameIndex],{player:Number(frames[frameIndex]?.board?.viewer_side??0),record});
        }});
      }
      showFrame(frameIndex, true);
      loading.hidden = true;
      player.querySelector('[data-duel-playback]')?.focus();
      if (autoplay && frames.length > 1 && frameIndex < frames.length - 1) {
        playing = true;
        presentationClock.setPaused(false);
        renderControls();
        scheduleNext();
      }
    } catch (error) {
      if (
        disposed ||
        version !== playbackVersion ||
        error?.name === "AbortError"
      )
        return;
      scene?.dispose();
      scene = null;
      loading.textContent =
        "场地加载失败 · " + (error?.message || (singleRecord ? "请返回教程重试" : "请返回目录重试"));
      renderControls();
      options.onError?.(error);
    }
  }
  function closePlayback(restoreFocus = true) {
    options.onAudioReset?.();
    playbackVersion++;
    cardVersion++;
    playing = false;
    stopTimer();
    settingsDispose?.();settingsDispose=null;
    nativeControls?.dispose();nativeControls=null;
    cancelVideo();
    cutins?.dispose();cutins=null;
    scene?.dispose();
    scene = null;
    presentationClock?.dispose();presentationClock=null;
    stage?.classList.toggle("in-replay", false);
    player.hidden = true;
    directory.hidden = singleRecord;
    frames = [];
    chapters = [];
    rawFrameIndexes = [];
    cardPanel.hidden = true;
    cardPanel.innerHTML = "";
    if (restoreFocus && !disposed)
      rows()
        .find((button) => button.dataset.replayId === selectedId)
        ?.focus();
  }
  function leavePlayback() {
    if (disposed || singleClosed) return;
    closePlayback(!singleRecord);
    if (singleRecord) {
      singleClosed = true;
      options.onClose?.();
    }
  }
  function seek(index) {
    if (disposed || !scene || !Number.isInteger(Number(index)) || Number(index) < 0 || Number(index) >= frames.length) return false;
    pause();
    showFrame(Number(index), true);
    return true;
  }
  function jumpStep(index) {
    const chapter = chapters.find((chapter) => chapter.step === Number(index));
    return chapter ? seek(chapter.frame) : false;
  }
  function filterChanged() {
    captureDirectory();
    const previous = listCondition();
    query = search.value;
    if (previous !== listCondition()) {
      if (directoryMemory) directoryMemory.list = { condition: listCondition(), y: 0 };
      list.scrollTop = 0;
    }
    if (selectedId && !visibleItems().some((item) => item.id === selectedId))
      clearSelection();
    renderList();
    renderPreview();
    storeDirectoryFields();
  }
  function onClick(event) {
    const menu = preview.querySelector(".replay-browser-more-actions");
    if (menu?.open && !menu.contains(event.target)) menu.open = false;
    if (!dialog.hidden) {
      const card=event.target.closest?.('[data-replay-deck-card]');
      if(card){inspectDeckCard(Number(card.dataset.replayDeckCard));return;}
      const action = event.target.closest?.("[data-replay-action]")?.dataset
        .replayAction;
      if (action === "dialog-confirm") {
        event.preventDefault();
        confirmDialog();
      } else if (action === "dialog-cancel") closeDialog();
      return;
    }
    const deck=event.target.closest?.('[data-replay-deck]');
    if(deck&&!deck.disabled){openDeck(Number(deck.dataset.replayDeck));return;}
    const row = event.target.closest?.("[data-replay-id]");
    if (row && list.contains(row)) {
      selectRecord(row.dataset.replayId);
      return;
    }
    const visibleCard = event.target.closest?.("[data-replay-visible-card]");
    if (visibleCard && cardPanel.contains(visibleCard)) {
      const code=Number(visibleCard.dataset.replayVisibleCard),inspection=cardPanel.zoneInspection,
        index=Number(visibleCard.dataset.replayVisibleIndex),
        instance=inspection?.frame===frameIndex && inspection.playback===playbackVersion && Number.isInteger(index)
          ? inspection.cards[index] : null;
      if(visibleCard.dataset.replayVisibleIndex!==undefined && instance?.code!==code)return;
      inspectCard(instance || {code},inspection?.reference);
      return;
    }
    const button = event.target.closest?.("[data-replay-action]");
    if (!button || !root.contains(button) || button.disabled) return;
    const more = button.closest?.(".replay-browser-more-actions");
    if (more) {
      if (!more.open) return;
      more.open = false;
    }
    switch (button.dataset.replayAction) {
      case "refresh":
        refresh();
        break;
      case "retry":
        selectRecord(selectedId, true);
        break;
      case "clear":
        search.value = "";
        filterChanged();
        search.focus();
        break;
      case "sort":
        captureDirectory();
        sortByTime = !sortByTime;
        if (directoryMemory) directoryMemory.list = { condition: listCondition(), y: 0 };
        list.scrollTop = 0;
        renderList();
        storeDirectoryFields();
        break;
      case "play":
        options.onAudioResume?.();
        openPlayback();
        break;
      case "god":
        options.onAudioResume?.();
        openPlayback(true);
        break;
      case "video":
        exportVideo();
        break;
      case "cancel-video":
        cancelVideo();
        pause();
        break;
      case "rename":
        openDialog("rename");
        break;
      case "pin":
        toggleReplayPin();
        break;
      case "delete":
        openDialog("delete");
        break;
      case "export":
        exportRecord();
        break;
      case "close":
        leavePlayback();
        break;
      case "tools":
        toolsOpen=!toolsOpen;renderControls();break;
      case "close-log":
        logOpen=false;renderControls();break;
      case "latest-log": {
        const reader=player.querySelector('.replay-native-log .native-log-reader');if(reader)reader.scrollTop=reader.scrollHeight;break;
      }
      case "toggle":
        options.onAudioResume?.();
        togglePlayback();
        break;
      case "previous":
        pause();
        showFrame(frameIndex - 1, true);
        break;
      case "next":
        pause();
        showFrame(frameIndex + 1, true);
        break;
      case "close-card":
        cardVersion++;
        cardPanel.hidden = true;
        break;
    }
  }
  function onFocus(event) {
    if (!dialog.hidden || restoringFocus) return;
    rememberFocus();
    const row = event.target.closest?.("[data-replay-id]");
    if (row && list.contains(row)) selectRecord(row.dataset.replayId);
  }
  function onPointer(event) {
    if (!dialog.hidden || !player.hidden) return;
    const row = event.target.closest?.("[data-replay-id]");
    if (row && list.contains(row)) selectRecord(row.dataset.replayId);
  }
  function onKey(event) {
    if (!dialog.hidden) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDialog();
      } else if (event.key === "Tab") {
        const focusable = Array.from(
          dialogForm.querySelectorAll(
            "button:not(:disabled),input:not(:disabled),select:not(:disabled)",
          ),
        );
        if (!focusable.length) {
          event.preventDefault();
          return;
        }
        const index = focusable.indexOf(doc.activeElement);
        if (event.shiftKey && index <= 0) {
          event.preventDefault();
          focusable.at(-1).focus();
        } else if (
          !event.shiftKey &&
          (index < 0 || index === focusable.length - 1)
        ) {
          event.preventDefault();
          focusable[0].focus();
        }
      }
      return;
    }
    if (!player.hidden && event.key === "Escape") {
      event.preventDefault();
      if (!cardPanel.hidden) {
        cardVersion++;
        cardPanel.hidden = true;
      } else leavePlayback();
      return;
    }
    const row = event.target.closest?.("[data-replay-id]");
    if (!row || !list.contains(row)) return;
    const buttons = rows(),
      index = buttons.indexOf(row);
    const next =
      event.key === "ArrowDown"
        ? Math.min(buttons.length - 1, index + 1)
        : event.key === "ArrowUp"
          ? Math.max(0, index - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
    buttons[next]?.scrollIntoView?.({ block: "nearest" });
  }
  function onSeek() {
    const index = progress.value;
    pause();
    showFrame(index, true);
  }
  function onSpeed() {
    changeSpeed(speedSelect.value);
  }
  function onChapter() {
    // pause() redraws controls, so preserve the selected chapter first.
    const value = chapterSelect.value;
    if (value !== "") jumpStep(value);
  }
  function onSubmit(event) {
    if (!dialog.hidden) {
      event.preventDefault();
      confirmDialog();
    }
  }
  root.addEventListener("click", onClick);
  root.addEventListener("focusin", onFocus);
  root.addEventListener("pointerover", onPointer);
  root.addEventListener("keydown", onKey);
  root.addEventListener("submit", onSubmit);
  search.addEventListener("input", filterChanged);
  progress.addEventListener("input", onSeek);
  speedSelect.addEventListener("change", onSpeed);
  chapterSelect.addEventListener("change", onChapter);
  if (singleRecord) {
    record = options.record;
    selectedId = String(record.id ?? "academy");
    items = [{ ...record, id: selectedId }];
    listLoading = false;
    directory.hidden = true;
  } else {
    search.value = query;
    renderList();
    renderPreview();
  }
  const ready = singleRecord ? openPlayback() : refresh();
  function dispose() {
    if (disposed) return;
    captureDirectory();
    disposed = true;
    pinOperation = null;
    listVersion++;
    detailVersion++;
    exportVersion++;
    closeDialog(false, true);
    closePlayback(false);
    for (const [url, timer] of downloads) {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
    downloads.clear();
    root.removeEventListener("click", onClick);
    root.removeEventListener("focusin", onFocus);
    root.removeEventListener("pointerover", onPointer);
    root.removeEventListener("keydown", onKey);
    root.removeEventListener("submit", onSubmit);
    search.removeEventListener("input", filterChanged);
    progress.removeEventListener("input", onSeek);
    speedSelect.removeEventListener("change", onSpeed);
    chapterSelect.removeEventListener("change", onChapter);
    root.remove();
    items = [];
    record = null;
  }
  return { directoryMemory, ready, refresh, seek, jumpStep, dispose };
}
