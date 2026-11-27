// Store selectors run in every mounted row on every store change (a streamed
// word included), so the ones rows use must be cheap: these derive from a list
// once per version of it, instead of once per row per change.

/** An id index over a list, built once per list. The first entry with an id wins, like `find`. */
export function indexById<T extends { id: string }>() {
  const built = new WeakMap<readonly T[], Map<string, T>>();
  return (list: readonly T[]) => {
    let index = built.get(list);
    if (!index) {
      index = new Map();
      for (const entry of list) {
        if (!index.has(entry.id)) {
          index.set(entry.id, entry);
        }
      }
      built.set(list, index);
    }
    return index;
  };
}

/**
 * Maps a list, and hands back the previous result while its values haven't
 * changed, so a subscriber sees no change when the list is new but what it
 * reads from it isn't.
 */
export function stableMap<T, U>(map: (entry: T) => U) {
  let last: { list: readonly T[]; result: U[] } | null = null;
  return (list: readonly T[]) => {
    if (last?.list === list) {
      return last.result;
    }
    const next = list.map(map);
    const previous = last?.result;
    const same =
      previous !== undefined &&
      previous.length === next.length &&
      next.every((value, i) => Object.is(value, previous[i]));
    last = { list, result: same ? previous : next };
    return last.result;
  };
}

/** A list grouped by a key, built once per list. */
export function groupBy<T, K>(key: (entry: T) => K | undefined) {
  const built = new WeakMap<readonly T[], Map<K, T[]>>();
  return (list: readonly T[]) => {
    let groups = built.get(list);
    if (!groups) {
      groups = new Map();
      for (const entry of list) {
        const at = key(entry);
        if (at !== undefined) {
          const group = groups.get(at);
          if (group) {
            group.push(entry);
          } else {
            groups.set(at, [entry]);
          }
        }
      }
      built.set(list, groups);
    }
    return groups;
  };
}
