# Changelog

## 1.0.8

- Fixed trap triggering on non-1x1 tiles in Foundry v14 by using matching anchor-aware geometry for containment and movement crossings.
- Applied the correction to existing Trap Automator traps at runtime. No redrawing or migration is required; saved tile data, macros, and actions are preserved.
- Fixed newly created hint groups being offset toward a tile corner. Hint placement now respects tile anchors, rotation, scene grid dimensions, and individual hint-token sizes.
- Preserved v13 placement and trigger behavior, plus normal handling for unrelated active tiles.
- Added 40 automated regression tests and CI checks. Integration checks also exercised the movement dispatcher from MATT 14.01 and the Horse's Active Tiles fork.
