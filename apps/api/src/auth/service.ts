import type { Env } from '@atc/config';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import type { Db } from 'mongodb';
import { authGeneration, type AuthUser } from './types.js';

export const AUTH_STATE_ID = 'configured-account-v1';

export interface AuthState {
  _id: string;
  id: string;
  username: string;
  passwordHash: string;
  generation: string;
  createdAt: Date;
  updatedAt: Date;
}

function freshId(): string {
  return randomBytes(16).toString('hex');
}

export class AuthService {
  private readonly collection;

  constructor(db: Db) {
    this.collection = db.collection<AuthState>('auth_state');
  }

  async seed(username: string, passwordHash: string): Promise<void> {
    const now = new Date();
    const current = await this.collection.findOne({ _id: AUTH_STATE_ID });
    if (!current) {
      try {
        await this.collection.insertOne({
          _id: AUTH_STATE_ID, id: freshId(), username, passwordHash,
          generation: freshId(), createdAt: now, updatedAt: now,
        });
        return;
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
      // A concurrent seed won. Check its configuration without exposing database error details.
      const winner = await this.collection.findOne({ _id: AUTH_STATE_ID });
      if (!winner || winner.username !== username || winner.passwordHash !== passwordHash) {
        throw new Error('AUTH_CONFIG_CONFLICT');
      }
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(current.id) || !/^[a-f0-9]{32}$/.test(current.generation)) {
      throw new Error('AUTH_STATE_INVALID');
    }
    if (current.username === username && current.passwordHash === passwordHash) return;
    const result = await this.collection.updateOne(
      { _id: AUTH_STATE_ID, generation: current.generation },
      { $set: {
        // The configured username is the local account identity; see knowledge/README.md.
        id: current.username === username ? current.id : freshId(),
        username, passwordHash, generation: freshId(), updatedAt: now,
      } },
    );
    if (result.matchedCount !== 1) throw new Error('AUTH_CONFIG_CONFLICT');
  }

  async verify(username: string, password: string): Promise<AuthUser | null> {
    const user = await this.collection.findOne({ _id: AUTH_STATE_ID, username });
    if (!user) return null;
    if (!/^[a-f0-9]{32}$/.test(user.id) || !/^[a-f0-9]{32}$/.test(user.generation)) return null;
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return null;
    const result: AuthUser = { id: user.id, username: user.username };
    Object.defineProperty(result, authGeneration, { value: user.generation, enumerable: false });
    return result;
  }
}

export async function seedAuthUser(env: Env, db: Db): Promise<void> {
  if (env.AUTH_MODE !== 'session') return;
  if (!env.AUTH_USERNAME || !env.AUTH_PASSWORD_HASH) return;
  await new AuthService(db).seed(env.AUTH_USERNAME, env.AUTH_PASSWORD_HASH);
}
