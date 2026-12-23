"""Axisymmetric Euler equations for the nozzle and its plume, cell-centred finite volume.

Adapted from my supersonic-inlet-lab solver (same HLLC/HLL fluxes, van Albada slopes and two-stage
Runge-Kutta), with radius-weighted faces, a radial pressure source and nozzle boundaries.

Grid: vertical lines X[i], radii R[j, i]. Rows 0..nn-1 are the nozzle and the core of the plume. Rows
nn..nj-1 exist only behind the exit (columns i >= ie). Units: chamber total pressure and density
are 1, so velocities are in sqrt(p0/rho0). Constant ratio of specific heats, one gas throughout.

Behind the exit a constant eddy diffusivity NU (in exit speed times exit radius) acts on all
four conserved quantities. It stands in for turbulent mixing: without it the frictionless jet edge
is unstable and no steady plume exists. The flow inside the nozzle is purely inviscid.
"""
from math import sqrt

import numba
import numpy as np

NU = 0.006

jit = numba.njit(cache=True, error_model="numpy", fastmath=False)


@jit
def hllc(rl, ul, vl, pl, rr, ur, vr, pr, nx, ny, w, g):
    """Flux per unit area through a face with unit normal (nx, ny). w = 1 is pure HLL."""
    gm = g - 1
    ql, qr = ul * nx + vl * ny, ur * nx + vr * ny
    cl, cr = sqrt(g * pl / rl), sqrt(g * pr / rr)
    el = pl / gm + 0.5 * rl * (ul * ul + vl * vl)
    er = pr / gm + 0.5 * rr * (ur * ur + vr * vr)
    sl, sr = sqrt(rl), sqrt(rr)
    s = sl + sr
    u, v = (sl * ul + sr * ur) / s, (sl * vl + sr * vr) / s
    h = (sl * (el + pl) / rl + sr * (er + pr) / rr) / s
    c = sqrt(gm * (h - 0.5 * (u * u + v * v)))
    q = u * nx + v * ny
    SL, SR = min(ql - cl, q - c), max(qr + cr, q + c)
    L = (rl * ql, rl * ql * ul + pl * nx, rl * ql * vl + pl * ny, ql * (el + pl))
    if SL >= 0:
        return L
    R = (rr * qr, rr * qr * ur + pr * nx, rr * qr * vr + pr * ny, qr * (er + pr))
    if SR <= 0:
        return R
    SM = (pr - pl + rl * ql * (SL - ql) - rr * qr * (SR - qr)) / (rl * (SL - ql) - rr * (SR - qr))
    if SM >= 0:
        k = rl * (SL - ql) / (SL - SM)
        f0 = L[0] + SL * (k - rl)
        f1 = L[1] + SL * (k * (ul + (SM - ql) * nx) - rl * ul)
        f2 = L[2] + SL * (k * (vl + (SM - ql) * ny) - rl * vl)
        f3 = L[3] + SL * (k * (el / rl + (SM - ql) * (SM + pl / (rl * (SL - ql)))) - el)
    else:
        k = rr * (SR - qr) / (SR - SM)
        f0 = R[0] + SR * (k - rr)
        f1 = R[1] + SR * (k * (ur + (SM - qr) * nx) - rr * ur)
        f2 = R[2] + SR * (k * (vr + (SM - qr) * ny) - rr * vr)
        f3 = R[3] + SR * (k * (er / rr + (SM - qr) * (SM + pr / (rr * (SR - qr)))) - er)
    if w > 0:
        d, m = 1 / (SR - SL), SL * SR
        f0 += w * ((SR * L[0] - SL * R[0] + m * (rr - rl)) * d - f0)
        f1 += w * ((SR * L[1] - SL * R[1] + m * (rr * ur - rl * ul)) * d - f1)
        f2 += w * ((SR * L[2] - SL * R[2] + m * (rr * vr - rl * vl)) * d - f2)
        f3 += w * ((SR * L[3] - SL * R[3] + m * (er - el)) * d - f3)
    return f0, f1, f2, f3


@jit
def half_slope(a, b, eps):
    return 0.5 * (a * (b * b + eps) + b * (a * a + eps)) / (a * a + b * b + 2 * eps)


