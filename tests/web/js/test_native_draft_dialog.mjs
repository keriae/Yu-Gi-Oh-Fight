import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const source = fs.readFileSync(new URL("../../../clients/web/native-draft-dialog.js", import.meta.url), "utf8");
const {mountNativeDraftDialog} = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
const pending = () => { let resolve, reject; const promise = new Promise((r,j) => { resolve=r; reject=j; }); return {promise,resolve,reject}; };
const flush = async () => { for (let i=0;i<5;i++) await Promise.resolve(); };
function dom() {
  const nodes = new Map(), listeners = new Map();
  let layer;
  const doc = {
    activeElement: null,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type,new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    emit(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
    createElement() { return layer = new Element("layer"); },
  };
  class Element {
    constructor(name, parent = null) { this.name=name; this.parent=parent; this.ownerDocument=doc; this.children=[]; this.dataset={}; this.disabled=false; this.isConnected=true; this.events=new Map(); this.attributes={}; this.hidden=false; }
    appendChild(child) { child.parent=this; this.children.push(child); }
    setAttribute(name,value) { this.attributes[name]=String(value); }
    querySelector(selector) {
      if (!nodes.has(selector)) {
        const node = new Element(selector, layer);
        const action = selector.includes("save") ? "save" : selector.includes("discard") ? "discard" : selector.includes("cancel") || selector.includes("close") ? "cancel" : null;
        if (action) node.dataset.draftAction=action;
        nodes.set(selector,node);
      }
      return nodes.get(selector);
    }
    querySelectorAll() { return [".native-draft-close",".native-draft-cancel",".native-draft-discard",".native-draft-save"].map((name)=>nodes.get(name)).filter((node)=>node && !node.disabled); }
    closest(selector) { return selector === "[data-draft-action]" && this.dataset.draftAction ? this : this.parent?.closest(selector); }
    contains(node) { for (let p=node;p;p=p.parent) if (p===this) return true; return false; }
    addEventListener(type, fn) { if (!this.events.has(type)) this.events.set(type,new Set()); this.events.get(type).add(fn); }
    removeEventListener(type, fn) { this.events.get(type)?.delete(fn); }
    emit(type,target=this,extra={}) { const event={target,preventDefault(){this.prevented=true;},...extra}; for (const fn of this.events.get(type) || []) fn(event); return event; }
    focus() { doc.activeElement=this; doc.emit("focusin",{target:this}); }
    remove() { this.isConnected=false; if (this.parent) this.parent.children=this.parent.children.filter((node) => node!==this); this.parent=null; }
  }
  const host = new Element("stage"), origin = new Element("origin");
  doc.activeElement=origin;
  return {host,origin,doc,node:(selector)=>layer.querySelector(selector),get layer(){return layer;},action(name){layer.emit("click",this.node(`.native-draft-${name}`));}};
}

test("native dialog starts on Cancel, keeps backdrop clicks open and restores focus on Escape", async () => {
  const ui=dom();
  const dialog=mountNativeDraftDialog(ui.host,{onSave(){throw new Error("unused");},onDiscard(){throw new Error("unused");}});
  assert.equal(ui.doc.activeElement,ui.node(".native-draft-cancel"));
  assert.match(ui.layer.innerHTML,/尚有未保存的修改/);
  assert.match(ui.layer.innerHTML,/保存并继续/);
  ui.layer.emit("click");
  assert.equal(ui.host.children.length,1);
  ui.origin.focus();
  assert.equal(ui.doc.activeElement,ui.node(".native-draft-cancel"));
  const last=ui.node(".native-draft-save");
  last.focus();
  assert.equal(ui.layer.emit("keydown",last,{key:"Tab"}).prevented,true);
  assert.equal(ui.doc.activeElement,ui.node(".native-draft-cancel"));
  ui.layer.emit("keydown",ui.layer,{key:"Escape"});
  assert.deepEqual(await dialog.result,{action:"cancel",continued:false});
  assert.equal(ui.doc.activeElement,ui.origin);
  assert.equal(ui.host.children.length,0);
});

test("save failures preserve the draft, allow retry and continue only after successful save", async () => {
  const ui=dom(), first=pending(), actions=[];
  let saves=0;
  const dialog=mountNativeDraftDialog(ui.host,{onSave(){saves++;return saves===1?first.promise:true;},onDiscard(){actions.push("discard");},onContinue(action){actions.push(action);}});
  ui.action("save");
  ui.action("save");
  ui.action("discard");
  assert.equal(saves,1);
  assert.equal(ui.layer.attributes["aria-busy"],"true");
  assert.equal(ui.node(".native-draft-save").disabled,true);
  first.reject(new Error("服务器暂时不可用"));
  await flush();
  assert.equal(ui.host.children.length,1);
  assert.equal(ui.node(".native-draft-error").textContent,"服务器暂时不可用");
  assert.equal(ui.node(".native-draft-save").disabled,false);
  assert.deepEqual(actions,[]);
  ui.action("save");
  assert.deepEqual(await dialog.result,{action:"save",continued:true});
  assert.equal(saves,2);
  assert.deepEqual(actions,["save"]);
  assert.equal(ui.host.children.length,0);
});

test("false save remains retryable and discard invokes its own operation before continuing", async () => {
  const ui=dom(), actions=[];
  const dialog=mountNativeDraftDialog(ui.host,{onSave:()=>false,onDiscard:()=>actions.push("discard draft"),onContinue:action=>actions.push(action)});
  ui.action("save");
  await flush();
  assert.equal(ui.host.children.length,1);
  assert.match(ui.node(".native-draft-error").textContent,/保存未完成/);
  ui.action("discard");
  assert.deepEqual(await dialog.result,{action:"discard",continued:true});
  assert.deepEqual(actions,["discard draft","discard"]);
});

test("cancel invalidates an in-flight save and context changes never continue the old route", async () => {
  const ui=dom(), save=pending();
  let continued=0;
  const dialog=mountNativeDraftDialog(ui.host,{onSave:()=>save.promise,onContinue:()=>continued++});
  ui.action("save");
  dialog.cancel();
  assert.deepEqual(await dialog.result,{action:"cancel",continued:false});
  save.resolve(true);
  await flush();
  assert.equal(continued,0);
  assert.equal(ui.doc.activeElement,ui.origin);
  const otherUI=dom(), otherSave=pending();
  let current=true;
  const other=mountNativeDraftDialog(otherUI.host,{onSave:()=>otherSave.promise,isCurrent:()=>current,onContinue:()=>continued++});
  otherUI.action("save");
  current=false;
  otherSave.resolve(true);
  assert.deepEqual(await other.result,{action:"stale",continued:false});
  assert.equal(continued,0);
  assert.notEqual(otherUI.doc.activeElement,otherUI.origin);
});

test("dispose tears down pending work without navigation or restoring stale focus", async () => {
  const ui=dom(), save=pending();
  let continued=0;
  const dialog=mountNativeDraftDialog(ui.host,{onSave:()=>save.promise,onContinue:()=>continued++});
  ui.action("save");
  dialog.dispose();
  dialog.cancel();
  assert.deepEqual(await dialog.result,{action:"disposed",continued:false});
  save.resolve(true);
  await flush();
  assert.equal(continued,0);
  assert.equal(ui.host.children.length,0);
  assert.notEqual(ui.doc.activeElement,ui.origin);
});
