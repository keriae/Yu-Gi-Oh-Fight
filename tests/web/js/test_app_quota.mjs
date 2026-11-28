/** Account and page lifetime boundaries around authenticated quota requests. */
import test from "node:test";
import {assert, harness, deferred} from "./helpers/client-harness.mjs";

function mountQuota(h, api) {
  let callbacks, refreshed;
  h.S.route = "settings"; h.S.duel = null;
  h.S.preferences = {theme:"light",display_name:"Player"};
  h.override("api",api);
  h.override("bindAIQuotaView",(host,state,handlers)=>{
    callbacks = handlers;
    const dispose = () => {};
    dispose.refresh = () => {refreshed = handlers.refresh().then(result=>({result}),error=>({error})); return refreshed;};
    return dispose;
  });
  h.nativeSettingsPage(); h.mountSettingsPage();
  return {callbacks,refreshed};
}

for (const admin of [false,true]) test(`quota loads only ${admin ? "administrator" : "player"} resources`, async () => {
  const h = harness(), requests = [], quota = {is_admin:admin,daily_limit_tokens:50000000};
  const view = mountQuota(h,async path=>{requests.push(path);return path === "/api/ai/quota" ? quota : {items:[{id:"code"}]};});
  const {result,error} = await view.refreshed;
  assert.equal(error,undefined);
  assert.deepEqual(requests,admin ? ["/api/ai/quota","/api/admin/ai/codes"] : ["/api/ai/quota"]);
  assert.equal(result.quota,quota); assert.equal(result.codes.length,admin ? 1 : 0);
});

test("a quota read from a retired account cannot load its admin codes or reach the new page", async () => {
  const h = harness(), waiting = deferred(), requests = [];
  const view = mountQuota(h,path=>{requests.push(path);return waiting.promise;});
  const oldState = h.S.aiQuotaView;
  h.S.accountEpoch++; h.S.user = {id:"B",username:"other"}; h.clearAccountState();
  waiting.resolve({is_admin:true,daily_limit_tokens:50000000});
  const {error} = await view.refreshed;
  assert.equal(error.name,"AbortError"); assert.deepEqual(requests,["/api/ai/quota"]);
  assert.equal(h.S.aiQuotaView,null); assert.equal(oldState.quota,null);
  await assert.rejects(view.callbacks.createCode({tokens:1000,expires_days:30}),{name:"AbortError"});
  assert.deepEqual(requests,["/api/ai/quota"],"retired controls must not issue a mutation using the new session");
});

test("late redemption results from an old session cannot be applied to a new account", async () => {
  const h = harness(), waiting = deferred();
  const view = mountQuota(h,async path=>path === "/api/ai/quota" ? {is_admin:false} : waiting.promise);
  await view.refreshed;
  const redeem = view.callbacks.redeem("YGO-TEST");
  h.S.accountEpoch++; h.S.user = {id:"B",username:"other"}; h.clearAccountState();
  waiting.resolve({redeemed_tokens:1000,quota:{balance_tokens:1000}});
  await assert.rejects(redeem,{name:"AbortError"}); assert.equal(h.S.aiQuotaView,null);
});
