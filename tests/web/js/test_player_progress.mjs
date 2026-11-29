import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {renderPlayerStats, renderChallengeProgress} from "../../../clients/web/player-progress.js";
import * as academyView from "../../../clients/web/academy-view.js";
import * as puzzleView from "../../../clients/web/puzzle-view.js";
import * as lightHome from "../../../clients/web/light-home.js";

const appSource = readFileSync(new URL("../../../clients/web/app.js", import.meta.url), "utf8");
const refreshSource = appSource.slice(appSource.indexOf("async function refreshPlayerData("), appSource.indexOf("function puzzleHelpers("));
const loadSource = appSource.slice(appSource.indexOf("async function loadUserData("), appSource.indexOf("async function refreshPlayerData("));
const deferred = () => {
  let resolve;
  const promise = new Promise(r => {resolve = r;});
  return {promise, resolve};
};

function lifecycleHarness() {
  const context = vm.createContext({
    S: {user: {id: "A"}, accountEpoch: 0, route: "home", player: null, decks: [], profiles: [], selectedDeck: null, profileId: "default"},
    playerRequest: 0,
    localStorage: {getItem: () => null},
    accountKey: name => `A:${name}`,
    api: async () => null,
    rendered: 0,
    render() {context.rendered++;},
  });
  vm.runInContext(loadSource + refreshSource + "globalThis.load = loadUserData; globalThis.refresh = refreshPlayerData;", context);
  return context;
}

test("match win rate uses settled match results and excludes other modes and interrupted games", () => {
  const html = renderPlayerStats({stats: {duels: 100, wins: 90, losses: 10,
    by_mode:{match:{duels: 8, wins: 3, losses: 1, draws: 2, aborted: 2},cpu:{duels:92,wins:87}}}});
  assert.match(html, /匹配<\/small><strong>8/);
  assert.match(html, /胜利<\/small><strong>3/);
  assert.match(html, /匹配胜率<\/small><strong>50%/);
  assert.doesNotMatch(html, /90%|<strong>100/);
  assert.match(renderPlayerStats({stats: {duels: 10,wins:10}}), /匹配胜率<\/small><strong>—/);
  assert.match(renderPlayerStats({stats: {duels: 10,wins:10}}), /匹配<\/small><strong>0/);
  assert.doesNotMatch(renderPlayerStats({stats: {duels: '<img onerror="alert(1)">', wins: -1}}), /<img|onerror/);
  assert.equal(renderPlayerStats(null), "");
});

test("hiding match win rate leaves server-owned match totals visible", () => {
  const player={stats:{by_mode:{match:{duels:4,wins:3,losses:1}}}},
    html=renderPlayerStats(player,undefined,{showWinRate:false});
  assert.match(html,/匹配<\/small><strong>4/);
  assert.match(html,/胜利<\/small><strong>3/);
  assert.doesNotMatch(html,/匹配胜率|75%/);
  assert.deepEqual(player.stats.by_mode.match,{duels:4,wins:3,losses:1});
});

test("challenge status comes only from the current account's exact server progress entry", () => {
  const player = {progress: {academy: {blue: {completed: true, attempts: 3}}, puzzles: {blue: {completed: false, attempts: 1}}}};
  assert.match(renderChallengeProgress(player, "academy", "blue"), /is-complete.*已完成.*已尝试 3 次/);
  assert.match(renderChallengeProgress(player, "puzzles", "blue"), /继续挑战.*已尝试 1 次/);
  assert.doesNotMatch(renderChallengeProgress(player, "puzzles", "blue"), /is-complete/);
  assert.match(renderChallengeProgress(player, "academy", "missing"), /尚未练习/);
  assert.match(renderChallengeProgress(player, "puzzles", '"<secret>'), /&quot;&lt;secret&gt;/);
  assert.equal(renderChallengeProgress(null, "puzzles", "blue"), "");
  assert.equal(renderChallengeProgress(player, "invalid", "blue"), "");
});

test("academy and puzzle templates preserve progress in preview and independent details", () => {
  const player = {progress: {academy: {blue: {completed: true, attempts: 2}}, puzzles: {sample: {completed: true, attempts: 3}}}};
  const lesson = {id: "blue", name: "青眼", main: [], steps: [], starter_hand: []},
    puzzle = {id: "sample", name: "残局", source: "Puzzle"};
  const academyHelpers = {progressHTML: deck => renderChallengeProgress(player, "academy", deck.id)},
    puzzleHelpers = {progressHTML: item => renderChallengeProgress(player, "puzzles", item.id)};
  for (const html of [academyView.renderAcademyPreview(lesson, academyHelpers), academyView.renderAcademyTutorial(lesson, academyHelpers)])
    assert.match(html, /data-player-progress="academy:blue".*已完成.*已尝试 2 次/);
  for (const html of [puzzleView.renderPuzzlePreview(puzzle, puzzleHelpers), puzzleView.renderPuzzleDirectory([puzzle], puzzleHelpers, {selectedId: "sample"}), puzzleView.renderPuzzleDetail(puzzle, puzzleHelpers)])
    assert.match(html, /data-player-progress="puzzles:sample".*已完成.*已尝试 3 次/);
  const home = lightHome.renderLightHome({esc: String, icon: () => "", statsHTML: renderPlayerStats({stats: {duels: 8, wins: 3}})});
  assert.match(home, /light-home-profile[\s\S]*player-stat-chips/);
});

test("late progress response cannot overwrite another account or a newer refresh", async () => {
  const h = lifecycleHarness(), old = deferred(), newer = deferred();
  h.api = () => old.promise;
  const first = h.refresh({renderAfter: true});
  h.api = () => newer.promise;
  const second = h.refresh({renderAfter: true});
  const newState = {stats: {wins: 2}};
  newer.resolve(newState);
  assert.equal(await second, true);
  old.resolve({stats: {wins: 1}});
  assert.equal(await first, false);
  assert.equal(h.S.player, newState);
  assert.equal(h.rendered, 1);
  const switched = deferred();
  h.api = () => switched.promise;
  const third = h.refresh({renderAfter: true});
  h.S.accountEpoch++;
  h.S.user = {id: "B"};
  h.S.player = null;
  switched.resolve({stats: {wins: 999}});
  assert.equal(await third, false);
  assert.equal(h.S.player, null);
});

test("account hydration fetches player alongside resources and a refresh cannot redraw an editor draft", async () => {
  const h = lifecycleHarness(), paths = [];
  const player = {stats: {wins: 4}, progress: {academy: {}, puzzles: {}}};
  h.api = async path => {paths.push(path); return path === "/api/player" ? player : {items: []};};
  await h.load();
  assert.deepEqual(paths, ["/api/decks", "/api/profiles", "/api/deck-groups", "/api/card-records", "/api/player"]);
  assert.equal(h.S.player, player);
  h.S.route = "editor";
  assert.equal(await h.refresh({renderAfter: true}), true);
  assert.equal(h.rendered, 0);
  h.S.user = null;
  assert.equal(await h.refresh(), false);
  assert.equal(paths.length, 6);
});
