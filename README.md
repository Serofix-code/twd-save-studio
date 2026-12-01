# TWD Save Studio

A browser-based save editor for **The Walking Dead: The Telltale Definitive Series** (PC). You choose what happened in each episode, mark episodes as finished, or create new save slots. The game then reads those choices as if you had played them that way.

**Desktop app (recommended):** download `TWD Save Studio.exe` from [Releases](https://github.com/Serofix-code/twd-save-studio/releases/latest) and run it. No install is needed.
**Use it online:** open the [GitHub Pages site](https://serofix-code.github.io/twd-save-studio/). **Use it offline:** run `run-local.bat`.

Your save files stay on your PC. Nothing is uploaded anywhere.

## Desktop app

The .exe uses the same editor and adds three things:

- **Finds your saves on its own.** It looks in `Documents\Telltale Games\The Walking Dead Definitive` (OneDrive-redirected Documents included), loads every slot at startup, and saves straight back. Before each save it copies the original files to `TWD Save Studio backups\<date>`.
- **Shows a picture next to each choice.** The pictures come from your own copy of the game: the app finds the install through Steam, reads the game's `.ttarch2` archives and converts the textures. The app ships none of the game's art. It caches the pictures in `%LOCALAPPDATA%\TWD Save Studio\images`.
  - A choice gets its own picture when the game has one for it on a stats screen. That covers Season 1 Episode 1, A New Frontier and The Final Season.
  - Other choices show artwork for their episode, drawn greyed out so you can tell the two apart. The game has no picture for those exact choices; Episode 2's leg-chopping choice is one example.
- **Remembers folders.** Use **Change save folder** or **Locate game** if your setup is unusual.

Windows SmartScreen may warn about an unsigned app. Click *More info → Run anyway*. The app needs the Microsoft Edge WebView2 runtime, which Windows 10/11 already include.

Build it yourself:

```
python -m pip install -r desktop/requirements.txt
python desktop/build.py
```

The output is `dist/TWD Save Studio.exe`. `desktop/ttarch.py` holds the archive reader (Telltale's Blowfish variant plus zlib chunks) and the texture decoder (BC1–BC5 via Pillow). `data/images.json` maps each choice to a texture name in the game's archives.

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

Fan-made and unofficial. Not affiliated with Skybound, Telltale or AMC. No game files or assets are included: the catalog contains only choice names and dialog-node IDs, and the image map contains only texture names. The desktop app reads the pictures from your own installed copy of the game.
