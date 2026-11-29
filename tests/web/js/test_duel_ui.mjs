import test from "node:test";
import assert from "node:assert/strict";
import {
  measureDuelViewport,
  duelClientPoint,
  duelPopupScale,
  nativeDuelForcedChain,
  nativeDuelPromptTitle,
  layoutDuelPopup,
  nativeCardSelectionPrompt,
  nativeDuelCardChoices,
  nativeDuelCommandGroups,
  nativeDuelCommandGlyph,
  nativeDuelFieldSelectionPrompt,
  nativeDuelFieldSelectionComplete,
  nativeDuelSelectableActionIds,
  nativeDuelPickerItems,
  nativeDuelTargetRefs,
  decorateDuelPrompt,
  animateDuelPopupClose,
} from "../../../clients/web/duel-ui.js";

test('MDPro3 card commands merge each native type and sort by its ButtonType order',()=>{
  const card={player:0,location:4,sequence:0,position:1},actions=[
    {id:'set',kind:'set_spell',card},{id:'summon',kind:'summon',card},
    {id:'activate-2',kind:'activate',card},{id:'attack',kind:'attack',card},
    {id:'activate-1',kind:'activate',card},{id:'position',kind:'position',card}];
  const groups=nativeDuelCommandGroups(actions);
  assert.deepEqual(groups.map(group=>group.slot),[3,5,7,9,11]);
  assert.deepEqual(groups[0].actions.map(action=>action.id),['activate-2','activate-1']);
  assert.equal(nativeDuelCommandGroups([{kind:'position',card:{...card,position:4}}])[0].slot,6);
  assert.equal(nativeDuelCommandGroups([{kind:'position',card:{...card,position:undefined}}],{cardState:()=>({position:1})})[0].slot,7,'native prompt references use the actual queried card position');
  assert.match(nativeDuelCommandGlyph(5),/--action-glyph-width:56px;--action-glyph-height:56px/);
});

function fixture({
  width = 1280,
  height = 720,
  cssWidth = width,
  cssHeight = height,
  dpr = 1,
  naturalHeight = 260,
  cardCount = 0,
  obstacles = [],
} = {}) {
  const rect = { left: 48, top: 20, width: cssWidth, height: cssHeight };
  const host = {
    clientWidth: width,
    clientHeight: height,
    ownerDocument: { defaultView: { devicePixelRatio: dpr } },
    getBoundingClientRect: () => rect,
    parentElement: {
      querySelectorAll: (selector) =>
        obstacles.filter(r=>selector.includes('[data-compact="true"]')?r.compact===true:!r.selector?selector.includes('.native-lp,'):selector.split(',').some(query=>query.trim()===r.selector || query.trim().endsWith(' '+r.selector+':not([hidden])'))).map((r) => ({
          hidden:r.hidden,
          getBoundingClientRect: () => ({
            left: rect.left + (r.left * cssWidth) / width,
            top: rect.top + (r.top * cssHeight) / height,
            width: ((r.right - r.left) * cssWidth) / width,
            height: ((r.bottom - r.top) * cssHeight) / height,
          }),
        })),
    },
  };
  const style = {
    setProperty(name, value) {
      this[name] = value;
    },
  };
  const panel = {
    style,
    dataset: { mode: "context" },
    querySelectorAll: () => Array.from({length:cardCount},()=>({})),
    get offsetHeight() {
      return Math.min(naturalHeight, parseFloat(style.maxHeight) || Infinity);
    },
  };
  return {
    host,
    panel,
    rect,
    setHeight(value) {
      naturalHeight = value;
    },
  };
}
const intersects = (a, b) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const assertFits = (layout) => {
  assert.ok(layout.left >= 0 && layout.top >= 0);
  assert.ok(
    layout.right <= layout.viewport.width &&
      layout.bottom <= layout.viewport.height,
  );
};

test("logical duel coordinates survive high DPI and independently scaled stage bounds", () => {
  const f = fixture({
    width: 1280,
    height: 803,
    cssWidth: 2056,
    cssHeight: 1290,
    dpr: 2,
  });
  const v = measureDuelViewport(f.host);
  assert.equal(v.width, 1280);
  assert.equal(v.height, 803);
  assert.equal(v.dpr, 2);
  const client = { x: v.left + 312 * v.scaleX, y: v.top + 711 * v.scaleY };
  const p = duelClientPoint(v, client.x, client.y);
  assert.ok(Math.abs(p.x - 312) < 1e-10 && Math.abs(p.y - 711) < 1e-10);
  f.host.ownerDocument.defaultView.devicePixelRatio = 3;
  assert.equal(measureDuelViewport(f.host).dpr, 2);
});

test('a grouped field activation uses its physical context even when another hand activation comes first',()=>{
  const f=fixture(),button={dataset:{nativeCommand:'activate'}},field={player:0,location:4,sequence:2},
    prompt={id:'idle',kind:11,actions:[{id:'hand-effect',kind:'activate',card:{player:0,location:2,sequence:0}},
      {id:'field-effect-1',kind:'activate',card:field},{id:'field-effect-2',kind:'activate',card:field}]};
  f.panel.querySelector=()=>null;
  f.panel.querySelectorAll=selector=>selector==='.native-card-command'?[button]:[];
  const layout=layoutDuelPopup(f.panel,f.host,{prompt,mode:'context',contextRef:field,
    anchor:{anchorX:700,anchorY:430,bounds:{left:650,right:750,top:400,bottom:450}}});
  assert.equal(f.panel.dataset.nativeCommandRow,'true');
  assert.ok(Math.abs(layout.top-(430-(150+48)*layout.popupScale))<1e-8,'field buttons retain the native 150-unit offset');
  assert.ok(layout.bottom<400,'the selected field card remains unobscured');
});

