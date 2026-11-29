# Browser duel field

`static/duel-scene.js` ports the owned programmatic DuelCity composition to
Three.js. It uses the original mac client camera, card coordinates, corner
engravings, native clean-plate artwork, and the geometry of the six machined
field instruments. Three.js is vendored at version 0.180.0 under its MIT license
in `static/lib/three/LICENSE`; its exact files and hashes are recorded in
`manifest.json`. Run `python3 tools/web/vendor_three.py` to restore those files.
The browser fetches everything from the game server; deployment needs no npm.

The selectable `classic` field uses the native overhead camera and FOV 30;
the four integrated courts omit mates locally without altering saved appearance
preferences. The far hand fan reverses its offset yaw by controller, while
moving deck/extra cards share the native static-pile yaw and 0.9 scale.

Field battle values use the exported AtkDef font, native translucent `bg_01`
backing, position-dependent primary/secondary sizes, and original label anchors.
Original and current attack/defence values come from the server core; increases
are cyan and decreases red. Face-down and moving/activating cards hide labels.
Level/rank/LINK and XYZ material counts use the original sprite assets. Asset
geometry and hashes are recorded in `assets/mac-duel-labels/manifest.json` and
can be regenerated with `python3 tools/web/export_native_duel_labels.py`.

The reference implementation lives in:

- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Runtime/CameraManager.cs`
- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Duel/GameCard.cs`
- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Duel/BG/DuelSceneCourtMarkings.cs`
- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Duel/BG/DuelSceneFieldInstruments.cs`
- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Duel/BG/DuelSceneFieldProps.cs`
- `clients/unity/Assets/Scripts/YuGiOhFight/Client/Duel/BG/DuelScenePhotoBackdrop.cs`

```js
import {mountDuelScene} from '/duel-scene.js';
const scene = mountDuelScene(host, {
  playerId: user.id,
  onCard(card, reference, ui) { /* card inspection or candidate selection */ },
  onZone(reference, ui) { /* native zone selection or pile inspection */ },
  onPhase(ui) { /* open current legal phase actions */ },
  onHover(card, reference, ui) { /* card is null after leaving a card */ },
  onBackground(ui) { /* close contextual card actions */ },
  onContextMenu(card, reference, ui) { /* right-click; never a duel response */ },
});
scene.update(snapshot);
// Read-only replay seeks reset cards, transient effects and event history:
scene.update({...recordedFrame, prompt: null, animations_enabled: false}, {seek: true});
scene.setSelection([{player: 0, location: 4, sequence: 2}]);
// Before replacing the containing page:
scene.dispose();
```

The host needs a concrete height; the scene tracks its size with
ResizeObserver. `onCard` receives the public card and a second argument with
`player`, `zone`, `location`, `sequence`, and matching native `actions`.
`onZone` receives that same reference shape. These player indices always refer
to the engine, even when player 1 is viewed from the near side. AI spectators
use `snapshot.board.viewer_side` when no participant matches `playerId`.

`ui` contains `x`, `y`, `anchorX`, `anchorY`, `width`, `height`, `clientX`,
`clientY`, `source`, `button` and `key`. The first coordinates and anchor are
logical host pixels, corrected for stage scaling; client coordinates remain
browser pixels. The anchor is the projected card or hit object's centre.
`source` is `pointer` or `keyboard`. `scene.project(reference)` projects a
card/zone again for contextual action positioning. The original two-argument
card and one-argument zone handlers remain compatible.

Native cards use left-button release to show description and contextual
buttons. The browser likewise invokes `onCard` once for a single click, and
suppresses the second click of a double click. Hover lifts hand cards and a
clicked hand stays appealed until another card, background or Escape is used.
Right-click invokes only `onContextMenu`. Keyboard arrows navigate cards,
available zones, piles and portals; Enter/Space invokes the same callback.
Place-selection prompts retain the matching engine zone even if a card
occupies it. Closest ray hits take precedence over farther cards, and invisible
pile colliders cannot steal input. Pile and portal references aggregate their
legal candidate `actions`, allowing extra-deck and grave actions in the host.

Selection and available-action effects are hollow outlines so card artwork
remains visible. Deck/extra stacks use individually spaced card-edge instances
grounded on the court, rather than a solid grey elevated box. Card textures
retain a visible back until image or fallback loading completes. Room
`settings.master_rule` moves the legacy two pendulum selectors to native raised
anchors when the rule is 3 or earlier.

`update` highlights the engine's current prompt candidates and plays native
`snapshot.events` with increasing numeric `id` values. Draws carry only a
player and count. Summons and moves may carry an already public card identity;
hidden cards remain hidden. Ordinary history keeps 64 events; rooms with
presentation synchronization also retain the complete current native batch.

New `attack` events carry `native_message: 110` and public `from`/`to`
locations, with `to: null` for a direct attack. This is an attack declaration:
it shows the native nine-point arrow, waits 200 ms, and keeps the arrow through
the response and chain. It does not move the attacker or play a strike sound.
Direct attacks also show the Mac 360×66 cue for one second. `battle` events
(`native_message: 111`) supply both damage-calculation ATK/DEF, position and
destruction flags, so the 1000/1250 ms strike and guard use those values rather
than a later field query. `damage_next` reflects the immediately following raw
packet, including across native `step()` returns: only an adjacent Damage
packet starts LP presentation at the 400/650 ms impact, while return movement
continues. Parent card movement and the attack offset compose continuously.

`attack_disabled` (112), `attack_end` (Win or SelectBattleCmd), phase changes,
terminal states, seeks and disposal clear declaration arrows. Old stored
`attack` events without `native_message` retain their earlier strike behavior;
the missing original packets cannot be reconstructed from those recordings.
Combat events publish no hidden card identity. Initial snapshots and
reconnects do not replay historical attacks.
Replay `update(frame, {seek: true})` resets the public-event cursor to that
frame, so advancing again after a rewind plays the next frame's events.
`setScene(id)` switches between the existing clean plates for `duel-city`,
`battle-academy`, `ancient-egypt`, and `skyscraper`; geometry currently retains
the DuelCity instrument design. `playAttack(from, to)` is also available for
explicit animation previews.

Cards use complete `/card-image/{code}` textures, the original protector
textures, perspective, contact shadows, fanned hands, defense rotation and
native spell-card scaling. Hidden cards never request a face image. Browser
draw, movement, summon-ring and attack animations are newly implemented; the
Unity particle systems, proprietary shaders, timelines, monster cut-ins and
full-screen summon videos have not been ported. This is a native-source field
port, not a Unity WebGL export or a claim that those effects are identical.

Validation:

```sh
node --test tests/web/js/test_duel_scene.mjs
node --test tests/web/js/test_scene_interaction.mjs
python3 -m unittest tests.web.python.test_duel -v
```
