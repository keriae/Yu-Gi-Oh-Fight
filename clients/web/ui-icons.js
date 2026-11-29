/** Shared UI glyphs use a square canvas with safe space for rounded strokes. */
function settingsGear() {
  // A single outlined contour keeps the eight rounded teeth as light as the
  // neighbouring controls, including at fractional header scales.
  const point = (angle, radius) => `${(12 + Math.cos(angle) * radius).toFixed(3)} ${(12 + Math.sin(angle) * radius).toFixed(3)}`;
  const outline = Array.from({length: 8}, (_, tooth) => {
    const vertices = [[-22.5, 7.4], [-14, 7.4], [-10, 9.1], [10, 9.1], [14, 7.4]];
    return vertices.map(([degrees, radius], vertex) =>
      `${!tooth && !vertex ? 'M' : 'L'}${point((tooth * 45 + degrees) * Math.PI / 180, radius)}`).join('');
  }).join('');
  return `<path d="${outline}Z"/><circle cx="12" cy="12" r="3.25"/>`;
}

export const icons = Object.freeze({
  exit: '<path d="M12.5 7V5.5a2 2 0 0 0-2-2h-5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2V17"/><path d="M9.5 12H21m-4-4 4 4-4 4"/>',
  duel: '<path d="m2 3 20 0-10 19Zm4 0 6 18 6-18M2 3l10 8L22 3M7 1l5 21 5-21"/>',
  swords: '<path d="m4 3 17 17M3 4l3-1 4 4-3 3Zm17-1L3 20m18-16-3-1-4 4 3 3M2 17l5 5m10 0 5-5"/>',
  deck: '<rect x="5" y="3" width="14" height="18" rx="1"/><path d="m12 7 4 5-4 5-4-5Z"/>',
  academy: '<path d="m2 8 10-5 10 5-10 5Zm4 3v6c4 3 8 3 12 0v-6M22 8v9"/>',
  replay: '<path d="M4.5 8.5a8 8 0 1 1-.5 7.5M4.5 4v4.5H.9"/><path d="m10 8.5 5.5 3.5-5.5 3.5Z"/>',
  settings: settingsGear(),
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.2 15.2 5.3 5.3"/>',
  play: '<path d="m8 5 11 7-11 7Z"/>',
  diamond: '<path d="m12 3 9 9-9 9-9-9Z"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  user: '<circle cx="12" cy="7.5" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
  friends: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v2"/>',
});

export function icon(name) {
  return `<svg class="icon" width="24" height="24" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${icons[name] || icons.deck}</svg>`;
}