test('raised hand commands stay centred above the whole card when hidden captions overlap it',()=>{
  for(const dimensions of [
    {width:2560,height:1606,cssWidth:2056,cssHeight:1290,dpr:2},
    {width:1280,height:803,cssWidth:2056,cssHeight:1290,dpr:2},
  ]) {
    const {width,height}=dimensions,obstacles=[
      {selector:'#native-card-info',left:14,right:width*.12,top:14,bottom:height*.34},
      {selector:'.native-lp',left:18,right:width*.19,top:height*.9,bottom:height-12},
      {selector:'.native-duel-controls',left:width*.78,right:width-12,top:height*.9,bottom:height-12},
      {selector:'.native-duel-speed',left:width*.9,right:width-12,top:height*.84,bottom:height*.88},
      {selector:'.native-turn',left:width*.43,right:width*.57,top:14,bottom:54},
    ],f=fixture({...dimensions,obstacles}),scale=duelPopupScale(measureDuelViewport(f.host)),
      x=width*.44,card={left:x-40*scale,right:x+90*scale,top:height*.797,bottom:height-12},
      nativeTop=card.top-110*scale,hand={player:0,location:2,sequence:0,code:45467446},
      actions=[{id:'summon',kind:'summon',card:hand},{id:'set',kind:'set',card:hand}],
      buttons=actions.map(action=>({dataset:{actionId:action.id,nativeCommand:action.kind}}));
    f.panel.querySelector=()=>null;
    f.panel.querySelectorAll=selector=>selector==='.native-card-command'?buttons:[];
    const layout=layoutDuelPopup(f.panel,f.host,{prompt:{id:'idle',kind:11,actions},mode:'context',contextRef:hand,
      anchor:{anchorX:x,anchorY:nativeTop+(250+48)*scale,bounds:card},scene:'light-court'});
    assert.ok(nativeTop+96*scale<card.top,'visible command circles already fit above the hand');
    assert.ok(nativeTop+138*scale>card.top,'the hidden caption footprint caused the old collision fallback');
    assert.equal(layout.height,138*scale,'the entire row, including hover captions, retains its footprint');
    assert.ok(Math.abs((layout.left+layout.right)/2-x)<1e-8,'commands stay centred on the selected card anchor');
    assert.ok(Math.abs(layout.bottom-(card.top-14))<1e-8,'vertical clearance keeps the full row above the appealed card');
    assertFits(layout);
    assert.equal(intersects(layout,card),false);
    for(const obstacle of obstacles)assert.equal(intersects(layout,obstacle),false);
  }
});

test("context windows choose free space above the whole appealed card and avoid HUD controls", () => {
  const card = { left: 510, right: 750, top: 470, bottom: 780 };
  const obstacles = [
    { left: 14, right: 300, top: 14, bottom: 650 },
    { left: 18, right: 340, top: 690, bottom: 781 },
    { left: 1010, right: 1260, top: 690, bottom: 785 },
  ];
  const f = fixture({
    height: 803,
    cssWidth: 2056,
    cssHeight: 1290,
    dpr: 2,
    obstacles,
  });
  const r = layoutDuelPopup(f.panel, f.host, {
    anchor: { anchorX: 630, anchorY: 680, bounds: card },
    mode: "context",
  });
  assertFits(r);
  assert.ok(r.bottom < card.top);
  assert.equal(intersects(r, card), false);
  for (const obstacle of obstacles)
    assert.equal(intersects(r, obstacle), false);
  assert.ok(Math.abs(r.popupScale - 2 / 3) < 1e-10);
  assert.equal(f.panel.style.right, "auto");
});

test('context windows avoid the rendered guide height and reclaim its space when collapsed or hidden',()=>{
  // Graveyard card corners projected with the native Star Court camera on a
  // 1280x803 stage. The guide is scaled from its native 350x500 HUD frame.
  const card={left:1021.88,right:1120.07,top:524.39,bottom:633.34},
    guide={selector:'.native-duel-guide',left:1004.90,right:1265.13,top:126.40,bottom:498.16},
    dimensions={height:803,cssWidth:2056,cssHeight:1290,dpr:2},
    reader={left:14,right:315,top:14,bottom:650},
    layout=obstacle=>{
      const f=fixture({...dimensions,obstacles:[reader,obstacle]});
      return layoutDuelPopup(f.panel,f.host,{mode:'context',anchor:{bounds:card}});
    };
  const expanded=layout(guide);assertFits(expanded);
  assert.equal(intersects(expanded,guide),false,'the actual guide frame is an obstacle');
  assert.equal(intersects(expanded,card),false);
  const collapsedGuide={...guide,bottom:232},collapsed=layout(collapsedGuide);
  assert.equal(intersects(collapsed,collapsedGuide),false);
  assert.ok(collapsed.bottom<card.top,'the collapsed guide frees the preferred space above the card');
  assert.notEqual(expanded.top,collapsed.top);
  const hidden=layout({...guide,hidden:true});
  assert.equal(hidden.left,collapsed.left);assert.equal(hidden.top,collapsed.top,'hidden guides reserve no space');
});

