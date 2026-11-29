/** Current application ai regressions using the shared DOM/VM fixtures. */
import test from "node:test";
import {assert, aiClient, deferred, copy, opening, localConfig, harness, humanDuel, nativeCard, flushMicrotasks} from "./helpers/client-harness.mjs";

for (const api of ["responses", "chat_completions"]) {
  test(`${api}: browser key appears only in the direct model Authorization header`, async () => {
    const config = { ...localConfig(), api },
      state = { ...opening(), ai_persona: "友好" },
      calls = [];
    const result = await aiClient.requestDecision(
      config,
      state,
      undefined,
      async (url, options) => {
        calls.push({ url, options });
        return {
          ok: true,
          json: async () => ({
            output_text: '{"action_ids":["legal"],"reason":"召唤"}',
          }),
        };
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).hostname, "model-a.invalid");
    assert.ok(new URL(calls[0].url).pathname.startsWith("/v1/"));
    assert.equal(
      calls[0].options.headers.Authorization,
      "Bearer private-key-A",
    );
    assert.equal(calls[0].options.credentials, "omit");
    assert.equal(calls[0].options.redirect, "error");
    assert.equal(calls[0].options.referrerPolicy, "no-referrer");
    assert.ok(!calls[0].options.body.includes(config.sk));
    assert.ok(!calls[0].options.body.includes(config.base_url));
    assert.deepEqual(result.action_ids, ["legal"]);
  });
}

test("CORS failure pauses the browser AI without invoking the server model route", async () => {
  const h = harness(),
    calls = [];
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig()));
  h.override("api", async (path) => {
    calls.push(path);
    return { ...copy(h.S.duel), ai_profile_id: "default" };
  });
  h.context.requestDecision = (config, state, signal) =>
    aiClient.requestDecision(config, state, signal, async () => {
      throw new TypeError("CORS denied");
    });
  await h.driveAI();
  assert.deepEqual(calls, ["/api/duels/room-A/ai-context"]);
  assert.match(h.S.aiError, /CORS/);
  assert.equal(h.S.duel.revision, 1);
});

test("browser AI submits mapped desktop decisions while preserving the configured long timeout", async () => {
  const h = harness(), apiCalls = [], modelCalls = [], entered = deferred(), reply = deferred();
  h.storage.set("ygo.A.ai.default", JSON.stringify({...localConfig(), timeout: 600}));
  h.override("api", async (path, method, body) => {
    apiCalls.push({path, method, body});
    if (!path.endsWith("/ai-context")) return {...copy(h.S.duel), revision: 2, prompt: null};
    return {...copy(h.S.duel), ai_profile_id: "default", ai_decision: {
      version: 1, instructions: "Same desktop decision instructions",
      input: {card_texts: {}, state: {turn: 1}, kind: "主要阶段", prompt: {choices: [{index: 0, action: "召唤"}]}},
      schema: {type: "object", properties: {choice: {type: "integer", enum: [0]}}, required: ["choice"], additionalProperties: false},
      output_key: "choice", action_ids: ["legal"], cancel_action_ids: [],
    }};
  });
  h.context.requestDecision = (config, state, signal) => aiClient.requestDecision(config, state, signal, async (url, options) => {
    modelCalls.push({url, options}); entered.resolve();return reply.promise;
  });
  const work = h.driveAI(); await entered.promise;
  assert.equal(h.S.aiBusy, true);
  assert.ok(![...h.timers.values()].some(timer => timer.delay === 90000));
  assert.equal(JSON.parse(modelCalls[0].options.body).instructions, "Same desktop decision instructions");
  reply.resolve({ok: true, json: async () => ({status: "completed", output_text: '{"choice":0}'})});
  await work;
  assert.deepEqual(copy(apiCalls[1]), {path: "/api/duels/room-A/respond", method: "POST", body: {prompt_id: "p1", action_ids: ["legal"]}});
  assert.ok(!JSON.stringify(apiCalls).includes("private-key-A"));
  assert.equal(h.S.aiBusy, false);
});

test("missing browser credentials never falls back to the server route", async () => {
  const h = harness(),
    calls = [];
  h.override("api", async (path) => {
    calls.push(path);
    return { ...copy(h.S.duel), ai_profile_id: "default" };
  });
  await h.driveAI();
  assert.deepEqual(calls, ["/api/duels/room-A/ai-context"]);
  assert.match(h.S.aiError, /本地配置不可用/);
});