@jit
def faces(W, jm, im, j0, i0, j1, i1, jp, ip, a, b, g):
    """Limited states left (a) and right (b) of the face between cells 0 and 1."""
    c2 = g * W[j0, i0, 3] / W[j0, i0, 0]
    for k in range(4):
        wm, wl, wr, wp = W[jm, im, k], W[j0, i0, k], W[j1, i1, k], W[jp, ip, k]
        eps = 1e-4 * (c2 if k == 1 or k == 2 else wl * wl)
        a[k] = wl + half_slope(wl - wm, wr - wl, eps)
        b[k] = wr - half_slope(wr - wl, wp - wr, eps)
    if a[0] < 0.4 * W[j0, i0, 0] or a[3] < 0.4 * W[j0, i0, 3]:
        for k in range(4):
            a[k] = W[j0, i0, k]
    if b[0] < 0.4 * W[j1, i1, 0] or b[3] < 0.4 * W[j1, i1, 3]:
        for k in range(4):
            b[k] = W[j1, i1, k]


@jit
def residual(U, W, S, F, X, R, ie, nn, g, amb, nu):
    nj, ni = U.shape[0], U.shape[1]
    gm = g - 1
    F[:] = 0.0
    for j in range(nj):
        for i in range(ie if j >= nn else 0, ni):
            r = U[j, i, 0]
            u, v = U[j, i, 1] / r, U[j, i, 2] / r
            W[j, i, 0], W[j, i, 1], W[j, i, 2] = r, u, v
            W[j, i, 3] = gm * (U[j, i, 3] - 0.5 * r * (u * u + v * v))
    for j in range(nj):
        i0 = ie if j >= nn else 0
        for i in range(i0, ni):
            p, s = W[j, i, 3], 0.0
            if i > i0:
                s = max(s, abs(p - W[j, i - 1, 3]) / min(p, W[j, i - 1, 3]))
            if i < ni - 1:
                s = max(s, abs(p - W[j, i + 1, 3]) / min(p, W[j, i + 1, 3]))
            if j > 0 and (j != nn or i >= ie):
                s = max(s, abs(p - W[j - 1, i, 3]) / min(p, W[j - 1, i, 3]))
            if j < nj - 1 and (j != nn - 1 or i >= ie):
                s = max(s, abs(p - W[j + 1, i, 3]) / min(p, W[j + 1, i, 3]))
            S[j, i] = min(max((s - 0.15) / 0.4, 0.0), 1.0)
    a, b = np.zeros(4), np.zeros(4)
    # faces between columns, normal along x
    for j in range(nj):
        i0 = ie if j >= nn else 0
        for i in range(i0, ni + 1):
            area = 0.5 * (R[j + 1, i] ** 2 - R[j, i] ** 2)
            if i == i0:
                if j >= nn:                                   # still air beside the nozzle
                    a[:] = amb
                else:                                         # chamber: total state 1, axial inflow
                    c, u = sqrt(g * W[j, 0, 3] / W[j, 0, 0]), W[j, 0, 1]
                    J = u - 2 * c / gm                        # invariant leaving the domain
                    # c^2 + gm/2 u^2 = g with u = J + 2c/gm
                    A, B, C = 1 + 2 / gm, 2 * J, 0.5 * gm * J * J - g
                    c = (-B + sqrt(B * B - 4 * A * C)) / (2 * A)
                    a[0] = (c * c / g) ** (1 / gm)
                    a[1], a[2], a[3] = max(J + 2 * c / gm, 0.0), 0.0, a[0] * c * c / g
                for k in range(4):
                    b[k] = a[k] if j < nn else W[j, i, k]
                w = 0.0
            elif i == ni:
                for k in range(4):
                    a[k] = b[k] = W[j, i - 1, k]
                if a[1] < sqrt(g * a[3] / a[0]):              # subsonic outflow at ambient pressure
                    a[3] = b[3] = amb[3]
                w = 0.0
            else:
                faces(W, j, max(i - 2, i0), j, i - 1, j, i, j, min(i + 1, ni - 1), a, b, g)
                w = max(S[j, i - 1], S[j, i])
            f = hllc(a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], 1.0, 0.0, w, g)
            if i > ie and i < ni:
                d = nu / (0.5 * (X[i + 1] - X[i - 1])) * area
                for k in range(4):
                    e = d * (U[j, i - 1, k] - U[j, i, k])
                    F[j, i - 1, k] += e
                    F[j, i, k] -= e
            for k in range(4):
                if i > i0:
                    F[j, i - 1, k] += f[k] * area
                if i < ni:
                    F[j, i, k] -= f[k] * area
    # faces between rows, normal pointing outwards; row 0 lies on the axis and has no area
    for i in range(ni):
        dx, top = X[i + 1] - X[i], nj if i >= ie else nn
        for j in range(top):
            F[j, i, 2] -= W[j, i, 3] * 0.5 * (R[j + 1, i] - R[j, i] + R[j + 1, i + 1] - R[j, i + 1]) * dx
        for j in range(1, top + 1):
            dr = R[j, i + 1] - R[j, i]
            ds = sqrt(dx * dx + dr * dr)
            nx, ny, area = -dr / ds, dx / ds, 0.5 * (R[j, i] + R[j, i + 1]) * ds
            if j == top and i < ie:                           # nozzle wall
                p = W[j - 1, i, 3] + half_slope(W[j - 2, i, 3] - W[j - 3, i, 3], W[j - 1, i, 3] - W[j - 2, i, 3],
                                                1e-4 * W[j - 1, i, 3] ** 2)
                F[j - 1, i, 1] += p * nx * area
                F[j - 1, i, 2] += p * ny * area
                continue
            if j == top:                                      # still air above the plume
                a[:], b[:], w = W[j - 1, i], amb, 0.0
            else:
                faces(W, max(j - 2, 0), i, j - 1, i, j, i, min(j + 1, top - 1), i, a, b, g)
                w = max(S[j - 1, i], S[j, i])
            f = hllc(a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], nx, ny, w, g)
            if i >= ie and j < top:
                d = nu / (0.25 * (R[j + 1, i] - R[j - 1, i] + R[j + 1, i + 1] - R[j - 1, i + 1])) * area
                for k in range(4):
                    e = d * (U[j - 1, i, k] - U[j, i, k])
                    F[j - 1, i, k] += e
                    F[j, i, k] -= e
            for k in range(4):
                F[j - 1, i, k] += f[k] * area
                if j < top:
                    F[j, i, k] -= f[k] * area


