// Pronóstico con suavizado exponencial doble (Holt): nivel + tendencia.
// Elige alpha y beta probando una cuadrícula y quedándose con el menor error en las últimas 8 semanas.
export interface Forecast { fitted: number[]; future: number[]; alpha: number; beta: number; mape: number; sigma: number }

function holt(y: number[], a: number, b: number, horizon: number) {
  let level = y[0], trend = (y[Math.min(4, y.length - 1)] - y[0]) / Math.min(4, y.length - 1 || 1);
  const fitted: number[] = [y[0]];
  for (let t = 1; t < y.length; t++) {
    const pred = level + trend; fitted.push(pred);
    const prevLevel = level;
    level = a * y[t] + (1 - a) * (level + trend);
    trend = b * (level - prevLevel) + (1 - b) * trend;
  }
  const future = Array.from({ length: horizon }, (_, h) => Math.max(0, level + (h + 1) * trend));
  return { fitted, future };
}

export function forecast(y: number[], horizon = 8): Forecast {
  const holdout = 8, train = y.slice(0, -holdout), test = y.slice(-holdout);
  let best = { a: 0.3, b: 0.1, err: Infinity };
  for (let a = 0.05; a <= 0.95; a += 0.05) for (let b = 0.01; b <= 0.5; b += 0.04) {
    const { future } = holt(train, a, b, holdout);
    const err = test.reduce((s, v, i) => s + Math.abs(v - future[i]), 0);
    if (err < best.err) best = { a, b, err };
  }
  const { future: testPred } = holt(train, best.a, best.b, holdout);
  const mape = test.reduce((s, v, i) => s + (v ? Math.abs(v - testPred[i]) / v : 0), 0) / holdout;
  const { fitted, future } = holt(y, best.a, best.b, horizon);
  const resid = y.slice(1).map((v, i) => v - fitted[i + 1]);
  const sigma = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / Math.max(1, resid.length - 1));
  return { fitted, future, alpha: best.a, beta: best.b, mape, sigma };
}

// Punto de reorden = demanda esperada durante el tiempo de entrega + inventario de seguridad (nivel de servicio 95 %).
export function reorderPlan(f: Forecast, leadWeeks: number, stock: number, onOrder: number) {
  const demandLead = f.future.slice(0, leadWeeks).reduce((a, b) => a + b, 0);
  const safety = 1.65 * f.sigma * Math.sqrt(leadWeeks);
  const reorderPoint = Math.round(demandLead + safety);
  const coverWeeks = leadWeeks + 4; // pedir para cubrir el tiempo de entrega + 4 semanas
  const target = Math.round(f.future.slice(0, coverWeeks).reduce((a, b) => a + b, 0) + safety);
  const suggested = Math.max(0, target - stock - onOrder);
  const weeklyAvg = f.future[0] || 1;
  return { reorderPoint, safety: Math.round(safety), suggested: stock + onOrder <= reorderPoint ? suggested : 0, weeksOfCover: (stock + onOrder) / weeklyAvg };
}
