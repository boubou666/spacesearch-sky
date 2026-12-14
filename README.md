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

Surveys (a star can appear in both, the panel shows each):
- Sector 5 two-minute transit survey (`output/s0005`).
- Long-period search, southern CVZ (`output/longperiod_south`): `state == ok` stars are drawn, except those with
  `n_events >= 30` (too noisy to search, not drawn) and `too_few_sectors` (not searchable, not drawn); counts are in `data/meta.json`.
  It only sees roughly Neptune-size and larger planets (about 0% recovery below ~400 ppm depth), so "nothing found" never means "no planets".
  Manual vetting verdicts are the `MANUAL` dict in `build_data.py` (add entries there as stars get reviewed);
  other candidate rows are shown as "flagged, not individually reviewed" and are not presented as candidates.

Outcome classes (per survey; the map colour is the highest-ranked one: known > unresolved > flagged > rejected > none): `none` (nothing found), `known` (known planet re-detected), `rejected` (signal rejected by vetting;
binary/blend/systematic), `flag` (long-period automated flag, not reviewed), `candidate` (sector-5 signal NOT excluded by automated vetting: unconfirmed, probably a false positive).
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