test("content and viewport changes reposition the complete popup instead of leaving its response buttons below the stage", () => {
  const f = fixture({ height: 803, naturalHeight: 120 });
  const anchor = { bounds: { left: 510, right: 750, top: 560, bottom: 790 } };
  const short = layoutDuelPopup(f.panel, f.host, { anchor });
  f.setHeight(1100);
  const long = layoutDuelPopup(f.panel, f.host, { anchor });
  assert.equal(long.height, 280);
  assert.ok(long.top < short.top);
  assertFits(long);
  f.host.clientWidth = 720;
  f.host.clientHeight = 400;
  f.rect.width = 540;
  f.rect.height = 300;
  const resized = layoutDuelPopup(f.panel, f.host, { anchor });
  assert.ok(resized.height <= 376);
  assertFits(resized);
});

test("native popup canvas uses its own 1920x1080 scale while placement stays in main stage coordinates", () => {
  const large = fixture({
    width: 2560,
    height: (2560 * 2580) / 4112,
    cssWidth: 2056,
    cssHeight: 1290,
    dpr: 2,
    naturalHeight: 420,
    cardCount: 6,
  });
  const compact = fixture({
    width: 1280,
    height: 720,
    cssWidth: 960,
    cssHeight: 540,
    dpr: 1,
    naturalHeight: 420,
  });
  const normal = fixture({
    width: 1920,
    height: 1080,
    cssWidth: 1920,
    cssHeight: 1080,
    dpr: 1,
    naturalHeight: 420,
  });
  assert.equal(duelPopupScale(measureDuelViewport(large.host)), 1);
  assert.ok(
    Math.abs(duelPopupScale(measureDuelViewport(compact.host)) - 2 / 3) < 1e-10,
  );
  assert.equal(duelPopupScale(measureDuelViewport(normal.host)), 1);
  const anchor = { bounds: { left: 510, right: 750, top: 480, bottom: 710 } };
  const r = layoutDuelPopup(compact.panel, compact.host, { anchor });
  assert.ok(
    Math.abs(r.width - (280 * 2) / 3) < 1e-10 &&
      Math.abs(r.height - (420 * 2) / 3) < 1e-10,
  );
  assert.equal(compact.panel.style.width, "280px");
  assert.ok(Math.abs(parseFloat(compact.panel.style.left) - r.left) < 1e-10);
  assert.ok(Math.abs(parseFloat(compact.panel.style.top) - r.top) < 1e-10);
  assert.equal(intersects(r, anchor.bounds), false);
  assertFits(r);
  const big = layoutDuelPopup(large.panel, large.host, { mode: "selection" });
  assert.equal(big.width, 956);
  assert.equal(large.panel.style.transform, "none");
  assertFits(big);
});

test("selection, zone, choice and AI windows stay inside portrait, wide and small viewports", () => {
  for (const dimensions of [
    { width: 1280, height: 803 },
    { width: 720, height: 1280 },
    { width: 1920, height: 720 },
    { width: 320, height: 280 },
  ])
    for (const mode of ["selection", "zone", "choice", "ai", "field"]) {
      const f = fixture({ ...dimensions, naturalHeight: 1800 });
      const r = layoutDuelPopup(f.panel, f.host, {
        mode,
        anchor: { anchorX: NaN, anchorY: Infinity, bounds: { left: NaN } },
      });
      assertFits(r);
      assert.ok(Number.isFinite(r.left) && Number.isFinite(r.top));
      assert.ok(r.width <= dimensions.width - 24);
    }
});

test('compact operation clocks reserve their actual height above card and choice popups',()=>{
  for(const mode of ['selection','choice','phase'])for(const [width,height,cssScale] of [[1280,800,1],[640,360,.8],[568,320,1.2]]) {
    const clock={selector:'.native-duel-clock',compact:true,left:width/2-160,right:width/2+160,top:64,bottom:124},
      hint={selector:'#native-prompt-hint',left:width/2-120,right:width/2+120,top:144,bottom:180},
      f=fixture({width,height,cssWidth:width*cssScale,cssHeight:height*cssScale,naturalHeight:1800,obstacles:[clock,hint]}),
      layout=layoutDuelPopup(f.panel,f.host,{mode});
    assertFits(layout);assert.equal(intersects(layout,clock),false);
    assert.equal(intersects(layout,hint),false);
    assert.ok(layout.top+.001>=hint.bottom+8,'the rendered instruction stays below overdue text and above the picker');
    if(mode==='selection')assert.ok(parseFloat(f.panel.style['--native-card-list-height'])<=260);
    const hidden=fixture({width,height,naturalHeight:1800,obstacles:[{...clock,hidden:true}]}),
      ordinary=fixture({width,height,naturalHeight:1800}),
      hiddenLayout=layoutDuelPopup(hidden.panel,hidden.host,{mode}),ordinaryLayout=layoutDuelPopup(ordinary.panel,ordinary.host,{mode});
    assert.equal(hiddenLayout.top,ordinaryLayout.top,'hidden clocks do not move the popup');
  }
});

