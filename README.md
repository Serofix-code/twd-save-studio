# TWD Save Studio

A browser-based save editor for **The Walking Dead: The Telltale Definitive Series** (PC). You choose what happened in each episode, mark episodes as finished, or create new save slots. The game then reads those choices as if you had played them that way.

**Use it online:** open the GitHub Pages site for this repo. **Use it offline:** run `run-local.bat`.

Your save files are processed in your browser and never uploaded anywhere.

## What it can do

| Season | Where choices live | Editing |
|---|---|---|
| Season 1 + 400 Days | text values in `wd1_saveslotN.bundle` (`metadata_slot.prop`, `choices.prop`) | all 35 major choices, finished episodes |
| Season 2 | Season 1 copy in `wd2_saveslotN.bundle` (`season1.prop`) and its own choices in `_wd2_saveslotN_id.estore` | imported S1 choices + S2 choices |
| A New Frontier | event log `_wd3_saveslotN_id.estore` / `.epage` | S2 imports + S3 choices |
| The Final Season | event log `_wd4_...` | S1/S2 imports + S4 choices |
| Michonne | event log `_wdm_...` | Michonne choices |

The choice list (`data/catalog.json`) comes from the game's own `persistent.prop` tables. Those tables tell each episode which earlier dialog nodes to check, so the editor lists exactly the choices the game reads.

## Using it

1. Close the game.
2. Open the site, click **Open save folder** and pick `Documents\Telltale Games\The Walking Dead Definitive`. Chrome, Edge and Opera can save straight back to the folder. Firefox and Safari use **Pick files instead** and download a zip.
3. Pick a slot, set the episodes and choices, then click **Save to folder**. The original files are copied to `TWD Save Studio backups/<date>` first.
4. Use **Start next episode fresh** so the game doesn't resume an old mid-episode autosave. Choices take effect when the next episode starts.
5. If Steam Cloud reports a conflict when you launch, keep the **local** files.

## How the save format works

- All files are Telltale *MetaStream v6* (`6VSM`). Each file has a version table followed by default/debug/async sections. Sections may be zlib-compressed in `ZCTT` chunks.
- `.bundle` is a `ResourceBundle` holding several embedded `.prop` files.
- `.prop` is a `PropertySet`. Keys are Symbols: the CRC-64 (ECMA-182) of the lower-cased name.
- `.estore` / `.epage` is an `EventStorage` log. A choice is an `Executing Dialog Node` event whose value is `crc64("{node-guid}")`. Later episodes evaluate expressions such as `GUID-A | GUID-B` against this log.

`js/telltale.js` reads and writes all of these. `npm test` (or the commands below) re-serialises real saves and checks that the bytes come back identical.

```
node test/roundtrip.mjs "%USERPROFILE%\Documents\Telltale Games\The Walking Dead Definitive"
node test/model.mjs     "%USERPROFILE%\Documents\Telltale Games\The Walking Dead Definitive"
```

The tests only read your files.

## Rebuilding the catalog

`tools/build_catalog.py` regenerates `data/catalog.json` from the `persistent.prop` file of each season (extract them from `WDC_pc_ProjectSeasonN_data.ttarch2`, for example with ttarchext, game 67).

## Status

Every file type the editor writes round-trips byte-for-byte on real saves. Season 1 editing uses the same text values the game writes itself. Editing the later seasons' event logs is newer, so test in-game and keep the backups. Please report anything odd with the season, episode and choice involved.

## Disclaimer

Fan-made and unofficial. Not affiliated with Skybound, Telltale or AMC. No game files or assets are included. The catalog contains only choice names and dialog-node IDs.