test("a model is never asked to decide an AI context belonging to another native prompt", async () => {
  const h = harness(), calls = [];
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig()));
  h.override("api", async path => {calls.push(path);return {...copy(h.S.duel), prompt: {...copy(h.S.duel.prompt), id: "newer-prompt"}};});
  h.context.requestDecision = () => {throw new Error("must not request a superseded context");};
  await h.driveAI();
  assert.deepEqual(calls, ["/api/duels/room-A/ai-context"]);
  assert.equal(h.S.aiBusy, false);
  assert.equal(h.S.aiError, null);
});

test("stopped model request cannot submit an old action or clear a new room busy state", async () => {
  const h = harness(),
    reply = deferred(),
    entered = deferred(),
    calls = [];
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig()));
  h.override("api", async (path) => {
    calls.push(path);
    return { ...copy(h.S.duel), ai_profile_id: "default" };
  });
  h.context.requestDecision = () => {
    entered.resolve();
    return reply.promise;
  };
  const work = h.driveAI();
  await entered.promise;
  h.switchAccount("B", opening("room-B", "B"));
  h.S.aiBusy = true;
  h.S.aiNote = "B current note";
  reply.resolve({ action_ids: ["legal"], reason: "A old note" });
  await work;
  assert.deepEqual(calls, ["/api/duels/room-A/ai-context"]);
  assert.equal(h.S.aiBusy, true);
  assert.equal(h.S.aiNote, "B current note");
});

test("pausing a pending browser model prevents its decision from being submitted", async () => {
  const h = harness(),
    reply = deferred(),
    entered = deferred(),
    calls = [];
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig()));
  h.override("api", async (path) => {
    calls.push(path);
    return { ...copy(h.S.duel), ai_profile_id: "default" };
  });
  h.context.requestDecision = () => {
    entered.resolve();
    return reply.promise;
  };
  const work = h.driveAI();
  await entered.promise;
  h.S.aiPaused = true;
  reply.resolve({ action_ids: ["legal"], reason: "Old request" });
  await work;
  assert.deepEqual(calls, ["/api/duels/room-A/ai-context"]);
  assert.equal(h.S.aiBusy, false);
  assert.equal(h.S.aiError, null);
});

test("pausing AI releases manual controls even if a model ignores cancellation", async () => {
  const h=harness(),reply=deferred(),entered=deferred(),calls=[];
  h.storage.set("ygo.A.ai.default",JSON.stringify(localConfig()));
  h.override("api",async path=>{calls.push(path);return {...copy(h.S.duel),ai_profile_id:"default"};});
  h.context.requestDecision=()=>{entered.resolve();return reply.promise;};
  const work=h.driveAI();await entered.promise;
  await h.setDuelAIPaused(true);
  assert.equal(h.S.aiBusy,false);assert.equal(h.S.aiPaused,true);
  reply.resolve({action_ids:["legal"],reason:"已取消的动作"});await work;
  assert.deepEqual(calls,["/api/duels/room-A/ai-context"]);
  assert.equal(h.S.aiError,null);assert.equal(h.S.aiNote,"");
});

test("AI twin routing selects the current player profile credentials instead of the globally selected profile", async () => {
  const h = harness(),
    modelCalls = [],
    apiCalls = [];
  h.S.profileId = "twin-A";
  h.S.duel.ai_profiles = { "ai-A": "twin-B" };
  h.storage.set("ygo.A.ai.twin-A", JSON.stringify(localConfig("twin-A")));
  h.storage.set("ygo.A.ai.twin-B", JSON.stringify(localConfig("twin-B")));
  h.override("api", async (path, method, body) => {
    apiCalls.push({ path, method, body });
    return path.endsWith("/ai-context")
      ? { ...copy(h.S.duel), ai_profile_id: "twin-B", ai_persona: "B persona" }
      : { ...copy(h.S.duel), revision: 2 };
  });
  h.context.requestDecision = async (config, state) => {
    modelCalls.push({ config, state });
    return { action_ids: ["legal"], reason: "B decision" };
  };
  await h.driveAI();
  assert.equal(modelCalls[0].config.sk, "private-key-twin-B");
  assert.equal(modelCalls[0].state.ai_persona, "B persona");
  assert.ok(!JSON.stringify(apiCalls).includes("private-key"));
  assert.equal(apiCalls[1].path, "/api/duels/room-A/respond");
  assert.deepEqual(Object.keys(apiCalls[1].body).sort(), [
    "action_ids",
    "prompt_id",
  ]);
});

test("late server AI response cannot overwrite another room notes", async () => {
  const h = harness(),
    reply = deferred();
  h.S.duel = opening("room-A", "A", "server");
  h.override("api", () => reply.promise);
  const work = h.driveAI();
  h.switchAccount("B", opening("room-B", "B"));
  h.S.aiBusy = true;
  h.S.aiNote = "B current note";
  reply.resolve({ ...opening(), ai_note: "A private old decision" });
  await work;
  assert.equal(h.S.aiNote, "B current note");
  assert.equal(h.S.aiBusy, true);
  assert.equal(h.S.duel.id, "room-B");
});

