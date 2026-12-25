const store = new Map<string, { value: unknown; expires: number }>();

export function put(key: string, value: unknown, ttlSeconds: number) {
  store.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
}

export function get(key: string) {
  const hit = store.get(key);
  return hit && hit.expires > Date.now() ? hit.value : undefined;
}
