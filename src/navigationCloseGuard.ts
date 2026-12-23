type NavigationCloseGuard = () => boolean;

const guards = new Set<NavigationCloseGuard>();

export function registerNavigationCloseGuard(guard: NavigationCloseGuard) {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

export function requestRegisteredNavigationClose() {
  for (const guard of [...guards]) if (!guard()) return false;
  return true;
}
