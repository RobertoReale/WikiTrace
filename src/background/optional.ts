// The browser APIs WikiTrace uses that one of its browsers lacks (PLAN.md task 7.2): Firefox has
// no `tabs.onReplaced`, Firefox for Android no `history`, and a browser may withhold
// `permissions`. `@types/chrome` declares them all as always there, so reading one through
// `maybe` makes the code say what it does when the browser lacks it, instead of throwing at
// startup.

/**
 * `area[name]`, or undefined when the browser does not have it.
 * @example maybe(chrome.tabs, 'onReplaced')?.addListener(listener)
 */
export function maybe<T extends object, K extends keyof T>(area: T | undefined, name: K): T[K] | undefined {
  return area === undefined ? undefined : (area as Partial<T>)[name];
}

/** The browser's history, if it gives extensions one (Firefox for Android does not). */
export function browserHistory(): typeof chrome.history | undefined {
  return maybe(chrome, 'history');
}
