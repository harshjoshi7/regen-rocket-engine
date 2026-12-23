"""Random search with refinement for cooling channels with the largest burnout margin.
Used once to choose the values in regen/design.py. Runs about 25 s on 8 processes."""
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[1]))
from regen.design import Engine, Inputs  # noqa: E402

LO, HI = np.array([40, .8, .8, .8, .8, 0]), np.array([80, 1.2, 2.2, 3, 3, 10])


def run(job):
    of, seed = job
    rng, base = np.random.default_rng(seed), Inputs(of=of)
    best, x0, end = None, None, time.time() + 22
    while time.time() < end:
        v = LO + rng.random(6) * (HI - LO) if x0 is None or rng.random() < .3 else np.clip(x0 + rng.normal(0, .07, 6) * (HI - LO), LO, HI)
        i = replace(base, n_channels=int(v[0]), width_mm=(v[1], v[2]), height_mm=(v[3], v[4]), trim_bar=v[5])
        e = Engine(i, 36)
        if (2 * np.pi * (e.r + i.wall_mm * 1e-3) / i.n_channels - e.width).min() < .8e-3:
            continue
        try:
            o = e.cool()
        except ValueError:
            continue
        if o["dp"] < 8e5 and (best is None or o["margin"] > best[0]):
            best, x0 = (o["margin"], o["dp"] / 1e5, o["Tb"][0], o["T_sat"][0], o["Twg"].max(), o["v"].max()), v
    return of, best, x0


if __name__ == "__main__":
    print("O/F  margin  dp[bar] Tout Tsat Twall v | n w_throat w_chamber h_throat h_chamber trim")
    with ProcessPoolExecutor(8) as ex:
        for of, b, x in ex.map(run, [(o, s) for o in (1.0, 1.1, 1.2) for s in (1, 2)]):
            print(of, np.round(b, 2), np.round(x, 2))
