# Changelog

## 1.1.0

- Add optional WebM/MP4 animations from a Foundry file or direct HTTPS link. Viewers in the same scene with current sight of the trap see the animation before the save prompt opens.
- Add per-trap trigger limits: 0 for unlimited, 1 for a single-use mine, or any positive whole number. The final activation disables the trap immediately, then deletes its tile and linked hints after resolution, including cancelled saves.
- Add Trap options to the tile configuration for existing traps, including a count reset and explicit linking of selected older hint tokens. Unlinked hints and hints belonging to other traps are preserved.
- Bound video loading and playback waits so an unavailable animation cannot prevent a save. Keep a fallback cleanup timer for disconnected players.

- Compose the trigger action and hazard description as separate sentences, so observation triggers no longer place the character on a wall or ceiling.
- Convert bundled trap and cache flavor to standalone descriptions and substitute the selected location only inside those descriptions. Other uses "surface".
- Preserve normal sentence subjects and prepositions, including "You hear" and "from the sky". Support the common placeholder introductions in older custom definitions.
- Add description-writing guidance to the trap editor and regression coverage for all 88 bundled presets in four locations.
- Existing placed tiles retain their saved text. Their original definition key and location were not stored, so this update does not guess at or overwrite GM-edited descriptions.

## 1.0.9

- Roll configured trap damage automatically after the player's saving throw, including rounded-down half damage on successful saves when configured.
- Keep the player's native save prompt for advantage, disadvantage, and bonuses. No automatic HP changes.
- Show the trap DC in a separate GM-authored, GM-only message; omit it from player chat cards and public roll target options.
- Apply automatic resolution to existing generated trap actions without rewriting their tiles or selected macros. Add a setting to use a custom macro instead.
- Use Monk's Active Tiles' existing player routing through a module-managed macro. Preserve unrelated actions and support legacy quoted trap arguments.
- Add regression tests for damage, privacy, player routing, and existing-trap compatibility.

## 1.0.8

- Fixed trap triggering on non-1x1 tiles in Foundry v14 by using matching anchor-aware geometry for containment and movement crossings.
- Applied the correction to existing Trap Automator traps at runtime. No redrawing or migration is required; saved tile data, macros, and actions are preserved.
- Fixed newly created hint groups being offset toward a tile corner. Hint placement now respects tile anchors, rotation, scene grid dimensions, and individual hint-token sizes.
- Preserved v13 placement and trigger behavior, plus normal handling for unrelated active tiles.
- Added 40 automated regression tests and CI checks. Integration checks also exercised the movement dispatcher from MATT 14.01 and the Horse's Active Tiles fork.
