/** Keyboard focus remains on a live control when a shared dialog closes. */
import test from 'node:test';
import {assert, harness} from './helpers/client-harness.mjs';

test('closing a dialog restores its launcher without scrolling the underlying page', async () => {
  const h = harness(), launcher = h.node('[data-launch-dialog]');
  launcher.focus();
  h.modal('测试弹窗', '<button>取消</button>');
  await Promise.resolve();
  assert.equal(h.node('#app').inert, true);
  assert.notEqual(h.context.document.activeElement, launcher);
  h.closeModal();
  assert.equal(h.node('#app').inert, false);
  assert.equal(h.context.document.activeElement, launcher);
  assert.equal(launcher.focusOptions.preventScroll, true);
});

test('a dialog closed before its focus microtask cannot steal focus back', async () => {
  const h = harness(), launcher = h.node('[data-launch-dialog]');
  launcher.focus();
  h.modal('测试弹窗', '<button>取消</button>');
  h.closeModal();
  await Promise.resolve();
  assert.equal(h.context.document.activeElement, launcher);
});

test('closing a dialog after navigation does not focus its detached launcher', async () => {
  const h = harness(), launcher = h.node('[data-launch-dialog]');
  launcher.focus();
  h.modal('测试弹窗', '<button>取消</button>');
  await Promise.resolve();
  const next = h.node('[data-next-page]');
  launcher.remove();
  next.focus();
  h.closeModal();
  assert.equal(h.context.document.activeElement, next);
});
