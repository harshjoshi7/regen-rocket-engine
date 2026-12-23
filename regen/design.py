"""The engine: inputs, sizing, cooling and injector. SI units unless a name says otherwise."""
from dataclasses import asdict, dataclass
from functools import lru_cache
from math import atan, degrees, pi, sqrt

import numpy as np
from scipy.optimize import brentq

from . import cooling, film
from .contour import Contour
from .film import EXPECTED
from .thermochem import R_U, RocketCase

G0, PA, LBF = 9.80665, 101325.0, 4.4482216
RHO_LOX = 1141.2          # saturated liquid at 1 atm (NIST)


@dataclass(frozen=True)
class Inputs:
    thrust_lbf: float = 550.0        # at sea level
    pc: float = 15e5
    of: float = 1.1                  # whole engine, film included
    film: float = 0.11               # share of the fuel sprayed on the wall at the injector
    expansion: float = 3.6
    contraction: float = 5.0
    lstar: float = 0.9
    conv_deg: float = 35.0
    theta_n: float = 22.0
    theta_e: float = 11.0
    bell: float = 0.8                # length as a fraction of a 15 deg cone
    eta_cstar: float = 0.93          # assumed combustion efficiency
    eta_cf: float = 0.96             # assumed nozzle efficiency
    # cooling channels: (throat, chamber) values, blended with wall radius
    n_channels: int = 72
    width_mm: tuple = (0.9, 1.1)
    height_mm: tuple = (2.6, 2.8)
    wall_mm: float = 0.8
    closeout_mm: float = 1.5
    rough_um: float = 8.0
    fuel_in_K: float = 298.0
    injector_dp: float = 0.25        # of chamber pressure
    trim_bar: float = 6.0            # extra drop between jacket and injector (orifice)


def area_mach(A, g, supersonic):
    f = lambda M: ((2 / (g + 1)) * (1 + (g - 1) / 2 * M * M)) ** ((g + 1) / 2 / (g - 1)) / M - A
    return brentq(f, 1.0, 20.0) if supersonic else brentq(f, 1e-5, 1.0)


@lru_cache(512)
def ethanol_lox(of, pc):
    return RocketCase("C2H5OH(L)", "O2(L)", of, pc)


class Engine:
    """Two gas streams: the core, burning at the injector mixture ratio, and a cooler layer at the wall made
    of the film fuel and the core gas that it has mixed with by the throat. Both burn to equilibrium and
    share pc; the difference between them is the performance cost of film cooling."""

    def __init__(self, inp=Inputs(), stations=120):
        self.inp = inp
        self.thrust = inp.thrust_lbf * LBF
        self.of_core = inp.of / (1 - inp.film)                    # all film coolant is fuel
        c = self.case = ethanol_lox(self.of_core, inp.pc)
        e = self.exit = c.at_area_ratio(inp.expansion)
        # isentropic exponent that joins the chamber and exit states of the equilibrium expansion
        rho_e = e["p"] * e["MW"] * 1e-3 / (R_U * e["T"])
        self.gamma = float(np.log(inp.pc / e["p"]) / np.log(c.chamber.rho / rho_e))
        g = c.gas
        g.TPX = c.chamber.T, inp.pc, c.chamber.X
        self.gas = dict(T0=c.chamber.T * inp.eta_cstar ** 2, g=g.cp / g.cv, cp=g.cp_mass, mw=c.chamber.MW)
        self.cstar = c.cstar * inp.eta_cstar
        self.mixed = 8.0                                          # core gas in the wall layer per film flow, first guess
        for _ in range(4 if inp.film else 1):
            self.size(stations)
            if inp.film:
                self.mixed = float(np.interp(self.contour.xt, self.x, self.film(EXPECTED, 400.0)["mixed"]))

    def size(self, stations):
        inp, streams = self.inp, [(1.0, self.of_core)]
        film = inp.film / (1 + inp.of)                            # share of the total flow
        if film:
            f, o = 1 + self.mixed / (1 + self.of_core), self.mixed * self.of_core / (1 + self.of_core)
            self.of_layer = o / f
            layer = film * (1 + self.mixed)
            streams = [(1 - layer, self.of_core), (layer, round(self.of_layer, 2))]
        cs = [ethanol_lox(of, inp.pc) for _, of in streams]
        area = np.array([y * k.cstar for (y, _), k in zip(streams, cs)])        # throat area shares
        self.cstar_ideal = float(area.sum())
        cf_vac = float(sum(a * k.at_area_ratio(inp.expansion)["CF_vac"] for a, k in zip(area, cs)) / area.sum())
        self.cf_ideal = cf_vac - PA / inp.pc * inp.expansion
        self.cf = self.cf_ideal * inp.eta_cf
        self.at = self.thrust / (self.cf * inp.pc)
        self.rt = sqrt(self.at / pi)
        self.mdot = inp.pc * self.at / (self.cstar_ideal * inp.eta_cstar)
        self.fuel, self.lox = self.mdot / (1 + inp.of), self.mdot * inp.of / (1 + inp.of)
        self.film_flow = self.fuel * inp.film
        self.isp = self.thrust / self.mdot / G0
        self.isp_vac = (self.thrust + PA * self.at * inp.expansion) / self.mdot / G0
        self.contour = k = Contour(self.rt, inp.contraction, inp.expansion, inp.lstar, inp.conv_deg,
                                   inp.theta_n, inp.theta_e, inp.bell)
        self.x = np.unique(np.r_[np.linspace(0, k.length, stations), k.xt])
        self.r = k(self.x)
        self.mach = np.array([area_mach(max((r / self.rt) ** 2, 1.0), self.gamma, x > k.xt)
                              for x, r in zip(self.x, self.r)])
        self.width, self.height = self.channel(self.r)

    def film(self, strength, T_in):
        """Film state along the wall for film fuel that arrives at T_in."""
        i, gas, rc = self.inp, self.gas, self.contour.rc
        G = i.pc / self.cstar * (self.rt / rc) ** 2
        rho = i.pc * gas["mw"] * 1e-3 / (R_U * gas["T0"])
        h = lambda Tw: cooling.bartz(gas, i.pc, self.cstar, 2 * self.rt, 0.941 * self.rt, (rc / self.rt) ** 2, 0.0, Tw)
        f = film.liquid_length(self.film_flow, T_in, i.pc, 2 * rc, G, rho, gas["T0"], gas["cp"], gas["mw"], h, strength)
        if f["L"] > self.contour.lcyl:
            raise ValueError("the liquid film reaches the convergent, where its length model does not apply")
        f["eta"], f["mixed"], f["liquid"] = film.mixing(self.x, self.r, f["L"], f["B"], self.film_flow, self.mdot, strength.psi)
        f["Taw"] = np.array([f["Tif"] if q else film.wall_temperature(n, cooling.adiabatic_wall(gas, m), gas["T0"], gas["cp"], f)
                             for q, n, m in zip(f["liquid"], f["eta"], self.mach)])
        return f

    def channel(self, r):
        s = np.clip((r - self.rt) / (self.contour.rc - self.rt), 0, 1)
        return tuple((a + (b - a) * s) * 1e-3 for a, b in (self.inp.width_mm, self.inp.height_mm))

    def cool(self, scale=1.0, strength=EXPECTED):
        """Cooling solution with the jacket inlet pressure that leaves the injector its drop.
        strength: film model constants, or None for a film that gives no protection at all."""
        i = self.inp
        p_out = i.pc * (1 + i.injector_dp) + i.trim_bar * 1e5
        dp, T_film, f = 3e5, 400.0, None
        for _ in range(4):
            if i.film and strength:
                f = self.film(strength, T_film)
            o = cooling.march(self.x, self.r, self.mach, self.gas, i.pc, self.cstar, self.rt, self.fuel,
                              i.fuel_in_K, p_out + dp, i.n_channels, i.wall_mm * 1e-3, self.width,
                              self.height, i.rough_um * 1e-6, scale, f and f["Taw"], f and f["liquid"])
            dp = p_out + dp - o["p"][0]
            T_film = o["Tb"][0]                                   # the film fuel leaves the jacket at this temperature
        # under the liquid film almost no heat reaches the ethanol, so the margin is capped at 10
        o["margins"] = o["chf"] / np.maximum(o["q_wet"], o["chf"] / 10)
        o["dp"], o["margin"], o["film"] = dp, float(o["margins"].min()), f
        o["T_sat"] = np.array([cooling.t_sat(p) for p in o["p"]])
        return o


