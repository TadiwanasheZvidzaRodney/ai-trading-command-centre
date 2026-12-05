# Backup and Recovery Procedure

**Status:** Local recovery requires a separately tested backup procedure.

## 1. Scope & Objective

The MongoDB drill checks document round-tripping into a disposable database. It
is not a complete backup or proof of disaster recovery. Private knowledge files
are stored separately and are not included.

The system stores:
- Authenticated user records and active sessions
- Paper trading orders, positions, and closed trades
- Backtest runs and reproducible input hashes
- System configuration, settings (kill switch), and audit logs
- Ingested intelligence (news, economic calendar, quotes)

## 2. Backup Strategy

### Schedule & Retention
No automatic backup schedule is installed by this repository. Arrange protected
backups and retention separately, and test recovery using disposable targets.

### Tools
The Node drill writes canonical Extended JSON with BSON types, but does not
preserve indexes, collection options or a consistent concurrent snapshot.
MongoDB Database Tools are an alternative, subject to their own consistency and
deployment requirements. Neither method backs up the private library.

On 2026-12-05 an opt-in test used `mongodump` and `mongorestore` inside an
isolated `mongo:8.0` container with no network or host mounts. It restored
quiescent synthetic data into a different empty database, including BSON values,
indexes, validators, collection options and an empty collection. Run it with
`ATC_MONGO_TOOLS_BACKUP_TEST=1 npm test -- scripts/mongo-tools-backup.integration.test.ts`;
it requires a local Docker socket and an already available image. This is not a
test of a production backup, encryption or concurrent snapshot consistency.
An interrupted test may leave its named disposable container and anonymous
volumes for the operator to identify and remove.

## 3. Disaster Recovery & Restore Instructions

### Restoration
First validate the chosen backup and restore procedure against a disposable
database, including indexes, collection options and application data. Stop all
writers before collecting a quiescent backup or performing a restore. Do not
restore over an existing database or use destructive options without explicit
authorization. A scheduler switch or kill switch alone does not stop all writes.
Restore the private knowledge directory separately as described in
[private knowledge operations](../../apps/api/src/knowledge/README.md).
On 2026-12-05, a quiescent synthetic private-store directory copy restored a
source file, reviewed text and revision to the same synthetic owner, while a
different owner could not read it. This was not a test of a backup system,
encryption, recovery of user data, or copying during concurrent writes.

## 4. Periodic Recovery Drill

To exercise the limited document drill against the configured source:
```bash
npm run drill:backup
# or: npx tsx scripts/backup-restore-drill.ts --drill
```

The drill automatically:
1. Reads documents and counts from non-system collections.
2. Writes an unencrypted archive in a newly created private temporary directory
   (directory mode 0700, archive mode 0600). It remains on disk after the drill.
3. Restores the archive into a randomly named drill database and queries counts.
4. Drops that drill database on success and reports count agreement.

Counts do not establish full content integrity or preserve empty collections.
The snapshot is read collection by collection without a point-in-time guarantee;
concurrent writes can produce an inconsistent archive. Failed drills can leave
the drill database or archive for inspection. Handle and remove only the named
archive and database after verifying their identities. The archive is sensitive,
unencrypted data; storage and cleanup are the operator's responsibility.