test('AI status avoids the visible timer instead of treating its full viewport layer as occupied',()=>{
  const clock={selector:'.native-duel-clock',left:1570,right:1810,top:80,bottom:145},
    layer={selector:'.native-duel-clock-layer',left:0,right:1920,top:0,bottom:1080},
    f=fixture({width:1920,height:1080,naturalHeight:360,obstacles:[clock,layer]}),
    layout=layoutDuelPopup(f.panel,f.host,{mode:'ai'});
  assertFits(layout);assert.equal(intersects(layout,clock),false);
  assert.equal(layout.height,360,'only visible timer content reserves space');
});

test('AI status follows the measured LP plate across HUD scales and retains room for controls',()=>{
  for(const [width,height,cssScale] of [[1280,720,1],[2560,1440,1],[3840,2160,1],[1920,1200,.6]]) {
    const hud=height/1080,far={selector:'.native-lp',left:width-318*hud,right:width-14*hud,top:15*hud,bottom:115*hud},
      controls={selector:'.native-duel-controls',left:width-330*hud,right:width-24*hud,top:height-86*hud,bottom:height-22*hud},
      speed={selector:'.native-duel-speed',left:width-136*hud,right:width-24*hud,top:height-152*hud,bottom:height-102*hud},
      f=fixture({width,height,cssWidth:width*cssScale,cssHeight:height*cssScale,naturalHeight:1800,obstacles:[far,controls,speed]}),
      layout=layoutDuelPopup(f.panel,f.host,{mode:'ai'});
    assertFits(layout);
    assert.ok(layout.top>far.bottom,'AI status begins below the actual transformed LP plate');
    for(const obstacle of [far,controls,speed])assert.equal(intersects(layout,obstacle),false,'AI status leaves HUD controls unobstructed');
  }
});

test('AI status can move beside a guide instead of covering it or the LP plate',()=>{
  const far={selector:'.native-lp',left:1580,right:1906,top:15,bottom:115},
    guide={selector:'.native-duel-guide',left:1550,right:1900,top:170,bottom:1000},
    f=fixture({width:1920,height:1080,naturalHeight:1800,obstacles:[far,guide]}),
    layout=layoutDuelPopup(f.panel,f.host,{mode:'ai'});
  assertFits(layout);assert.equal(intersects(layout,far),false);assert.equal(intersects(layout,guide),false);
  assert.ok(layout.right<guide.left,'a full AI status fits beside the busy tutorial dock');
  assert.equal(layout.height,360,'moving beside the guide retains the complete available status height');
});

test('an AI status constrains only its scrolling body when HUD leaves a shorter free strip',()=>{
  const obstacles=[{left:0,right:1920,top:0,bottom:115},{left:0,right:1920,top:400,bottom:1080}],
    f=fixture({width:1920,height:1080,naturalHeight:1800,obstacles});
  f.panel.querySelector=selector=>selector==='.ai-status'?{clientHeight:280}:undefined;
  const layout=layoutDuelPopup(f.panel,f.host,{mode:'ai'});
  assertFits(layout);assert.equal(layout.top,127);assert.equal(layout.height,261);
  assert.equal(f.panel.style.maxHeight,'261px');
  for(const obstacle of obstacles)assert.equal(intersects(layout,obstacle),false);
});

test("FieldView retains the native 48 by 36 tab immediately above the bottom screen edge", () => {
  const obstacles = [
    { left: 18, right: 370, top: 594, bottom: 700 },
    { left: 966, right: 1262, top: 630, bottom: 700 },
  ];
  const f = fixture({
    naturalHeight: 120,
    cssWidth: 960,
    cssHeight: 540,
    obstacles,
  });
  const card = { left: 510, right: 750, top: 470, bottom: 710 };
  const r = layoutDuelPopup(f.panel, f.host, {
    mode: "field",
    anchor: { bounds: card },
  });
  assertFits(r);
  assert.ok(Math.abs(r.popupScale - 2 / 3) < 1e-10);
  assert.equal(r.width,48*r.popupScale);
  assert.equal(r.height,36*r.popupScale);
  assert.equal(r.left,(1280+420*r.popupScale)/2-52*r.popupScale);
  assert.equal(r.top,720-37*r.popupScale);
  assert.equal(r.bottom,720-r.popupScale);
});

test("hidden panels and unavailable hosts never capture a popup layout", () => {
  const f = fixture();
  f.panel.hidden = true;
  assert.equal(layoutDuelPopup(f.panel, f.host), null);
  assert.equal(layoutDuelPopup(f.panel, null), null);
  assert.equal(layoutDuelPopup(null, f.host), null);
});

test("card confirmation distinguishes native card pickers from rule options and the sole automatic candidate",()=>{
  const card={player:0,location:1,sequence:0,code:1},actions=[{id:'a',card},{id:'b',card:{...card,sequence:1,code:2}}];
  for(const kind of [12,15,16,20,21,22,23,25,26,142,144])assert.equal(nativeCardSelectionPrompt({kind,min:1,max:1,actions}),true);
  for(const kind of [10,11,13,14,18,19,24,132,140,141,143])assert.equal(nativeCardSelectionPrompt({kind,min:1,max:1,actions}),false);
  assert.equal(nativeCardSelectionPrompt({kind:15,min:1,max:1,actions:[actions[0]]}),false);
  assert.equal(nativeCardSelectionPrompt({kind:16,min:1,max:1,actions:[{id:'pass',kind:'pass'}]}),false);
  assert.equal(nativeCardSelectionPrompt({kind:15,min:0,max:1,actions:[actions[0]]}),true);
});

