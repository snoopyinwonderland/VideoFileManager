export function fillVideoSlots(inputPaths, droppedPaths, { minimumSlots = 10, maximumSlots = 100 } = {}) {
  const slots = (Array.isArray(inputPaths) ? inputPaths : [])
    .slice(0, maximumSlots)
    .map((value) => String(value || ''));
  while (slots.length < minimumSlots) slots.push('');

  const existing = new Set(slots.filter(Boolean).map(pathKey));
  const addedPaths = [];
  let duplicateCount = 0;
  let overflowCount = 0;

  for (const value of Array.isArray(droppedPaths) ? droppedPaths : []) {
    const filePath = String(value || '');
    if (!filePath) continue;
    const key = pathKey(filePath);
    if (existing.has(key)) {
      duplicateCount += 1;
      continue;
    }

    const emptyIndex = slots.findIndex((slot) => !slot);
    if (emptyIndex >= 0) {
      slots[emptyIndex] = filePath;
    } else if (slots.length < maximumSlots) {
      slots.push(filePath);
    } else {
      overflowCount += 1;
      continue;
    }
    existing.add(key);
    addedPaths.push(filePath);
  }

  return {
    inputPaths: slots,
    addedPaths,
    duplicateCount,
    overflowCount,
  };
}

function pathKey(filePath) {
  return filePath.toLocaleLowerCase();
}
