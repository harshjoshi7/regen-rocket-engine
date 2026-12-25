"""The browser version of the cooling calculation against regen/offdesign.py."""
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from regen.design import Engine
from regen.offdesign import OffDesign

HERE = Path(__file__).parent
BASE = Engine()
node = pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")


def test_design_point_is_recovered():
    o = OffDesign(BASE, BASE.fuel, BASE.lox)
    assert o.inp.pc == pytest.approx(BASE.inp.pc, rel=1e-3)
    assert o.thrust == pytest.approx(BASE.thrust, rel=1e-3)
    assert o.cooling["margin"] == pytest.approx(BASE.cool()["margin"], rel=5e-3)


@node
def test_every_test_on_the_stand_can_be_passed():
    out = json.loads(subprocess.run(["node", str(HERE / "missions.mjs")], capture_output=True, text=True, check=True).stdout)
    for m in out:
        assert max([m["stock"], *m["others"]]) > 0, m["id"]
    # the page says that the original engine cannot pass this one
    assert next(m for m in out if m["id"] == "isp")["stock"] == 0


@node
def test_browser_model_agrees():
    rng, cases, ref = np.random.default_rng(1), [], []
    while len(cases) < 24:
        c = dict(fuel=rng.uniform(.5, .85), lox=rng.uniform(.45, 1.1), film=rng.choice([0, .06, .11, .16, .2]), n=int(rng.integers(56, 88)),
                 height=rng.uniform(1.6, 3.4), wall=rng.uniform(.6, 1.4), blocked=rng.choice([0, 0, .5]), scale=rng.uniform(.8, 1.2), width=rng.uniform(.7, 1.0))
        try:
            o = OffDesign(BASE, c["fuel"], c["lox"], c["blocked"], c["scale"], film=c["film"], n_channels=c["n"],
                          height_mm=(c["height"], c["height"] + .2), width_mm=(c["width"], c["width"] + .2), wall_mm=c["wall"])
        except ValueError:                                    # outside the range of the coolant or film model, or boiling
            continue
        k = o.cooling
        cases.append({q: float(v) for q, v in c.items()})
        ref.append((o.inp.pc / 1e5, o.thrust, o.isp, k["margin"], k["Twg"].max(), k["Tb"][0], k["dp"] / 1e5))
    run = lambda cs: json.loads(subprocess.run(["node", str(HERE / "bench_cases.mjs"), json.dumps(cs)], capture_output=True, text=True, check=True).stdout)
    err = np.array([[a[q] for q in ("pc", "thrust", "isp", "min", "hot", "Tb", "dp")] for a in run(cases)]) / np.array(ref) - 1
    print("largest difference:", dict(zip("pc thrust isp margin Twg Tb dp".split(), abs(err).max(0).round(4))))
    assert np.all(abs(err).max(0) < [.01, .01, .01, .03, .01, .01, .03])
