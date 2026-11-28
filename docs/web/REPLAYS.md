# Browser replay directory and player

`static/replay-browser.js` and `static/replay-browser.css` preserve the native
`FightClient.Academy.RenderReplays` directory geometry: search, a 192×48 sort
button, 57% list, 43% detail preview, 84px rows on a 96px pitch, native fonts,
frames and selected corners. Both application themes use the same geometry.

Mount the directory into a host with a concrete height:

```js
import {mountReplayBrowser} from '/replay-browser.js';
const browser = mountReplayBrowser(host, {
  api, // the application's authenticated API wrapper
  userId: user.id,
  onCard(card, reference) { /* optional visible-card inspector */ },
  onError(error) { /* optional host notification */ },
});
await browser.ready;
// Optional manual reload:
await browser.refresh();
// Before changing route or account:
browser.dispose();
```

The component imports `duel-scene.js` only when a stored recording is opened.
Within the mac client stage, playback uses the full stage and hides the menu
header/footer; returning or disposing restores the replay directory geometry.
An optional `loadScene: () => import('/duel-scene.js')` can share host module
loading. If `onCard` is omitted, the player provides a built-in card inspector
using the existing card API. Hidden cards do not request a card face or card
metadata. Pile inspection displays the codes present in the stored viewer
snapshot and card backs for codes of zero.

`GET /api/replays` supplies an authenticated user's summaries, including
`frame_count`, `mode`, `turns` and `updated_at`. `GET /api/replays/{id}` supplies
the final snapshot and, for new recordings, `frames: [snapshot, ...]`. Frames
are captured from the owner's actual engine view by revision, include initial
and final state, and retain public animation events. The server removes
interactive prompt responses and private AI configuration. The browser also
sets every displayed frame's `prompt` to null and clears selected candidates.
There are no duel response, surrender or visibility-switch actions in the
replay component.

The player supports pause, restart, previous/next step, timeline seeking and
0.5×/1×/2×/4× speed. At 1× it advances one stored state per second. This is
playback of the recorded state sequence, rather than original wall-clock
timing or native YRP packet execution. Seeking resets transient scene effects
and the event cursor, allowing subsequent forward events to play again.

The server caps each owner's timeline at 400 frames and 8MiB. For a capped
recording, `frames_truncated` indicates that the initial state and recent
sequence were retained; the UI states that some early segments are missing.
Older records without valid frames remain searchable and expose their stored
final result and visible log. They do not show a playback action.

Directory actions include rename, JSON export and delete. Custom `name` values
take precedence over generated player-name titles; blank or absent names retain
the original fallback. Rename uses `PUT /api/replays/{id}` with `{name}` and
refreshes the directory while preserving the selected recording. Delete uses
`DELETE /api/replays/{id}` with an empty JSON body only after the user confirms
the named record in the component's own modal. Cancel and Escape issue no
mutation. Failed actions keep the dialog open for retry. The modal traps focus
and disables its controls during a request.

JSON export obtains a fresh authenticated recording using the same detail GET,
downloads its server-sanitized JSON through a temporary Blob URL, and releases
that URL. Browser credentials and AI preferences are not serialized. Disposing
the component on account or route change invalidates pending action results
and pending exports, closes its own dialog and releases download resources.

Native `.yrp`/`.yrp3d` import, offline god view and deterministic native video encoding are not
part of this browser API. Future native playback requires a native replay
decoder, recorded OCG packets or complete deterministic initial state, seed
and responses, plus the matching engine version. Existing final snapshots
cannot supply that missing history.

Validation:

```sh
node --test tests/web/js/test_replay_browser.mjs
node --test tests/web/js/test_duel_scene.mjs
```

The replay tests exercise selection races, escaping, read-only frames,
rewinding, hidden-card inspection, timer cancellation and asynchronous scene
disposal against the shipped module with stubbed DOM rendering and WebGL. They
also cover confirmation/cancel, failure/retry, metadata-only rename responses,
account disposal during mutation/export and download cleanup.

## Browser audio and video capture

Playback uses the exported native duel sound effects and field BGM loop points, with a separate Replay mix. Play and export resume audio from the user gesture. Seek, stop, changing records and disposal reset sounds and pending cut-ins; late loads cannot restart the old record. The recorder clones a borrowed game-audio stream and composites the scene, HUD and active summon overlay. It leaves the speaker mix running and never opens a microphone. MediaRecorder negotiates WebM or supported MP4; this is real-time browser capture, not the native fixed-frame encoder.
