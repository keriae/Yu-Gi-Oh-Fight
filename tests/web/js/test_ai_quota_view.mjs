import test from "node:test";
import assert from "node:assert/strict";
import {createAIQuotaViewState,renderAIQuotaView,bindAIQuotaView,formatTokenAmount} from "../../../clients/web/ai-quota-view.js";
const quota = overrides => ({is_admin:false,daily_limit_tokens:50000000,daily_used_tokens:1234567,daily_reserved_tokens:0,daily_remaining_tokens:48765433,balance_tokens:5000000,balance_reserved_tokens:0,reset_at:1794844800,timezone:"Asia/Shanghai",...overrides});
function controls(state, callbacks={}) {
  const listeners=new Map(),scroll={scrollTop:245},admin={open:true},doc={activeElement:null};
  const nodes=new Map();
  const node=(attribute,value="")=>{
    const key=`${attribute}:${value}`;
    if(!nodes.has(key))nodes.set(key,{dataset:{[attribute.replace(/^data-/,"").replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]:value},
      disabled:false,hasAttribute:key=>key===attribute,getAttribute:key=>key===attribute?value:null,
      closest:selector=>selector==="button"?nodes.get(key):null,matches:()=>false,
      focus:()=>{doc.activeElement=nodes.get(key);},setSelectionRange:(start,end)=>{nodes.get(key).selectionStart=start;nodes.get(key).selectionEnd=end;}});
    return nodes.get(key);
  };
  let renders=0;
  const container={ownerDocument:doc,contains:()=>true,querySelector:selector=>selector==="[data-native-settings-scroll]"?scroll:selector===".ai-quota-admin"?admin:null,
    querySelectorAll:selector=>[...nodes.values()].filter(item=>item.hasAttribute(selector.slice(1,-1))),
    addEventListener:(type,callback)=>listeners.set(type,callback),removeEventListener:type=>listeners.delete(type)};
  const dispose=bindAIQuotaView(container,state,{...callbacks,render:()=>{renders++;callbacks.render?.();}});
  return {dispose,scroll,admin,doc,node,renders:()=>renders,
    click:async(attribute,value="")=>{const target=node(attribute,value);target.focus();return await listeners.get("click")({target});},
    input:(field,value)=>{const target=node("data-ai-quota-field",field);target.value=value;target.focus();listeners.get("input")({target});}};
}
test("quota view shows Token units, rollover and a disabled payment placeholder without exposing admin controls",()=>{
  const state=createAIQuotaViewState();state.quota=quota();
  state.codes=[{id:"hidden",hint:"admin-code",tokens:50000000,status:"active"}];state.createdCode={code:"should-not-leak",tokens:50000000};
  const html=renderAIQuotaView(state);
  assert.match(html,/每天 50M Token/);assert.match(html,/兑换额度长期保留/);assert.match(html,/北京时间/);
  assert.match(html,/输入与输出 Token 合计/);assert.match(html,/浏览器自定义模型使用自己的服务额度/);
  assert.match(html,/<button[^>]+disabled[^>]+ai-quota-payment/);assert.doesNotMatch(html,/兑换码管理|data-ai-quota-create|admin-code|should-not-leak/);
  assert.equal(formatTokenAmount(50000000),"50M");assert.equal(formatTokenAmount(1500123),"1.5M");
  assert.equal(formatTokenAmount(50000),"50,000");assert.equal(formatTokenAmount(-1),"0");
});
test("loading retains an entered redemption code and every rendered server string is escaped",()=>{
  const state=createAIQuotaViewState();state.loading=true;state.code='<code" &';state.error='<script>bad</script>';
  let html=renderAIQuotaView(state);assert.match(html,/正在读取额度/);assert.match(html,/value="&lt;code&quot; &amp;"/);assert.doesNotMatch(html,/<script>/);
  state.quota=quota({is_admin:true});state.codes=[{id:'x" onmouseover="bad',hint:"<secret>",tokens:50,status:"active",expires_at:0}];
  state.createdCode={code:'<generated"code>',tokens:50};html=renderAIQuotaView(state);
  assert.match(html,/&lt;secret&gt;/);assert.match(html,/&lt;generated&quot;code&gt;/);assert.doesNotMatch(html,/onmouseover="bad/);
  assert.match(html,/data-ai-quota-create/);assert.match(html,/<details class="ai-quota-admin"\s*>/);
});
test("redemption serializes requests, applies the returned account balance and clears only a successful code",async()=>{
  const state=createAIQuotaViewState();state.quota=quota();state.code="  YGO-TEST  ";let finish,calls=0;
  const ui=controls(state,{redeem:code=>{calls++;assert.equal(code,"YGO-TEST");return new Promise(resolve=>finish=resolve);}});
  const pending=ui.click("data-ai-quota-redeem");assert.equal(state.busy,"redeem");
  await ui.click("data-ai-quota-redeem");assert.equal(calls,1);
  ui.input("code","changed");assert.equal(state.code,"  YGO-TEST  ");
  finish({redeemed_tokens:1000000,quota:quota({balance_tokens:6000000})});await pending;
  assert.equal(state.busy,"");assert.equal(state.quota.balance_tokens,6000000);assert.equal(state.code,"");assert.match(state.status,/1M Token/);
  assert.equal(ui.scroll.scrollTop,245);assert.equal(ui.admin.open,true);assert.ok(ui.doc.activeElement.hasAttribute("data-ai-quota-redeem"));ui.dispose();
});
test("failed redemption keeps the code and a refresh can recover after an earlier loading failure",async()=>{
  const state=createAIQuotaViewState();state.code="YGO-INVALID";
  const ui=controls(state,{redeem:async()=>{throw new Error("兑换码已使用");},refresh:async()=>({quota:quota(),codes:[]})});
  await ui.click("data-ai-quota-redeem");assert.equal(state.code,"YGO-INVALID");assert.equal(state.error,"兑换码已使用");
  await ui.click("data-ai-quota-refresh");assert.equal(state.error,"");assert.equal(state.quota.daily_limit_tokens,50000000);assert.equal(state.code,"YGO-INVALID");
  assert.match(state.status,/已刷新/);ui.dispose();
});
test("administrator creates one code, stores only its masked list entry and revokes it",async()=>{
  const state=createAIQuotaViewState();state.quota=quota({is_admin:true});state.tokensMillions="2.5";state.expiresDays="7";
  const code={id:"code-1",code:"YGO-PRIVATE",hint:"YGO-****-PRIVATE",tokens:2500000,status:"active",expires_at:1795000000};
  const ui=controls(state,{createCode:async payload=>{assert.deepEqual(payload,{tokens:2500000,expires_days:7});return code;},copyCode:async value=>assert.equal(value,code.code),revokeCode:async id=>{assert.equal(id,"code-1");return {...code,code:undefined,status:"revoked"};}});
  await ui.click("data-ai-quota-create");assert.equal(state.createdCode.code,code.code);assert.equal(state.codes.length,1);assert.equal(state.codes[0].code,undefined);
  assert.match(renderAIQuotaView(state),/仅在这里显示一次/);
  await ui.click("data-ai-quota-copy");assert.match(state.status,/已复制/);
  await ui.click("data-ai-quota-revoke","code-1");assert.equal(state.codes[0].status,"revoked");
  ui.dispose();assert.equal(state.createdCode,null);
});
test("admin callbacks reject forged ordinary-account actions and invalid code amounts or expiry",async()=>{
  const state=createAIQuotaViewState();state.quota=quota();let calls=0;
  const ui=controls(state,{createCode:async()=>calls++,revokeCode:async()=>calls++});
  await ui.click("data-ai-quota-create");await ui.click("data-ai-quota-revoke","1");assert.equal(calls,0);
  state.quota=quota({is_admin:true});
  for(const amount of["",0,-1,"not a number",0.0001,1000001]){state.tokensMillions=amount;await ui.click("data-ai-quota-create");assert.match(state.error,/额度/);}
  state.tokensMillions=50;
  for(const days of[0,1.5,3651,"not a number"]){state.expiresDays=days;await ui.click("data-ai-quota-create");assert.match(state.error,/有效期/);}
  assert.equal(calls,0);ui.dispose();
});
test("disposing pending requests prevents old account results from changing quota or redrawing the page",async()=>{
  const state=createAIQuotaViewState();state.quota=quota();state.code="YGO-OLD";let finish;
  const ui=controls(state,{redeem:()=>new Promise(resolve=>finish=resolve)});
  const pending=ui.click("data-ai-quota-redeem"),renders=ui.renders();ui.dispose();
  finish({redeemed_tokens:50000000,quota:quota({balance_tokens:55000000})});await pending;
  assert.equal(state.quota.balance_tokens,5000000);assert.equal(state.code,"YGO-OLD");assert.equal(ui.renders(),renders);assert.equal(state.busy,"");
});


test("programmatic quota refresh uses the same lifecycle and retains inputs typed while loading",async()=>{
  const state=createAIQuotaViewState();let finish;
  const ui=controls(state,{refresh:()=>new Promise(resolve=>finish=resolve)});
  const pending=ui.dispose.refresh();assert.equal(state.loading,true);assert.equal(state.busy,"refresh");
  ui.input("code","YGO-KEEP");assert.equal(state.code,"YGO-KEEP");
  assert.doesNotMatch(renderAIQuotaView(state),/spellcheck="false" disabled/);
  finish({quota:quota(),codes:[]});await pending;
  assert.equal(state.loading,false);assert.equal(state.code,"YGO-KEEP");assert.equal(state.quota.daily_limit_tokens,50000000);
  ui.dispose();await ui.dispose.refresh();assert.equal(state.busy,"");
});


test("background quota refresh preserves focus and caret in other settings controls",async()=>{
  const state=createAIQuotaViewState();let finish;
  const ui=controls(state,{refresh:()=>new Promise(resolve=>finish=resolve)});
  const input=ui.node("data-native-profile","persona");input.focus();input.setSelectionRange(3,8);
  const pending=ui.dispose.refresh();finish({quota:quota(),codes:[]});await pending;
  assert.equal(ui.doc.activeElement,input);assert.deepEqual([input.selectionStart,input.selectionEnd],[3,8]);
  ui.dispose();
});
