# Validation

14 of 14 checks pass. Written by `validate.py`.

| Quantity | Compared with | Reference | This model | Difference | Allowed | |
|---|---|---|---|---|---|---|
| Chamber temperature | EUCASS 2025-402, Tables 1 and 2 (CEA/RPA) | 3123 K | 3121.6 K | -0.04% | 0.5% | pass |
| Product molar mass | EUCASS 2025-402, Tables 1 and 2 (CEA/RPA) | 22.04 g/mol | 22.027 g/mol | -0.06% | 0.5% | pass |
| Ideal c* | EUCASS 2025-402, Tables 1 and 2 (CEA/RPA) | 1710 m/s | 1710.7 m/s | +0.04% | 0.5% | pass |
| Total heat load, wall at 400 K | EUCASS 2025-402, measured, test 9 | 134.9 kW | 134.93 kW | +0.02% | 20% | pass |
| Burnout limit, mean of 15 tests at 202 to 365 psia | NASA TM-1998-206612, Table III | 1 ratio | 0.98396 ratio | -1.60% | 10% | pass |
| Burnout limit, share of those tests within 20% | same; the report says nearly all | 1  | 0.86667  | -13.33% | 20% | pass |
| GRCop-42 conductivity at 700 C | Chen et al. 2023, Eq. (3) by hand | 297.31 W/(m K) | 297.31 W/(m K) | +0.00% | 0.2% | pass |
| Ethanol boiling point at 1 atm | NIST WebBook, 351.5 K | 351.5 K | 351.57 K | +0.02% | 0.2% | pass |
| Swirl orifice without swirl, Cd | exact limit | 1  | 1  | -0.00% | 0.0001% | pass |
| Water film length, mean of 14 tests | Emmons 1962, in Terry and Caras, RSIC-535, Figs. 28 and 31 | 1 ratio | 1.0592 ratio | +5.92% | 20% | pass |
| Ethanol film: tests where the model is not too long | Emmons 1962, in Terry and Caras, RSIC-535, Figs. 28 and 31 | 1  | 1  | +0.00% | 0% | pass |
| Heat into the ethanol against heat through the wall | energy balance | 1.6332e+05 W | 1.6412e+05 W | +0.49% | 2% | pass |
| Nozzle mass flow, flow solver | one-dimensional choked flow | 1 ratio | 0.99483 ratio | -0.52% | 1.5% | pass |
| Vacuum thrust coefficient, flow solver | one-dimensional theory, same gas | 1.588  | 1.5376  | -3.17% | 4% | pass |

The heat-load check depends on the wall temperature, which the paper does not give: 140 kW at 350 K, 135 kW at 400 K and 125 kW at 500 K. It also uses the design point (10 bar), because the paper gives test 9 only as a plot. The same paper found a local coefficient of about 40% of Bartz in the cylindrical part of another, uncooled chamber, so agreement in the total does not prove the local values.

The burnout formula scatters: against single tests it ranges from 0.76 to 1.31 times the measured limit. A margin below about 1.3 is therefore not safe.

Film length: the model has no fitted constant here (delta = 1, the laboratory value). Single water tests range from 0.82 to 1.44 times the measured length. For ethyl alcohol the model is 33% too short on average, which is the safe side. Points were read from scanned charts. Figure 28 does not print its gas conditions; they were inferred from its water line, which matches the lowest Reynolds number in Figure 31. These tests used slower gas (12 to 38 m/s) than this engine (134 m/s), so the engine relies on NASA's extrapolation. No measurement was found for the cooling behind the liquid film with ethanol.

The thrust coefficient is expected to fall below one-dimensional theory, because the flow leaves a short bell at an angle and unevenly. The solver gives 96.8% of the ideal value; the sizing assumes 96%, which must also cover wall friction.
