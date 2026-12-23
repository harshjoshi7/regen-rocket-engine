"""Chemical-equilibrium rocket performance (CEA-style), built on Cantera with the NASA
Glenn thermodynamic database.

Method (Gordon & McBride, NASA RP-1311 Part I, 1994, Ch. 6 "Rocket performance"):
  1. Chamber (infinite-area combustor): adiabatic, isobaric equilibrium (HP) at pc with the
     reactant enthalpy h0 (assigned enthalpies of the liquid propellants).
  2. Isentropic expansion: s = s_c at each pressure, composition either in shifting
     equilibrium (SP equilibrium) or frozen at a chosen station.
  3. Velocity from the energy equation: u = sqrt(2 (h_c - h)).
  4. Throat: the station of maximum mass flux G = rho u (equivalent to u = equilibrium
     sonic speed for shifting flow, frozen sonic speed for frozen flow).
  5. Ae/At = G_t / G,  c* = pc / G_t,  Isp (ambient = pe) = u,
     Isp_vac = u + p / (rho u),  C_F = Isp / c*.

Product thermodynamic data: Cantera's nasa_gas.yaml (NASA Glenn coefficients,
McBride, Zehe & Gordon, NASA TP-2002-211556), all neutral gaseous species made of the
propellant elements. Condensed products are not included (fine for these propellants above
about 600 K; see README).
Reactant assigned enthalpies: CEA thermo.inp (github.com/nasa/cea, data/thermo.inp).
"""
from dataclasses import dataclass
import numpy as np
import cantera as ct
from scipy.optimize import brentq, minimize_scalar

R_U = 8.314462618  # J/(mol K)


@dataclass(frozen=True)
class Reactant:
    name: str
    elements: dict        # atoms per molecule
    MW: float             # g/mol
    h: float              # assigned molar enthalpy [J/mol] at T
    T: float              # K


# CEA thermo.inp assigned enthalpies (J/mol) at the stated temperature
REACTANTS = {
    "H2(L)": Reactant("H2(L)", {"H": 2}, 2.01588, -9012.0, 20.27),
    "O2(L)": Reactant("O2(L)", {"O": 2}, 31.9988, -12979.0, 90.17),
    "CH4(L)": Reactant("CH4(L)", {"C": 1, "H": 4}, 16.04246, -89233.0, 111.643),
    "C2H5OH(L)": Reactant("C2H5OH(L)", {"C": 2, "H": 6, "O": 1}, 46.06844, -277510.0, 298.15),
    "RP-1": Reactant("RP-1", {"C": 1, "H": 1.95}, 13.976183, -24717.7, 298.15),
    "CH6N2(L)": Reactant("CH6N2(L)", {"C": 1, "H": 6, "N": 2}, 46.07174, 54200.0, 298.15),
    "N2O4(L)": Reactant("N2O4(L)", {"N": 2, "O": 4}, 92.011, -17549.0, 298.15),
}

_SPECIES_CACHE = {}

# Species whose data in Cantera's nasa_gas.yaml predate the current CEA database.
# OH: CEA thermo.inp record "D0(H-OH): Ruscic,2002" (dHf(298) = 37.278 kJ/mol; the
# Cantera file gives 39.35 kJ/mol). NASA 9-coefficient form, regions 200-1000-6000-20000 K,
# coefficients a1..a7, b1, b2 copied from github.com/nasa/cea data/thermo.inp.
CEA_NASA9_OVERRIDES = {
    "OH": [
        (200.0, 1000.0, [-1.998858990e+03, 9.300136160e+01, 3.050854229e+00, 1.529529288e-03,
                         -3.157890998e-06, 3.315446180e-09, -1.138762683e-12, 2.991214235e+03,
                         4.674110790e+00]),
        (1000.0, 6000.0, [1.017393379e+06, -2.509957276e+03, 5.116547860e+00, 1.305299930e-04,
                          -8.284322260e-08, 2.006475941e-11, -1.556993656e-15, 2.019640206e+04,
                          -1.101282337e+01]),
        (6000.0, 20000.0, [2.847234193e+08, -1.859532612e+05, 5.008240900e+01, -5.142374980e-03,
                           2.875536589e-07, -8.228817960e-12, 9.567229020e-17, 1.468393908e+06,
                           -4.023555580e+02]),
    ],
}


def _apply_overrides(species):
    out = []
    for sp in species:
        if sp.name in CEA_NASA9_OVERRIDES:
            regs = CEA_NASA9_OVERRIDES[sp.name]
            coeffs = [len(regs)]
            for tlo, thi, c in regs:
                coeffs += [tlo, thi] + c
            new = ct.Species(sp.name, sp.composition)
            new.thermo = ct.Nasa9PolyMultiTempRegion(regs[0][0], regs[-1][1], ct.one_atm, coeffs)
            sp = new
        out.append(sp)
    return out


