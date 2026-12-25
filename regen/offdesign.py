"""The finished engine away from its design point: the contour is fixed, the two valves set the flows.

Chamber pressure follows from the flows, pc = c* m / At, with c* averaged over the core and the wall layer. The pressure drops between the cooling channels
and the chamber grow with the fuel flow squared. Film share, channel count, channel depth and wall
thickness can differ from the design, which is what the workbench on the web page does.

The web page repeats this calculation in the browser (web/js/bench.js) from the tables that
tables() writes. tests/test_bench.py compares the two.
"""
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from math import pi

import numpy as np
from CoolProp.CoolProp import PropsSI

from . import cooling, film
from .design import G0, PA, R_U, Engine, Inputs, area_mach, ethanol_lox
from .film import EXPECTED


class OffDesign(Engine):
    def __init__(self, base, fuel, lox, blocked=0.0, scale=1.0, strength=EXPECTED, **hardware):
        """base: the Engine at its design point. blocked: share of the film flow lost to blocked holes; the
        core keeps its mixture ratio, as in the 'film fails' case of the design study."""
        self.contour = k = base.contour
        self.rt, self.at, self.x, self.r = base.rt, base.at, base.x, base.r
        self.fuel, self.lox, self.mdot, of = fuel, lox, fuel + lox, lox / fuel
        self.inp = i = replace(base.inp, of=of, **hardware)
        self.of_core = of / (1 - i.film)
        self.width, self.height = self.channel(self.r)
        share, eps = i.film / (1 + of), i.expansion
        self.film_flow = fuel * i.film * (1 - blocked)
        self.mixed, pc = 8.0, base.inp.pc * self.mdot / base.mdot
        drop = (base.inp.injector_dp * base.inp.pc + base.inp.trim_bar * 1e5) * (fuel / base.fuel) ** 2
        for n in range(6):
            c = ethanol_lox(self.of_core, pc)
            e = c.at_area_ratio(eps)
            rho_e = e["p"] * e["MW"] * 1e-3 / (R_U * e["T"])
            self.gamma = float(np.log(pc / e["p"]) / np.log(c.chamber.rho / rho_e))
            c.gas.TPX = c.chamber.T, pc, c.chamber.X
            self.gas = dict(T0=c.chamber.T * i.eta_cstar ** 2, g=c.gas.cp / c.gas.cv, cp=c.gas.cp_mass, mw=c.chamber.MW)
            self.mach = np.array([area_mach(max((r / self.rt) ** 2, 1.0), self.gamma, x > k.xt) for x, r in zip(self.x, self.r)])
            streams = [(1.0, c)]
            if i.film:
                m, oc = self.mixed, self.of_core
                self.of_layer = m * oc / (1 + oc) / (1 + m / (1 + oc))
                y = share * (1 + m)
                streams = [(1 - y, c), (y, ethanol_lox(self.of_layer, pc))]
            area = np.array([y * s.cstar for y, s in streams])
            self.cstar = c.cstar * i.eta_cstar                    # of the core, for the heat transfer
            cf_vac = float(sum(a * s.at_area_ratio(eps)["CF_vac"] for a, (_, s) in zip(area, streams)) / area.sum())
            pc = float(area.sum()) * i.eta_cstar * self.mdot / self.at
            # the design inputs express both drops through pc
            self.inp = replace(i, pc=pc, injector_dp=0.0, trim_bar=drop / 1e5)
            if i.film:
                full, self.film_flow = self.film_flow, fuel * i.film
                self.mixed = float(np.interp(k.xt, self.x, self.film(EXPECTED, 400.0)["mixed"]))
                self.film_flow = full
        self.thrust = (cf_vac - PA / pc * eps) * i.eta_cf * pc * self.at
        self.isp = self.thrust / self.mdot / G0
        self.cooling = self.cool(scale, strength if self.film_flow > 0 else None)


OF = np.round(np.arange(0.6, 3.01, 0.05), 2)
PC = np.array([2, 4, 7, 11, 16, 22, 30]) * 1e5
T = np.arange(285.0, 521.0, 5.0)
P = np.array([2, 4, 7, 11, 16, 22, 30, 40, 50.0]) * 1e5


def _gas(a):
    of, pc = a
    c = ethanol_lox(float(of), float(pc))
    e = c.at_area_ratio(Inputs.expansion)
    rho_e = e["p"] * e["MW"] * 1e-3 / (R_U * e["T"])
    c.gas.TPX = c.chamber.T, pc, c.chamber.X
    return [c.chamber.T, c.chamber.MW, c.gas.cp_mass, c.gas.cp / c.gas.cv, c.cstar, e["CF_vac"],
            float(np.log(pc / e["p"]) / np.log(c.chamber.rho / rho_e))]


def tables(base):
    """Everything the browser needs to repeat OffDesign: combustion gas, ethanol, film chart, design."""
    with ProcessPoolExecutor() as ex:
        gas = np.array(list(ex.map(_gas, [(o, p) for o in OF for p in PC], chunksize=8)))
    sat = [PropsSI("T", "P", p, "Q", 0, "Ethanol") for p in P]
    # liquid only: past the boiling point the table continues from the last liquid values
    liquid = np.array([cooling.ethanol(min(t, s - 0.05), p) for t in T for p, s in zip(P, sat)])
    ps = np.geomspace(1e5, 50e5, 40)
    s = {"p": ps, "T": [], "hv": [], "hl": [], "sigma": []}
    for p in ps:
        t = PropsSI("T", "P", p, "Q", 0, "Ethanol")
        for key, v in (("T", t), ("hv", PropsSI("H", "P", p, "Q", 1, "Ethanol")), ("hl", PropsSI("H", "P", p, "Q", 0, "Ethanol")),
                       ("sigma", PropsSI("I", "T", t, "Q", 0, "Ethanol") / film.LBF_FT)):
            s[key].append(v)
    Tv, hv = film._vapour()
    sig = lambda a: [float(f"{v:.6g}") for v in np.asarray(a, float).ravel()]
    i = base.inp
    return dict(gas=dict(of=sig(OF), pc=sig(PC), names="T MW cp g cstar cf_vac gamma".split(), v=sig(gas)),
                liquid=dict(T=sig(T), p=sig(P), names="rho cp mu k".split(), v=sig(liquid)),
                sat={k: sig(v) for k, v in s.items()}, vapour=dict(T=sig(Tv[::4]), h=sig(hv[::4])), b1=[sig(r) for r in film.FIG_B1],
                base=dict(fuel=base.fuel, lox=base.lox, mdot=base.mdot, at=base.at, rt=base.rt, rc=base.contour.rc, xt=base.contour.xt,
                          lcyl=base.contour.lcyl, pc=i.pc, drop=i.injector_dp * i.pc + i.trim_bar * 1e5, eta_cstar=i.eta_cstar, eta_cf=i.eta_cf,
                          expansion=i.expansion, n=i.n_channels, width_mm=i.width_mm, height_mm=i.height_mm, wall_mm=i.wall_mm,
                          rough_um=i.rough_um, fuel_in_K=i.fuel_in_K, film=i.film))
