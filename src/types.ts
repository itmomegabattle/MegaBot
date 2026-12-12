export type UserRole = 'admin' | 'organizer' | 'faculty_responsible' | 'faculty_helper' | 'blocked';

export interface User {
  id: string;
  username: string;
  realName: string;
  role: UserRole;
  avatarSeed: string;
  avatarDataUrl?: string;
  birthday?: string;
  telegramId?: string;
  telegramInviteHash?: string;
  telegramInviteExpiresAt?: string;
  telegramInviteVersion?: number;
  registered?: boolean;
  telegramConnected?: boolean;
  competencies?: string[];
  primaryCompetency?: string;
  facultyId?: string;
  joinedAt?: string;
  lastSeenAt?: string;
  active?: boolean;
  deactivatedAt?: string;
  deactivatedBy?: string;
}

export interface Availability {
  userId: string;
  slots: Record<number, number[]>;
  hardUnavailableDays?: number[];
  outWeekIndexes?: number[];
  weekVersions?: Record<string, number>;
  updatedAt: string;
  weekStart?: string;
}

export type MeetingType = 'general' | 'custom';
export type MeetingKind = 'meeting' | 'setup' | 'vibe';
export type MeetingRsvp = 'yes' | 'no';

export interface Meeting {
  id: string;
  version?: number;
  title: string;
  kind?: MeetingKind;
  eventId?: string;
  type: MeetingType;
  date: string;
  time: string;
  duration: number;
  hostId: string;
  participants: string[] | 'all';
  audiencePolicy?: 'snapshot';
  audienceUserIds?: string[];
  attendeeIds?: string[];
  rsvpByUser?: Record<string, MeetingRsvp>;
  competency?: string;
  topic?: string;
  description?: string;
  status: 'scheduled' | 'completed' | 'cancelled';
  googleCalendarEventId?: string;
}

export type TaskStatus = 'open' | 'assigned' | 'completed' | 'waiting' | 'in_progress' | 'cancelled';

export interface TaskNoteComment {
  id: string;
  authorId: string;
  side: 'executor' | 'coordinator';
  text: string;
  createdAt: string;
}

export interface TaskAssigneeNote {
  executor?: string;
  coordinator?: string;
  updatedAt?: string;
  history?: TaskNoteComment[];
}

export interface WorkEvent {
  id: string;
  name: string;
  description?: string;
  startsAt?: string;
  endsAt?: string;
  status: 'active' | 'archived';
  createdAt: string;
  createdBy?: string;
}

export interface TaskReminder {
  id: string;
  type: 'before_deadline' | 'repeat';
  value: number;
  unit: 'days' | 'hours';
  sentAt?: string;
  lastSentAt?: string;
}

export interface Task {
  facultyWorkflow?: import('./facultyTaskWorkflow.js').FacultyTaskWorkflow;
  id: string;
  version?: number;
  title: string;
  description: string;
  deadline: string;
  assignedTo: string[] | null;
  creatorId?: string;
  competency?: string;
  competencies?: string[];
  sow: string;
  tips: string[];
  status: TaskStatus;
  priority: 'normal' | 'important' | 'critical';
  createdAt?: string;
  completedAt?: string;
  assignmentMode?: 'shared';
  completedBy?: string;
  cancelledAt?: string;
  cancelledBy?: string;
  timeSpentMinutes?: number;
  facultyId?: string;
  eventId?: string;
  reminders?: TaskReminder[];
  assigneeNotes?: Record<string, TaskAssigneeNote>;
  completionComments?: Record<string, string>;
}

export interface Faculty {
  id: string;
  name: string;
}

export interface FacultyRole {
  id: string;
  label: string;
  active: boolean;
  version: number;
}

export interface FacultyApplication {
  id: string;
  telegramId: string;
  username?: string;
  realName?: string;
  facultyId?: string;
  primaryRoleId?: string;
  status: 'draft' | 'pending' | 'approved' | 'rejected' | 'cancelled';
  step: 'name' | 'faculty' | 'role' | 'confirm';
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  history: Array<{
    action: 'start' | 'edit' | 'submit' | 'approve' | 'reject' | 'cancel';
    actorId: string;
    at: string;
    version: number;
    reason?: string;
  }>;
  decision?: { actorId: string; at: string; reason?: string; userId?: string };
}

export interface FacultyAccess {
  userId: string;
  facultyId: string;
  roleIds: string[];
  primaryRoleId: string;
  status: 'approved' | 'revoked';
  source: 'legacy-audit' | 'admin';
  version: number;
  decidedBy: string;
  decidedAt: string;
}

