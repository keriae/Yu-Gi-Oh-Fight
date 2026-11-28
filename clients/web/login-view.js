import {publicResourceURL} from './resource-cache.js';
/** Authentication markup is shared by the entry screen and account dialog.
 * Session, request and navigation state remain in the client controller.
 */
const eyeIcon = `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/><path class="auth-eye-slash" d="m4 4 16 16"/></svg>`;
const starIcon = `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="m24 3 5.7 15.3L45 24l-15.3 5.7L24 45l-5.7-15.3L3 24l15.3-5.7L24 3Z"/><path d="m24 12 3.1 8.9L36 24l-8.9 3.1L24 36l-3.1-8.9L12 24l8.9-3.1L24 12Z"/></svg>`;

export function renderAuthForm(mode = "login", { standalone = false } = {}) {
  const register = mode === "register";
  return `<section class="login-box auth-panel${standalone ? " login-card" : " auth-panel-dialog"}" data-auth-surface="${standalone ? "screen" : "dialog"}">
    ${standalone ? `<div class="login-emblem" aria-hidden="true">${starIcon}</div><div class="login-card-heading"><p class="login-card-eyebrow">决斗者账号</p><h2 data-auth-heading>${register ? "开启新的旅程" : "欢迎回来"}</h2><p data-auth-subtitle>${register ? "创建账号，留下你的第一场决斗。" : "登录后，继续你的决斗旅程。"}</p></div>` : ""}
    <div class="login-tabs auth-tabs" aria-label="账号操作">
      <button type="button" class="auth-tab${register ? "" : " active"}" data-auth-tab="login" aria-pressed="${!register}">登录</button>
      <button type="button" class="auth-tab${register ? " active" : ""}" data-auth-tab="register" aria-pressed="${register}">创建账号</button>
    </div>
    <form id="auth-form" class="auth-form" data-mode="${register ? "register" : "login"}" data-auth-standalone="${standalone}" aria-describedby="auth-error auth-note">
      <div class="field auth-field"><label for="username">账号</label><input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="2" maxlength="32" placeholder="输入用户名" required></div>
      <div class="field auth-field"><label for="password">密码</label><div class="auth-password-wrap"><input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="8" maxlength="128" placeholder="${register ? "设置密码，至少 8 位" : "输入密码"}" required><button type="button" class="auth-password-toggle" data-password-toggle aria-label="显示密码" aria-pressed="false" title="显示密码">${eyeIcon}</button></div></div>
      <p class="form-error auth-error" id="auth-error" role="alert" aria-live="polite"></p>
      <button class="primary auth-submit" type="submit"><span data-auth-submit-label>${register ? "创建账号并进入首页" : standalone ? "登录并进入首页" : "登录"}</span><span class="auth-submit-arrow" aria-hidden="true">→</span></button>
      <p class="auth-note" id="auth-note">账号用于保存卡组、外观与决斗回放。</p>
    </form>
  </section>`;
}

export function renderLoginScreen(mode = "login") {
  return `<main class="login-screen" aria-labelledby="login-journey-title">
    <div class="login-sky" aria-hidden="true"></div>
    <figure class="login-illustration"><img src="${publicResourceURL('/assets/genshin-journey-v1.webp')}" alt="白龙与旅人在云海之间" fetchpriority="high"></figure>
    <header class="login-brand"><img src="${publicResourceURL('/assets/brand.webp')}" alt="Yu-Gi-Oh! Fight"></header>
    <section class="login-story">
      <p class="login-story-eyebrow"><span aria-hidden="true">✦</span> 旅程起点 · 青眼</p>
      <h1 id="login-journey-title">一张卡牌，<br><span>一段新旅程。</span></h1>
      <p class="login-story-description">与白龙一同，写下你的决斗故事。</p>
      <div class="login-story-rule" aria-hidden="true"><span>✧</span></div>
    </section>
    <div class="login-entry">${renderAuthForm(mode, { standalone: true })}</div>
    <footer class="login-footer"><span>Yu-Gi-Oh! Fight</span><span aria-hidden="true">✦</span><span>决斗之旅，始于此刻。</span></footer>
  </main>`;
}