def product_gas(elements):
    """Ideal-gas phase with every neutral NASA species made only of `elements`."""
    key = tuple(sorted(elements))
    if key not in _SPECIES_CACHE:
        allsp = ct.Species.list_from_file("nasa_gas.yaml")
        keep = [s for s in allsp if set(s.composition) <= set(key) and s.charge == 0
                and not s.name.endswith("(L)") and "(" not in s.name]
        _SPECIES_CACHE[key] = _apply_overrides(keep)
    return ct.Solution(thermo="ideal-gas", species=_SPECIES_CACHE[key])


def mixture(fuel, oxidiser, of):
    """Element moles per kg and enthalpy per kg [J/kg] for a mass mixture ratio O/F."""
    F, O = REACTANTS[fuel], REACTANTS[oxidiser]
    wf, wo = 1.0 / (1.0 + of), of / (1.0 + of)               # mass fractions
    nf, no = wf / (F.MW * 1e-3), wo / (O.MW * 1e-3)          # mol per kg mixture
    atoms = {}
    for r, n in ((F, nf), (O, no)):
        for el, k in r.elements.items():
            atoms[el] = atoms.get(el, 0.0) + n * k
    h = nf * F.h + no * O.h
    return atoms, h


@dataclass
class Station:
    p: float
    T: float
    h: float
    rho: float
    u: float
    MW: float
    X: dict

    @property
    def G(self):
        return self.rho * self.u


class RocketCase:
    """Rocket performance for one propellant pair, O/F and chamber pressure.

    frozen: None -> shifting equilibrium throughout; 'throat' -> equilibrium to the throat,
    frozen downstream (CEA n_frz = 2); 'chamber' -> frozen from the chamber.
    h0: optional override of the reactant enthalpy [J/kg] (e.g. to reproduce a reference).
    """

    def __init__(self, fuel, oxidiser, of, pc, frozen=None, h0=None):
        self.fuel, self.oxidiser, self.of, self.pc, self.frozen = fuel, oxidiser, of, pc, frozen
        atoms, h = mixture(fuel, oxidiser, of)
        self.h0 = h if h0 is None else h0
        self.gas = product_gas(atoms.keys())
        g = self.gas
        g.TPX = 3000.0, pc, {k: v for k, v in atoms.items()}
        g.equilibrate("TP")
        g.HP = self.h0, pc
        g.equilibrate("HP")
        self._setup()

    @classmethod
    def from_gas(cls, gas, frozen="chamber"):
        """Expand an arbitrary Cantera gas state (taken as the chamber stagnation state).
        Used to verify the expansion/throat procedure against closed-form solutions."""
        self = cls.__new__(cls)
        self.fuel = self.oxidiser = None
        self.of, self.pc, self.frozen, self.gas, self.h0 = None, gas.P, frozen, gas, gas.h
        self._setup()
        return self

    def _setup(self):
        g, pc, frozen = self.gas, self.pc, self.frozen
        self.chamber = self._station(0.0)
        self.s0 = g.s
        self.Y_c = g.Y.copy()
        self._frozen_Y = self.Y_c.copy() if frozen == "chamber" else None
        self.throat = self._find_throat()
        if frozen == "throat":
            self._frozen_Y = self._Y_at(self.throat.p, shifting=True)
        self.cstar = pc / self.throat.G

    # --- states
    def _station(self, u):
        g = self.gas
        return Station(p=g.P, T=g.T, h=g.h, rho=g.density, u=u, MW=g.mean_molecular_weight,
                       X={n: x for n, x in zip(g.species_names, g.X) if x > 1e-6})

    def _Y_at(self, p, shifting):
        self._set(p, shifting)
        return self.gas.Y.copy()

    def _set(self, p, shifting):
        g = self.gas
        if shifting:
            g.TPY = max(g.T, 300.0), p, self.Y_c if g.T < 300 else g.Y
            g.SP = self.s0, p
            g.equilibrate("SP")
        else:
            g.TPY = g.T, p, self._frozen_Y
            g.SP = self.s0, p

    def state(self, p, supersonic=True):
        """Station at static pressure p (isentropic from the chamber)."""
        shifting = self._frozen_Y is None or (self.frozen == "throat" and p > self.throat.p)
        self._set(p, shifting)
        dh = self.chamber.h - self.gas.h
        return self._station(np.sqrt(max(2.0 * dh, 0.0)))

    def _find_throat(self):
        shifting = self._frozen_Y is None or self.frozen == "throat"

        def negG(r):
            self._set(r * self.pc, shifting)
            dh = self.chamber.h - self.gas.h
            return -self.gas.density * np.sqrt(max(2 * dh, 0.0))
        res = minimize_scalar(negG, bounds=(0.40, 0.75), method="bounded",
                              options=dict(xatol=1e-10))
        self._set(res.x * self.pc, shifting)
        return self._station(np.sqrt(2 * (self.chamber.h - self.gas.h)))

    # --- performance
    def at_pressure(self, p):
        st = self.state(p)
        return self._perf(st)

    def at_area_ratio(self, eps, supersonic=True):
        Gt = self.throat.G
        f = lambda p: Gt / self.state(p).G - eps
        if supersonic:
            # bracket by halving the pressure from the throat until the area ratio exceeds eps
            hi = self.throat.p * 0.999999
            lo = hi
            for _ in range(80):
                lo *= 0.5
                if f(lo) > 0:
                    break
                hi = lo
            else:
                raise ValueError("area ratio not reached")
        else:
            lo, hi = self.throat.p * 1.000001, self.pc * 0.999999
        p = brentq(f, lo, hi, xtol=1e-12 * self.pc, rtol=1e-12, maxiter=500)
        return self._perf(self.state(p))

    def _perf(self, st):
        Gt = self.throat.G
        isp = st.u
        isp_vac = st.u + st.p / (st.rho * st.u) if st.u > 0 else np.nan
        return dict(p=st.p, T=st.T, MW=st.MW, u=st.u, eps=Gt / st.G, Isp=isp, Isp_vac=isp_vac,
                    CF=isp / self.cstar, CF_vac=isp_vac / self.cstar, X=st.X)