test('mandatory native chains ask to activate and still require card selection and confirmation',()=>{
  const card={player:0,location:16,sequence:0,code:59822133},
    action={id:'required',kind:'activate',forced:true,card},
    prompt={kind:16,title:'选择连锁效果',min:1,max:1,actions:[action]};
  assert.equal(nativeDuelForcedChain(prompt),true);
  assert.equal(nativeDuelPromptTitle(prompt),'必发效果：请选择效果发动。');
  assert.equal(nativeCardSelectionPrompt(prompt),true,'MDPro3 does not automatically answer a sole mandatory chain');
  assert.equal(nativeDuelPromptTitle({...prompt,title:'结束阶段'}),'结束阶段 · 必发效果：请选择效果发动。');
  assert.equal(nativeDuelPromptTitle({...prompt,title:'结束阶段开始时，请选择效果发动。'}),'结束阶段开始时，必发效果：请选择效果发动。');
  assert.equal(nativeDuelPromptTitle({...prompt,title:'结束阶段开始时，是否连锁？'}),'结束阶段开始时，必发效果：请选择效果发动。');
  assert.equal(nativeDuelPromptTitle({...prompt,actions:[{...action,forced:false}]}),'选择连锁效果');
  assert.equal(nativeDuelForcedChain({...prompt,kind:15}),false);
  const panel={dataset:{mode:'selection'},querySelectorAll:()=>[],querySelector:()=>null};
  decorateDuelPrompt(panel,prompt,'结束阶段');assert.equal(panel.dataset.nativeForced,'true');
  decorateDuelPrompt(panel,{...prompt,kind:15},'结束阶段');assert.equal(panel.dataset.nativeForced,'');
});

test("chain card grouping keeps distinct native instances and the first engine response ID",()=>{
  const card={player:0,location:4,sequence:0,code:1},first={id:'a',kind:'activate',card},second={id:'b',kind:'activate',card},other={id:'c',kind:'activate',card:{...card,sequence:1}};
  assert.deepEqual(nativeDuelCardChoices({kind:16,actions:[first,second,other,{id:'pass',kind:'pass'}]}),[first,other]);
  assert.deepEqual(nativeDuelCardChoices({kind:14,actions:[first,second]}),[first,second]);
  assert.deepEqual(nativeDuelCardChoices({kind:15,min:1,max:1,actions:[first,other,{id:'cancel',kind:'cancel'}]}),[first,other]);
  const material={...card,location:0x84,value:0},overlay=[{...first,card:material},{...second,card:material},{...other,card:{...material,value:1}}];
  assert.deepEqual(nativeDuelCardChoices({kind:16,actions:overlay}),[overlay[0],overlay[2]],'same-name materials under one host remain separate instances');
});

test("iterative materials distinguish next candidates and prior undo actions without losing either response",()=>{
  const card={player:0,location:4,sequence:0,code:89631139},
    actions=[{id:'next',card,selected:false},{id:'prior',card:{...card,location:2,sequence:1},selected:true},{id:'cancel',kind:'cancel'}],
    prompt={kind:26,min:1,max:1,actions};
  assert.deepEqual(nativeDuelCardChoices(prompt),actions.slice(0,2));
  assert.deepEqual(nativeDuelSelectableActionIds(prompt),['next','prior','cancel']);
  assert.equal(nativeDuelFieldSelectionPrompt(prompt),false,'mixed hand and field materials retain all operations in a popup');
  const items=nativeDuelPickerItems(prompt);
  assert.deepEqual(items.map(item=>({prior:item.prior,selected:item.selected})),[{prior:false,selected:false},{prior:true,selected:true}]);
  assert.equal(prompt.actions.length,3,'presentation never changes the engine response set');
  assert.deepEqual(nativeDuelCardChoices({...prompt,actions:actions.slice(1)}),[actions[1]]);
  assert.equal(nativeDuelFieldSelectionPrompt({...prompt,actions:actions.slice(1)}),false);
});

test("native field selection distinguishes real field cards from overlay hosts, piles and mandatory materials",()=>{
  const card={player:0,location:4,sequence:0,code:1},actions=[{id:'a',card},{id:'b',card:{...card,location:8,sequence:1}},{id:'cancel',kind:'cancel'}];
  for(const kind of [15,20,22,23,26])assert.equal(nativeDuelFieldSelectionPrompt({kind,actions}),true);
  for(const kind of [12,16,21,25])assert.equal(nativeDuelFieldSelectionPrompt({kind,actions}),false);
  for(const location of [1,2,16,32,64,4|0x80,8|0x80])assert.equal(nativeDuelFieldSelectionPrompt({kind:15,actions:[actions[0],{id:'b',card:{...card,location}}]}),false);
  assert.equal(nativeDuelFieldSelectionPrompt({kind:15,actions:[]}),false);
  assert.equal(nativeDuelFieldSelectionPrompt({kind:23,actions,mandatory:[{...card,location:4|0x80}]}),false);
  assert.equal(nativeDuelFieldSelectionPrompt({kind:23,actions,mandatory:[{...card,sequence:2}]}),true);
  assert.deepEqual(nativeDuelCardChoices({kind:12,min:1,max:1,actions:[{id:'yes',kind:'yes',card},{id:'no',kind:'no',card}]}).map(action=>action.id),['yes']);
});

