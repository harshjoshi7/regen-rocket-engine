"""Inner wall of the chamber and nozzle: r(x), x = 0 at the injector face, metres.

Cylinder, shoulder arc, cone, throat arcs (1.5 Rt upstream, 0.382 Rt downstream) and a parabolic
bell after Rao (G. V. R. Rao, "Approximation of optimum thrust nozzle contour", ARS J. 30, 1960).
"""
from math import cos, pi, radians, sin, sqrt, tan

import numpy as np


class Contour:
    def __init__(self, rt, contraction, expansion, lstar, conv_deg, theta_n, theta_e, bell):
        rc, re = rt * sqrt(contraction), rt * sqrt(expansion)
        a, n = radians(conv_deg), radians(theta_n)
        ru, rd, rs = 1.5 * rt, 0.382 * rt, 0.8 * rt
        # convergent, measured back from the throat plane (xt = 0)
        x1, y1 = -ru * sin(a), rt + ru * (1 - cos(a))               # throat arc meets the cone
        y2 = rc - rs * (1 - cos(a))                                 # cone meets the shoulder arc
        x2 = x1 - (y2 - y1) / tan(a)
        x3 = x2 - rs * sin(a)                                       # shoulder meets the cylinder
        if y2 <= y1:
            raise ValueError("contraction ratio too small for these arcs")
        t = np.linspace
        conv = [(x3 + rs * sin(q), rc - rs * (1 - cos(q))) for q in t(0, a, 40)]
        conv += [(x, y2 + (x - x2) * -tan(a)) for x in t(x2, x1, 60)[1:]]
        conv += [(-ru * sin(q), rt + ru * (1 - cos(q))) for q in t(a, 0, 60)[1:]]
        # bell: quadratic Bezier from the end of the throat arc to the exit
        nx, ny = rd * sin(n), rt + rd * (1 - cos(n))
        ex = bell * (re - rt) / tan(radians(15))
        m1, m2 = tan(n), tan(radians(theta_e))
        qx = (re - m2 * ex - ny + m1 * nx) / (m1 - m2)
        qy = ny + m1 * (qx - nx)
        div = [(rd * sin(q), rt + rd * (1 - cos(q))) for q in t(0, n, 30)[1:]]
        div += [((1 - s) ** 2 * nx + 2 * s * (1 - s) * qx + s * s * ex,
                 (1 - s) ** 2 * ny + 2 * s * (1 - s) * qy + s * s * re) for s in t(0, 1, 120)[1:]]
        p = np.array(conv + div)
        # cylinder length from the characteristic length L* = volume / throat area
        k = np.argmin(p[:, 1])
        vconv = pi * np.trapezoid(p[:k + 1, 1] ** 2, p[:k + 1, 0])
        lcyl = (lstar * pi * rt * rt - vconv) / (pi * rc * rc)
        if lcyl <= 0:
            raise ValueError("L* too small")
        self.xt = lcyl - x3
        self.x = np.r_[0.0, p[:, 0] + self.xt]
        self.r = np.r_[rc, p[:, 1]]
        self.rt, self.rc, self.re, self.lcyl, self.length = rt, rc, re, lcyl, self.x[-1]

    def __call__(self, x):
        return np.interp(x, self.x, self.r)