test("a superseded AI context is aborted and cannot block the next native prompt", async () => {
  const h=harness(),oldContext=deferred(),newDecision=deferred(),entered=deferred(),signals=[];
  h.storage.set("ygo.A.ai.default",JSON.stringify(localConfig()));
  h.override("api",async(path,method,body,options)=>{
    if(path.endsWith("/ai-context")) {
      signals.push(options.signal);
      return signals.length===1?oldContext.promise:{...copy(h.S.duel),ai_profile_id:"default"};
    }
    return {...copy(h.S.duel),revision:3,prompt:null};
  });
  h.context.requestDecision=()=>{entered.resolve();return newDecision.promise;};
  const oldWork=h.driveAI();
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:"p2"}});
  assert.equal(signals[0].aborted,true);assert.equal(h.S.aiBusy,false);
  const newWork=h.driveAI();await entered.promise;
  h.S.aiNote="当前决策";
  oldContext.reject(new Error("过期上下文错误"));await oldWork;
  assert.equal(h.S.aiBusy,true);assert.equal(h.S.aiNote,"当前决策");assert.equal(h.S.aiError,null);
  newDecision.resolve({action_ids:["legal"],reason:"新提示决策"});await newWork;
  assert.equal(h.S.aiBusy,false);assert.equal(h.S.aiNote,"新提示决策");
});

test("a late model failure cannot pause or unlock another request in the same room", async () => {
  const h=harness(),replies=[deferred(),deferred()],entered=[deferred(),deferred()],signals=[];
  h.storage.set("ygo.A.ai.default",JSON.stringify(localConfig()));
  h.override("api",async(path)=>path.endsWith("/ai-context")?{...copy(h.S.duel),ai_profile_id:"default"}:{...copy(h.S.duel),revision:3,prompt:null});
  h.context.requestDecision=(config,state,signal)=>{const index=signals.length;signals.push(signal);entered[index].resolve();return replies[index].promise;};
  const oldWork=h.driveAI();await entered[0].promise;
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:"p2"}});
  assert.equal(signals[0].aborted,true);
  const newWork=h.driveAI();await entered[1].promise;
  replies[0].reject(new Error("过期模型错误"));await oldWork;
  assert.equal(h.S.aiError,null);assert.equal(h.S.aiBusy,true);assert.equal(signals[1].aborted,false);
  replies[1].resolve({action_ids:["legal"],reason:"新提示决策"});await newWork;
  assert.equal(h.S.aiError,null);assert.equal(h.S.aiBusy,false);
});

test("AI watch keeps one decision panel across prompts and presentation gaps", () => {
  const h=harness(),panel=h.node("#action-panel");let writes=0,html="",presenting=false;
  Object.defineProperty(panel,"innerHTML",{get:()=>html,set:value=>{html=value;writes++;}});
  h.override("duelPresentationBusy",()=>presenting);
  h.S.duel.mode="ai-vs-ai";h.S.duel.players[0].ai=true;
  h.S.duel.ai_routes.A="server";h.S.duel.prompt.player="A";
  h.updateActionPanel();assert.equal(writes,1);assert.equal(panel.hidden,false);
  h.S.aiBusy=true;h.S.aiNote="等待当前效果处理";presenting=true;
  h.S.duel.prompt={...h.S.duel.prompt,id:"p2",kind:19,player:"A"};
  h.S.aiNotePlayer="A";h.S.aiNotePromptId="p2";
  h.updateActionPanel();assert.equal(writes,1);assert.equal(panel.hidden,false);
  assert.equal(panel.dataset.mode,"ai");assert.equal(panel.dataset.nativePrompt,"");
  assert.equal(h.node("[data-ai-running-note]").textContent,"等待当前效果处理");
  h.S.duel.prompt=null;h.updateActionPanel();assert.equal(writes,2);assert.equal(panel.hidden,true);
  assert.doesNotMatch(html,/data-ai-pause|服务器模型|正在对战/);
  h.S.aiPaused=true;h.updateActionPanel();assert.equal(panel.hidden,true);assert.doesNotMatch(html,/AI 决策/);
});