test("field selection completes at native maxima and exact sums, retaining partial confirmation",()=>{
  const card={player:0,location:4,sequence:0,code:1};
  const sum={kind:23,min:1,max:2,target:7,exact:true,mandatory:[{...card,values:[2,4]}],actions:[{id:'three',card,values:[3,0]},{id:'one',card:{...card,sequence:1},values:[1,0]}]};
  assert.equal(nativeDuelFieldSelectionComplete(sum,['three']),true);
  assert.equal(nativeDuelFieldSelectionComplete({...sum,target:6},['three']),false);
  assert.equal(nativeDuelFieldSelectionComplete({...sum,exact:false},['three']),false);
  const tribute={kind:20,min:1,max:2,tribute_min:2,actions:[{id:'one',card,release_value:1},{id:'two',card:{...card,sequence:1},release_value:2}]};
  assert.equal(nativeDuelFieldSelectionComplete(tribute,['two']),false);
  assert.equal(nativeDuelFieldSelectionComplete(tribute,['one','two']),true);
  for(const kind of [15,26])assert.equal(nativeDuelFieldSelectionComplete({kind,min:1,max:1,actions:tribute.actions},['one']),true);
  assert.equal(nativeDuelFieldSelectionComplete({...tribute,tribute_min:3},['one']),false,'maximum never bypasses native value validation');
  const counter={kind:22,min:3,max:3,allow_duplicates:true,actions:[{id:'one',card,capacity:1},{id:'two',card:{...card,sequence:1},capacity:2}]};
  assert.equal(nativeDuelFieldSelectionComplete(counter,['one','two','two']),true);
  assert.equal(nativeDuelFieldSelectionComplete(counter,['one','one','two']),false);
});

test("ordinary selected candidates use card edges instead of check badges, while native order, counter and chain numbers remain",()=>{
  const element=tag=>({tag,dataset:{},children:[],classes:new Set(),
    classList:{add(...names){for(const name of names)this.owner.classes.add(name);},contains(name){return this.owner.classes.has(name);}},
    setAttribute(name,value){this[name]=String(value);},appendChild(child){this.children.push(child);},
    querySelector(selector){return this.children.find(child=>selector==='img'?child.tag==='img':selector===':scope > span'?child.tag==='span':child.className===selector.slice(1))||null;}}),
    create=tag=>{const node=element(tag);node.classList.owner=node;return node;},
    card={player:0,location:2,sequence:0,code:89631139,name:'青眼白龙'},
    fixture=()=>{
      const selected=create('button'),other=create('button');
      selected.dataset.actionId='selected';other.dataset.actionId='other';
      for(const button of [selected,other]){button.appendChild(create('img'));button.appendChild(create('span'));}
      const buttons=[selected,other],panel={dataset:{mode:'selection'},ownerDocument:{createElement:create},querySelector:()=>null,
        querySelectorAll:selector=>selector==='[data-action-id]' || selector==='[data-action-id], [data-confirm-card]'?buttons:[]};
      return {selected,other,panel};
    };
  for(const kind of [12,13,15,16,20,23,26]) {
    const {selected,other,panel}=fixture(),
      prompt={kind,min:1,max:1,actions:[{id:'selected',kind:kind===12?'yes':'activate',card},{id:'other',kind:'activate',card:{...card,sequence:1}}]};
    decorateDuelPrompt(panel,prompt,'主要阶段 1',{selectedIds:['selected'],chains:[{number:2,at:card}]});
    assert.equal(selected.dataset.nativeSelected,'true',String(kind));assert.equal(other.dataset.nativeSelected,'false',String(kind));
    assert.equal(selected.querySelector('.native-picker-check'),null,String(kind));
    assert.equal(selected.querySelector('.native-picker-order'),null,'ordinary choices do not invent a numeric marker');
    assert.equal(selected.querySelector('.native-picker-chain').textContent,'2','an active chain number remains independent of choosing its next response');
  }
  for(const [kind,options,selectedIds] of [[21,{ordered:true},['other','selected']],[22,{allow_duplicates:true},['selected','selected']]]) {
    const {selected,panel}=fixture(),prompt={kind,min:1,max:2,...options,actions:[{id:'selected',card},{id:'other',card:{...card,sequence:1}}]};
    decorateDuelPrompt(panel,prompt,'主要阶段 1',{selectedIds});
    assert.equal(selected.dataset.nativeSelected,'true');assert.equal(selected.querySelector('.native-picker-check'),null);
    assert.equal(selected.querySelector('.native-picker-order').textContent,'2','the original order or removed-counter count is retained');
  }
});

test("FieldSelect keeps the native fixed icon controls independent of a hidden popup tab",()=>{
  const f=fixture({height:803,naturalHeight:220});f.panel.querySelector=selector=>selector==='[data-submit-actions]'?{}:null;
  const layout=layoutDuelPopup(f.panel,f.host,{mode:'field-select'});
  assertFits(layout);assert.equal(layout.nativeWidth,796);assert.equal(layout.height,129*layout.popupScale);assert.equal(f.panel.style.maxHeight,'129px');
  assert.equal(layout.left,(1280-796*layout.popupScale)/2);
  assert.equal(layout.top,(803-1080*layout.popupScale)/2+412*layout.popupScale);
});

