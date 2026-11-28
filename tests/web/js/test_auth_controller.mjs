/** Interaction and request lifetime regressions for the shipping login form.
 * The fixture parses production markup; browser visual checks are separate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderAuthForm} from '../../../clients/web/login-view.js';
import {bindAuthForm} from '../../../clients/web/auth-controller.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
};
const settle = async () => {for(let i=0;i<12;i++) await Promise.resolve();};

function fixture(mode = 'login') {
  let focused;
  class Element {
    constructor(tag, attributes = {}) {
      this.tagName = tag.toUpperCase(); this.attributes = attributes;
      this.children = []; this.parentElement = null; this.listeners = new Map();
      this.value = ''; this.disabled = 'disabled' in attributes;
      this.isConnected = true; this.valid = true; this.hidden = false;
      this.dataset = {};
      for(const [key,value] of Object.entries(attributes)) if(key.startsWith('data-'))
        this.dataset[key.slice(5).replace(/-([a-z])/g, (_,char) => char.toUpperCase())] = value;
      const classes = new Set((attributes.class || '').split(/\s+/).filter(Boolean));
      this.classList = {add:(...keys)=>keys.forEach(key=>classes.add(key)),
        remove:(...keys)=>keys.forEach(key=>classes.delete(key)),contains:key=>classes.has(key),
        toggle:(key,on)=>{const enabled = on ?? !classes.has(key); enabled ? classes.add(key) : classes.delete(key); return enabled;}};
    }
    get type() {return this.attributes.type || '';}
    set type(value) {this.attributes.type = value;}
    get autocomplete() {return this.attributes.autocomplete || '';}
    set autocomplete(value) {this.attributes.autocomplete = value;}
    get placeholder() {return this.attributes.placeholder || '';}
    set placeholder(value) {this.attributes.placeholder = value;}
    get textContent() {return this.children.map(child => typeof child === 'string' ? child : child.textContent).join('');}
    set textContent(value) {this.children = [String(value)];}
    getAttribute(key) {return this.attributes[key] ?? null;}
    setAttribute(key,value) {this.attributes[key] = String(value);}
    removeAttribute(key) {delete this.attributes[key];}
    hasAttribute(key) {return key in this.attributes;}
    matches(selector) {
      if(selector.includes(',')) return selector.split(',').some(part=>this.matches(part.trim()));
      if(selector.startsWith('#')) return this.attributes.id === selector.slice(1);
      if(selector.startsWith('.')) return this.classList.contains(selector.slice(1));
      const match = selector.match(/^([\w-]+)?(?:\[([\w-]+)(?:=['"]?([^'"\]]+)['"]?)?\])?$/);
      return Boolean(match && (!match[1] || this.tagName.toLowerCase() === match[1]) &&
        (!match[2] || this.hasAttribute(match[2]) && (!match[3] || this.getAttribute(match[2]) === match[3])));
    }
    querySelectorAll(selector) {
      const result = [];
      const visit = element => {for(const child of element.children) if(child instanceof Element) {
        if(child.matches(selector)) result.push(child); visit(child);
      }};
      visit(this); return result;
    }
    querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
    closest(selector) {return this.matches(selector) ? this : this.parentElement?.closest(selector) || null;}
    addEventListener(type,handler) {
      if(!this.listeners.has(type)) this.listeners.set(type,new Set());
      this.listeners.get(type).add(handler);
    }
    removeEventListener(type,handler) {this.listeners.get(type)?.delete(handler);}
    async dispatch(type,detail = {}) {
      const event = {target:this,currentTarget:this,preventDefault(){},...detail};
      for(const handler of [...(this.listeners.get(type) || [])]) await handler(event);
    }
    focus() {focused = this;}
    checkValidity() {return this.valid;}
    reportValidity() {this.reportedValidity = true; return this.valid;}
  }
  const root = new Element('div'), stack = [root];
  for(const token of renderAuthForm(mode,{standalone:true}).match(/<[^>]+>|[^<]+/g) || []) {
    if(token.startsWith('</')) {stack.pop();continue;}
    if(token.startsWith('<')) {
      const parsed = token.match(/^<([\w-]+)\b([^>]*)>/); if(!parsed) continue;
      const attributes = {};
      for(const attr of parsed[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attributes[attr[1]] = attr[2] || '';
      const element = new Element(parsed[1],attributes);
      element.parentElement = stack.at(-1); element.parentElement.children.push(element);
      if(!['input','img','br','hr','meta','link'].includes(parsed[1]) && !token.endsWith('/>')) stack.push(element);
    } else stack.at(-1).children.push(token);
  }
  const form = root.querySelector('#auth-form'), username = root.querySelector('#username'),
    password = root.querySelector('#password'), error = root.querySelector('#auth-error'),
    login = root.querySelector('[data-auth-tab="login"]'), register = root.querySelector('[data-auth-tab="register"]'),
    toggle = root.querySelector('[data-password-toggle]'), submit = root.querySelector('[type="submit"]');
  username.value = 'qa_player'; password.value = 'local-test-password';
  return {root, form, username, password, error, login, register, toggle, submit,
    heading:root.querySelector('[data-auth-heading]'), label:root.querySelector('[data-auth-submit-label]'),
    focused:()=>focused};
}

test('production form exposes a labeled alert and correct password-manager fields in both modes', () => {
  for(const mode of ['login','register']) {
    const view = fixture(mode);
    assert.equal(view.form.getAttribute('aria-describedby'), 'auth-error auth-note');
    assert.equal(view.error.getAttribute('role'), 'alert');
    assert.equal(view.username.autocomplete, 'username');
    assert.equal(view.password.autocomplete, mode === 'register' ? 'new-password' : 'current-password');
    assert.equal(view.password.type, 'password');
    assert.equal(view.username.getAttribute('maxlength'), '32');
    assert.equal(view.password.getAttribute('minlength'), '8');
    assert.equal(view.password.getAttribute('maxlength'), '128');
    assert.equal(view.toggle.type, 'button');
    assert.equal(view.toggle.getAttribute('aria-label'), '显示密码');
  }
});

test('switching account mode preserves username, clears the former password and resets its visibility', async () => {
  const view = fixture(), dispose = bindAuthForm(view.root, {authenticate(){},onSuccess(){}});
  await view.toggle.dispatch('click');
  assert.equal(view.password.type,'text');
  await view.register.dispatch('click');
  assert.equal(view.form.dataset.mode,'register');
  assert.equal(view.username.value,'qa_player');
  assert.equal(view.password.value,'');
  assert.equal(view.password.type,'password');
  assert.equal(view.password.autocomplete,'new-password');
  assert.equal(view.toggle.getAttribute('aria-pressed'),'false');
  assert.equal(view.register.getAttribute('aria-pressed'),'true');
  assert.equal(view.login.getAttribute('aria-pressed'),'false');
  assert.ok(view.register.classList.contains('active'));
  assert.match(view.heading.textContent,/创建/);
  assert.match(view.label.textContent,/创建账号并进入首页/);
  view.password.value='registration-secret';
  await view.login.dispatch('click');
  assert.equal(view.password.autocomplete,'current-password');
  assert.equal(view.password.value,'');
  assert.equal(view.username.value,'qa_player');
  assert.equal(view.login.getAttribute('aria-pressed'),'true');
  assert.match(view.heading.textContent,/欢迎回来/);
  dispose();
});

test('password reveal changes only visibility and keeps accessible pressed and action labels in sync', async () => {
  const view = fixture(), dispose = bindAuthForm(view.root,{authenticate(){},onSuccess(){}});
  const password = view.password.value;
  await view.toggle.dispatch('click');
  assert.equal(view.password.type,'text');
  assert.equal(view.password.value,password);
  assert.equal(view.toggle.getAttribute('aria-pressed'),'true');
  assert.equal(view.toggle.getAttribute('aria-label'),'隐藏密码');
  await view.toggle.dispatch('click');
  assert.equal(view.password.type,'password');
  assert.equal(view.password.value,password);
  assert.equal(view.toggle.getAttribute('aria-pressed'),'false');
  assert.equal(view.toggle.getAttribute('aria-label'),'显示密码');
  dispose();
});

test('invalid browser form never sends credentials and requests the native validation message', async () => {
  const view = fixture(); let requests = 0;
  const dispose = bindAuthForm(view.root,{authenticate(){requests++;},onSuccess(){}});
  view.form.valid = false;
  await view.form.dispatch('submit');
  assert.equal(requests,0);
  assert.equal(view.form.reportedValidity,true);
  assert.equal(view.submit.disabled,false);
  dispose();
});

test('a pending login prevents duplicate submissions and mode changes through account data loading', async () => {
  const view = fixture(), network = deferred(), loading = deferred(), calls = [], successes = [];
  view.username.value = '  qa_player  '; view.password.value = ' exact-password ';
  const dispose = bindAuthForm(view.root,{
    authenticate:(mode,credentials,signal)=>{calls.push({mode,credentials,signal});return network.promise;},
    onSuccess:async result=>{successes.push(result);await loading.promise;},
  });
  const first = view.form.dispatch('submit');
  assert.equal(view.form.getAttribute('aria-busy'),'true');
  assert.equal(view.form.dataset.busy,'true');
  assert.match(view.label.textContent,/正在登录/);
  assert.ok([view.username,view.password,view.toggle,view.submit,view.login,view.register].every(node=>node.disabled));
  await view.form.dispatch('submit'); await view.register.dispatch('click'); await view.toggle.dispatch('click');
  assert.equal(calls.length,1);
  assert.equal(view.form.dataset.mode,'login');
  assert.equal(view.password.type,'password');
  assert.deepEqual(calls[0].credentials,{username:'qa_player',password:' exact-password '});
  assert.equal(calls[0].signal.aborted,false);
  const result = {user:{id:'qa-user'}};
  network.resolve(result); await settle();
  assert.deepEqual(successes,[result]);
  assert.equal(view.submit.disabled,true);
  loading.resolve(); await first;
  assert.equal(view.form.getAttribute('aria-busy'),'false');
  assert.ok([view.username,view.password,view.toggle,view.submit,view.login,view.register].every(node=>!node.disabled));
  assert.match(view.label.textContent,/登录并进入首页/);
  dispose();
});

test('failed authentication stays on the same form, identifies relevant fields and allows a corrected retry', async () => {
  for(const [mode,status,invalidPassword] of [['login',401,true],['register',409,false]]) {
    const view = fixture(mode), results = [], errors = []; let requests = 0;
    const failure = Object.assign(new Error(status===401?'用户名或密码不正确':'这个用户名已被使用'),{status});
    const dispose = bindAuthForm(view.root,{
      authenticate:async requestedMode=>{assert.equal(requestedMode,mode);if(++requests===1)throw failure;return {user:{id:'player'}};},
      onSuccess:result=>results.push(result), onError:error=>errors.push(error),
    });
    await view.form.dispatch('submit');
    assert.equal(view.username.value,'qa_player');
    assert.equal(view.error.textContent,failure.message);
    assert.equal(view.username.getAttribute('aria-invalid'),'true');
    assert.equal(view.password.getAttribute('aria-invalid'),String(invalidPassword));
    assert.equal(view.submit.disabled,false);
    assert.deepEqual(errors,[failure]);
    assert.deepEqual(results,[]);
    view.username.value = 'qa_corrected'; await view.username.dispatch('input');
    assert.equal(view.error.textContent,'');
    assert.equal(view.username.getAttribute('aria-invalid'),'false');
    assert.equal(view.password.getAttribute('aria-invalid'),'false');
    await view.form.dispatch('submit');
    assert.equal(requests,2);
    assert.deepEqual(results,[{user:{id:'player'}}]);
    dispose();
  }
});

test('disposing a pending form aborts it, clears its password and discards late success or failure', async () => {
  for(const outcome of ['success','failure']) {
    const view = fixture(), network = deferred(), successes = [], errors = []; let signal, requests = 0;
    const dispose = bindAuthForm(view.root,{
      authenticate:(_mode,_credentials,value)=>{signal=value;requests++;return network.promise;},
      onSuccess:result=>successes.push(result),onError:error=>errors.push(error),
    });
    const work = view.form.dispatch('submit');
    dispose(); dispose();
    assert.equal(signal.aborted,true);
    assert.equal(view.password.value,'');
    assert.ok([view.form,view.username,view.password,view.toggle,view.login,view.register].every(node=>
      [...node.listeners.values()].every(listeners=>listeners.size===0)));
    if(outcome==='success') network.resolve({user:{id:'old-view'}});
    else network.reject(new Error('old-view failure'));
    await work;
    assert.deepEqual(successes,[]);
    assert.deepEqual(errors,[]);
    assert.equal(view.error.textContent,'');
    await view.form.dispatch('submit');
    assert.equal(requests,1);
  }
});

test('a detached form cannot commit a response even when it was removed without calling dispose', async () => {
  const view = fixture(), network = deferred(), successes = [], errors = [];
  const dispose = bindAuthForm(view.root,{authenticate:()=>network.promise,onSuccess:result=>successes.push(result),onError:error=>errors.push(error)});
  const work = view.form.dispatch('submit');
  view.form.isConnected = false;
  network.resolve({user:{id:'detached'}}); await work;
  assert.deepEqual(successes,[]); assert.deepEqual(errors,[]);
  dispose();
});