test("AI watch reuse does not duplicate pause handlers or consume manual card confirmations", async () => {
  const h=harness(),calls=[];let paused=null;
  h.S.duel.mode="ai-vs-ai";h.S.duel.players[0].ai=true;h.S.duel.prompt.player="A";
  h.override("setDuelAIPaused",async value=>{calls.push(value);paused=value;});
  h.updateActionPanel();h.updateActionPanel();h.updateActionPanel();
  await h.node("[data-ai-pause]").click();await flushMicrotasks();
  assert.deepEqual(calls,[true]);assert.equal(paused,true);
  h.S.duelConfirmEvent={cards:[{card:{code:89631139,name:"青眼白龙"}}]};
  h.updateActionPanel();assert.equal(h.node("#action-panel").dataset.mode,"selection");
  assert.match(h.node("#action-panel").innerHTML,/data-finish-confirmation/);
});

test("player versus AI deck selection keeps complete profile metadata without browser credentials", async () => {
  const h = harness(),
    calls = [];
  h.S.battleMode = "player-ai";
  h.S.battleProfileA = "default";
  h.S.profiles[0].appearance = { face: "1010001" };
  h.S.decks = [
    { id: "new-deck", name: "青眼", main: [89631139], extra: [], side: [] },
  ];
  const button = h.node("battle-deck-B"),
    item = h.node("selected-deck");
  button.dataset.battleDeck = "b";
  item.dataset.deckDetail = "new-deck";
  h.queryLists.set("[data-battle-deck]", [button]);
  h.queryLists.set("#modal-root [data-deck-detail]", [item]);
  h.storage.set("ygo.A.ai.default", JSON.stringify(localConfig()));
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body });
    return { id: "default" };
  });
  h.override("loadUserData", async () => {});
  h.bindMacPage();
  await button.click();
  await item.click();
  assert.equal(calls.length, 1);
  assert.deepEqual(copy(calls[0]), {
    path: "/api/profiles/default",
    method: "PUT",
    body: {
      name: "A profile",
      persona: "A persona",
      avatar: "hero",
      appearance: { face: "1010001" },
      deck_id: "new-deck",
    },
  });
  assert.doesNotMatch(JSON.stringify(calls), /private-key|model-A.invalid/);
});

test("keyboard card activation remains a selection until confirmation and double clicks cannot cross native prompts",async()=>{
  const h=harness(),calls=[];
  const prompt={kind:15,min:1,max:1,actions:[0,1].map(i=>({id:`pick-${i}`,label:`候选 ${i}`,card:nativeCard(0,1,i)}))};
  humanDuel(h,prompt);h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:3,prompt:null};});
  h.chooseDuelAction('pick-0',{clickedAt:1000,source:'keyboard'});h.chooseDuelAction('pick-0',{clickedAt:1050,source:'keyboard'});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('pick-0',{clickedAt:1100});
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'new-prompt'}});
  h.chooseDuelAction('pick-0',{clickedAt:1150});
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['pick-0']);
});

test("opened material pickers retain exact sums, overflow sums and counters until explicit confirmation",async()=>{
  const h=harness(),calls=[];
  h.override('updateActionPanel',h.updateActionPanel);
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};});
  const activate=async prompt=>{humanDuel(h);h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),...prompt}});assert.equal(h.S.fieldView,true);h.bindDuelActions();await h.node('[data-view-candidates]').click();assert.equal(h.S.fieldView,false);assert.match(h.actionPanel(),/class="prompt-actions"/);};
  const actions=[{id:'four',label:'值4',values:[4,0],card:nativeCard(0,4,0)},{id:'three',label:'值3',values:[3,0],card:nativeCard(0,4,1)}];
  await activate({id:'exact',kind:23,min:1,max:2,target:7,exact:true,actions});
  await h.chooseDuelAction('four');assert.equal(calls.length,0);await h.chooseDuelAction('three');assert.equal(calls.length,0);
  assert.deepEqual(copy(h.S.choices),['four','three']);assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);
  await h.confirmDuelActions();assert.deepEqual(calls.at(-1),{prompt_id:'exact',action_ids:['four','three']});
  await activate({id:'overflow',kind:23,min:0,max:2,target:5,exact:false,actions});
  h.bindDuelActions();await h.node('[data-view-field]').click();assert.equal(h.S.popupFieldHidden,true);
  for(const action of actions)await h.selectSceneCard(action.card,{player:0,zone:'monster',location:4,sequence:action.card.sequence});
  assert.deepEqual(copy(h.S.choices),['four','three']);assert.equal(calls.length,1);assert.match(h.actionPanel(),/data-return-selection/);
  await h.node('[data-return-selection]').click();assert.equal(h.S.popupFieldHidden,false);assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);
  await h.confirmDuelActions();assert.deepEqual(calls.at(-1),{prompt_id:'overflow',action_ids:['four','three']});
  await activate({id:'counter',kind:22,min:3,max:3,allow_duplicates:true,actions:[{id:'one',label:'一个',capacity:1,card:nativeCard(0,4,0)},{id:'two',label:'两个',capacity:2,card:nativeCard(0,4,1)}]});
  await h.chooseDuelAction('one');await h.chooseDuelAction('one');assert.deepEqual(copy(h.S.choices),['one']);assert.equal(calls.length,2);
  await h.chooseDuelAction('two');assert.equal(calls.length,2);await h.chooseDuelAction('two');assert.equal(calls.length,2);
  assert.deepEqual(copy(h.S.choices),['one','two','two']);assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);
  await h.confirmDuelActions();assert.deepEqual(calls.at(-1),{prompt_id:'counter',action_ids:['one','two','two']});
});

