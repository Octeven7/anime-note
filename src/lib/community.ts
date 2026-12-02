import { api, isApiCode } from './api';
import type { Feeling } from '../types';

/** 社区接口在邀请制且 APP_COMMUNITY_ENABLED=true 时开启，否则返回 403 FEATURE_DISABLED。 */
export function isCommunityDisabled(error: unknown) {
  return isApiCode(error, 'FEATURE_DISABLED');
}

export type Visibility = 'private' | 'followers' | 'public';
export interface Preferences {
  defaultVisibility: Visibility;
  allowFollowers: boolean;
  publicProfile: boolean;
  shareRatings: boolean;
}
export const visibilityOptions: { value: Visibility; label: string }[] = [
  { value: 'private', label: '仅自己' },
  { value: 'followers', label: '关注我的人' },
  { value: 'public', label: '公开' },
];

export interface YearStats {
  year: number;
  total: number;
  distribution: Record<Feeling, number>;
  masterpieceRanking: { subjectId: string; title: string; count: number }[];
}

export interface FollowedUser {
  id: string;
  displayName: string;
}

export interface PublicProfile {
  user: FollowedUser;
  following: boolean;
  shelf: { id: string; title: string }[];
  reviews: {
    noteId: string;
    subjectId: string;
    createdAt: string;
    spoiler: boolean;
    title?: string | null;
    body?: string;
  }[];
  stats: YearStats;
}

export interface CommunityNotification {
  id: string;
  kind: 'like' | 'reply';
  actor: string;
  actorId: string;
  noteId: string;
  subjectId: string;
  replyId: string | null;
  createdAt: string;
  readAt: string | null;
}
export interface NotificationPage {
  page: number;
  limit: number;
  total: number;
  unreadCount: number;
  items: CommunityNotification[];
}

export function notificationText(n: Pick<CommunityNotification, 'kind' | 'actor'>) {
  return n.kind === 'like' ? `${n.actor} 赞了你的感想` : `${n.actor} 回复了你的感想`;
}

export function profileUrl(userId: string) {
  return `#/user/${encodeURIComponent(userId)}`;
}

export function setFollowing(accountId: string | null, userId: string, following: boolean) {
  return api<{ following: boolean }>(`/api/me/following/${encodeURIComponent(userId)}`, {
    method: following ? 'PUT' : 'DELETE',
    body: {},
    accountId,
  });
}

export function deleteAccount(accountId: string | null, password: string) {
  return api<{ deleted: true }>('/api/me/account/delete', {
    method: 'POST',
    body: { password },
    accountId,
  });
}
