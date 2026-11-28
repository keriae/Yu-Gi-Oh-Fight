/** Bind one account form. Requests belong to this view and are cancelled when
 * it is replaced; credentials are passed directly to the same-origin API. */
export function bindAuthForm(root, {authenticate, onSuccess, onError} = {}) {
  const form = root.querySelector('#auth-form');
  if (!form) return () => {};
  const username = form.querySelector('#username');
  const password = form.querySelector('#password');
  const errorBox = form.querySelector('#auth-error');
  const submit = form.querySelector('button[type="submit"]');
  const submitLabel = form.querySelector('[data-auth-submit-label]') || submit;
  const toggle = form.querySelector('[data-password-toggle]');
  const tabs = [...root.querySelectorAll('[data-auth-tab]')];
  const controls = [...new Set([...form.querySelectorAll('input, button'), ...tabs])];
  const listeners = [];
  let busy = false, disposed = false, request;
  const listen = (node, event, handler) => {
    if (!node) return;
    node.addEventListener(event, handler);
    listeners.push(() => node.removeEventListener(event, handler));
  };
  const clearError = () => {
    errorBox.textContent = '';
    username.setAttribute('aria-invalid', 'false');
    password.setAttribute('aria-invalid', 'false');
  };
  const setMode = value => {
    if (busy || disposed) return;
    const mode = value === 'register' ? 'register' : 'login';
    const changed = form.dataset.mode !== mode;
    form.dataset.mode = mode;
    for (const tab of tabs) {
      const selected = tab.dataset.authTab === mode;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-pressed', String(selected));
    }
    const registering = mode === 'register';
    password.autocomplete = registering ? 'new-password' : 'current-password';
    password.placeholder = registering ? '设置至少 8 位密码' : '输入密码';
    if (changed) {
      password.value = '';
      password.type = 'password';
      toggle?.setAttribute('aria-pressed', 'false');
      toggle?.setAttribute('aria-label', '显示密码');
      toggle?.setAttribute('title', '显示密码');
    }
    submitLabel.textContent = registering ? '创建账号并进入首页' : '登录并进入首页';
    const heading = root.querySelector('[data-auth-heading]');
    const subtitle = root.querySelector('[data-auth-subtitle]');
    if (heading) heading.textContent = registering ? '创建决斗者账号' : '欢迎回来';
    if (subtitle) subtitle.textContent = registering ? '写下你的名字，开启新的决斗旅程。' : '登录后，继续你的决斗旅程。';
    clearError();
  };
  const setBusy = value => {
    busy = value;
    form.setAttribute('aria-busy', String(value));
    form.dataset.busy = String(value);
    for (const control of controls) control.disabled = value;
    const registering = form.dataset.mode === 'register';
    submitLabel.textContent = value
      ? registering ? '正在创建账号…' : '正在登录…'
      : registering ? '创建账号并进入首页' : '登录并进入首页';
  };
  for (const tab of tabs) listen(tab, 'click', () => setMode(tab.dataset.authTab));
  listen(toggle, 'click', () => {
    if (busy || disposed) return;
    const shown = password.type === 'password';
    password.type = shown ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(shown));
    toggle.setAttribute('aria-label', shown ? '隐藏密码' : '显示密码');
    toggle.setAttribute('title', shown ? '隐藏密码' : '显示密码');
  });
  listen(username, 'input', clearError);
  listen(password, 'input', clearError);
  listen(form, 'submit', async event => {
    event.preventDefault();
    if (busy || disposed) return;
    if (form.checkValidity && !form.checkValidity()) {
      form.reportValidity?.();
      return;
    }
    clearError();
    setBusy(true);
    request = new AbortController();
    const signal = request.signal;
    try {
      const result = await authenticate(form.dataset.mode || 'login', {
        username: username.value.trim(), password: password.value,
      }, signal);
      if (disposed || signal.aborted || !form.isConnected) return;
      await onSuccess(result);
    } catch (error) {
      if (disposed || signal.aborted || error.name === 'AbortError' || !form.isConnected) return;
      errorBox.textContent = error.message || '登录未完成，请稍后重试。';
      if (error.status === 401 || error.status === 409) username.setAttribute('aria-invalid', 'true');
      if (error.status === 401) password.setAttribute('aria-invalid', 'true');
      onError?.(error);
    } finally {
      if (!disposed && form.isConnected) setBusy(false);
    }
  });
  setMode(form.dataset.mode || 'login');
  return () => {
    disposed = true;
    request?.abort();
    for (const remove of listeners) remove();
    password.value = '';
  };
}