test("native field controls keep server AI pause and retry available while candidate review remains optional",async()=>{
  const h=harness(),controls=[],responses=[];humanDuel(h);h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};h.S.duel.ai_status={autoplay:true,paused:false};
  h.S.theme='classic';
  h.override('updateActionPanel',h.updateActionPanel);
  h.override('api',async(path,method,body)=>{
    if(path.endsWith('/ai-control')){controls.push(copy(body));return {...copy(h.S.duel),revision:h.S.duel.revision+1,ai_status:{autoplay:true,paused:body.paused}};}
    responses.push(copy(body));return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  h.applyState({...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'ai-field',kind:15,actions:[0,1].map(i=>({id:`pick-${i}`,card:nativeCard(0,4,i)}))}});
  assert.equal(h.S.fieldView,true);assert.match(h.actionPanel(),/AI 决策/);assert.match(h.actionPanel(),/data-ai-pause/);h.updateActionPanel();assert.equal(h.node('#action-panel').dataset.mode,'ai');
  await h.setDuelAIPaused(true);assert.deepEqual(controls,[{paused:true}]);assert.equal(h.node('#action-panel').dataset.mode,'field-select');
  assert.equal(h.node('#native-prompt-hint').hidden,false,'native field selection retains its instruction above the board');
  assert.match(h.actionPanel(),/data-view-candidates/);assert.match(h.actionPanel(),/data-ai-pause>继续 AI/);
  assert.doesNotMatch(h.actionPanel(),/data-action-id="pick-/);
  h.S.aiPaused=false;h.S.aiError='测试错误';assert.match(h.actionPanel(),/data-ai-retry>重试/);assert.match(h.actionPanel(),/测试错误/);
  h.S.aiPaused=true;h.S.aiError=null;h.bindDuelActions();await h.node('[data-view-candidates]').click();assert.equal(h.S.fieldView,false);
  for(const action of h.S.duel.prompt.actions)assert.match(h.actionPanel(),new RegExp(`data-action-id="${action.id}"`));
  await h.node('[data-view-field]').click();assert.equal(h.S.popupFieldHidden,true);
  assert.equal(h.node('#native-prompt-hint').hidden,false,'folding the picker restores the field instruction');
  const action=h.S.duel.prompt.actions[0];await h.selectSceneCard(action.card,{player:0,zone:'monster',location:4,sequence:0});
  assert.deepEqual(copy(h.S.choices),['pick-0']);assert.equal(responses.length,0);
  await h.node('[data-return-selection]').click();assert.match(h.actionPanel(),/data-ai-pause>继续 AI/);assert.match(h.actionPanel(),/data-submit-actions\s*>确认/);
  await h.confirmDuelActions();assert.deepEqual(responses,[{prompt_id:'ai-field',action_ids:['pick-0'],revision:3}]);
});

test("exact-sum candidate filtering preserves cancel and selected invalid materials remain removable",async()=>{
  const h=harness(),calls=[];humanDuel(h,{kind:23,min:1,max:1,target:6,exact:true,cancelable:true,actions:[{id:'invalid',values:[7,0],card:nativeCard()},{id:'cancel',kind:'cancel',label:'取消'}]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.S.choices=['invalid'];assert.doesNotMatch(h.actionPanel(),/data-action-id="invalid"[^>]*disabled/);h.chooseDuelAction('invalid');assert.deepEqual(copy(h.S.choices),[]);assert.match(h.actionPanel(),/data-action-id="invalid"[^>]*disabled/);
  await h.chooseDuelAction('cancel');assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['cancel']}]);
});

test("even a one-element ordered place prompt waits for its visible confirmation control", async () => {
  const h = harness(),
    calls = [];
  humanDuel(h, {
    kind: 18,
    ordered: true,
    min: 1,
    max: 1,
    actions: [
      {
        id: "ordered-place",
        player: 0,
        location: 4,
        sequence: 0,
        label: "放置",
      },
    ],
  });
  h.override("api", async (path, method, body) => {
    calls.push(copy(body));
    return { ...copy(h.S.duel), revision: 2, prompt: null };
  });
  h.selectSceneZone({ player: 0, location: 4, sequence: 0, zone: "monster" });
  await flushMicrotasks();
  assert.equal(calls.length, 0);
  assert.deepEqual(copy(h.S.choices), ["ordered-place"]);
  assert.match(h.actionPanel(), /data-submit-actions[^>]*>确认</);
  h.bindDuelActions();
  await h.node("[data-submit-actions]").click();
  assert.equal(calls.length, 1);
});

