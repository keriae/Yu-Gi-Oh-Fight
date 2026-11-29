/** Shipping SVG geometry and authored button sizes measured by real Chromium. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {dumpChromiumDOM} from "./helpers/chromium-layout.mjs";
import {harness} from "./helpers/client-harness.mjs";

const directory = fileURLToPath(new URL("../../../clients/web/", import.meta.url));

test("shared UI glyphs stay within their canvas, settings remain concentric, and controls keep native proportions", {timeout: 30000}, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "ygo-ui-icons-"));
  try {
    const index = fs.readFileSync(path.join(directory, "index.html"), "utf8"),
      sheets = [...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match => match[1]),
      // State aliases exercise the shipping hover/press declarations without
      // a mouse driver; actual focus still uses the browser's focus engine.
      css = sheets.map(name => fs.readFileSync(path.join(directory, name), "utf8")
        .replaceAll("/assets/", pathToFileURL(path.join(directory, "assets")).href + "/")
        .replaceAll(":hover", ":is(:hover,.icon-test-hover)")
        .replaceAll(":active", ":is(:active,.icon-test-pressed)")).join("\n"),
      iconURL = pathToFileURL(path.join(directory, "ui-icons.js")).href,
      settingsURL = pathToFileURL(path.join(directory, "settings-native.js")).href,
      variants = [[1280, 720, "compact"], [1920, 1080, "normal"], [2560, 1600, "large"]];
    const client=harness();client.S.route='settings';
    const shellHTML=client.context.shell('');
    const outputs = await Promise.all(variants.map(async ([width, height, density]) => {
      const fixture = path.join(temporary, `icons-${density}.html`);
      fs.writeFileSync(fixture, `<!doctype html><html><head><meta charset="utf-8"><style>${css}
/* Only fixture placement and timing are synthetic; glyph/button sizes and
   material states come from the complete shipping stylesheet stack. */
