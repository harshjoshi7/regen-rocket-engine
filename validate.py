"""Compare the models with published values and exact solutions. Writes results/validation.md."""
import json
from pathlib import Path

import cantera as ct
import numpy as np
from scipy.optimize import brentq

from regen import cooling, film
from regen.contour import Contour
from regen.design import R_U, Engine, area_mach, swirl
from regen.thermochem import RocketCase

ROOT = Path(__file__).parent
rows = []


def check(what, source, ref, got, tol, unit=""):
    err = got / ref - 1
    rows.append((what, source, ref, got, err, tol, unit, abs(err) <= tol))


# --- combustion: the CEA/RPA values printed for the IPSA Arrax engine, LOX/ethanol, 10 bar, O/F 1.5
SRC = "EUCASS 2025-402, Tables 1 and 2 (CEA/RPA)"
c = RocketCase("C2H5OH(L)", "O2(L)", 1.5, 10e5)
check("Chamber temperature", SRC, 3123, c.chamber.T, 0.005, "K")
check("Product molar mass", SRC, 22.04, c.chamber.MW, 0.005, "g/mol")
check("Ideal c*", SRC, 1710, c.cstar, 0.005, "m/s")

# --- heat load: the same engine, water cooled, hot-fire test 9: 134.9 kW into the water
eta, g = 0.87, c.gas
g.TPX = c.chamber.T, 10e5, c.chamber.X
gas = dict(T0=c.chamber.T * eta ** 2, g=g.cp / g.cv, cp=g.cp_mass, mw=c.chamber.MW)
rt = np.sqrt(1000 / (1.24 * 10e5) / np.pi)            # 1 kN, sea-level thrust coefficient 1.24
k = Contour(rt, (0.045 / rt) ** 2, 2.6, 1.3, 25, 20, 12, 0.8)
x = np.linspace(0, k.length, 200)
r = k(x)
M = [area_mach(max((a / rt) ** 2, 1), 1.148, b > k.xt) for a, b in zip(r, x)]
loads = {}
for Tw in (350, 400, 500):
    q = np.array([cooling.bartz(gas, 10e5, c.cstar * eta, 2 * rt, 0.941 * rt, (a / rt) ** 2, m, Tw)
                  * (cooling.adiabatic_wall(gas, m) - Tw) for a, m in zip(r, M)])
    loads[Tw] = float(np.sum(q * 2 * np.pi * r * np.hypot(np.gradient(x), np.gradient(r)))) / 1e3
check("Total heat load, wall at 400 K", "EUCASS 2025-402, measured, test 9", 134.9, loads[400], 0.20, "kW")

# --- burnout limit against NASA's individual tests: pressure psia, bulk F, ft/s, Tsat F, CHF
TESTS = [(206, 249, 9.7, 332, 1.57), (222, 256, 15.8, 338, 2.28), (224, 180, 56.8, 339, 5.47), (204, 185, 9.9, 331, 1.78),
         (214, 153, 19.5, 335, 2.88), (259, 133, 39.4, 351, 4.37), (223, 116, 74.1, 339, 6.99), (220, 223, 15.3, 337, 2.25),
         (202, 288, 62.4, 331, 3.69), (205, 304, 28.2, 332, 1.76), (365, 134, 36.6, 380, 4.75), (336, 71, 38.2, 373, 4.54),
         (299, 72, 21.3, 363, 2.96), (319, 159, 76.7, 368, 7.55), (297, 209, 23.2, 362, 3.52)]
ratio = np.array([cooling.chf(v * 0.3048, (ts - tb) / 1.8, p * 6894.757) / cooling.BTU_IN2_S / q for p, tb, v, ts, q in TESTS])
check("Burnout limit, mean of 15 tests at 202 to 365 psia", "NASA TM-1998-206612, Table III", 1.0, ratio.mean(), 0.10, "ratio")
check("Burnout limit, share of those tests within 20%", "same; the report says nearly all", 1.0, np.mean(abs(ratio - 1) <= 0.2), 0.20, "")

# --- wall conductivity and ethanol
check("GRCop-42 conductivity at 700 C", "Chen et al. 2023, Eq. (3) by hand", 297.31, cooling.k_grcop42(973), 0.002, "W/(m K)")
check("Ethanol boiling point at 1 atm", "NIST WebBook, 351.5 K", 351.5, cooling.t_sat(101325), 0.002, "K")

# --- swirl injector theory: a full orifice has Cd = 1
check("Swirl orifice without swirl, Cd", "exact limit", 1.0, swirl(1, 1000, 1e5, 1 - 1e-9)["cd"], 1e-6)

# --- liquid film length: D. L. Emmons' tests, hydrogen-air gas at 4100 R in a 3 in chamber. (lb/s, in) read from the charts
SRC = "Emmons 1962, in Terry and Caras, RSIC-535, Figs. 28 and 31"
WATER = {0.55e5: [(.026, 4), (.029, 5), (.034, 6), (.058, 8)], 0.955e5: [(.043, 4), (.050, 5), (.052, 6), (.062, 7), (.067, 8)],
         1.83e5: [(.061, 3), (.072, 4), (.093, 5), (.131, 6), (.175, 7)]}