test("processing blocks repeat actions and a failed response releases the current room lock", async () => {
  const h = harness(),
    reply = deferred(),
    calls = [];
  humanDuel(h, {
    actions: [
      { id: "once", label: "发动" },
      { id: "other", label: "其他操作" },
    ],
  });
  h.override("api", (path, method, body) => {
    calls.push(copy(body));
    return reply.promise;
  });
  const work = h.chooseDuelAction("once");
  assert.equal(h.S.actionSubmitting, true);
  await h.chooseDuelAction("other");
  assert.equal(calls.length, 1);
  assert.match(h.actionPanel(), /正在处理/);
  reply.reject(new Error("响应暂不可用"));
  await work;
  assert.equal(h.S.actionSubmitting, false);
  assert.equal(h.messages.at(-1), "响应暂不可用");
  assert.doesNotMatch(h.actionPanel(), /data-action-id="once"[^>]*disabled/);
});

test("a changed prompt clears choices and card popup context while a poll of the same prompt retains them", () => {
  const h = harness();
  humanDuel(h, {
    kind: 15,
    min: 1,
    max: 2,
    actions: [{ id: "pick", card: nativeCard() }],
  });
  Object.assign(h.S, {
    choices: ["pick"],
    contextActions: ["pick"],
    contextRef: nativeCard(),
    contextAnchor: { x: 500, y: 620 },
    actionOpen: true,
  });
  h.applyState({ ...copy(h.S.duel), revision: 2 });
  assert.deepEqual(copy(h.S.choices), ["pick"]);
  assert.equal(h.S.actionOpen, true);
  h.applyState({
    ...copy(h.S.duel),
    revision: 3,
    prompt: { ...h.S.duel.prompt, id: "next-prompt" },
  });
  assert.deepEqual(copy(h.S.choices), []);
  assert.equal(h.S.contextActions, null);
  assert.equal(h.S.contextRef, null);
  assert.equal(h.S.contextAnchor, null);
  assert.equal(h.S.actionOpen, false);
});

test("extra-deck and grave actions open contextual candidates while ordinary piles remain inspectable", () => {
  const h = harness(),
    inspected = [],
    card = nativeCard(0, 64, 0);
  humanDuel(h, {
    actions: [
      { id: "extra-summon", kind: "special", label: "特殊召唤额外怪兽", card },
    ],
  });
  h.override("inspectZone", (player, zone) => inspected.push({ player, zone }));
  const ref = {
      player: 0,
      location: 64,
      sequence: 0,
      zone: "extra",
      actions: h.S.duel.prompt.actions,
    },
    ui = { anchorX: 300, anchorY: 630 };
  h.selectSceneZone(ref, ui);
  assert.deepEqual(copy(h.S.contextActions), ["extra-summon"]);
  assert.deepEqual(copy(h.S.contextAnchor), ui);
  assert.equal(inspected.length, 0);
  assert.match(h.actionPanel(), /data-open-context-choice="special"/);
  assert.doesNotMatch(h.actionPanel(), /card-image/);
  h.openDuelContextChoice('special');
  assert.match(h.actionPanel(), /选择怪兽特殊召唤/);
  assert.match(h.actionPanel(), /card-image\/89631139/);
  assert.deepEqual(copy(h.S.choices), ['extra-summon']);
  assert.match(h.actionPanel(), /data-action-id="extra-summon" class="selected"/);
  assert.doesNotMatch(h.actionPanel(), /data-submit-actions disabled/);
  h.selectSceneZone({
    player: 0,
    location: 16,
    sequence: 0,
    zone: "grave",
    actions: [],
  });
  assert.deepEqual(inspected, [{ player: "A", zone: "grave" }]);
  h.S.duel.prompt.controller = "other";
  h.selectSceneZone(ref, ui);
  assert.deepEqual(inspected.at(-1), { player: "A", zone: "extra" });
});

