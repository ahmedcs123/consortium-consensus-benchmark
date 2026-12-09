// Small, dependency-free summary statistics used in every run summary.
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function describe(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0 };
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const r = (x) => (x === null ? null : Math.round(x * 10) / 10);
  return {
    n: v.length, mean: r(mean), p50: r(quantile(v, 0.5)), p90: r(quantile(v, 0.9)),
    p95: r(quantile(v, 0.95)), p99: r(quantile(v, 0.99)), min: r(v[0]), max: r(v[v.length - 1]),
  };
}