@jit
def advance(U, X, R, V, ie, nn, g, amb, nu, steps, cfl):
    """Local-time-step iterations. Returns the mean relative density change per step."""
    nj, ni = U.shape[0], U.shape[1]
    W, F, O, S, T = np.zeros_like(U), np.zeros_like(U), np.zeros_like(U), np.zeros((nj, ni)), np.zeros((nj, ni))
    change = 0.0
    for _ in range(steps):
        residual(U, W, S, F, X, R, ie, nn, g, amb, nu)
        for j in range(nj):
            for i in range(ie if j >= nn else 0, ni):
                dx = X[i + 1] - X[i]
                h = 0.5 * (R[j + 1, i] - R[j, i] + R[j + 1, i + 1] - R[j, i + 1])
                m = 0.5 * (R[j, i + 1] - R[j, i] + R[j + 1, i + 1] - R[j + 1, i]) / dx
                r, u, v, p = W[j, i, 0], W[j, i, 1], W[j, i, 2], W[j, i, 3]
                c = sqrt(g * p / r)
                T[j, i] = cfl / ((abs(u) + c) / dx + (abs(v - m * u) + c * sqrt(1 + m * m)) / h
                                 + (2 * nu * (1 / dx ** 2 + 1 / h ** 2) if i >= ie else 0.0)) / V[j, i]
                for k in range(4):
                    O[j, i, k] = U[j, i, k]
                    U[j, i, k] -= T[j, i] * F[j, i, k]
        residual(U, W, S, F, X, R, ie, nn, g, amb, nu)
        change = 0.0
        for j in range(nj):
            for i in range(ie if j >= nn else 0, ni):
                for k in range(4):
                    U[j, i, k] = 0.5 * (O[j, i, k] + U[j, i, k] - T[j, i] * F[j, i, k])
                change += abs(U[j, i, 0] / O[j, i, 0] - 1)
    return change / (nj * ni)


def conserved(r, u, v, p, g):
    return np.stack(np.broadcast_arrays(r, r * u, r * v, p / (g - 1) + 0.5 * r * (u * u + v * v)), -1)