test("card picker bands follow consecutive native controller/location groups and current public status",()=>{
  const card={code:1,player:0,location:16,sequence:0,type:1|0x1000,level:3,position:1},
    actions=[{id:'a',card},{id:'b',card:{...card,sequence:1}},{id:'c',card:{...card,player:1,location:4,sequence:0,type:1|0x800000,level:4}}];
  const items=nativeDuelPickerItems({kind:15,min:0,max:3,actions,ordered:true},{selectedIds:['c','a'],player:0,
    cardState:ref=>ref.code===1&&ref.player===1?{...ref,rank:6,position:8}:null,
    chains:[{number:2,at:actions[2].card}]});
  assert.deepEqual(items.map(item=>[item.groupStart,item.groupEnd,item.locationIcon]),[[true,false,'locationGrave'],[false,true,'locationGrave'],[true,true,'locationOpField']]);
  assert.equal(items[0].order,2);assert.equal(items[0].tuner,true);assert.equal(items[0].level,3);
  assert.equal(items[2].order,1);assert.equal(items[2].levelIcon,'typeRank');assert.equal(items[2].level,6);
  assert.equal(items[2].faceDown,true);assert.equal(items[2].chainNumber,2);
});

test("picker overlay, face-down, pendulum and link status retain their native distinct meanings",()=>{
  const card={code:7,player:1,location:4|128,sequence:0,type:1|0x4000000|0x1000000,level:2,lscale:4},
    items=nativeDuelPickerItems({kind:31,actions:[{id:'a',card}]},{player:1,cardState:()=>({...card,code:99,link:6,position:8})});
  assert.equal(items[0].locationIcon,'locationOverlay');assert.equal(items[0].opponent,false);
  assert.equal(items[0].levelIcon,'typeLink');assert.equal(items[0].level,2);assert.equal(items[0].pendulum,true);assert.equal(items[0].scale,4);
  assert.equal(items[0].faceDown,false,'a card without a position does not invent a face-down status from another instance');
});

test("exact sum candidates retain only real completions with selected and mandatory alternative values",()=>{
  const prompt={kind:23,min:1,max:2,target:9,exact:true,mandatory:[{values:[2,4]}],actions:[
    {id:'a',values:[1,3]},{id:'b',values:[4,0]},{id:'c',values:[2,6]},{id:'dead',values:[12,0]},{id:'cancel',kind:'cancel'},
  ]};
  assert.deepEqual(nativeDuelSelectableActionIds(prompt),['a','b','c','cancel']);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['b']),['a','b','cancel']);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['a','b']),['a','b','cancel']);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['dead']),['dead','cancel']);
  assert.deepEqual(nativeDuelSelectableActionIds({...prompt,exact:false},['b']),prompt.actions.map(action=>action.id));
  assert.deepEqual(nativeDuelSelectableActionIds({...prompt,target:8,min:3,max:3,actions:[{id:'a',values:[2,0]},{id:'b',values:[2,0]}]}),[]);
});

test("sum reachability respects count limits, zero packed alternatives and fixed 32-bit values",()=>{
  const prompt={kind:23,min:2,max:2,target:7,exact:true,actions:[{id:'a',values:[0,4]},{id:'b',card:{values:[3,0]}},{id:'c',values:[7,0]}]};
  assert.deepEqual(nativeDuelSelectableActionIds(prompt),['a','b']);
  assert.deepEqual(nativeDuelSelectableActionIds(prompt,['a']),['a','b']);
  assert.deepEqual(nativeDuelSelectableActionIds({...prompt,target:4000000000,actions:[{id:'a',values:[2000000000,0]},{id:'b',values:[2000000000,0]},{id:'c',values:[2000000001,0]}]}),[],'the core interprets the wire target as signed int32');
  assert.deepEqual(nativeDuelSelectableActionIds({...prompt,target:2000000000,actions:[{id:'a',values:[1000000000,0]},{id:'b',values:[1000000000,0]},{id:'c',values:[1000000001,0]}]}),['a','b']);
  assert.deepEqual(nativeDuelSelectableActionIds({...prompt,target:8,actions:[{id:'a',values:[2,4]},{id:'b',values:[3,5]}]}),[]);
  const full={kind:23,min:80,max:80,target:320,exact:true,actions:Array.from({length:80},(_,id)=>({id,values:[4,0]}))};
  assert.deepEqual(nativeDuelSelectableActionIds(full),[],'80 materials cannot fit the native 64-byte response');
  assert.deepEqual(nativeDuelSelectableActionIds({...full,min:63,max:63,target:252}),full.actions.map(action=>action.id),'all 80 candidates can join a legal 63-material response');
});


test("FieldView of a position popup becomes only a 48x36 bottom tab",()=>{
  const f=fixture({width:2560,height:1606,cssWidth:2056,cssHeight:1290,dpr:2});f.panel.querySelector=()=>null;f.panel.querySelectorAll=()=>[];
  const prompt={kind:19,actions:[{id:'attack',position:1,card:{code:1}},{id:'defense',position:4,card:{code:1}}]};
  f.panel.dataset.mode='choice';const visible=layoutDuelPopup(f.panel,f.host,{mode:'choice',prompt});assert.equal(visible.nativeWidth,400);assert.equal(f.panel.dataset.nativePrompt,'position');
  f.panel.dataset.mode='field';const hidden=layoutDuelPopup(f.panel,f.host,{mode:'field',prompt});assert.equal(hidden.nativeWidth,48);assert.equal(hidden.height,36*hidden.popupScale);assert.equal(f.panel.dataset.nativePrompt,'');assert.equal(hidden.bottom,hidden.viewport.height-hidden.popupScale);
});

