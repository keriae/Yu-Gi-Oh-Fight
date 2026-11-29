/** Cap application animation and rendering without tying time to display refresh.
 * Hidden pages and inactive surfaces stop scheduling work instead of catching up.
 */
export function createClientFrameLoop(onFrame, options = {}) {
  const requestFrame = options.requestAnimationFrame || globalThis.requestAnimationFrame?.bind(globalThis),
    cancelFrame = options.cancelAnimationFrame || globalThis.cancelAnimationFrame?.bind(globalThis),
    document = options.document || globalThis.document;
  let active = options.autoStart !== false, disposed = false, frame = null,
    cadenceTime = null, lastTime = null, lastLimit = null, failed = false;
  const limit = () => {
    const value = Number(typeof options.frameLimit === 'function' ? options.frameLimit() : options.frameLimit ?? 30);
    return Number.isFinite(value) && (value === 0 || value >= 1) ? value : 30;
  };
  const enabled = () => active && !disposed && !document?.hidden &&
    (typeof options.enabled !== 'function' || options.enabled()) && typeof requestFrame === 'function';
  const reset = () => {cadenceTime = lastTime = lastLimit = null;};
  function refresh() {
    if (enabled()) {
      if (frame === null) frame = requestFrame(tick);
    } else {
      if (frame !== null) cancelFrame?.(frame);
      frame = null; reset();
    }
  }
  function tick(time) {
    frame = null;
    if (!enabled()) {reset(); return;}
    const fps = limit(), interval = fps ? 1000 / fps : 0;
    if (fps !== lastLimit || cadenceTime !== null && time < cadenceTime) reset();
    lastLimit = fps;
    const elapsed = cadenceTime === null ? Infinity : time - cadenceTime;
    if (!interval || elapsed + .01 >= interval) {
      const first = lastTime === null, delta = first ? 0 : Math.max(0, (time - lastTime) / 1000);
      // Keep the fractional remainder so caps such as 45 FPS do not drift down
      // to the nearest divisor of a 60/120 Hz display.
      cadenceTime = first || !interval ? time : cadenceTime + Math.max(1, Math.floor((elapsed + .01) / interval)) * interval;
      lastTime = time;
      try {
        onFrame({time, delta, reset: first});
        failed = false;
      } catch (error) {
        // A transient DOM/renderer failure must not stop all future frames.
        // Restart local animation timing instead of accumulating a bad delta.
        reset();
        if (!failed) {
          failed = true;
          try {options.onError?.(error);} catch {}
        }
      }
    }
    refresh();
  }
  document?.addEventListener?.('visibilitychange', refresh);
  refresh();
  return {
    refresh,
    start() {if (!disposed) {active = true; refresh();}},
    stop() {active = false; refresh();},
    dispose() {
      if (disposed) return;
      disposed = true; refresh(); document?.removeEventListener?.('visibilitychange', refresh);
    },
  };
}
