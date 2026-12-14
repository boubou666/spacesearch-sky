"""Build webapp/data/*.json from NASA Exoplanet Archive, HYG, d3-celestial, MAST and project outputs.
Run:  D:\\SpaceSearch\\.venv\\Scripts\\python webapp\\build_data.py  [--refresh]
Downloads are cached in webapp/data/cache (use --refresh to re-download)."""
import sys, io, json, datetime, pathlib
import requests, pandas as pd, numpy as np

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
DATA = HERE / "data"; CACHE = DATA / "cache"; CACHE.mkdir(parents=True, exist_ok=True)
REFRESH = "--refresh" in sys.argv

def fetch(name, url, **kw):
    p = CACHE / name
    if REFRESH or not p.exists():
        print("downloading", name)
        r = requests.get(url, timeout=300, **kw); r.raise_for_status()
        p.write_bytes(r.content)
    return p

def clean(x, nd=3):
    return None if x is None or (isinstance(x, float) and not np.isfinite(x)) else (round(float(x), nd) if isinstance(x, (float, np.floating)) else x)

# ---- 1. known planets -------------------------------------------------------
cols = "hostname,ra,dec,sy_dist,sy_vmag,tic_id,pl_name,pl_orbper,pl_rade,discoverymethod,disc_year,disc_facility"
pc = pd.read_csv(fetch("pscomppars.csv", "https://exoplanetarchive.ipac.caltech.edu/TAP/sync",
                       params={"query": f"select {cols} from pscomppars", "format": "csv"}))
hosts = []
for name, g in pc.groupby("hostname"):
    r = g.iloc[0]
    if not np.isfinite(r.ra) or not np.isfinite(r.dec): continue
    tic = None
    t = g.tic_id.dropna()
    if len(t): tic = int(str(t.iloc[0]).replace("TIC", "").strip())
    planets = [[p.pl_name, clean(p.pl_orbper, 4), clean(p.pl_rade, 2), p.discoverymethod, None if pd.isna(p.disc_year) else int(p.disc_year), p.disc_facility]
               for p in g.sort_values("pl_orbper").itertuples()]
    hosts.append(dict(n=name, ra=round(r.ra, 5), dec=round(r.dec, 5), d=clean(r.sy_dist, 1), v=clean(r.sy_vmag, 2), tic=tic, p=planets))
print(len(hosts), "hosts,", len(pc), "planets")
tic2host = {h["tic"]: h for h in hosts if h["tic"]}

# ---- 2. background stars + constellations ----------------------------------
hyg = pd.read_csv(fetch("hygdata_v41.csv", "https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv"),
                  usecols=["proper", "ra", "dec", "mag", "ci", "con", "bayer", "hip", "dist"], low_memory=False)
hyg = hyg[(hyg.mag <= 6.6) & (hyg.proper != "Sol")]
stars = []
for r in hyg.itertuples():
    nm = r.proper if isinstance(r.proper, str) else ""
    bayer = f"{r.bayer} {r.con}" if isinstance(r.bayer, str) and isinstance(r.con, str) else ""
    stars.append([round(r.ra * 15, 4), round(r.dec, 4), round(r.mag, 2), None if pd.isna(r.ci) else round(r.ci, 2), nm or bayer, None if pd.isna(r.dist) or r.dist > 5e4 else round(r.dist * 3.2616, 1)])
cl = json.loads(fetch("constellations.lines.json", "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.lines.json").read_text("utf-8"))
cn = json.loads(fetch("constellations.json", "https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.json").read_text("utf-8"))
names = {f["id"]: f["properties"]["name"] for f in cn["features"]}
constel = [dict(id=f["id"], name=names.get(f["id"], f["id"]), lines=f["geometry"]["coordinates"]) for f in cl["features"]]
centers = {f["id"]: f["geometry"]["coordinates"] for f in cn["features"]}
for c in constel: c["c"] = centers.get(c["id"])

# ---- 3. stars checked by the project ---------------------------------------
def mdate(p): return datetime.date.fromtimestamp(p.stat().st_mtime).isoformat()
o5, ol = ROOT / "output/s0005", ROOT / "output/longperiod_south"
p5 = pd.read_csv(o5 / "processed.csv"); pl = pd.read_csv(ol / "processed.csv")
sig = pd.read_csv(o5 / "signals.csv"); scr = pd.read_csv(o5 / "screened.csv")
lp = pd.read_csv(ol / "candidates_vetted.csv")
d5, dl = mdate(o5 / "processed.csv"), mdate(ol / "processed.csv")

