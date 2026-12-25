export type AuditAction =
  | 'user.created' | 'user.updated' | 'user.role_changed' | 'user.disabled'
  | 'bus.created' | 'bus.updated' | 'bus.deleted' | 'bus.status_changed' | 'bus.tracking_source_changed'
  | 'driver.created' | 'driver.updated' | 'driver.assigned'
  | 'driver.account_created' | 'driver.pairing_issued' | 'driver.paired'
  | 'driver.installation_revoked' | 'driver.account_suspended'
  | 'driver.tracking_resumed' | 'driver.emergency_stop'
  | 'route.created' | 'route.updated' | 'route.published' | 'route.deleted'
  | 'stop.created' | 'stop.updated' | 'stop.deleted'
  | 'trip.created' | 'trip.started' | 'trip.ended' | 'trip.cancelled'
  | 'announcement.published' | 'announcement.cancelled'
  | 'gps_device.registered' | 'gps_device.assigned' | 'gps_device.deactivated'
  | 'admin.login' | 'admin.logout' | 'student_directory.exported' | 'operations_report.exported';

export interface AuditLog {
  logId: string;  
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
  timestamp: string;  // ISO 8601
}
