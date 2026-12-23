"""Flow solver checks against exact solutions."""
import numpy as np
from scipy.optimize import brentq

from regen.flow import cell_volumes, conserved, residual

G = 1.225


def source_error(n):
    """Exact radial (source) flow in a 15 degree cone: net flux left over by the scheme in interior
    cells, relative to the flux through the cells."""
    f = lambda M: (2 / (G + 1) * (1 + (G - 1) / 2 * M * M)) ** ((G + 1) / 2 / (G - 1)) / M
    X = np.linspace(4.0, 8.0, 2 * n + 1)
    R = np.linspace(0, 1, n + 1)[:, None] * X * np.tan(np.radians(15))
    V = cell_volumes(X, R)
    # state at cell centres (area centroid is second-order accurate)
    xc = 0.5 * (X[1:] + X[:-1])
    rc = 0.25 * (R[1:, 1:] + R[1:, :-1] + R[:-1, 1:] + R[:-1, :-1])
    d = np.hypot(xc, rc)
    grid = np.linspace(3.9, 8.6, 300)
    M = np.interp(d, grid, [brentq(lambda m: f(m) - (s / 2.5) ** 2, 1, 20) for s in grid])
    t = 1 / (1 + (G - 1) / 2 * M * M)
    r, p = t ** (1 / (G - 1)), t ** (G / (G - 1))
    q = M * np.sqrt(G * p / r)
    U = conserved(r, q * xc / d, q * rc / d, p, G)
    W, F, S = np.zeros_like(U), np.zeros_like(U), np.zeros(U.shape[:2])
    ni = 2 * n
    residual(U, W, S, F, X, R, ni, n, G, np.array([1.0, 0, 0, 1.0]), 0.0)
    inner = (slice(1, n - 3), slice(3, ni - 3))
    return np.abs(F[..., 0] / V)[inner].mean(), np.abs(F[..., 2] / V)[inner].mean()


def test_source_flow_converges():
    a, b = source_error(20), source_error(40)
    assert a[0] / b[0] > 2 and a[1] / b[1] > 2
    assert b[0] < 1e-3 and b[1] < 1e-3


def test_still_gas_stays_still():
    X = np.linspace(0, 3, 31)
    R = np.linspace(0, 1, 13)[:, None] * (1 + 0.3 * np.sin(X))
    U = np.empty((12, 30, 4))
    U[:] = conserved(1.0, 0.0, 0.0, 1.0, G)
    W, F, S = np.zeros_like(U), np.zeros_like(U), np.zeros((12, 30))
    residual(U, W, S, F, X, R, 30, 12, G, np.array([1.0, 0, 0, 1.0]), 0.0)
    assert np.abs(F).max() < 1e-13