*,*::before,*::after{transition:none!important;animation:none!important}
#probe-root{position:absolute;left:24px;top:160px;width:380px;z-index:20}
#probe-root>div{position:relative;height:76px;width:380px}
#glyph-catalog{position:absolute;left:16px;top:16px;visibility:hidden}
#glyph-catalog>span{display:inline-block}
</style></head><body><div class="client-stage" id="client-stage" data-density="${density}" data-page="settings"></div><div id="modal-root"></div><div id="glyph-catalog"></div><pre id="ui-icons-result"></pre><script type="module">
import {icons,icon} from ${JSON.stringify(iconURL)};
import {createSettingsDraft,renderNativeSettings} from ${JSON.stringify(settingsURL)};
const results=[];
const shellHTML=${JSON.stringify(shellHTML)};
try {
  const stage=document.querySelector('#client-stage'),modal=document.querySelector('#modal-root');
  stage.style.setProperty('--cw','${width}px');stage.style.setProperty('--ch','${height}px');
  stage.style.setProperty('--stage-scale','1');
  document.querySelector('#glyph-catalog').innerHTML=Object.keys(icons).map(name=>'<span data-glyph="'+name+'">'+icon(name)+'</span>').join('');
  const bounds=svg=>{const box=svg.getBBox();let budget=0;
    for(const shape of svg.querySelectorAll('path,circle,rect,line,polygon,polyline,ellipse')) {
      const style=getComputedStyle(shape);
      if(style.stroke!=='none')budget=Math.max(budget,parseFloat(style.strokeWidth)/2||0);
    }
    return {x:box.x,y:box.y,width:box.width,height:box.height,budget};
  };
  const strokeAt=(svg,radius,angle)=>{const point=new DOMPoint(12+Math.cos(angle)*radius,12+Math.sin(angle)*radius);
    return [...svg.querySelectorAll('path,circle,rect,polygon')].some(shape=>getComputedStyle(shape).stroke!=='none'&&shape.isPointInStroke(point));};
  const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
  const measure=(svg,expected,name)=>{
    const r=rect(svg),matrix=svg.getScreenCTM(),button=svg.closest('button');
    return {name,expected,...r,scaleX:Math.hypot(matrix.a,matrix.b),scaleY:Math.hypot(matrix.c,matrix.d),
      flexShrink:getComputedStyle(svg).flexShrink,centered:button?.classList.contains('icon-button'),button:button?rect(button):null};
  };
  for(const theme of ['light','classic']) {
    document.documentElement.dataset.theme=theme;
    const shell=document.createElement('template');shell.innerHTML=shellHTML;
    stage.innerHTML=shell.content.firstElementChild.innerHTML;
    stage.querySelector('#page').innerHTML=renderNativeSettings(createSettingsDraft({theme}));
    for(const [selector,name] of [['.top-actions [data-nav="settings"]','settings'],['[data-client-exit]','exit']])stage.querySelector(selector).dataset.probe=name;
    stage.insertAdjacentHTML('beforeend','<div id="probe-root"><div class="library-browser"><div class="filters"><input placeholder="搜索卡组"><button class="icon-button" data-probe="library-clear" aria-label="清空搜索">'+icon('close')+'</button></div></div><div><div class="puzzle-directory-search"><input placeholder="搜索残局"><button class="icon-button" data-probe="puzzle-clear" aria-label="清除搜索">'+icon('close')+'</button></div></div><div><div class="cn-search"><input placeholder="搜索收藏"><button class="icon-button" data-probe="collection-clear" aria-label="清除搜索">'+icon('close')+'</button></div></div><div class="native-draft-dialog"><button class="native-draft-close icon-button" data-probe="draft-close" aria-label="关闭">'+icon('close')+'</button></div></div>');
    modal.innerHTML='<section class="modal"><header class="modal-header"><h2>较长的弹窗标题与操作说明</h2><button class="icon-button" data-close data-probe="modal-close" aria-label="关闭">'+icon('close')+'</button></header></section>';
    const glyphs=[...document.querySelectorAll('[data-glyph]')].map(node=>({name:node.dataset.glyph,...bounds(node.querySelector('svg'))}));
    const gear=document.querySelector('[data-glyph="settings"] svg'),gearBox=bounds(gear);
    const rings=[0,2.1,3.25,5,6.2,7.8,8.7,9.8],symmetry=[];
    for(const radius of rings)for(let i=0;i<20;i++) {
      const angle=.05+i*Math.PI/80,base=strokeAt(gear,radius,angle);
      symmetry.push({radius,base,rotations:Array.from({length:8},(_,j)=>strokeAt(gear,radius,angle+j*Math.PI/4))});
    }
    const outerRing=Array.from({length:64},(_,i)=>strokeAt(gear,8.8,.03+i*Math.PI/32));
    const teeth=outerRing.filter((filled,i)=>filled&&!outerRing[(i+63)%64]).length;
    const utilities=['settings','exit','close','search','play','diamond','arrow','user','replay'].map(name=>({name,
      shapes:[...document.querySelector('[data-glyph="'+name+'"] svg').querySelectorAll('path,circle')].map(shape=>{
        const style=getComputedStyle(shape);return {fill:style.fill,stroke:style.stroke,width:parseFloat(style.strokeWidth),cap:style.strokeLinecap,join:style.strokeLinejoin};
      })}));
    const result={theme,density:'${density}',width:${width},height:${height},glyphs,
      gear:{...gearBox,centerMarked:strokeAt(gear,0,0),symmetry,teeth},utilities,states:[]};
    const fullscreen=stage.querySelector('.fullscreen-button'),fps=stage.querySelector('#fps-counter'),controls=stage.querySelector('.client-view-controls');
    const textRect=node=>{const range=document.createRange();range.selectNodeContents(node);return rect(range);};
    fullscreen.textContent='退出全屏';fps.textContent='30 FPS';
    result.footer={controls:rect(controls),fullscreen:rect(fullscreen),fullscreenText:textRect(fullscreen),fps:rect(fps),fpsText:textRect(fps)};
    fps.textContent='';result.footer.emptyControls=rect(controls);result.footer.emptyFpsDisplay=getComputedStyle(fps).display;fps.textContent='30 FPS';
    const nativeIconSize='${density}'==='compact'?28:'${density}'==='large'?32:40;
    const expected={settings:nativeIconSize,exit:nativeIconSize,
      'library-clear':16,'puzzle-clear':24,'collection-clear':14,'draft-close':20,'modal-close':21};
    const probes=[...document.querySelectorAll('[data-probe]')];
    for(const state of ['rest','hover','pressed','focus']) {
      const measurements=[];
      for(const button of probes) {
        button.classList.toggle('icon-test-hover',state==='hover');
        button.classList.toggle('icon-test-pressed',state==='pressed');
        if(state==='focus')button.focus();else button.blur();
        measurements.push(measure(button.querySelector('svg'),expected[button.dataset.probe],button.dataset.probe));
      }
      const sidebar=stage.querySelector('.native-settings-sidebar-heading svg');
      measurements.push(measure(sidebar,22,'settings-sidebar'));
      result.states.push({state,measurements});
    }
    results.push(result);
  }
}catch(error){results.push({error:String(error?.message||error)});}
document.querySelector('#ui-icons-result').textContent=JSON.stringify(results);
</script></body></html>`);
      const output = await dumpChromiumDOM(fixture, {resultId: "ui-icons-result", windowSize: `${width},${height}`, timeout: 20000, signal: t.signal});
      return JSON.parse(output.match(/<pre id="ui-icons-result">(.*?)<\/pre>/s)[1]);
    }));
    for (const result of outputs.flat()) {
      assert.equal(result.error, undefined, result.error);
      const context = `${result.theme} ${result.density} ${result.width}×${result.height}`;
      const {fullscreenText,fpsText,controls,emptyControls,emptyFpsDisplay}=result.footer;
      const footerGap=fpsText.x-fullscreenText.x-fullscreenText.width;
      assert.ok(footerGap>=8 && footerGap<=28,context+': fullscreen and FPS text stay together');
      assert.ok(Math.abs(fullscreenText.y+fullscreenText.height/2-fpsText.y-fpsText.height/2)<2,context+': footer text aligns vertically');
      assert.ok(controls.x+controls.width<=result.width && controls.y+controls.height<=result.height,context+': footer controls remain in the viewport');
      assert.equal(emptyFpsDisplay,'none',context+': disabled FPS occupies no blank space');
      assert.ok(emptyControls.width<controls.width,context+': fullscreen control closes the space left by hidden FPS');
      assert.ok(result.glyphs.length > 0, context + ": measure the complete shipping catalog");
      for (const glyph of result.glyphs) {
        const label = context + ": " + glyph.name;
        assert.ok(glyph.width > 0 && glyph.height > 0, label + ": nonempty glyph");
        assert.ok(glyph.x - glyph.budget >= -.001 && glyph.y - glyph.budget >= -.001 &&
          glyph.x + glyph.width + glyph.budget <= 24.001 && glyph.y + glyph.height + glyph.budget <= 24.001,
        label + ": rounded stroke fits the 24×24 canvas");
      }
      assert.ok(Math.abs(result.gear.x + result.gear.width / 2 - 12) < .001 &&
        Math.abs(result.gear.y + result.gear.height / 2 - 12) < .001, context + ": gear and hole share the canvas center");
      assert.ok(result.gear.width >= 17 && result.gear.width <= 19 && Math.abs(result.gear.width - result.gear.height) < .001,
        context + ": outlined gear has balanced width and height");
      assert.equal(result.gear.centerMarked, false, context + ": gear center remains open");
      assert.equal(result.gear.teeth, 8, context + ": gear has eight distinct teeth");
      for (const sample of result.gear.symmetry) {
        assert.ok(sample.rotations.every(value => value === sample.base), context + ": eightfold radial symmetry " + JSON.stringify(sample));
        if ([0,2.1,5,6.2].includes(sample.radius)) assert.equal(sample.base, false, context + ": gear aperture and body stay airy");
        if (sample.radius === 3.25) assert.equal(sample.base, true, context + ": centered circular aperture");
      }
      for(const utility of result.utilities)for(const shape of utility.shapes) {
        assert.equal(shape.fill,'none',context+': '+utility.name+' uses the shared outline weight');
        assert.notEqual(shape.stroke,'none',context+': '+utility.name+' remains visible');
        assert.equal(shape.width,1.5,context+': '+utility.name+' shares the control stroke width');
        assert.equal(shape.cap,'round',context+': '+utility.name+' has smooth stroke ends');
        assert.equal(shape.join,'round',context+': '+utility.name+' has smooth corners');
      }
      for (const {state, measurements} of result.states) for (const measurement of measurements) {
        const label = context + ": " + state + " " + measurement.name;
        assert.ok(Math.abs(measurement.width - measurement.expected) < .02 &&
          Math.abs(measurement.height - measurement.expected) < .02, label + ": native size survives the flex row and state");
        assert.equal(measurement.flexShrink, "0", label + ": glyph does not shrink in a flex row");
        assert.ok(measurement.scaleX > 0 && Math.abs(measurement.scaleX - measurement.scaleY) < .001,
          label + ": SVG is rendered uniformly");
        if (measurement.button) {
          const button = measurement.button;
          assert.ok(measurement.x >= button.x - .02 && measurement.y >= button.y - .02 &&
            measurement.x + measurement.width <= button.x + button.width + .02 &&
            measurement.y + measurement.height <= button.y + button.height + .02,
          label + ": glyph stays inside its hit area");
          if (measurement.centered) assert.ok(Math.abs(measurement.x + measurement.width / 2 - button.x - button.width / 2) < .1 &&
              Math.abs(measurement.y + measurement.height / 2 - button.y - button.height / 2) < .1,
            label + ": glyph remains centered");
        }
      }
    }
  } finally {fs.rmSync(temporary, {recursive: true, force: true});}
});