test("native extra pile groups actions, confirms the chosen card and retains the real response", async () => {
  const h=harness(),calls=[],card=nativeCard(0,64,0),other=nativeCard(0,64,1);
  humanDuel(h,{actions:[
    {id:'special-0',kind:'special',label:'特殊召唤甲',card},
    {id:'special-1',kind:'special',label:'特殊召唤乙',card:other},
    {id:'activate-0',kind:'activate',label:'发动甲',card},
  ]});
  h.override('api',async(path,method,body)=>{calls.push(copy(body));return{...copy(h.S.duel),revision:2,prompt:null};});
  h.selectSceneZone({player:0,location:64,zone:'extra',actions:h.S.duel.prompt.actions});
  let html=h.actionPanel();assert.equal((html.match(/data-open-context-choice=/g)||[]).length,2);assert.doesNotMatch(html,/card-image|data-submit-actions/);
  h.openDuelContextChoice('special');html=h.actionPanel();assert.match(html,/special-0/);assert.match(html,/special-1/);assert.doesNotMatch(html,/activate-0/);assert.match(html,/data-submit-actions disabled/);
  await h.chooseDuelAction('activate-0');assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),[]);
  h.chooseDuelAction('special-1',{clickedAt:1000});assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),['special-1']);assert.equal(h.S.duel.prompt.kind,11);assert.match(h.actionPanel(),/data-submit-actions[^>]*>确认</);
  await h.confirmDuelActions();assert.deepEqual(calls,[{prompt_id:'human-p1',action_ids:['special-1']}]);assert.equal(h.S.contextCardKind,null);
});

test("stale scene lists cannot substitute a copy or turn its overlay host into the native material instance", async () => {
  const h = harness(),
    card = nativeCard(0, 4, 1),
    wrongCard = nativeCard(0, 4, 0),
    material = {...card,location:0x84,value:1};
  humanDuel(h, {
    actions: [
      {
        id: "wrong-copy",
        kind: "activate",
        label: "另一张同名卡",
        card: wrongCard,
      },
      {
        id: "correct-copy",
        kind: "activate",
        label: "当前同名卡",
        card: material,
      },
    ],
  });
  await h.selectSceneCard(card, {
    player: 0,
    zone: "monster",
    location: 4,
    sequence: 1,
    actions: [{ id: "wrong-copy" }, { id: "obsolete" }],
  });
  assert.equal(h.S.contextActions,null);assert.deepEqual(copy(h.S.choices),[]);
  await h.selectSceneCard({...material,value:0},{player:0,zone:'monster',location:4,sequence:1});
  assert.equal(h.S.contextActions,null,'another material index is not the response instance');
  await h.selectSceneCard(material,{player:0,zone:'monster',location:4,sequence:1,actions:[{id:'wrong-copy'}]});
  assert.deepEqual(copy(h.S.contextActions), ["correct-copy"]);
  assert.doesNotMatch(h.actionPanel(), /data-action-id="wrong-copy"/);
});

test("autonomous server opponents are not driven by browser AI requests", async () => {
  const h = harness();
  h.S.duel.ai_routes["ai-A"] = "server";
  h.S.duel.ai_status = {
    autoplay: true,
    paused: false,
    running: true,
    route: "server",
  };
  h.override("api", () => {
    throw new Error("The room worker owns this decision");
  });
  await h.driveAI();
  assert.equal(h.S.aiBusy, false);
  assert.equal(h.serverAutoplay(), true);
});

test("own AI manual takeover pauses the room and submits its current revision", async () => {
  const h = harness(),
    calls = [];
  h.S.duel.players[0].ai=true;h.S.duel.prompt.player="A";h.S.duel.ai_routes.A="builtin";
  h.S.duel.ai_routes["ai-A"] = "builtin";
  h.S.duel.ai_status = {
    autoplay: true,
    paused: false,
    running: true,
    route: "builtin",
  };
  h.override("api", async (path, method, body) => {
    calls.push({ path, method, body: copy(body) });
    if (path.endsWith("ai-control"))
      return {
        ...h.S.duel,
        revision: 2,
        ai_status: { ...h.S.duel.ai_status, paused: true, running: false },
      };
    return { ...h.S.duel, revision: 3, prompt: null };
  });
  await h.submitActions(["legal"]);
  assert.equal(calls[0].path, "/api/duels/room-A/ai-control");
  assert.deepEqual(calls[0].body, { paused: true });
  assert.deepEqual(calls[1].body, {
    prompt_id: "p1",
    action_ids: ["legal"],
    revision: 2,
  });
  assert.equal(h.S.aiPaused, true);
});

test("failed room pause restores the last server pause state", async () => {
  const h = harness();
  h.S.duel.ai_status = { autoplay: true, paused: false };
  h.override("api", async () => {
    throw new Error("disconnected");
  });
  await assert.rejects(h.setDuelAIPaused(true), /disconnected/);
  assert.equal(h.S.aiPaused, false);
});

