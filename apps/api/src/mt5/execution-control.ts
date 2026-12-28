import {
  executionControlSchema,
  shadowApprovalChange,
  shadowApprovalHours,
  shadowStrategy,
  shadowGateIds,
  type ExecutionControl,
} from '@atc/shared';
import type { Db } from 'mongodb';
import { AppError, NotFoundError } from '../errors.js';
import type { Device } from './service.js';

type Decision = NonNullable<ExecutionControl['lastDecision']>;
type Book = {
  _id: string;
  ownerId: string;
  generation: number;
  revision: number;
  strategy: typeof shadowStrategy;
  history: Decision[];
};
const books = (db: Db) => db.collection<Book>('mt5_shadow_approvals');
const unavailable = () =>
  new AppError(503, 'SHADOW_UNAVAILABLE', 'Shadow review storage unavailable');
const conflict = () =>
  new AppError(409, 'SHADOW_CONFLICT', 'Review updated elsewhere. Refresh before editing.');
async function currentDevice(db: Db, owner: string, deviceId: string) {
  let d: Device | null;
  try {
    d = await db.collection<Device>('mt5_devices').findOne({ _id: deviceId, ownerId: owner });
  } catch {
    throw unavailable();
  }
  if (!d) throw new NotFoundError();
  return d;
}
async function currentBook(db: Db, owner: string, deviceId: string) {
  try {
    return await books(db).findOne({ _id: deviceId, ownerId: owner });
  } catch {
    throw unavailable();
  }
}
function fresh(d: Device, now: number) {
  return (
    !!d.verifier &&
    !!d.stream &&
    !!d.last?.connected &&
    now >= d.last.received &&
    now - d.last.received < 30000 &&
    !!d.quote &&
    typeof d.quote.time === 'number' &&
    now >= d.quote.time &&
    now - d.quote.time <= 15000
  );
}
function view(d: Device, book: Book | null, now: number): ExecutionControl {
  const last = book?.history.at(-1) ?? null;
  const observerFresh = fresh(d, now);
  const approvalState: ExecutionControl['approvalState'] = !last
    ? 'none'
    : last.action === 'revoke'
      ? 'revoked'
      : !d.verifier || book?.generation !== d.generation || book.strategy !== shadowStrategy
        ? 'invalidated'
        : !last.expiresAtUtc || Date.parse(last.expiresAtUtc) <= now
          ? 'expired'
          : !observerFresh
            ? 'unavailable'
            : 'approved';
  const result = executionControlSchema.safeParse({
    mode: 'shadow-review',
    strategy: shadowStrategy,
    executionAllowed: false,
    remoteActivation: false,
    researchQualified: false,
    localExecutorVerified: false,
    observerFresh,
    canApprove: observerFresh && approvalState !== 'approved',
    approvalState,
    revision: book?.revision ?? 0,
    checkedAtUtc: new Date(now).toISOString(),
    lastDecision: last,
    history: book?.history ?? [],
    openGates: [...shadowGateIds],
  });
  if (!result.success) throw unavailable();
  return result.data;
}
export async function readExecutionControl(
  db: Db,
  owner: string,
  deviceId: string,
  now = Date.now(),
) {
  const d = await currentDevice(db, owner, deviceId);
  return view(d, await currentBook(db, owner, deviceId), now);
}
export async function changeExecutionControl(
  db: Db,
  owner: string,
  deviceId: string,
  input: unknown,
  now = Date.now(),
) {
  const change = shadowApprovalChange.parse(input);
  const d = await currentDevice(db, owner, deviceId);
  const book = await currentBook(db, owner, deviceId);
  const previous = view(d, book, now);
  if (change.revision !== previous.revision) throw conflict();
  if (change.action === 'approve' && !previous.canApprove)
    throw new AppError(
      409,
      'SHADOW_NOT_READY',
      'A fresh demo Observer and no current approval are required.',
    );
  if (change.action === 'revoke' && previous.lastDecision?.action !== 'approve')
    throw new AppError(409, 'SHADOW_NO_APPROVAL', 'No review approval to revoke.');
  const decision: Decision = {
    revision: change.revision + 1,
    action: change.action,
    atUtc: new Date(now).toISOString(),
    expiresAtUtc:
      change.action === 'approve'
        ? new Date(now + shadowApprovalHours * 3600000).toISOString()
        : null,
  };
  const next: Book = {
    _id: deviceId,
    ownerId: owner,
    generation: d.generation,
    revision: decision.revision,
    strategy: shadowStrategy,
    history: [...(book?.history ?? []), decision].slice(-20),
  };
  try {
    const result = await books(db).replaceOne(
      { _id: deviceId, ownerId: owner, revision: change.revision },
      next,
      { upsert: change.revision === 0 },
    );
    if (!result.matchedCount && !result.upsertedCount) throw conflict();
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000)
      throw conflict();
    throw unavailable();
  }
  // Re-read the binding after the durable write. Rotation or new stream invalidates a review.
  // There is deliberately no consumer or delivery mechanism for this review record.
  return view(await currentDevice(db, owner, deviceId), next, now);
}
