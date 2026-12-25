# 550 lbf ethanol / LOX rocket engine

Look inside a small regeneratively cooled rocket engine, change its cooling and fire it on a test stand without
burning through the wall. Ethanol runs through 72 channels in the copper wall before it burns with liquid oxygen. At the
injector, 11% of it is sprayed on the hot wall as a cooling film.

It is a preliminary design study. Nothing has been built or fired.

**[Open the live page](https://harshjoshi7.github.io/regen-rocket-engine/)**

![The engine firing on the test stand, with the map of safe valve settings, the readings and the two valves below it](docs/test-stand.jpg)

![Close view of the 72 cooling channels with the outer shell removed](docs/channels.jpg)

## Open it on your computer

```powershell
python -m http.server 8774 --bind 127.0.0.1 --directory web
```

Then open http://127.0.0.1:8774. Any Python 3 will do, and no internet connection is needed.

The page has three parts:

- **Look inside:** scroll through the wall, the channels, the fuel film, the throat and the plume.
- **Fire it:** five tests on the stand. You set the ethanol and oxygen valves on a map that shows where the wall survives.
  Two of the tests need a different cooling design, which you make with four sliders.
- **Inspect:** all results of the design, in these views:

| View | Shows |
|---|---|
| Engine | Cutaway and main figures |
| Cooling | Channels, wall and ethanol temperatures, burnout margin, with 20% more or less heat and with an expected, weak or failed film |
| Sensors | What to measure on a stand and the expected readings |
| Hot gas | Computed temperature, Mach, speed and pressure at sea level, 5 km and 10 km |
| Ports | Connections and injector orifices |
| Surface | Hot wall coloured by temperature, heat flux or burnout margin |
| Build it | Exploded view, parts and order of work |

## Repeat the calculations

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe build.py        # about 3 minutes, writes web/data
.venv\Scripts\python.exe validate.py     # writes results/validation.md
.venv\Scripts\python.exe -m pytest -q
```

`tests/test_bench.py` needs Node.js for two of its three checks and skips them without it.

All inputs are in `Inputs` in `regen/design.py`. After changing one, run `build.py` again.

## Design choices

- **15 bar and O/F 1.1.** The first choice, 20.7 bar and O/F 1.3, kept the copper cool but put more heat into
  the ethanol than NASA's measured burnout limit allows (margin 0.64 without film, with the final channels). A cooler flame
  and more fuel flow raise it to 1.44 without film and cost 20 s of specific impulse at sea level, 11 s in vacuum.
- **72 narrow, deep channels**, 0.9 to 1.1 mm wide and 2.6 to 2.8 mm deep, chosen by `tools/search_channels.py`.
- **Fuel film cooling with 11% of the ethanol.** 36 holes of 0.38 mm at the injector rim, about 30 degrees to the wall.
  11% is the smallest flow that meets NASA's advice on both hole spacing (0.3 in or less) and hole size (0.015 in or
  more). The overall O/F stays 1.1, so the core burns hotter, at 1.24. The model gives a cost of 0.8 s of specific impulse.

Lowest burnout margin (1 is the limit, and NASA's tests scatter by about 30% around the formula):

| Heat from the gas | Before, no film | Film, expected | Film, weak | Film fails |
|---|---|---|---|---|
| As predicted | 1.44 | 1.68 | 1.58 | 1.14 |
| 20% more | 0.97 | 1.42 | 1.33 | 0.65 |

"Weak" uses the unfavourable end of both of NASA's empirical ranges. If the film fails, the engine is worse off than it was
without one, because of the hotter core. Blocked film holes are therefore a real hazard: filter the fuel and check every hole.

## Method

| Part | Method | Source |
|---|---|---|
| Combustion | Chemical equilibrium | NASA RP-1311 method, NASA Glenn data through Cantera; code from my rocket-engine-sizing |
| Ethanol enthalpy | -277.51 kJ/mol | `thermo.inp`, github.com/nasa/cea |
| Nozzle and plume | Axisymmetric Euler equations, finite volume | Adapted from my supersonic-inlet-lab |
| Heat from the gas | Bartz | Huzel and Huang, NASA SP-125 |
| Wall | Conductivity of printed GRCop-42 | Chen et al., Mater. Today Commun. 36 (2023) 106665, Eq. 3 |
| Ethanol cooling | Gnielinski, Haaland, ribs as fins | Properties from CoolProp |
| Film cooling | Liquid film length, then vapour mixing without reaction | NASA SP-8124, Appendix B; chart B-1 read from the scan |
| Performance with film | Two gas streams, core and wall layer, each in equilibrium | Common approximation |
| Burnout limit | Measured correlation | Meyer and Linne, NASA TM-1998-206612 |
| Injector | Ideal pressure-swirl theory | Lefebvre and McDonell, *Atomization and Sprays* |

## Validation

All 14 checks pass: [results/validation.md](results/validation.md). The most useful ones:

- Flame temperature, molar mass and c\* agree within 0.1% with values published for a 1 kN LOX/ethanol engine
  (EUCASS 2025-402).
- That engine put a measured 134.9 kW into its cooling water. This model gives 125 to 140 kW, depending on
  the wall temperature, which the paper does not state.
- Film length against 14 water tests averages 6% too long (single tests 18% short to 44% long). Against 5 ethyl alcohol
  tests it is 33% too short, which is the safe side.
- The flow solver's error against exact radial flow falls 2.5 times when the grid is doubled.

These checks cover the parts. They do not prove that this engine would work.

## The calculation behind the test stand

`regen/offdesign.py` repeats the design calculation for the finished engine at any pair of valve settings: chamber pressure, thrust,
film, wall temperatures and burnout margin at 121 stations. `web/js/bench.js` does the same in the browser, with the
combustion gas and the ethanol taken from tables. In 24 random cases the two differ by at most 0.4% in thrust, 0.1% in
wall temperature and 2.6% in burnout margin.

How fast the valves move, the start-up, the oxygen pipe getting colder and the time until the wall burns through are game
values. So are two limits: 0.5 mm of copper between channels, and channels at most three times as deep as they are wide.

## Assumptions and limits

- Combustion efficiency 93% and nozzle efficiency 96% are assumed, not calculated.
- Bartz is approximate. The same EUCASS paper found about 40% of its value in one chamber.
- Cooling is one-dimensional. Manifold, turn and entry pressure losses are not included, and neither is boiling heat transfer.
- The liquid film covers only about the first 13 mm. Most of the benefit comes from its vapour, which is the least certain part:
  no measurements with ethanol were found. The tests used gas at 12 to 38 m/s; here it moves at about 134 m/s.
- Under the liquid the wall is set to the film temperature, which makes a small step of about 30 K in the wall temperature where
  the liquid ends. It does not affect the lowest margin, which is at the throat.
- The film is assumed even round the wall and to start at the injector face. The igniter port will disturb it.
- The real performance cost of the film is probably higher than 0.8 s, because the wall layer will not burn completely.
- The gas flow does not include the film. It has constant properties, no wall friction and no combustion. The plume uses a constant mixing
  term, and doubling it moves the first shock upstream noticeably.
- Not analysed: thermal stress, fatigue, bolt preload, combustion stability, start and shutdown, oxygen compatibility.
- No strength data for GRCop-42 at temperature was found in the sources read, so no strength margin is claimed.
- At low chamber pressure the jet would separate from the nozzle wall. The thrust on the test stand leaves that out.
- Flange, manifold, fitting and sensor shapes are illustrative.

## Third-party software

[three.js](https://threejs.org/) r187 (MIT) is included unmodified in `web/vendor/three`. The fonts Anybody and Instrument Sans
(SIL Open Font License) are in `web/fonts`.

## Licence

MIT, see [LICENSE](LICENSE). The thermochemical data from NASA CEA (Apache 2.0) and Cantera keep their own
licences, and so does three.js (`web/vendor/three/LICENSE`).
