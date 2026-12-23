"""Film cooling: limits, balances and the direction of each effect."""
from dataclasses import replace

import numpy as np
import pytest

from regen import film
from regen.cooling import adiabatic_wall
from regen.design import Engine, Inputs

ENG = Engine(stations=60)


def test_no_film_gives_the_bare_wall_temperature():
    f = ENG.film(film.EXPECTED, 400.0)
    bare = adiabatic_wall(ENG.gas, 1.0)
    assert film.wall_temperature(0.0, bare, ENG.gas["T0"], ENG.gas["cp"], f) == pytest.approx(bare, abs=1e-6)


def test_propellant_balance_of_the_two_streams():
    e, i = ENG, ENG.inp
    entrained = e.film_flow * e.mixed
    fuel = e.film_flow + entrained / (1 + e.of_core)
    assert (entrained - entrained / (1 + e.of_core)) / fuel == pytest.approx(e.of_layer, rel=1e-3)
    assert e.lox / (e.fuel - e.film_flow) == pytest.approx(e.of_core)
    assert e.lox / e.fuel == pytest.approx(i.of)


def test_film_fades_and_never_heats_the_wall():
    f = ENG.film(film.EXPECTED, 400.0)
    bare = np.array([adiabatic_wall(ENG.gas, m) for m in ENG.mach])
    after = f["eta"][~f["liquid"]]
    assert np.all(np.diff(after) < 0) and after[0] < 1 and after[-1] > 0
    assert np.all(f["Taw"] < bare)


def test_more_tearing_and_mixing_protect_less():
    a, b = (ENG.film(s, 400.0) for s in (film.EXPECTED, film.WEAK))
    assert b["L"] < a["L"] and b["eta"][-1] < a["eta"][-1]
    m = [ENG.cool(1.0, s)["margin"] for s in (film.EXPECTED, film.WEAK, None)]
    assert m[0] > m[1] > m[2]


def test_film_costs_performance():
    assert ENG.isp < Engine(replace(Inputs(), film=0.0), 60).isp
