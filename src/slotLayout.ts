// Twelve grid tracks allow equally sized cells for rows of 1, 2, 3 or 4 slots.
export function balancedSlotSpans(count: number, maximum: 2 | 3 | 4) {
  if (!count) return [];
  const rows = Math.ceil(count / maximum);
  const base = Math.floor(count / rows);
  const longerRows = count % rows;
  return Array.from({ length: rows }, (_, row) => {
    const size = base + Number(row < longerRows);
    return Array<number>(size).fill(12 / size);
  }).flat();
}
