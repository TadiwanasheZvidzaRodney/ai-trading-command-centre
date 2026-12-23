import type { Db } from 'mongodb';
import type { FastifyRequest } from 'fastify';
import { UnauthorizedError } from '../errors.js';
export const categories = [
  'setup',
  'news',
  'risk',
  'connection',
  'review',
  'session',
  'weekly',
] as const;
export type Category = (typeof categories)[number];
export type Notice = {
  _id: string;
  ownerId: string;
  category: Category;
  title: string;
  detail: string;
  href: string;
  created: number;
  expires: number;
  read: boolean;
};
export const notices = (db: Db) => db.collection<Notice>('mt5_notifications');
export const user = (r: FastifyRequest) => {
  if (r.auth?.mode !== 'session') throw new UnauthorizedError();
  return r.auth.user.id;
};
