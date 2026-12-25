import { COLLECTIONS, AuditAction, AuditLog } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { randomUUID } from 'node:crypto';

/**
 * Writes an entry to the Firestore auditLogs collection using the Admin SDK.
 * Never throws — catches and logs errors silently so audit failures do not disrupt the client request.
 */
export async function writeAuditLog(params: {
  actorId: string;
  actorEmail?: string;
  actorRole?: string;
  action: AuditAction;
  affectedCollection: string;
  affectedDocId: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}): Promise<void> {
  try {
    const logId = randomUUID();
    const logEntry: AuditLog = {
      logId,
      actorId: params.actorId,
      ...(params.actorEmail ? { actorEmail: params.actorEmail } : {}),
      ...(params.actorRole ? { actorRole: params.actorRole } : {}),
      action: params.action,
      affectedCollection: params.affectedCollection,
      affectedDocId: params.affectedDocId,
      ...(params.before ? { before: params.before } : {}),
      ...(params.after ? { after: params.after } : {}),
      ...(params.ipAddress ? { ipAddress: params.ipAddress } : {}),
      ...(params.userAgent ? { userAgent: params.userAgent } : {}),
      timestamp: new Date().toISOString(),
    };

    await db.collection(COLLECTIONS.AUDIT_LOGS).doc(logId).set(logEntry);
  } catch {
    // Silently log warning to server console, do not throw
    console.warn('[AuditLogger] Failed to write audit log entry');
  }
}
