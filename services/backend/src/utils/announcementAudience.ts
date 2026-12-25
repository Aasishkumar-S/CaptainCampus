import { Announcement, User } from '@captain-campus/shared_types';

export function matchesTransitAudience(
  user: Pick<User, 'preferredRouteId' | 'preferredStopId'>,
  routeIds: string[] = [],
  stopIds: string[] = [],
): boolean {
  return (!routeIds.length || routeIds.includes(user.preferredRouteId ?? ''))
    && (!stopIds.length || stopIds.includes(user.preferredStopId ?? ''));
}

export function activeStudent(profile?: Partial<User>): profile is User {
  return profile?.role === 'student' && profile.status !== 'inactive' && profile.status !== 'suspended';
}

export function publishedAnnouncement(announcement: Announcement, now: number): boolean {
  return announcement.status === 'published'
    && (!announcement.publishAt || Date.parse(announcement.publishAt) <= now)
    && (!announcement.expiresAt || Date.parse(announcement.expiresAt) > now);
}

export function visibleAnnouncement(announcement: Announcement, profile?: Partial<User>): boolean {
  if (announcement.affectedBusIds?.length) return false;
  if (!announcement.affectedRouteIds?.length && !announcement.affectedStopIds?.length) return true;
  return activeStudent(profile) && matchesTransitAudience(profile, announcement.affectedRouteIds, announcement.affectedStopIds);
}