def optimum_of(fuel, oxidiser, pc, eps, of_range, frozen=None, n=41):
    """Scan O/F for maximum vacuum Isp at a fixed area ratio. Returns (of_grid, Isp_vac)."""
    ofs = np.linspace(*of_range, n)
    isp = np.array([RocketCase(fuel, oxidiser, of, pc, frozen).at_area_ratio(eps)["Isp_vac"] for of in ofs])
    return ofs, isp


def combustion_gas(fuel, oxidiser, of, p):
    """Equilibrium combustion products at pressure p (e.g. a gas generator or preburner):
    temperature, frozen cp, k = cp/cv, molar mass, and the Cantera phase."""
    atoms, h = mixture(fuel, oxidiser, of)
    g = product_gas(atoms.keys())
    g.TPX = 1500.0, p, atoms
    g.equilibrate("TP")
    g.HP = h, p
    g.equilibrate("HP")
    return dict(T=g.T, cp=g.cp_mass, k=g.cp_mass / g.cv_mass, MW=g.mean_molecular_weight,
                of=of, gas=g)


# Fuel-rich LOX/RP-1 gas-generator products: O/F, turbine inlet temperature [deg F], cp [Btu/(lb degF)], k.
# Huzel & Huang, "Design of Liquid Propellant Rocket Engines", NASA SP-125 (1967), Table 6-4. Published values are
# used because equilibrium chemistry does not describe very fuel-rich kerosene (unburnt fuel fragments, soot).
# The first row (1100 F) is left out: its mixture ratio is not legible in the scanned report.
RP1_GG = [(0.320, 1150, 0.639, 1.100), (0.337, 1200, 0.643, 1.106), (0.354, 1250, 0.646, 1.111), (0.372, 1300, 0.648, 1.115),
          (0.390, 1350, 0.651, 1.119), (0.408, 1400, 0.653, 1.124), (0.425, 1450, 0.655, 1.128), (0.443, 1500, 0.657, 1.132),
          (0.460, 1550, 0.659, 1.137), (0.478, 1600, 0.660, 1.140), (0.497, 1650, 0.661, 1.144), (0.516, 1700, 0.662, 1.148)]


def kerosene_gg_gas(of):
    """LOX/RP-1 gas-generator gas at mixture ratio of (T [K], cp [J/kgK], k), linear between table rows."""
    x = [r[0] for r in RP1_GG]
    if not x[0] <= of <= x[-1]:
        raise ValueError(f"LOX/RP-1 gas-generator O/F must be between {x[0]:.2f} and {x[-1]:.2f} (table range), got {of}")
    T, cp, k = (float(np.interp(of, x, [r[j] for r in RP1_GG])) for j in (1, 2, 3))
    return dict(T=(T + 459.67) / 1.8, cp=cp * 4186.8, k=k, of=of)


# ------------------------------------------------------------------ liquid propellants
_FLUIDS = {"O2(L)": "Oxygen", "CH4(L)": "Methane", "H2(L)": "Hydrogen"}


def liquid(name):
    """Cantera pure-fluid model (Reynolds 1979 equations of state, as shipped in
    Cantera's liquidvapor.yaml) for a cryogenic propellant."""
    return getattr(ct, _FLUIDS[name])()


def saturated_liquid(name, p=101325.0):
    f = liquid(name)
    f.PQ = p, 0.0
    return dict(T=f.T, rho=f.density, h=f.h, s=f.s)


def pump_power_real(name, mdot, p_in, p_out, eta):
    """Pump shaft power from the real-fluid isentropic enthalpy rise:
    P = mdot (h(p_out, s_in) - h_in) / eta, inlet saturated liquid at p_in."""
    f = liquid(name)
    f.PQ = p_in, 0.0
    h1, s1 = f.h, f.s
    f.SP = s1, p_out
    return mdot * (f.h - h1) / eta
