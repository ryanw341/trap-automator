# Changelog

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
