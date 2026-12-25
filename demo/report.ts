export function average(total: number, count: number) {
  return count === 0 ? 0 : total / count;
}

export function monthlyReport(orders: { total: number }[]) {
  const sum = orders.reduce((n, o) => n + o.total, 0);
  return `Average order: ${average(sum, orders.length).toFixed(2)}`;
}