ok5 = p5[p5.state == "ok"].tic.tolist(); okl = pl[pl.state == "ok"].tic.tolist()
alltic = sorted(set(ok5) | set(okl))
coord_p = CACHE / "tic_coords.csv"
have = pd.read_csv(coord_p) if coord_p.exists() and not REFRESH else pd.DataFrame(columns=["ID", "ra", "dec", "Tmag", "Vmag", "d"])
have["ID"] = have.ID.astype("int64")
need = [t for t in alltic if t not in set(have.ID)]
if need:
    from astroquery.mast import Catalogs
    parts = [have]
    for i in range(0, len(need), 400):
        print("MAST TIC", i, "/", len(need))
        t = Catalogs.query_criteria(catalog="Tic", ID=need[i:i + 400]).to_pandas()
        parts.append(t[["ID", "ra", "dec", "Tmag", "Vmag", "d"]])
    have = pd.concat(parts); have["ID"] = have.ID.astype("int64")
    have = have.drop_duplicates("ID"); have.to_csv(coord_p, index=False)
co = have.set_index("ID")

def verdict_text(r):
    bits = [f"screen verdict: {r.verdict}"]
    if isinstance(r.simbad_type, str): bits.append(f"SIMBAD type {r.simbad_type}")
    if r.known_binary: bits.append("known binary")
    if r.in_tess_eb_catalog: bits.append("in TESS EB catalogue")
    return ", ".join(bits)

info = {}  # tic -> dict(survey, outcome, notes)
for t in ok5: info[t] = dict(s="Sector 5 transit survey", o="none", date=d5, notes=[], sig=[])
for t in okl: info.setdefault(t, dict(s="Southern-CVZ long-period survey", o="none", date=dl, notes=[], sig=[])) \
                if t not in info else info[t].update(s2="Southern-CVZ long-period survey")
scr_i = scr.set_index("tic")
for r in sig.itertuples():
    e = info.get(r.tic)
    if not e: continue
    flags = ";".join(str(f) for f in [r.hard_flags, r.soft_flags] if isinstance(f, str))
    e["sig"].append([clean(r.period, 4), clean(r.depth_ppm, 0), clean(r.snr, 1), r.status, flags, r.known_match if isinstance(r.known_match, str) else ""])
    if r.status == "known": e["o"] = "known"
    elif r.status == "candidate" and e["o"] != "known":
        e["o"] = "candidate"
        if r.tic in scr_i.index:
            s = scr_i.loc[r.tic]; s = s.iloc[0] if isinstance(s, pd.DataFrame) else s
            binary = bool(s.known_binary) or str(s.simbad_type) in ("SB*", "EB*") or s.verdict == "contaminated"
            e["o"] = "rejected" if binary else "candidate"
            e["notes"].append(verdict_text(s) + (" -> rejected as binary/blend" if binary else " -> NOT excluded as a false positive, unconfirmed"))
    elif r.status == "rejected" and e["o"] == "none": e["o"] = "rejected"
for t, g in lp.groupby("tic"):
    e = info.get(t)
    if not e: continue
    for r in g.itertuples():
        e["sig"].append([clean(r.period, 2) if r.kind == "duo" else None, clean(r.depth_ppm, 0), clean(r.snr, 1), r.status, str(r.flags) if isinstance(r.flags, str) else "", r.kind])
    if (g.status != "rejected").any():
        e["o"] = "candidate"; e["notes"].append("long-period single/double transit event(s) not (yet) rejected by automated vetting; unconfirmed")
    elif e["o"] == "none": e["o"] = "rejected"
for e in info.values():
    if e["o"] == "rejected" and not e["notes"]:
        e["notes"].append("Transit-like signal(s) rejected by automated vetting (systematics, odd/even, secondary eclipse, too few transits...)")

checked = []; missing = 0
for t, e in info.items():
    if t not in co.index: missing += 1; continue
    c = co.loc[t]
    h = tic2host.get(t)
    checked.append(dict(tic=int(t), ra=round(float(c.ra), 5), dec=round(float(c.dec), 5), T=clean(c.Tmag, 2), d=clean(c.d, 1),
                        s=e["s"] + (" + " + e["s2"] if "s2" in e else ""), o=e["o"], date=e["date"], n=e["notes"], sig=e["sig"],
                        host=h["n"] if h else None))
print(len(checked), "checked,", missing, "w/o coords")
from collections import Counter; print(Counter(c["o"] for c in checked))

# known hosts: tag if checked
chk_by_tic = {c["tic"]: c for c in checked}
for h in hosts:
    c = chk_by_tic.get(h["tic"]) if h["tic"] else None
    if c: h["ours"] = c["o"]

ff = DATA / "our_findings.json"
if not ff.exists():
    ff.write_text(json.dumps({"_note": "UNCONFIRMED candidates only. See README for the schema.", "candidates": []}, indent=2))

meta = dict(built=datetime.datetime.now().isoformat(timespec="seconds"), n_hosts=len(hosts), n_planets=int(len(pc)), n_checked=len(checked))
for name, obj in [("hosts", hosts), ("checked", checked), ("stars", stars), ("constellations", constel), ("meta", meta)]:
    (DATA / f"{name}.json").write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
print("done", meta)
