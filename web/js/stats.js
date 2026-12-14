import { api } from "./api.js";

export const COMPARISON_ONLY = new Set(["C", "E"]);

const BASELINE = /^[AB]/;
const HEADLINE_FALLBACKS = ["Fx", "F", "Dx", "D"];

let pending = null;

export const loadStats = () => {
  pending ??= api("/api/stats")
    .then((stats) => {
      if (!stats.benchmarks?.length) throw new Error("empty");
      return stats;
    })
    .catch((error) => {
      pending = null;
      throw error;
    });
  return pending;
};

const measured = (arm) => Number.isFinite(arm?.accuracy);

export const headlineKeyOf = (bench) => {
  const keys = bench.arms.map((arm) => arm.key);
  if (bench.headline && keys.includes(bench.headline)) return bench.headline;
  return HEADLINE_FALLBACKS.find((key) => keys.includes(key)) || null;
};

export const headlineArm = (bench) => {
  const arm = bench.arms.find((item) => item.key === headlineKeyOf(bench));
  return measured(arm) ? arm : null;
};

export const baselineArms = (bench) => bench.arms.filter((arm) => BASELINE.test(arm.key) && measured(arm));

export const strongestBaseline = (bench) => baselineArms(bench).reduce((best, arm) => (!best || arm.accuracy > best.accuracy ? arm : best), null);

export const versus = (bench) => {
  const ours = headlineArm(bench);
  const baseline = strongestBaseline(bench);
  return ours && baseline ? { ours, baseline } : null;
};

export const hasInterval = (arm) => Number.isFinite(arm?.ci_low) && Number.isFinite(arm?.ci_high);
