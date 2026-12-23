"""Liquid film cooling: NASA SP-8124 (1977), Appendix B, "Analytical model for liquid film cooling".

A thin liquid film on the hot wall evaporates and is torn off by the gas over a length L. Behind it the
vapour mixes with the hot gas, which lowers the temperature that the wall sees.

Two empirical numbers set the result; SP-8124 (p. 87) gives ranges for rocket engines:
    delta  liquid torn off the film: 1.0 to 1.6 for holes that inject along the wall
    psi    hot gas mixed into the vapour layer: 0.025 to 0.06
Non-reactive form: the vapour is heated but does not decompose or burn at the wall.
"""
from dataclasses import dataclass
from functools import lru_cache
from math import log, pi, sqrt

import cantera as ct
import numpy as np
from CoolProp.CoolProp import PropsSI
from scipy.optimize import brentq

IN, FT, LBM, LBF_FT = 0.0254, 0.3048, 0.45359237, 14.593903   # last: N/m per lbf/ft
MW = {"Ethanol": 46.068, "Water": 18.015}

# Figure B-1 read from the scanned page: X_e / 1e4, A [1/in], a / (1 + 3 X_r^-0.8). Reading error about 0.005 in A.
FIG_B1 = np.array([[0, 0, 1.0], [1, .046, 1.27], [2, .098, 1.59], [3, .148, 1.94], [4, .196, 2.30], [5, .245, 2.71], [6, .292, 3.12],
                   [7, .335, 3.52], [8, .375, 3.86], [9, .413, 4.23], [10, .445, 4.53], [12, .510, 5.10], [14, .565, 5.65],
                   [16, .615, 6.15], [18, .662, 6.62], [20, .706, 7.06]])


@dataclass(frozen=True)
class Strength:
    delta: float
    psi: float


EXPECTED, WEAK = Strength(1.3, 0.0425), Strength(1.6, 0.06)     # middle and unfavourable end of the ranges


def liquid_length(flow, T_in, p, D, G, rho, T0, cp, mw, h_gas, s, fluid="Ethanol"):
    """Film on the wall of a cylinder of diameter D. flow [kg/s] of liquid at T_in; gas: mass flux G,
    density rho, total temperature T0, cp, molar mass mw, and h_gas(Tw), its smooth-wall coefficient.
    Returns length L [m], surface temperature Tif, blowing number B, latent and sensible heat dh."""
    B = 3.0
    for _ in range(50):
        pv = p / (1 + MW[fluid] / (B * mw))
        Tif = PropsSI("T", "P", pv, "Q", 0, fluid)
        dh = PropsSI("H", "P", pv, "Q", 1, fluid) - PropsSI("H", "T", min(T_in, Tif - 0.1), "P", p, fluid)
        new = cp * (T0 - Tif) / dh
        if abs(new - B) < 1e-6:
            break
        B = new
    sigma = PropsSI("I", "T", Tif, "Q", 0, fluid) / LBF_FT
    Xr = s.delta * sqrt(rho / (LBM / FT ** 3) / 32.174) * G / rho / FT * (T0 / Tif) ** 0.25
    Xe = Xr / sigma
    if Xe > 20e4:
        raise ValueError(f"film parameter {Xe:.3g} is outside NASA SP-8124 figure B-1")
    A = float(np.interp(Xe / 1e4, FIG_B1[:, 0], FIG_B1[:, 1])) / IN
    a = float(np.interp(Xe / 1e4, FIG_B1[:, 0], FIG_B1[:, 2])) * (1 + 3 * Xr ** -0.8)
    V = pi * D * h_gas(Tif) / cp * B * a                        # evaporation per metre [kg/(s m)]; h / cp = G St
    return dict(L=log(1 + A * flow / V) / A, Tif=Tif, B=B, dh=dh, Xe=Xe, a=a)


def mixing(x, r, L, B, flow, total, psi):
    """Film effectiveness along the wall (1 on the liquid) and hot gas mixed in, per film flow."""
    s = np.r_[0, np.cumsum(np.hypot(np.diff(x), np.diff(r)))]
    ri, start = r[0], 1 / (0.6 * B / (1 + B)) - 1
    path = np.r_[0, np.cumsum(0.5 * (ri / r[1:] + ri / r[:-1]) * np.diff(s))]
    y = psi * np.maximum(path - np.interp(L, s, path), 0) / ri
    core = total / flow - 1
    we = core * (2 * y * sqrt(1 - start / core) - y ** 2) + start
    theta = np.where(we < start + 0.6, 0.6 + 0.263 * (we - start), 0.758)
    return np.where(s < L, 1.0, 1 / (theta * (1 + we))), np.where(s < L, 0.0, we), s < L


@lru_cache(4)
def _vapour():
    """Enthalpy rise of ethanol vapour as an ideal gas [J/kg] on a temperature grid."""
    sp = next(s for s in ct.Species.list_from_file("nasa_gas.yaml") if s.name == "C2H5OH")
    T = np.linspace(300, 3500, 321)
    return T, np.array([sp.thermo.h(t) for t in T]) / MW["Ethanol"]    # J/kmol over kg/kmol


def wall_temperature(eta, Taw, T0, cp, film):
    """Adiabatic wall temperature behind the liquid, SP-8124 Appendix B (5b) with no decomposition.
    Taw is the value without film; the ethanol vapour enthalpy replaces a constant cp."""
    T, h = _vapour()
    hv = lambda t: np.interp(t, T, h) - np.interp(film["Tif"], T, h)
    total = (1 - eta) * cp * T0 - cp * (T0 - Taw) - eta * film["dh"]
    return brentq(lambda t: eta * hv(t) + (1 - eta) * cp * t - total, 250, 3500)