export interface FacultyAccessChange {
  id: string;
  userId: string;
  facultyId: string;
  primaryRoleId: string;
  baseAccessHash: string;
  status: 'pending' | 'cancelled' | 'approved' | 'rejected';
  version: number;
  createdAt: string;
  updatedAt: string;
  decision?: { actorId: string; at: string; reason?: string; roleIds?: string[] };
}

export interface FacultyModule {
  version: 1;
  roleCatalog: FacultyRole[];
  applications: FacultyApplication[];
  accessByUser: Record<string, FacultyAccess>;
  accessChanges?: FacultyAccessChange[];
  taskBatches?: FacultyTaskBatch[];
}

export type FacultyTaskSelector = { faculties: 'all' | string[]; audience: 'all' | 'roles' | 'responsible'; roleIds?: string[]; userIds?: string[] };
export interface FacultyTaskBatch {
  id: string;
  createdBy: string;
  createdAt: string;
  fingerprint: string;
  membershipVersions: Record<string, number>;
  selector: FacultyTaskSelector;
  targets: Record<string, string[]>;
  taskIds: Record<string, string>;
}

export interface BotMessage {
  id: string;
  userId: string;
  sender: 'user' | 'bot';
  text: string;
  timestamp: string;
  buttons?: { text: string; action: string }[];
}

export interface SimulationState {
  capabilities?: { durableBroadcasts?: boolean };
  serverNow?: string;
  timeZone?: string;
  users: User[];
  faculties?: Faculty[];
  facultyCompetencies?: string[];
  competencies?: string[];
  availabilities: Record<string, Availability>;
  meetings: Meeting[];
  events?: WorkEvent[];
  tasks: Task[];
  messages: Record<string, BotMessage[]>;
  settings?: {
    facultyModule?: FacultyModule;
    teamChatId?: string;
    teamImportantThreadId?: number;
    availabilityWeekCount?: number;
    availabilityActiveDays?: number[];
    availabilityStartHour?: number;
    availabilityEndHour?: number;
    availabilityWeekNames?: string[];
    availabilityWeekDescriptions?: string[];
    availabilityWeekMetadata?: Record<string, { name?: string; description?: string }>;
    availabilityWeekStart?: string;
    pendingImportantNotifications?: Array<{
      id: string;
      text: string;
      silent: boolean;
      createdAt: string;
      attempts: number;
      lastAttemptAt?: string;
    }>;
    notificationDeliveries?: NotificationDelivery[];
    notificationDeliverySummary?: {
      total: number;
      byStatus: Record<string, number>;
      pending: number;
      attention: number;
      overloaded: boolean;
      oldestPendingAt?: string;
    };
    telegramInbox?: TelegramInboxEntry[];
    telegramInboxStoreId?: string;
    clickerPlayers?: Record<string, import('./clicker.js').ClickerPlayer>;
    clickerBoard?: import('./clicker.js').ClickerBoard;
    timerChannels?: import('./channelTimers.js').TimerChannel[];
    channelTimers?: import('./channelTimers.js').ChannelTimer[];
    databaseRevision?: number;
    idempotencyRecords?: Array<{
      key: string;
      actorId: string;
      operation: string;
      bodyHash: string;
      status: 'processing' | 'completed';
      responseStatus?: number;
      responseBody?: unknown;
      createdAt: string;
      completedAt?: string;
    }>;
  };
}

export type NotificationDeliveryStatus = 'planned' | 'sending' | 'sent' | 'retry' | 'failed' | 'unknown' | 'cancelled' | 'expired';

export interface NotificationDelivery {
  id: string;
  dedupeKey: string;
  category: string;
  recipientId?: string;
  chatId: string;
  text: string;
  richHtml?: string;
  replyMarkup?: Record<string, unknown>;
  messageThreadId?: number;
  disableNotification?: boolean;
  disableWebPagePreview?: boolean;
  intendedAt: string;
  availableAt: string;
  expiresAt?: string;
  status: NotificationDeliveryStatus;
  attempts: number;
  leaseToken?: string;
  leasedUntil?: string;
  lastAttemptAt?: string;
  lastErrorCode?: string;
  lastErrorMessage?: string;
  telegramMessageId?: number;
  sentAt?: string;
  telegramDeletedAt?: string;
  telegramDeleteRetryAt?: string;
  telegramDeleteAbandonedAt?: string;
  telegramDeleteErrorCode?: string;
  updatedAt: string;
}

export type TelegramInboxStatus = 'received' | 'processing' | 'retry' | 'completed' | 'failed';

export interface TelegramInboxEntry {
  updateId: number;
  chatKey: string;
  payload: Record<string, unknown>;
  status: TelegramInboxStatus;
  receivedAt: string;
  availableAt: string;
  attempts: number;
  leaseToken?: string;
  leasedUntil?: string;
  lastAttemptAt?: string;
  lastError?: string;
  processedAt?: string;
  updatedAt: string;
}