def cell_volumes(X, R):
    """Volume per radian of every ring-shaped cell (exact for straight sides)."""
    a = lambda j: (R[j, :-1] ** 2 + R[j, :-1] * R[j, 1:] + R[j, 1:] ** 2) / 6 * np.diff(X)
    return np.array([a(j + 1) - a(j) for j in range(len(R) - 1)])


class NozzleFlow:
    """Flow from the chamber through the nozzle into still air. Lengths in throat radii."""

    def __init__(self, contour, gamma, p_amb, rho_amb, mach1d, nx=(150, 170), nr=(36, 34), plume=9.0, wide=3.2):
        g, rt = gamma, contour.rt
        self.g, self.amb = g, np.array([rho_amb, 0.0, 0.0, p_amb])
        xt, xe = contour.xt / rt, contour.length / rt
        # finer columns near the throat
        s = np.linspace(0, xe, 4000)
        dens = 1 + 3 * np.exp(-((s - xt) / 1.2) ** 2)
        cum = np.r_[0, np.cumsum(0.5 * (dens[1:] + dens[:-1]))]
        xn = np.interp(np.linspace(0, cum[-1], nx[0] + 1), cum, s)
        d0, L = xn[-1] - xn[-2], plume * contour.re / rt
        q = np.linspace(0, 1, nx[1] + 1)
        b = min(d0 * nx[1] / L, 1.0)
        xp = xe + L * (b * q + (1 - b) * q ** 2)
        self.X = X = np.r_[xn, xp[1:]]
        self.ie, self.nn = nx[0], nr[0]
        rw = np.r_[contour(xn * rt) / rt, np.full(nx[1], contour.re / rt)]
        eta = np.linspace(0, 1, nr[0] + 1)
        eta = 1 - (1 - eta) * (1 + 0.6 * eta) / 1.0            # mild clustering at the wall
        low = eta[:, None] * rw
        z = np.linspace(0, 1, nr[1] + 1)[1:]
        d = (rw[-1] * (eta[-1] - eta[-2])) * nr[1] / ((wide - 1) * rw[-1])
        up = rw + (wide - 1) * rw[-1] * (d * z + (1 - d) * z ** 2)[:, None]
        self.R = np.vstack([low, up])
        self.V = cell_volumes(X, self.R)
        ue = np.interp(xe, np.asarray(mach1d[0]) / rt, mach1d[1])
        self.nu = NU * contour.re / rt * ue * sqrt(g / (1 + (g - 1) / 2 * ue * ue))
        # start from one-dimensional flow, and a straight jet behind the exit
        xc = 0.5 * (X[1:] + X[:-1])
        M = np.interp(xc, np.asarray(mach1d[0]) / rt, mach1d[1])
        t = 1 / (1 + (g - 1) / 2 * M * M)
        r, p = t ** (1 / (g - 1)), t ** (g / (g - 1))
        self.U = np.empty((sum(nr), sum(nx), 4))
        self.U[:nr[0]] = conserved(r, M * np.sqrt(g * p / r), np.zeros_like(r), p, g)
        self.U[nr[0]:] = conserved(*self.amb, g)

    def run(self, steps, cfl=0.7):
        c = advance(self.U, self.X, self.R, self.V, self.ie, self.nn, self.g, self.amb, self.nu, steps, cfl)
        if not np.isfinite(c):
            raise FloatingPointError("the flow solution diverged")
        return c

    def fields(self):
        U, g = self.U, self.g
        r, u, v = U[..., 0], U[..., 1] / U[..., 0], U[..., 2] / U[..., 0]
        p = (g - 1) * (U[..., 3] - 0.5 * r * (u * u + v * v))
        return dict(r=r, u=u, v=v, p=p, mach=np.sqrt((u * u + v * v) * r / (g * p)), T=p / r)

    def plane(self, i):
        """Mass flow and stream thrust (momentum + pressure) through column i of the nozzle rows,
        per throat area: thrust in units of p0, so it is the vacuum thrust coefficient."""
        f, R = self.fields(), self.R[:self.nn + 1]
        # ring areas over pi, mean of the two sides of the column; the throat area is pi
        a = 0.5 * (R[1:, i] ** 2 - R[:-1, i] ** 2) + 0.5 * (R[1:, i + 1] ** 2 - R[:-1, i + 1] ** 2)
        r, u, p = (f[k][:self.nn, i] for k in "rup")
        return float(np.sum(r * u * a)), float(np.sum((r * u * u + p) * a))
