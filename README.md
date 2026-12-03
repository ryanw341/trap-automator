<b>Module description:</b><br>
This module allows the GM to press a hotkey and select several premade traps and loot caches to instantly create on the map. The trap is instantly surrounded by four “Hints” that can only be seen with the prerequisite passive perception for each.
The exact same hint actors appear around loot caches that can also be created, forcing players to investigate and determine whether they have encountered a blessing or a curse. Ideally hints will be setup in a way vague enough that multiple hints in tandem are required to make this distinction.
Most importantly, the module allows the users to create and edit their own list of traps and caches; setting up multiple hint sets for each that will be chosen randomly decreasing the likelihood of players memorizing hints. All hints and traps can be manually adjusted after creation for further customization.
<br>
<br>
<b>Dependencies:</b><br>
This utilizes “Monks Active Tile Triggers” and the “Stealthy” modules.
 <br>
 <br>
<b>Recommended:</b><br>
“Item Piles” to set up caches.
I have another support module that enables actors to roll stealth upon creation and enables a minimum viewing distance, beyond which actors will not be able to be seen by players.

## Trap animations and trigger limits

In **Trap Details**, optionally browse for a WebM/MP4 file or paste a direct HTTPS video link. The animation covers the tile's footprint and plays for players in the same scene who currently have sight of its location. Hidden trap tiles can still play an effect; explored fog alone does not count as sight. The GM can also see the effect.

Playback is muted. **Animation duration** defaults to 3 seconds and can be set from 0.1 to 30 seconds; a shorter video ends naturally. The save prompt opens after viewing clients finish. A failed video or disconnected client produces a GM warning and the save continues after a bounded wait. External hosts must allow browser video playback and cross-origin access. No animation assets are bundled.

**Delete after this many triggers** accepts:

- **0:** unlimited activations, no automatic deletion.
- **1:** a single-use trap, such as a mine.
- **2 or more:** delete after that total number of activations.

An activation counts even if the player cancels their save. On the final use, the trap disables immediately to prevent another activation, then its tile and linked hint tokens are removed after resolution. The underlying hint actors are preserved. If the player disconnects before completing the save, cleanup occurs after a 10-minute fallback wait. A connected GM is required for these options.

Keep the GM's client open until resolution finishes. If that GM reloads or disconnects mid-resolution, an exhausted trap can remain disabled and need manual removal. Custom script macros are tracked until their returned promise finishes, so they should await any dialogs they open. Chat macros or macros that cannot report completion use the fallback timeout with a GM warning.

### Existing traps

Open the trap's **Tile Configuration**, then **Trap options**. You can set its animation and limit without redrawing it. The dialog shows its recorded activation count; **Reset trigger count and reactivate this trap** explicitly starts over. Uses from before enabling these options were not recorded.

New hints are automatically linked to their trap. Older hints have no reliable ownership record, so select that trap's hint tokens on the scene before opening Trap options, check **Link currently selected hint tokens to this trap**, and save. Only tokens using the Hint +2, +4, +6 or +10 actors can be linked. Hints already linked to another trap cannot be taken over. Unlinked hints must be removed manually.

## Trap saves and damage

### Trap descriptions

The trigger action and hazard are separate sentences: **"You step on a pressure plate. A crude mechanism roars as jagged scrap blades swing out from the wall!"**

Write a complete hazard description without a trigger introduction. Use `{location}` where the hazard emerges or is concealed; the module substitutes `floor`, `wall`, or `ceiling`. Choosing **Other** substitutes `surface`. Descriptions without a location placeholder remain valid, for example "Lightning flashes from the sky!" Common older `{trigger}` introductions in custom definitions are still recognized.

This changes newly created traps and caches. Already placed tiles keep their saved descriptions, since older data does not identify the original preset and location reliably. Custom wording is not rewritten. Save, damage, success/failure text, and hint mechanics are unchanged.

### Automatic resolution

**Automatic Trap Damage and Private DCs** is enabled by default in module settings. Existing generated trap actions use it after updating and reloading; traps do not need to be redrawn or their old macros re-imported.

The triggering player still receives the system's saving-throw dialog, including advantage, disadvantage, and bonus options. After the save, the module rolls the configured damage automatically on a failure, or on a success when half damage is enabled. Half damage rounds down. The chat card shows the save, outcome, dice, and damage amount. HP is not changed automatically.

The DC appears in a separate message authored by the GM and whispered only to GMs. It is omitted from the player's chat card and public save-roll target options. A GM must be connected for the GM-only DC message.

The module creates a small **Trap Automator - Automatic Rolls** macro when it needs to route the save prompt to another player through Monk's Active Tiles. Existing tiles and macros are not rewritten. To use a custom resolution macro instead, turn off **Automatic Trap Damage and Private DCs**; the selected macro then controls its own rolls and visibility.

## Tile sizes and hint placement

Version **1.0.8** corrects Foundry v14 tile-anchor coordinates in Trap Automator's hints and active-tile trigger geometry. Small, large, rectangular, rotated, and custom-anchor trap tiles use their actual footprint.

**Existing traps do not need to be redrawn.** Update the module and reload the world on connected clients. The correction applies at runtime to tiles marked as traps by this module. It preserves their positions, sizes, trigger settings, selected macros, and actions. Other active tiles and Foundry v13 retain their existing trigger handling.

New hints are arranged around the tile's actual center, accounting for rotation and each hint token's size. Previously created hint tokens are not repositioned, since they may have been placed manually.

Use the existing manifest URL to install or update:

```
https://raw.githubusercontent.com/ryanw341/trap-automator/main/module.json
```

## Development

Run `npm test` with Node 22 or newer. Tests cover tile geometry, movement crossings, existing traps, hint creation, preset wording, save and damage resolution, animation sequencing, trigger limits, and options editing. GitHub Actions runs the same suite on pushes and pull requests.
