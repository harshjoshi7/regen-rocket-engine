"""Run every calculation and write web/data for the viewer. About 3 minutes."""
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from pathlib import Path

import numpy as np

from regen.design import PA, R_U, Engine, film_holes, injector
from regen.film import EXPECTED, WEAK
from regen.flow import NozzleFlow
from regen.offdesign import tables

OUT = Path(__file__).parent / "web" / "data"
# still air at each altitude: pressure [Pa], temperature [K], US Standard Atmosphere 1976
AIR = {0: (101325.0, 288.15), 5: (54020.0, 255.65), 10: (26436.0, 223.15)}


def scales(eng):
    """Chamber total state of the perfect gas used by the flow solver."""
    R = R_U / (eng.gas["mw"] * 1e-3)
    return R, eng.inp.pc / (R * eng.gas["T0"])


def solve(alt, steps=9000, nx=(150, 170), nr=(36, 34)):
    eng = Engine()
    R, rho0 = scales(eng)
    pa, Ta = AIR[alt]
    f = NozzleFlow(eng.contour, eng.gamma, pa / eng.inp.pc, pa / (287.05 * Ta) / rho0, (eng.x, eng.mach), nx, nr)
    f.run(300, 0.3)
    f.run(steps - 1300)
    # average the last 1000 steps, so that any remaining flutter of the plume is smoothed
    keep = np.zeros_like(f.U)
    for _ in range(20):
        change = f.run(50)
        keep += f.U / 20
    f.U = keep
    return alt, f, change


def first_shock(p):
    """Index of the first strong pressure rise along the axis: the first peak of the slope of log p that
    reaches half of the largest one. A later shock can be slightly stronger than the first."""
    d = np.diff(np.log(p))
    peak = (d[1:-1] >= d[:-2]) & (d[1:-1] > d[2:]) & (d[1:-1] > 0.5 * d.max())
    return 1 + int(np.argmax(peak))


def summary(eng, f):
    F = f.fields()
    m, s = f.plane(f.ie - 1)
    a = 0.5 * (f.X[1:] + f.X[:-1])
    ideal = np.sqrt(f.g) * (2 / (f.g + 1)) ** ((f.g + 1) / 2 / (f.g - 1))
    M = F["mach"][:f.nn]
    rc = 0.25 * (f.R[1:, 1:] + f.R[1:, :-1] + f.R[:-1, 1:] + f.R[:-1, :-1])
    sonic = []
    for j in range(f.nn):
        i = int(np.argmax(M[j, :f.ie] > 1))
        t = (1 - M[j, i - 1]) / (M[j, i] - M[j, i - 1])
        sonic.append([a[i - 1] + t * (a[i] - a[i - 1]), rc[j, i - 1] + t * (rc[j, i] - rc[j, i - 1])])
    jump = f.ie + first_shock(F["p"][0, f.ie:])
    return dict(cd=m / ideal, cf_vac=s, sonic=sonic, shock_x=float(0.5 * (a[jump] + a[jump + 1])),
                exit_mach_axis=float(M[0, f.ie - 1]), exit_mach_wall=float(M[-1, f.ie - 1]))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    eng = Engine()
    i, k = eng.inp, eng.contour
    R, rho0 = scales(eng)
    cool = {film: {heat: eng.cool(s, k) for heat, s in (("nominal", 1.0), ("high", 1.2), ("low", 0.8))}
            for film, k in (("expected", EXPECTED), ("weak", WEAK), ("none", None))}
    o = cool["expected"]["nominal"]
    inj = injector(eng, o["Tb"][0])
    rt = eng.rt
    with ProcessPoolExecutor(3) as ex:
        runs = list(ex.map(solve, AIR))
    flows = {}
    for alt, f, change in runs:
        F, info = f.fields(), summary(eng, f)
        ghost = np.arange(F["p"].shape[0])[:, None] >= f.nn
        ghost = ghost & (np.arange(F["p"].shape[1])[None] < f.ie)
        fields = [F["mach"], F["T"] * eng.gas["T0"], F["p"] * i.pc / 1e5,
                  np.hypot(F["u"], F["v"]) * np.sqrt(i.pc / rho0), F["u"] * np.sqrt(i.pc / rho0),
                  F["v"] * np.sqrt(i.pc / rho0)]
        data = np.concatenate([(f.X * rt).ravel(), (f.R * rt).ravel()] + [np.where(ghost, 0, q).ravel() for q in fields])
        data.astype("<f4").tofile(OUT / f"flow_{alt}km.bin")
        info["sonic"] = (np.array(info["sonic"]) * rt).round(6).tolist()
        info["shock_x"] *= rt
        flows[alt] = dict(info, ni=len(f.X) - 1, nj=len(f.R) - 1, nn=f.nn, ie=f.ie, change=change)
        print(alt, "km", {q: v for q, v in flows[alt].items() if q != "sonic"})
    wall = lambda c: ({q: np.round(v, d).tolist() for q, v, d in (
        ("q", c["q"] / 1e6, 4), ("Twg", c["Twg"], 1), ("Twc", c["Twc"], 1), ("Tb", c["Tb"], 1), ("p", c["p"] / 1e5, 3),
        ("v", c["v"], 2), ("hg", c["hg"], 0), ("Tsat", c["T_sat"], 1), ("margin", c["margins"], 3), ("Taw", c["Taw"], 0))}
            | dict(min_margin=c["margin"], Q=c["Q"], dp=c["dp"], film=c["film"] and dict(L=c["film"]["L"], eta=c["film"]["eta"].round(4).tolist())))
    walls = {film: {heat: wall(c) for heat, c in cases.items()} for film, cases in cool.items()}
    throat = int(np.argmin(abs(eng.x - k.xt)))
    film = dict(film_holes(eng, o["Tb"][0]), flow=eng.film_flow, Tif=o["film"]["Tif"], eta_throat=o["film"]["eta"][throat],
                of_core=eng.of_core, of_layer=eng.of_layer, isp_without=Engine(replace(i, film=0.0)).isp)
    w = o["p"] - i.pc / (1 + (eng.gamma - 1) / 2 * eng.mach ** 2) ** (eng.gamma / (eng.gamma - 1))
    bend = float((w * eng.width ** 2 / (2 * (i.wall_mm * 1e-3) ** 2)).max())
    data = dict(
        inputs=dict(i.__dict__), stations=dict(x=eng.x.round(6).tolist(), r=eng.r.round(6).tolist(), mach=eng.mach.round(4).tolist(),
                                              width=eng.width.round(6).tolist(), height=eng.height.round(6).tolist()),
        geometry=dict(rt=rt, rc=k.rc, re=k.re, length=k.length, xt=k.xt, lcyl=k.lcyl),
        performance=dict(thrust=eng.thrust, isp=eng.isp, isp_vac=eng.isp_vac, mdot=eng.mdot, fuel=eng.fuel, lox=eng.lox,
                         cstar=eng.cstar, cstar_ideal=eng.cstar_ideal, cf=eng.cf, Tc=eng.case.chamber.T, T0=eng.gas["T0"],
                         gamma=eng.gamma, pe=eng.exit["p"]),
        walls=walls, film=film, wall_bending_stress=bend, flows=flows,
        injector={q: (float(v) if isinstance(v, float) else v) for q, v in inj.items()})
    (OUT / "engine.json").write_text(json.dumps(data, default=float))
    (OUT / "bench.json").write_text(json.dumps(tables(eng), separators=(",", ":")))


if __name__ == "__main__":
    sys.exit(main())