test("current chain targets mark picker cards and disappear at native CHAIN_END",()=>{
  const ref={player:0,location:4,sequence:2},events=[{id:3,type:'targets',targets:[ref]},{id:4,type:'chain_end'},{id:6,type:'targets',targets:[ref]}],card={...ref,code:1};
  assert.deepEqual(nativeDuelTargetRefs(events),[ref]);const prompt={kind:16,actions:[{id:'effect',card}]};
  assert.equal(nativeDuelPickerItems(prompt,{targets:nativeDuelTargetRefs(events)})[0].target,true);
  assert.equal(nativeDuelPickerItems(prompt,{targets:nativeDuelTargetRefs([...events,{id:7,type:'chain_end'}])})[0].target,false);
});

test("the native current phase closes locally while legal phase responses survive and hand shuffle stays absent",()=>{
  const element=tag=>({tag,dataset:{},disabled:false,children:[],classList:{add(){}},
    querySelector(selector){return this.children.find(child=>selector==='span'?child.tag==='span':child.className===selector.slice(1))||null;},
    replaceChildren(...children){this.children=children;},remove(){this.removed=true;}}),
    battle=element('button'),end=element('button'),shuffle=element('button');
  battle.dataset.actionId='battle';end.dataset.actionId='end';shuffle.dataset.actionId='shuffle';
  const list={children:[battle,end,shuffle],appendChild(button){if(!this.children.includes(button))this.children.push(button);},
    querySelector(selector){const match=selector.match(/data-phase="([^"]+)"/);return match?this.children.find(button=>!button.removed && button.dataset.phase===match[1]):null;}},
    title=element('h3'),close=element('button'),panel={dataset:{mode:'context'},ownerDocument:{createElement:element},
      querySelectorAll:selector=>selector==='[data-action-id]'?list.children.filter(button=>!button.removed && button.dataset.actionId):[],
      querySelector:selector=>selector==='h3'?title:selector==='.prompt-actions'?list:selector==='[data-close-duel-actions]'?close:null,appendChild(){}},
    prompt={kind:11,actions:[{id:'battle',kind:'phase',label:'进入战斗阶段'},{id:'end',kind:'end',label:'结束回合'},{id:'shuffle',kind:'shuffle',label:'重新排列手牌'}]};
  decorateDuelPrompt(panel,prompt,'主要阶段 1');
  const current=list.children.find(button=>button.dataset.phase==='main1'),unavailable=list.children.find(button=>button.dataset.phase==='main2');
  assert.equal(current.disabled,false);assert.equal(current.dataset.closeDuelPhase,'true');assert.equal(current.dataset.actionId,undefined);
  assert.equal(unavailable.disabled,true);assert.equal(battle.dataset.actionId,'battle');assert.equal(battle.disabled,false);
  assert.equal(shuffle.removed,true);assert.equal(close.textContent,'取消');
  decorateDuelPrompt(panel,prompt,'战斗阶段');
  assert.equal(current.disabled,true);assert.equal(current.dataset.closeDuelPhase,undefined);
  assert.equal(battle.dataset.closeDuelPhase,'true');assert.equal(battle.disabled,false);
});

test("native rule-window closure is an inert 100 ms snapshot without live response hooks",()=>{
  const f=fixture({width:1920,height:1080,naturalHeight:220});f.panel.dataset.mode='choice';f.panel.dataset.nativePrompt='yes-no';
  const layout=layoutDuelPopup(f.panel,f.host,{mode:'choice'}),controls=[{disabled:false,style:{},removeAttribute(name){(this.removed||=[]).push(name);}}],
    snapshots=[],animations=[];
  f.panel.parentElement={appendChild(snapshot){snapshots.push(snapshot);}};f.panel.animate=()=>{};
  f.panel.cloneNode=()=>({dataset:{},style:{},querySelector:()=>null,querySelectorAll:()=>controls,
    setAttribute(name,value){this[name]=value;},remove(){this.removed=true;},
    animate(frames,options){const motion={frames,options};animations.push(motion);return motion;}});
  assert.equal(animateDuelPopupClose(f.panel),true);
  assert.equal(snapshots[0].inert,true);assert.equal(snapshots[0].style.pointerEvents,'none');assert.equal(snapshots[0]['aria-hidden'],'true');
  assert.equal(controls[0].disabled,true);assert.equal(controls[0].tabIndex,-1);assert.ok(controls[0].removed.includes('data-action-id'));assert.ok(controls[0].removed.includes('data-submit-actions'));
  assert.equal(animations[0].options.duration,100);assert.equal(animations[0].frames[1].translate,`0 ${1080-layout.top+65*layout.popupScale}px`);
  animations[0].onfinish();assert.equal(snapshots[0].removed,true);
  animateDuelPopupClose(f.panel);animations[1].oncancel();assert.equal(snapshots[1].removed,true);
  f.panel.cloneNode=()=>({dataset:{},style:{},querySelectorAll:()=>[],setAttribute(){},remove(){this.removed=true;},animate(){throw new Error('animation unavailable');}});
  assert.equal(animateDuelPopupClose(f.panel),true);assert.equal(snapshots[2].removed,true,'failed visual animation cannot leave a snapshot or block closure');
  f.panel.dataset.nativePrompt='';f.panel.dataset.mode='field-select';assert.equal(animateDuelPopupClose(f.panel),false);
});