test("field view retains ordered choices until the player returns to selection", async () => {
  const h = harness();
  h.override('updateActionPanel',h.updateActionPanel);
  humanDuel(h, {
    kind: 15,
    min: 1,
    max: 3,
    ordered: true,
    actions: [{ id: "one", card: nativeCard() }],
  });
  h.S.choices = ["one"];
  h.bindDuelActions();
  await h.node("[data-view-field]").dispatch("click");
  assert.equal(h.S.popupFieldHidden, true);
  assert.equal(h.S.fieldView, false);
  assert.match(h.actionPanel(), /data-return-selection/);
  assert.doesNotMatch(h.actionPanel(), /data-submit-actions|已选|重选/);
  await h.node("[data-return-selection]").dispatch("click");
  assert.equal(h.S.popupFieldHidden, false);
  assert.deepEqual(copy(h.S.choices), ["one"]);
  assert.match(h.actionPanel(), /data-submit-actions[^>]*>确认</);
});

test("popup closure never waits before HTTP and failed submission restores the same usable prompt",async()=>{
  const h=harness(),response=deferred(),calls=[],closed=[];humanDuel(h,{kind:13,caption:'选择',title:'是否继续？',actions:[{id:'yes',kind:'yes',label:'是'},{id:'no',kind:'no',label:'否'}]});
  h.node('#action-panel').dataset.nativePrompt='yes-no';
  h.override('animateDuelPopupClose',panel=>{closed.push(panel);return true;});h.override('layoutCurrentDuelPopup',()=>{});h.override('updateActionPanel',h.updateActionPanel);
  h.override('api',(path,method,body)=>{calls.push({path,method,body:copy(body)});return response.promise;});
  const pending=h.submitActions(['yes']);
  assert.equal(calls.length,1,'the engine request starts during the closure animation, without a timer');assert.equal(closed.length,1);
  assert.equal(h.S.actionSubmitting,true);assert.equal(h.node('#action-panel').hidden,true);assert.equal(h.S.duelPopupClosingPrompt,'human-p1');
  await h.chooseDuelAction('no');assert.equal(calls.length,1);
  response.reject(new Error('connection failed'));await assert.rejects(pending,/connection failed/);
  assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duelPopupClosingPrompt,null);assert.equal(h.node('#action-panel').hidden,false);
  assert.equal(h.S.duel.prompt.id,'human-p1');assert.match(h.actionPanel(),/data-action-id="yes"/);
});


test("AI vs AI hides opponent decisions and exposes manual takeover only for its own seat", async () => {
  const h=harness(),calls=[];
  h.S.duel.mode="ai-vs-ai";h.S.duel.players[0].ai=true;
  h.S.duel.ai_status={autoplay:true,paused:false};
  h.override("api",async(path,method,body)=>{calls.push({path,body});return copy(h.S.duel);});
  assert.equal(h.actionPanel(),"");
  assert.doesNotMatch(h.actionPanel(),/data-ai-pause|服务器模型|正在对战/);
  h.S.aiPaused=true;h.chooseDuelAction("legal");await h.submitActions(["legal"]);await h.setDuelAIPaused(true);
  assert.equal(calls.length,0);assert.deepEqual(copy(h.S.choices),[]);
  h.S.aiPaused=false;h.S.duel.prompt.player="A";
  assert.match(h.actionPanel(),/data-ai-pause/);
  await h.setDuelAIPaused(true);assert.equal(calls[0].path,"/api/duels/room-A/ai-control");
});

test("AI vs AI browser model still drives the opponent through the automatic response route", async () => {
  const h=harness(),calls=[];
  h.S.duel.mode="ai-vs-ai";h.S.duel.players[0].ai=true;
  h.storage.set("ygo.A.ai.default",JSON.stringify(localConfig()));
  h.override("api",async(path,method,body)=>{calls.push({path,body:body && copy(body)});return path.endsWith("ai-context")?{...copy(h.S.duel),ai_profile_id:"default"}:{...copy(h.S.duel),revision:2,prompt:null};});
  h.context.requestDecision=async()=>({action_ids:["legal"],reason:"继续效果"});
  await h.driveAI();
  assert.equal(calls[1].body.browser_ai,true);assert.deepEqual(calls[1].body.action_ids,["legal"]);
});


test("CPU human-seat manual actions remain available while computer-seat input stays blocked",async()=>{
  const h=harness(),calls=[];humanDuel(h,{actions:[{id:'legal',kind:'summon',label:'召唤'}]});h.S.duel.mode='cpu';
  h.override('api',async(path)=>{calls.push(path);return {...copy(h.S.duel),revision:2,prompt:null};});
  assert.match(h.actionPanel(),/data-action-id="legal"/);await h.submitActions(['legal']);assert.deepEqual(calls,['/api/duels/room-A/respond']);
});
