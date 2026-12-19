import type { WorkspaceStore } from '../storage/workspace-store';
import { claimReadingReminders, readingRemindersEnabled } from '../../core/modules/reader/reading-review';
import type {
  LocaleCode,
  NotificationPermissionHint,
  NotificationStatusPayload,
  ReminderFiredPayload,
} from '../types';

export interface NotificationDispatchRequest {
  title: string;
  body: string;
  onClick?: () => void;
  onFailed?: (reason: string) => void;
}

export interface NotificationDispatchResult {
  delivered: boolean;
  reason: string;
  permissionHint?: NotificationPermissionHint;
}

export interface NotificationDispatcher {
  isSupported: () => boolean;
  send: (req: NotificationDispatchRequest) => NotificationDispatchResult;
}

export function createElectronNotificationDispatcher(): NotificationDispatcher {
  // Dynamically require electron so pure Node unit tests can import ReminderScheduler cleanly.
  const getNotificationCtor = () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as typeof import('electron');
      return electron?.Notification ?? null;
    } catch {
      return null;
    }
  };

  return {
    isSupported: () => {
      const Ctor = getNotificationCtor();
      return Boolean(Ctor && typeof Ctor.isSupported === 'function' && Ctor.isSupported());
    },
    send: (req) => {
      const Ctor = getNotificationCtor();
      if (!Ctor || !Ctor.isSupported()) {
        return {
          delivered: false,
          reason: 'OS notifications are not supported in this environment.',
          permissionHint: 'unsupported',
        };
      }
      try {
        const notice = new Ctor({
          title: req.title,
          body: req.body,
          silent: false,
        });
        notice.on('click', () => {
          req.onClick?.();
        });
        notice.on('failed', (_evt, errorText) => {
          req.onFailed?.(String(errorText || 'Notification failed or denied by OS'));
        });
        notice.show();
        return { delivered: true, reason: '', permissionHint: 'granted' };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return { delivered: false, reason, permissionHint: 'denied' };
      }
    },
  };
}

export interface ReminderSchedulerOptions {
  store: WorkspaceStore;
  intervalMs?: number;
  dispatcher?: NotificationDispatcher;
  getLocale?: () => LocaleCode;
  onFocusTodo?: (taskId: string) => void;
  onFocusReading?: (workspaceId: string) => void;
  onReminderFired?: (payload: ReminderFiredPayload) => void;
}

export class ReminderScheduler {
  private readonly store: WorkspaceStore;
  private readonly intervalMs: number;
  private readonly dispatcher: NotificationDispatcher;
  private readonly getLocale: () => LocaleCode;
  private readonly onFocusTodo?: (taskId: string) => void;
  private readonly onFocusReading?: (workspaceId: string) => void;
  private readonly onReminderFired?: (payload: ReminderFiredPayload) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private permissionHint: NotificationPermissionHint = 'unknown';
  private lastError = '';
  private lastReadingCheck = '';

  constructor(options: ReminderSchedulerOptions) {
    this.store = options.store;
    this.intervalMs = options.intervalMs ?? 5000;
    this.dispatcher = options.dispatcher ?? createElectronNotificationDispatcher();
    this.getLocale = options.getLocale ?? (() => 'zh-CN');
    this.onFocusTodo = options.onFocusTodo;
    this.onFocusReading = options.onFocusReading;
    this.onReminderFired = options.onReminderFired;

    if (!this.dispatcher.isSupported()) {
      this.permissionHint = 'unsupported';
    }
  }

  getStatus(): NotificationStatusPayload {
    const supported = this.dispatcher.isSupported();
    return {
      supported,
      permissionHint: supported ? this.permissionHint : 'unsupported',
      lastError: this.lastError,
    };
  }

  sendTestNotification(): { delivered: boolean; status: NotificationStatusPayload } {
    const locale = this.getLocale();
    const title = locale === 'en-US' ? 'OneArk Reminder Test' : 'OneArk 提醒测试';
    const body =
      locale === 'en-US'
        ? 'System notifications are ready. Tray reminders will arrive on time.'
        : '系统通知已就绪，窗口隐藏在托盘时也会按时提醒。';

    const res = this.dispatcher.send({
      title,
      body,
      onFailed: (reason) => {
        this.permissionHint = 'denied';
        this.lastError = reason;
      },
    });
    if (res.permissionHint) {
      this.permissionHint = res.permissionHint;
    }
    this.lastError = res.delivered ? '' : res.reason;
    return { delivered: res.delivered, status: this.getStatus() };
  }

  tickNow(nowIso = new Date().toISOString()): ReminderFiredPayload[] {
    if (!this.store.isOpen()) return [];
    const dueTodos = this.store.claimDueReminders(nowIso);

    const locale = this.getLocale();
    const fired: ReminderFiredPayload[] = [];

    for (const todo of dueTodos) {
      const notifTitle =
        locale === 'en-US' ? `Task Reminder · ${todo.title}` : `待办提醒 · ${todo.title}`;
      const notifBody =
        todo.description ||
        (todo.dueDate
          ? locale === 'en-US'
            ? `Due ${todo.dueDate}`
            : `截止日期：${todo.dueDate}`
          : locale === 'en-US'
            ? 'Click to open this task in OneArk.'
            : '点击在 OneArk 中查看或处理此待办。');

      const res = this.dispatcher.send({
        title: notifTitle,
        body: notifBody,
        onClick: () => {
          this.onFocusTodo?.(todo.taskId);
        },
        onFailed: (reason) => {
          this.permissionHint = 'denied';
          this.lastError = reason;
        },
      });

      if (res.permissionHint) {
        this.permissionHint = res.permissionHint;
      } else if (res.delivered) {
        this.permissionHint = 'granted';
      } else {
        this.permissionHint = this.dispatcher.isSupported() ? 'denied' : 'unsupported';
      }
      if (!res.delivered && res.reason) {
        this.lastError = res.reason;
      } else if (res.delivered) {
        this.lastError = '';
      }

      const payload: ReminderFiredPayload = {
        taskId: todo.taskId,
        title: todo.title,
        dueDate: todo.dueDate,
        reminderAt: todo.reminderAt,
        nativeDelivered: res.delivered,
        nativeReason: res.reason,
      };
      fired.push(payload);
      this.onReminderFired?.(payload);
    }

    this.notifyReading(new Date(nowIso), locale);
    return fired;
  }

  private notifyReading(now: Date, locale: LocaleCode): void {
    if (!this.onFocusReading || !this.dispatcher.isSupported()) return;
    const db = this.store.getDataDb();
    const workspaceId = db.getWorkspaceId();
    const check = workspaceId + ':' + Math.floor(+now / 60_000);
    if (check === this.lastReadingCheck) return;
    this.lastReadingCheck = check;
    if (!readingRemindersEnabled(db)) return;
    if (this.store.getHealth()?.readOnly) return;
    const due = claimReadingReminders(db, now);
    if (!due) return;
    const en = locale === 'en-US';
    const result = this.dispatcher.send({
      title: en ? 'OneArk · Reading review' : 'OneArk · 重点资料回顾',
      body: en ? `${due} due today. Open OneArk to review.` : `今天有 ${due} 份资料待回顾。`,
      onClick: () => this.onFocusReading?.(workspaceId),
      onFailed: reason => {
        this.permissionHint = 'denied';
        this.lastError = reason;
      },
    });
    if (result.permissionHint) this.permissionHint = result.permissionHint;
    if (result.reason) this.lastError = result.reason;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tickNow();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}
