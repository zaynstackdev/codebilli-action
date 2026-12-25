import { get, put } from './cache.ts';

const ONE_DAY = 86_400;

export function rememberSession(id: string, user: { name: string }) {
  put(`session:${id}`, user, ONE_DAY);
}

export const currentUser = (id: string) => get(`session:${id}`);
