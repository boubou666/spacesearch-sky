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
S5 = "Sector 5 two-minute transit survey (periods up to ~13 d)"
SL = "Long-period search, southern CVZ, up to 26 sectors (sensitive to ~Neptune-size and larger only)"
LP_CAVEAT = ("This search only sees large planets: roughly Neptune-size or bigger (injection-recovery test: ~0% recovery below ~400 ppm depth). "
             "'Nothing found' does NOT mean 'no planets'.")
NOISY = 30   # n_events >= NOISY -> too noisy to search
# manual vetting verdicts for the long-period survey (given by the survey owner)
MANUAL = {
    349521875: "Manual vetting: eclipsing binary.",
    349790953: "Manual vetting: eclipsing binary.",
    373844472: "Manual vetting: variable star with outliers.",
    141608198: "Manual vetting: noise.",
    141806292: "Manual vetting: contaminated. 6.45 d (~0.2%) dimming is displaced ~25 arcsec from the star in 4 sectors: blended neighbour.",
    294272049: "Manual vetting: contaminated. Single dip at BTJD 2079.5; pixel check shows dimming ~51 arcsec from the star: blended neighbour.",
}
RANK = {"known": 5, "cand": 4, "flag": 3, "rej": 2, "none": 1}
OUTNAME = {"known": "known planet re-detected", "cand": "unresolved signal", "flag": "flagged by search, not individually reviewed",
           "rej": "signal rejected", "none": "nothing found"}
MAXSIG = 12

def trim(rows):
    """keep the most relevant signals: known first, then by SNR; return (rows, total)"""
    rows = sorted(rows, key=lambda r: (r[3] != "known", -(r[2] or 0)))
    return rows[:MAXSIG], len(rows)

svs = {}   # tic -> list of survey records
# --- sector 5
sv5 = {}
for t in p5[p5.state == "ok"].tic: sv5[t] = dict(s=S5, o="none", date=d5, n=[], sig=[])
scr_i = scr.drop_duplicates("tic").set_index("tic")
for r in sig.itertuples():
    e = sv5.get(r.tic)
    if e is None: continue
    flags = ";".join(str(f) for f in [r.hard_flags, r.soft_flags] if isinstance(f, str))
    e["sig"].append([clean(r.period, 4), clean(r.depth_ppm, 0), clean(r.snr, 1), r.status, flags, r.known_match if isinstance(r.known_match, str) else ""])
    if r.status == "known": e["o"] = "known"
    elif r.status == "candidate" and e["o"] != "known":
        e["o"] = "cand"
        if r.tic in scr_i.index:
            s = scr_i.loc[r.tic]
            binary = bool(s.known_binary) or str(s.simbad_type) in ("SB*", "EB*") or s.verdict == "contaminated"
            e["o"] = "rej" if binary else "cand"
            e["n"].append(", ".join([f"centroid/screening verdict: {s.verdict}"] + ([f"SIMBAD type {s.simbad_type}"] if isinstance(s.simbad_type, str) else []) +
                                    (["known binary"] if s.known_binary else []) + (["in TESS EB catalogue"] if s.in_tess_eb_catalog else [])) +
                          (" -> rejected as binary/blend." if binary else " -> NOT excluded as a false positive; unconfirmed."))
    elif r.status == "rejected" and e["o"] == "none": e["o"] = "rej"
for e in sv5.values():
    if e["o"] == "rej" and not e["n"]: e["n"].append("Transit-like signal(s) rejected by automated vetting (systematics, odd/even, secondary eclipse, too few transits...).")
    e["sig"], e["ns"] = trim(e["sig"])
for t, e in sv5.items(): svs.setdefault(t, []).append(e)
# --- long-period search
ok_l = pl[pl.state == "ok"]
noisy = set(ok_l[ok_l.n_events >= NOISY].tic)
svl = {}
for r in ok_l.itertuples():
    if r.tic in noisy: continue
    svl[r.tic] = dict(s=SL, o="none", date=dl, n=[f"{int(r.n_sectors)} sectors, baseline {int(r.baseline_d)} d, rms {r.rms_ppm:.0f} ppm. " + LP_CAVEAT], sig=[])
for r in lp.itertuples():
    e = svl.get(r.tic)
    if e is None: continue
    e["sig"].append([clean(r.period, 2) if r.kind == "periodic" or r.kind == "duo" else None, clean(r.depth_ppm, 0), clean(r.snr, 1), r.status,
                     str(r.flags) if isinstance(r.flags, str) else "", r.kind])
    st = r.status
    if st == "known": e["o"] = "known"
    elif st in ("candidate", "duo_candidate", "mono_candidate") and e["o"] != "known": e["o"] = "flag"
    elif st == "rejected" and e["o"] == "none": e["o"] = "rej"
for t, e in svl.items():
    if e["o"] == "known": e["n"].insert(0, "Known planet re-detected by the long-period search.")
    elif e["o"] == "flag": e["n"].insert(0, "Flagged by the automated search; not individually reviewed. This is NOT a candidate claim.")
    elif e["o"] == "rej": e["n"].insert(0, "Signal(s) rejected by automated vetting.")
    if t in MANUAL:
        e["o"] = "rej"; e["n"] = [MANUAL[t]] + e["n"][-1:]
    e["sig"], e["ns"] = trim(e["sig"])
for t, e in svl.items(): svs.setdefault(t, []).append(e)
print("long-period: ok", len(ok_l), "noisy (not drawn)", len(noisy), "too_few_sectors (not drawn)", int((pl.state != "ok").sum()))

alltic = sorted(svs)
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

checked = []; missing = 0
for t, lst in svs.items():
    if t not in co.index: missing += 1; continue
    c = co.loc[t]; h = tic2host.get(t)
    o = max((e["o"] for e in lst), key=RANK.get)
    checked.append(dict(tic=int(t), ra=round(float(c.ra), 5), dec=round(float(c.dec), 5), T=clean(c.Tmag, 2), d=clean(c.d, 1), o=o, sv=lst, host=h["n"] if h else None))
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

meta = dict(built=datetime.datetime.now().isoformat(timespec="seconds"), n_hosts=len(hosts), n_planets=int(len(pc)), n_checked=len(checked), n_lp_noisy=len(noisy), n_lp_toofew=int((pl.state != "ok").sum()))
for name, obj in [("hosts", hosts), ("checked", checked), ("stars", stars), ("constellations", constel), ("meta", meta)]:
    (DATA / f"{name}.json").write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
print("done", meta)
