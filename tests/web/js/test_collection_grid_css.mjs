/** Actual Chromium layout regression; no running server or player data. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {dumpChromiumDOM} from "./helpers/chromium-layout.mjs";

const staticDirectory = fileURLToPath(new URL("../../../clients/web/", import.meta.url));
import {normalizeCollectionCatalog, createNativeCollectionState, renderNativeCollection, nativeCollectionGeometry} from "../../../clients/web/collection-native.js";

test("real CSS keeps full native collection rows and scrolls all model directories without crushing captions", {timeout: 30000}, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "ygo-collection-grid-"));
  try {
    const categories = [["field", 48, 1090001], ["grave", 78, 1100001], ["stand", 104, 1110001], ["mate", 97, 1000001], ["protector", 48, 1070001]];
    const catalog = normalizeCollectionCatalog({categories: categories.map(([id, count, start]) => ({id,
      items: Array.from({length: count}, (_, index) => ({id: String(start + index),
        image:id==="mate"?`/assets/mac-appearance/mate/${index%2?1000002:1000001}.png`:id==="protector"&&index>0?"/assets/mac-appearance/sleeve/thumb/1070002.png":"/assets/test-grid-icon.png",
        ...(id==="protector"?{preview:"/assets/mac-appearance/sleeve/1070002.png"}:{}),
        name: index === 0 ? "原生资源名称很长时应该保留完整提示并在两行目录中截断而不会挤压所有其他图标卡片" : `${id} 图标 ${index + 1}`})),
    }))});
    const scenarios = [];
    let markup = "";
    for (const [width, height] of [[1232, 360], [1232, 504], [1856, 828], [2496, 1418]]) for (const [category] of categories) for(const stateCategory of category==="mate"?["mate","protector","character","face"]:[category]) {
      // The browser keeps the last appearance category when returning to the
      // mate directory; a fresh state also starts with protector selected.
      const route = category === "mate" ? "collection" : "appearance", state = createNativeCollectionState({catalog, route, state: {category:stateCategory}}),
        geometry = nativeCollectionGeometry(width, height, {route, category:stateCategory, compact: width < 1600,captionHeight:height===360?104:31}), id = `scenario-${scenarios.length}`;
      scenarios.push({id, width, height, category, stateCategory, route, geometry});
      markup += `<div id="${id}" class="client-stage" style="position:relative!important;inset:auto!important;transform:none!important;width:${width}px!important;height:${height}px!important;--cw:${width}px;--ch:${height}px;--stage-scale:1">${renderNativeCollection(state, catalog).replaceAll('src="/assets/mac-appearance/',`src="${pathToFileURL(staticDirectory).href}/assets/mac-appearance/`)}</div>`;
    }
    const css = ["style.css", "mac-client.css", "collection-native.css", "light-pages.css"].map(name => fs.readFileSync(path.join(staticDirectory, name), "utf8").replaceAll('url("/assets/', `url("${pathToFileURL(staticDirectory).href}/assets/`)).join("\n");
    const html = `<!doctype html><html data-theme="classic"><head><meta charset="utf-8"><style>${css}</style></head><body>${markup}<pre id="layout-result"></pre><script>
const scenarios = ${JSON.stringify(scenarios)};
const results = [];
window.addEventListener('load',()=>{
for (const theme of ["classic", "light"]) {
  document.documentElement.dataset.theme = theme;
  for (const scenario of scenarios) {
    const surface = document.querySelector("#" + scenario.id + " .collection-native"), g = scenario.geometry;
    for (const [key, value] of Object.entries({"--cn-gap":g.gap,"--cn-top":g.top,"--cn-panel-h":g.panelH,"--cn-left-w":g.leftW,"--cn-right-w":g.rightW,"--cn-side-w":g.side,"--cn-cell-w":g.cellW,"--cn-art-h":g.artH,"--cn-list-top":g.listTop,"--cn-stage-x":g.stage.x,"--cn-stage-y":g.stage.y,"--cn-stage-w":g.stage.width,"--cn-stage-h":g.stage.height})) surface.style.setProperty(key, value + "px");
    surface.style.setProperty("--cn-columns", String(g.columns));
    const directory = surface.querySelector("[data-cn-directory-scroll]"), cards = Array.from(directory.querySelectorAll(".cn-resource")), first = cards[0], last = cards.at(-1),
      art = first.querySelector(".cn-resource-art"), caption = first.querySelector(".cn-resource-caption"), style = getComputedStyle(directory);
    directory.scrollTop = 0;
    const firstRect = first.getBoundingClientRect(), nextRow = cards[g.columns].getBoundingClientRect(), heights = cards.map(card => card.getBoundingClientRect().height),
      result = {theme, category:scenario.category, stateCategory:scenario.stateCategory, width:scenario.width, height:scenario.height, count:cards.length, columns:g.columns,
        expectedHeight:g.artH+60, heights, artHeight:art.getBoundingClientRect().height, expectedArtHeight:g.artH,
        captionHeight:caption.getBoundingClientRect().height, captionText:caption.textContent, title:first.title,
        clamp:getComputedStyle(caption).webkitLineClamp, rowStep:nextRow.top-firstRect.top,
        overflow:style.overflowY, scrollHeight:directory.scrollHeight, clientHeight:directory.clientHeight,
        scrollWidth:directory.scrollWidth, clientWidth:directory.clientWidth};
    if(scenario.category==="mate") {
      result.mates=cards.slice(0,2).map(card=>{
        const image=card.querySelector('.cn-resource-art img'),bounds=image.getBoundingClientRect();
        return {naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight,
          ratio:bounds.width/bounds.height,fit:getComputedStyle(image).objectFit};
      });
    }
    if(scenario.category==="protector") {
      const icon=art.querySelector('img'),loadedIcon=cards[1].querySelector('.cn-resource-art img'),sleeve=surface.querySelector('.cn-preview-sleeve'),
        iconBounds=icon.getBoundingClientRect(),loadedBounds=loadedIcon.getBoundingClientRect(),sleeveBounds=sleeve.getBoundingClientRect(),stageBounds=surface.querySelector('.cn-preview-stage').getBoundingClientRect();
      result.sleeve={iconRatio:iconBounds.width/iconBounds.height,iconWidth:iconBounds.width,iconHeight:iconBounds.height,
        iconAspect:getComputedStyle(icon).aspectRatio,iconMinHeight:getComputedStyle(icon).minHeight,iconMaxHeight:getComputedStyle(icon).maxHeight,
        failedIconComplete:icon.complete&&icon.naturalWidth===0,loadedIconRatio:loadedBounds.width/loadedBounds.height,
        loadedIconNaturalRatio:loadedIcon.naturalWidth/loadedIcon.naturalHeight,previewNaturalRatio:sleeve.naturalWidth/sleeve.naturalHeight,
        previewRatio:sleeveBounds.width/sleeveBounds.height,
        iconFit:getComputedStyle(icon).objectFit,previewFit:getComputedStyle(sleeve).objectFit,
        previewFits:sleeveBounds.width<=stageBounds.width&&sleeveBounds.height<=stageBounds.height};
    }
    directory.scrollTop = directory.scrollHeight;
    const bounds = directory.getBoundingClientRect(), lastBounds = last.getBoundingClientRect();
    result.lastVisible = lastBounds.bottom <= bounds.bottom + 1 && lastBounds.bottom >= bounds.top;
    results.push(result);
  }
}
document.querySelector("#layout-result").textContent = JSON.stringify(results);
});
</script></body></html>`;
    const fixture = path.join(temporary, "collection-grid.html"); fs.writeFileSync(fixture, html);
    const output = await dumpChromiumDOM(fixture, {resultId: "layout-result", windowSize: "2560,1600", maxBuffer: 32 * 1024 * 1024, signal: t.signal});
    const match = output.match(/<pre id="layout-result">(.*?)<\/pre>/s); assert.ok(match, "Chromium returned measured layout metrics.");
    const results = JSON.parse(match[1]); assert.equal(results.length, scenarios.length*2);
    for (const result of results) {
      const context = `${result.theme} ${result.category} (stored ${result.stateCategory}) ${result.width}×${result.height}`;
      assert.ok(result.heights.every(height => Math.abs(height - result.expectedHeight) < .1), `${context}: every row retains native art+60 height`);
      assert.ok(Math.abs(result.artHeight - result.expectedArtHeight) < .1, `${context}: icon region is not crushed`);
      assert.ok(result.captionHeight >= 52 && result.captionHeight <= 60, `${context}: caption remains visible`);
      assert.equal(result.clamp, "2", `${context}: long names have bounded captions`); assert.equal(result.captionText, result.title);
      assert.ok(Math.abs(result.rowStep - result.expectedHeight - 12) < .1, `${context}: native row spacing`);
      assert.equal(result.overflow, "auto"); assert.ok(result.scrollHeight > result.clientHeight, `${context}: all rows scroll`);
      assert.ok(result.scrollWidth <= result.clientWidth + 1, `${context}: no horizontal squeeze/overflow`);
      assert.equal(result.lastVisible, true, `${context}: last item is reachable by scrolling`);
      if(result.mates) for(const mate of result.mates) {
        assert.equal(mate.naturalWidth,256,`${context}: actual native mate icon loaded`);
        assert.equal(mate.naturalHeight,256,`${context}: mate source is square`);
        assert.equal(mate.fit,'contain',`${context}: card packing compensation never stretches a mate`);
        assert.ok(Math.abs(mate.ratio-1)<.03,`${context}: mate retains its square image region`);
      }
      if(result.sleeve) {
        assert.ok(Math.abs(result.sleeve.iconRatio-1/1.43)<.001,`${context}: native protector icon ratio ${JSON.stringify(result.sleeve)}`);
        assert.equal(result.sleeve.failedIconComplete,true,`${context}: long fallback alt text is measured after failure`);
        assert.equal(result.sleeve.loadedIconNaturalRatio,.5,`${context}: actual packed native protector texture loaded`);
        assert.ok(Math.abs(result.sleeve.loadedIconRatio-1/1.43)<.001,`${context}: loaded protector keeps native card ratio`);
        assert.equal(result.sleeve.previewNaturalRatio,.5,`${context}: actual native sleeve preview loaded`);
        assert.ok(Math.abs(result.sleeve.previewRatio-.7)<.001,`${context}: native sleeve preview ratio`);
        assert.equal(result.sleeve.iconFit,'fill');assert.equal(result.sleeve.previewFit,'fill');
        assert.equal(result.sleeve.previewFits,true,`${context}: sleeve fits its preview stage`);
      }
    }
  } finally {fs.rmSync(temporary, {recursive: true, force: true});}
});
