"""Single bus, hourly PyPSA least-cost dispatch. All power flows in MW."""
import gc
import math

from . import assumptions as a


def solve(load, units, *, coal_mwh=None, coal_floor_mwh=None, imports=0, storage=0, zero=0):
    try:
        return _solve(load, units, coal_mwh, coal_floor_mwh, imports, storage, zero)
    finally:
        # Let the solver frame release its references before collecting Network cycles.
        gc.collect()


def _solve(load, units, coal_mwh, coal_floor_mwh, imports, storage, zero):
    import numpy as np
    import pypsa

    load = np.asarray(load, dtype=float)
    n = pypsa.Network()
    n.set_snapshots(range(len(load)))
    n.add("Carrier", "AC")
    n.add("Bus", "grid", carrier="AC")
    n.add("Load", "demand", bus="grid", p_set=load)

    def generator(name, mw, cost, **kwargs):
        n.add("Generator", name, bus="grid", carrier="AC", p_nom=mw,
              marginal_cost=cost, **kwargs)

    for name, unit in units.items():
        # A zero floor still selects coal-first dispatch. Keep the premium out of fuel bills.
        premium = a.PREMIUM if coal_floor_mwh is not None and unit["fuel"] == "coal" else 0
        generator(name, unit["mw"], unit["cost"] + premium, p_max_pu=unit.get("availability", 1.0))
    if imports:
        generator("imports", imports, 0, p_min_pu=1.)
    if zero:
        generator("zero", zero, a.ZERO[1], p_max_pu=a.ZERO[0])
    if storage:
        hours, eta = a.STORAGE
        n.add("StorageUnit", "pumped", bus="grid", carrier="AC", p_nom=storage,
              max_hours=hours, efficiency_store=eta, efficiency_dispatch=eta,
              cyclic_state_of_charge=True)

    # Physical upper bounds never restrict either slack variable at an optimum.
    generator("shortage", float(load.max()) + storage, a.SHORTAGE)
    generator("spill", imports + storage + zero + sum(u["mw"] for u in units.values()),
              a.SPILL, sign=-1.)

    def constrain(net, snapshots):
        coal = [k for k, u in units.items() if u["fuel"] == "coal"]
        if not coal or (coal_mwh is None and coal_floor_mwh is None):
            return
        total = net.model.variables["Generator-p"].sel(name=coal).sum()
        if coal_mwh is not None:
            net.model.add_constraints(total <= coal_mwh, name="annual_coal")
        if coal_floor_mwh is not None and coal_floor_mwh > 0:
            lower = coal_floor_mwh
            if coal_mwh is not None and math.isclose(lower, coal_mwh):
                lower *= 1 - 1e-9
            net.model.add_constraints(total >= lower, name="annual_coal_floor")

    status, condition = n.optimize(solver_name="highs", io_api="direct", include_objective_constant=False,
                                   solver_options={"threads": 1, "output_flag": False},
                                   extra_functionality=constrain)
    if (status, condition) != ("ok", "optimal"):
        raise RuntimeError(f"HiGHS: {status}, {condition}")
    flows = n.generators_t.p
    outputs = {name: float(flows[name].sum()) for name in units}
    shortage = flows["shortage"].to_numpy().clip(min=0)
    spill = flows["spill"].to_numpy()
    charge = discharge = np.zeros(len(load))
    if storage:
        charge = n.storage_units_t.p_store["pumped"].to_numpy()
        discharge = n.storage_units_t.p_dispatch["pumped"].to_numpy()
    net = flows.sum(axis=1).to_numpy() - 2 * spill + discharge - charge
    return dict(output_mwh=outputs, emissions_t=sum(outputs[k] * u["intensity"] for k, u in units.items()),
                shortage_mw=shortage, charge_mw=charge, discharge_mw=discharge,
                zero_mwh=float(flows["zero"].sum()) if zero else 0.,
                imports_mwh=float(flows["imports"].sum()) if imports else 0.,
                spill_mwh=float(spill.sum()),
                fuel_cost_hkd=sum(outputs[k] * u["cost"] for k, u in units.items()),
                balance_error=float(np.max(abs(net - load) / np.maximum(load, 1e-9))))