ALCOHOL = {0.55e5: [(.0715, 4), (.080, 5), (.102, 6), (.1085, 7), (.1165, 8)]}
air, D, p = ct.Solution("gri30.yaml"), 0.0762, 500 * 6894.757


def burn(phi):
    air.set_equivalence_ratio(phi, "H2", "O2:0.21,N2:0.79")
    air.TP = 298, p
    air.equilibrate("HP")
    return air.T - 4100 / 1.8


burn(brentq(burn, 0.2, 1.0))                            # lean side; the report does not give the mixture
hot = dict(T0=air.T, g=air.cp / air.cv, cp=air.cp_mass, mw=air.mean_molecular_weight)


def film_ratios(tests, fluid):
    out = []
    for re, points in tests.items():
        G = re * air.viscosity / D
        h = lambda Tw: cooling.bartz(hot, G, 1.0, D, D, 1.0, 0.0, Tw)       # pc / c* is the mass flux
        out += [film.liquid_length(w * film.LBM, 298, p, D, G, air.density, air.T, air.cp_mass, hot["mw"], h,
                                   film.Strength(1.0, 0.04), fluid)["L"] / film.IN / L for w, L in points]
    return np.array(out)


water, alcohol = film_ratios(WATER, "Water"), film_ratios(ALCOHOL, "Ethanol")
check("Water film length, mean of 14 tests", SRC, 1.0, water.mean(), 0.20, "ratio")
check("Ethanol film: tests where the model is not too long", SRC, 1.0, np.mean(alcohol <= 1), 0.0)

# --- the engine itself: balances and the flow solver
e = Engine()
o = e.cool()
h = lambda T, p: cooling.PropsSI("H", "T", T, "P", p, "Ethanol")
gain = e.fuel * (h(o["Tb"][0], o["p"][0]) - h(o["Tb"][-1], o["p"][-1]))
check("Heat into the ethanol against heat through the wall", "energy balance", o["Q"], gain, 0.02, "W")
data = json.loads((ROOT / "web/data/engine.json").read_text())
flow = data["flows"]["0"]
gm = e.gamma
Me = area_mach(e.inp.expansion, gm, True)
t = 1 + (gm - 1) / 2 * Me ** 2
At = np.sqrt(gm) * (2 / (gm + 1)) ** ((gm + 1) / 2 / (gm - 1))
cf1 = At * Me * np.sqrt(gm / t) + e.inp.expansion * t ** (-gm / (gm - 1))
check("Nozzle mass flow, flow solver", "one-dimensional choked flow", 1.0, flow["cd"], 0.015, "ratio")
check("Vacuum thrust coefficient, flow solver", "one-dimensional theory, same gas", cf1, flow["cf_vac"], 0.04)

ok = sum(r[-1] for r in rows)
lines = ["# Validation", "", f"{ok} of {len(rows)} checks pass. Written by `validate.py`.", "",
         "| Quantity | Compared with | Reference | This model | Difference | Allowed | |", "|---|---|---|---|---|---|---|"]
for w, s, ref, got, err, tol, unit, good in rows:
    lines.append(f"| {w} | {s} | {ref:.5g} {unit} | {got:.5g} {unit} | {100 * err:+.2f}% | {100 * tol:g}% | {'pass' if good else '**FAIL**'} |")
lines += ["", f"The heat-load check depends on the wall temperature, which the paper does not give: {loads[350]:.0f} kW at 350 K, "
          f"{loads[400]:.0f} kW at 400 K and {loads[500]:.0f} kW at 500 K. It also uses the design point (10 bar), because the paper "
          "gives test 9 only as a plot. The same paper found a local coefficient of about 40% of Bartz in the cylindrical part of "
          "another, uncooled chamber, so agreement in the total does not prove the local values.", "",
          f"The burnout formula scatters: against single tests it ranges from {ratio.min():.2f} to {ratio.max():.2f} times the measured "
          "limit. A margin below about 1.3 is therefore not safe.", "",
          f"Film length: the model has no fitted constant here (delta = 1, the laboratory value). Single water tests range from {water.min():.2f} to "
          f"{water.max():.2f} times the measured length. For ethyl alcohol the model is {100 * (1 - alcohol.mean()):.0f}% too short on average, which is "
          "the safe side. Points were read from scanned charts. Figure 28 does not print its gas conditions; they were inferred from its "
          "water line, which matches the lowest Reynolds number in Figure 31. These tests used slower gas (12 to 38 m/s) than this engine "
          f"({e.mdot / (np.pi * e.contour.rc ** 2) / (e.inp.pc * e.gas['mw'] * 1e-3 / (R_U * e.gas['T0'])):.0f} m/s), so the engine relies on NASA's extrapolation. No measurement was found "
          "for the cooling behind the liquid film with ethanol.", "",
          "The thrust coefficient is expected to fall below one-dimensional theory, because the flow leaves a short bell at an angle "
          f"and unevenly. The solver gives {100 * flow['cf_vac'] / cf1:.1f}% of the ideal value; the sizing assumes "
          f"{100 * e.inp.eta_cf:.0f}%, which must also cover wall friction."]
(ROOT / "results/validation.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
print("\n".join(lines))
raise SystemExit(int(ok != len(rows)))
