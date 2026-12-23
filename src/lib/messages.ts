import { api } from './api';

export interface Announcement {
  id: string;
  kind: 'release' | 'notice';
  version: string | null;
  title: string;
  body: string;
  popup: boolean;
  publishedAt: string;
  read: boolean;
  readAt: string | null;
  shownAt: string | null;
}
export interface AnnouncementList {
  items: Announcement[];
  unreadCount: number;
}
export type FeedbackKind = 'bug' | 'idea' | 'other' | 'report';
export type ReportTarget = { noteId: string; version: number; replyId?: string };
export interface Feedback {
  id: string;
  kind: FeedbackKind;
  body: string;
  client: 'web' | 'companion' | 'desktop';
  page: string | null;
  appVersion: string | null;
  status: 'open' | 'done';
  reply: string | null;
  createdAt: string;
  handledAt: string | null;
}
export interface AdminFeedback extends Feedback {
  reviewVersion?: number;
  target?: {
    kind: '笔记' | '评论';
    id: string;
    actor: string;
    title?: string;
    body: string;
    scenes?: { time: string; text: string }[];
  } | null;
  userAgent: string | null;
  user: { id: string; displayName: string; username: string | null };
}
export interface AdminFeedbackPage {
  items: AdminFeedback[];
  total: number;
  open: number;
  page: number;
  limit: number;
}
export interface AdminAnnouncement extends Omit<
  Announcement,
  'read' | 'readAt' | 'shownAt' | 'publishedAt'
> {
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  reads: number;
  shown: number;
  audience: number;
}

export const FEEDBACK_KINDS: { value: FeedbackKind; label: string }[] = [
  { value: 'bug', label: '遇到问题' },
  { value: 'idea', label: '功能建议' },
  { value: 'other', label: '其他' },
];
export const feedbackKindLabel = (kind: FeedbackKind) =>
  kind === 'report' ? '内容举报' : (FEEDBACK_KINDS.find((k) => k.value === kind)?.label ?? kind);

export function markAnnouncements(
  accountId: string | null,
  mark: 'shown' | 'read',
  target: string[] | 'all',
) {
  return api<{ ok: true; unreadCount: number }>('/api/me/announcements', {
    method: 'PUT',
    accountId,
    body: target === 'all' ? { all: true, mark } : { ids: target, mark },
  });
}

// 不附带搜索词、邮件令牌等查询参数。
export function currentPage(hash = location.hash) {
  return (hash.slice(1).split(/[?#]/, 1)[0] || '/catalog').slice(0, 300);
}

export function feedbackPayload(
  kind: FeedbackKind,
  body: string,
  includeContext: boolean,
  page: string,
  appVersion: string,
) {
  return {
    kind,
    body,
    includeContext,
    ...(includeContext ? { page, appVersion: appVersion || undefined } : {}),
  };
}

/** 公告时间只显示日期。 */
export function announcementDate(value: string) {
  return new Date(value).toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
