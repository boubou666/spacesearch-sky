# SpaceSearch sky

Static, no-backend sky map of known exoplanet host stars plus the stars this project checked.

## Run
```powershell
cd D:\SpaceSearch\webapp
python -m http.server 8000     # then open http://localhost:8000
```
(Must be served over http; opening index.html from disk can't load the JSON.)

## Refresh the data
```powershell
D:\SpaceSearch\.venv\Scripts\python D:\SpaceSearch\webapp\build_data.py            # uses cached downloads
D:\SpaceSearch\.venv\Scripts\python D:\SpaceSearch\webapp\build_data.py --refresh  # re-download everything
```
Sources: NASA Exoplanet Archive TAP `pscomppars` (plain select), HYG v4.1 stars (mag <= 6.6),
d3-celestial constellation lines, MAST TIC catalogue (coordinates of checked stars), and
`output/s0005/{processed,signals,screened}.csv` + `output/longperiod_south/{processed,candidates_vetted}.csv`.
Downloads are cached in `data/cache/` (TIC coordinates are only queried for new stars).
Re-run after each new survey/vetting round; to add a survey, extend the "checked stars" section of `build_data.py`.
The "processed" date shown in the UI is the modification date of the processed.csv file.

Outcome classes: `none` (nothing found), `known` (known planet re-detected), `rejected` (signal rejected by vetting;
binary/blend/systematic), `candidate` (signal NOT excluded by automated vetting: unconfirmed, probably a false positive).
Stars that failed processing (download errors, no data) are not drawn.

## Our findings layer
`data/our_findings.json`, empty by default; the layer is hidden by default and everything in it is labelled UNCONFIRMED.
```json
{"candidates": [{"name": "TIC 123 b?", "tic": 123, "ra": 100.0, "dec": -30.0, "period": 5.2,
  "depth_ppm": 500, "snr": 9, "status": "unvetted", "vetting": "how it was vetted", "notes": "free text"}]}
```
(`ra`, `dec` in degrees.)

## Features
Pan (drag) / zoom (wheel, +/-), search by star/planet/TIC, layer toggles, filters (method, planet count, year, TESS-discovered),
"Highlight sky we tested" (+ dim everything else), observer lat/lon/time with horizon and zenith.
Libraries: d3 v7 vendored in `lib/`.