def swirl(mdot, rho, dp, phi):
    """Pressure-swirl orifice from inviscid maximum-flow theory (Abramovich; Lefebvre & McDonell,
    Atomization and Sprays). phi = liquid share of the orifice area."""
    cd = phi * sqrt(phi / (2 - phi))
    a = (1 - phi) * sqrt(2) / phi ** 1.5                     # geometric constant R r / (n rt^2)
    r = sqrt(mdot / (cd * sqrt(2 * rho * dp)) / pi)
    half = degrees(atan(2 * sqrt(2) * (1 - phi) / (sqrt(phi) * (1 + sqrt(1 - phi)))))
    return dict(cd=cd, A=a, r=r, core=r * sqrt(1 - phi), half_angle=half)


def film_holes(eng, fuel_T, off_wall=1.5e-3, spacing=7.6e-3, cd=0.7):
    """Ring of holes that sprays the film at the wall. Spacing of at most 0.3 in and a diameter of at least
    0.015 in as NASA SP-8124 recommends (p. 88); cd is assumed."""
    dp, r = eng.inp.injector_dp * eng.inp.pc, eng.contour.rc - off_wall
    rho, n = cooling.ethanol(fuel_T, eng.inp.pc + dp)[0], int(np.ceil(2 * pi * r / spacing))
    v = sqrt(2 * dp / rho)
    return dict(n=n, d=2 * sqrt(eng.film_flow / (n * cd * rho * v) / pi), r=r, v=v)


def injector(eng, fuel_T, rings=(1, 6, 12), lox_phi=0.55, post=0.5e-3, gap=0.25e-3, slots=(3, 4)):
    """Coaxial swirl elements: LOX inside, ethanol in a swirling film round the LOX post."""
    n, dp = sum(rings), eng.inp.injector_dp * eng.inp.pc
    fuel_flow = eng.fuel - eng.film_flow
    rho_f = cooling.ethanol(fuel_T, eng.inp.pc + dp)[0]
    lox = swirl(eng.lox / n, RHO_LOX, dp, lox_phi)
    need = lox["r"] + post + gap                              # the fuel gas core must clear the post
    phi = brentq(lambda f: swirl(fuel_flow / n, rho_f, dp, f)["core"] - need, 0.02, 0.98)
    fuel = swirl(fuel_flow / n, rho_f, dp, phi)
    for s, k, wide in ((lox, slots[0], 2.0), (fuel, slots[1], 1.3)):
        R = wide * s["r"]
        # R is the swirl-chamber radius; the slot sits one hole radius inside it
        s["hole_r"] = brentq(lambda t: (R - t) * s["r"] / (k * t * t) - s["A"], 1e-6, R * 0.999)
        s["swirl_R"], s["slots"] = R, k
    fuel["phi"], lox["phi"] = phi, lox_phi
    return dict(n=n, rings=rings, dp=dp, rho_f=rho_f, post=post, lox=lox, fuel=fuel)
