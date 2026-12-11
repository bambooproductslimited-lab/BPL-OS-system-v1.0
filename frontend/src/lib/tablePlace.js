// Where an eaten-in order sits, in words: the table, and when the table has
// more than one open order, that order's own name too ("T4 · Order 2").
// An order alone at its table is just the table. (backend: restaurantPos
// tableOrderLabel names the second and later orders at a table.)
export function tablePlace(tableName, label) {
  if (tableName && label && label !== tableName) return tableName + ' · ' + label;
  return tableName || label || '';
}
