"""Steady one-dimensional regenerative cooling: hot gas -> wall -> ethanol in rectangular channels.

Gas side    Bartz correlation (D. R. Bartz, Jet Propulsion 27, 1957; form in Huzel & Huang, NASA SP-125).
Wall        conduction through a thin wall, GRCop-42 k(T) of Chen et al., Mater. Today Commun. 36 (2023) 106665.
Coolant     Gnielinski correlation, Haaland friction with as-printed roughness, ribs as fins.
            Ethanol properties from CoolProp (Schroeder et al. 2014 equation of state).
Limit       Critical heat flux of ethanol: Meyer & Linne, NASA TM-1998-206612, eqs. (1) to (3).
The coolant enters at the nozzle exit and flows towards the injector.
With film cooling, the wall sees the film temperatures from film.py instead of the bare-gas ones.
"""
from math import log10, pi, sqrt, tanh

import numpy as np
from CoolProp.CoolProp import PropsSI
from scipy.optimize import brentq

BTU_IN2_S = 1055.056 / 0.0254 ** 2   # W/m2


def k_grcop42(T):
    """W/(m K), fit valid 298 to 973 K; held constant outside."""
    t = min(max(T, 298.0), 973.0) / 1000
    return -39.86 * t ** 3 + 4.17 * t ** 2 + 0.97 * t + 329.14


def ethanol(T, p):
    d, c, m, k = (PropsSI(q, "T", T, "P", p, "Ethanol") for q in "DCVL")
    return d, c, m, k


def t_sat(p):
    return PropsSI("T", "P", p, "Q", 0, "Ethanol")


def chf(v, subcooling, p):
    """Critical heat flux [W/m2]; v [m/s], subcooling Tsat - Tbulk [K], p [Pa]."""
    vdt = max(v, 0) / 0.3048 * max(subcooling, 0) * 1.8
    return (0.1003 + 0.05264 * sqrt(vdt)) * (1.17 - 8.56e-4 * p / 6894.757) * BTU_IN2_S


def bartz(gas, pc, cstar, dt, rcurv, area_ratio, mach, Twg):
    """Gas-side heat transfer coefficient [W/(m2 K)]. gas: dict with T0, g, cp, mw."""
    g = gas["g"]
    pr = 4 * g / (9 * g - 5)
    mu = 1.184e-7 * gas["mw"] ** 0.5 * gas["T0"] ** 0.6
    f = 1 + (g - 1) / 2 * mach ** 2
    sigma = (0.5 * Twg / gas["T0"] * f + 0.5) ** -0.68 * f ** -0.12
    return (0.026 / dt ** 0.2 * mu ** 0.2 * gas["cp"] / pr ** 0.6 * (pc / cstar) ** 0.8
            * (dt / rcurv) ** 0.1 * area_ratio ** -0.9 * sigma)


def adiabatic_wall(gas, mach):
    g = gas["g"]
    r = (4 * g / (9 * g - 5)) ** (1 / 3)
    k = (g - 1) / 2 * mach ** 2
    return gas["T0"] * (1 + r * k) / (1 + k)


def friction(re, rel):
    return (-1.8 * log10((rel / 3.7) ** 1.11 + 6.9 / re)) ** -2


def h_coolant(re, pr, k, dh, f):
    if re < 3000:
        raise ValueError(f"channel Reynolds number {re:.0f} is not turbulent")
    return k / dh * (f / 8) * (re - 1000) * pr / (1 + 12.7 * sqrt(f / 8) * (pr ** (2 / 3) - 1))


def march(x, r, mach, gas, pc, cstar, rt, mdot, T_in, p_in, n, wall, width, height, rough, scale=1.0,
          taw=None, liquid=None):
    """March from the nozzle exit (last station) to the injector. x, r, mach, width, height are
    arrays along the hot wall. scale multiplies the Bartz coefficient.
    taw: adiabatic wall temperature with film cooling; liquid: True where a liquid film covers the wall,
    which then sits at the film temperature taw (the drop across the thin film is neglected). Returns a dict of arrays."""
    N = len(x)
    keys = "q Twg Twc Tb p v hg hc Taw chf q_wet re rib".split()
    out = {k: np.zeros(N) for k in keys}
    Tb, p = T_in, p_in
    for i in range(N - 1, -1, -1):
        w, h = width[i], height[i]
        pitch = 2 * pi * (r[i] + wall) / n
        rib = pitch - w
        if rib <= 0:
            raise ValueError("channels overlap")
        dh = 2 * w * h / (w + h)
        rho, cp, mu, k = ethanol(Tb, p)
        v = mdot / (n * w * h * rho)
        re = rho * v * dh / mu
        f = friction(re, rough / dh)
        hc = h_coolant(re, cp * mu / k, k, dh, f)
        Taw = adiabatic_wall(gas, mach[i]) if taw is None else taw[i]
        wet = liquid is not None and liquid[i]
        strip = 2 * pi * r[i] / n                              # hot surface per channel and unit length

        def flux(Twg):
            hg = 1e7 if wet else scale * bartz(gas, pc, cstar, 2 * rt, 0.941 * rt, (r[i] / rt) ** 2, mach[i], Twg)
            return hg, hg * (Taw - Twg)

        def wetted(Twc):                                       # heated side plus two fins
            m = sqrt(2 * hc / (k_grcop42(Twc) * rib))
            return w + 2 * tanh(m * h) / m

        def err(Twg):
            q = flux(Twg)[1]
            Twc = Twg - q * wall / k_grcop42(Twg)
            return q * strip - hc * (Twc - Tb) * wetted(Twc)

        Twg = brentq(err, min(Tb, Taw), max(Tb, Taw))
        hg, q = flux(Twg)
        Twc = Twg - q * wall / k_grcop42(Twg)
        q_wet = hc * (Twc - Tb)
        for key, val in zip(keys, (q, Twg, Twc, Tb, p, v, hg, hc, Taw, chf(v, t_sat(p) - Tb, p), q_wet, re, rib)):
            out[key][i] = val
        if i:
            ds = np.hypot(x[i] - x[i - 1], r[i] - r[i - 1])
            Tb += q * strip * ds / (mdot / n * cp)
            p -= f * ds / dh * 0.5 * rho * v * v
            if Tb >= t_sat(p):
                raise ValueError(f"the ethanol boils in bulk at x = {x[i] * 1000:.0f} mm")
    ds = np.hypot(np.diff(x), np.diff(r))
    qa = out["q"] * 2 * pi * r
    out["Q"] = float(np.sum(0.5 * (qa[1:] + qa[:-1]) * ds))
    return out
