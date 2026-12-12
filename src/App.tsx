import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LockKey, PlugsConnected, TelegramLogo, WarningCircle, WifiSlash } from '@phosphor-icons/react';
import { SimulationState } from './types';
import MiniApp from './components/MiniApp';
import FacultyApp from './components/FacultyApp';
import FacultyRegistrationStatus from './components/FacultyRegistrationStatus';
import BootGate from './components/BootGate';
import { meetingKindText } from './meetingKind';
import { removeUserFormDrafts } from './formDrafts';
import { idempotentPost } from './idempotentRequest';
import { backendJson, backendPath, javaAvailabilityWeek, javaLocalDate, resolveJavaMeetingMutation, usesJavaBackend } from './api/backend';

type ToastType = 'info' | 'success' | 'warning';
type BootStatus = 'loading' | 'ready' | 'faculty' | 'onboarding' | 'logging-out' | 'logout-error' | 'logged-out' | 'telegram-required' | 'unauthorized' | 'forbidden' | 'external-only' | 'offline' | 'unavailable';
type BootState = { status: BootStatus; message?: string };

class RequestTimeoutError extends Error {}

let telegramScriptPromise: Promise<void> | undefined;
function loadTelegramWebApp() {
  if ((window as any).Telegram?.WebApp || ['localhost', '127.0.0.1'].includes(window.location.hostname)) return Promise.resolve();
  if (!telegramScriptPromise) {
    telegramScriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      const finish = (error?: Error) => {
        window.clearTimeout(timeout);
        script.onload = script.onerror = null;
        script.remove();
        if (error) reject(error); else resolve();
      };
      const timeout = window.setTimeout(() => finish(new Error('Telegram не загрузился. Проверь соединение или попробуй другую сеть, затем нажми «Повторить».')), 12_000);
      script.src = 'https://telegram.org/js/telegram-web-app.js';
      script.async = true;
      script.onload = () => {
        const webApp = (window as any).Telegram?.WebApp;
        if (!webApp) return finish(new Error('Не удалось загрузить Telegram. Нажми «Повторить» или открой приложение заново из бота.'));
        try {
          if (!window.localStorage.getItem('megabattle-theme')) document.documentElement.classList.toggle('dark-theme', webApp.colorScheme === 'dark');
        } catch { /* Optional theme preferences must not prevent Telegram login. */ }
        finish();
      };
      script.onerror = () => finish(new Error('Не удалось подключиться к Telegram. Проверь соединение или попробуй другую сеть, затем нажми «Повторить».'));
      document.head.appendChild(script);
    }).catch(error => { telegramScriptPromise = undefined; throw error; });
  }
  return telegramScriptPromise;
}

async function requestJson(url: string, init: RequestInit = {}, externalSignal?: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromOutside = () => controller.abort();
  externalSignal?.addEventListener('abort', abortFromOutside, { once: true });
  const timeout = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 12_000);
  try {
    const response = await fetch(backendPath(url), { ...init, signal: controller.signal });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json() : {};
    return { response, data: backendJson(url, response, data) };
  } catch (error) {
    if (timedOut) throw new RequestTimeoutError('Request timed out');
    throw error;
  } finally {
    window.clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', abortFromOutside);
  }
}

export default function App() {
  const [state, setState] = useState<SimulationState | null>(null);
  const [boot, setBoot] = useState<BootState>({ status: 'loading' });
  const [activeMiniAppTab, setActiveMiniAppTab] = useState(() => {
    const requestedTab = new URLSearchParams(window.location.search).get('tab');
    return ['slots', 'meetings', 'tasks', 'team', 'faculties', 'profile'].includes(requestedTab || '')
      ? requestedTab as string
      : 'meetings';
  });
  const [notifications, setNotifications] = useState<{ id: string; text: string; type: ToastType }[]>([]);
  const [currentUserId, setCurrentUserId] = useState('');
  const currentUserIdRef = useRef('');
  const bootController = useRef<AbortController | null>(null);
  const bootEpoch = useRef(0);
  const coreScopeRef = useRef(false);

  useEffect(() => { currentUserIdRef.current = currentUserId; }, [currentUserId]);

  const fetchState = useCallback(async (options: { signal?: AbortSignal; initial?: boolean; hadTelegramInitData?: boolean } = {}) => {
    const epoch = bootEpoch.current;
    if (!coreScopeRef.current) return false;
    try {
      const { response, data } = await requestJson('/api/state', { cache: 'no-store' }, options.signal);
      if (epoch !== bootEpoch.current || options.signal?.aborted) return false;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          // Invalidate concurrent readers before clearing private data, including background refreshes.
          bootEpoch.current++;
          coreScopeRef.current = false;
          bootController.current?.abort();
          // Browser storage can be unavailable in a WebView; hiding private data must still complete.
          try {
            if (currentUserIdRef.current) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          } catch { /* Draft cleanup is best effort when the browser denies storage access. */ }
          currentUserIdRef.current = '';
          setCurrentUserId('');
          setState(null);
          setNotifications([]);
          setBoot(response.status === 401
            ? { status: 'unauthorized', message: 'Сессия закончилась или была отозвана. Открой Mini App заново кнопкой в боте.' }
            : { status: 'forbidden', message: 'У этого аккаунта больше нет доступа к рабочему пространству команды.' });
          return false;
        }
        if (options.initial) {
          setBoot({ status: 'unavailable', message: data.error || 'Сервер временно не может загрузить данные. Попробуй ещё раз.' });
        }
        return false;
      }
      setState(data);
      const isLocalPreview = ['localhost', '127.0.0.1'].includes(window.location.hostname);
      if (isLocalPreview) {
        const previewUser = data.users?.find((user: any) => user.registered && (user.role === 'admin' || user.role === 'organizer'));
        if (previewUser) setCurrentUserId((current) => current || previewUser.id);
      }
      if (options.initial) setBoot({ status: 'ready' });
      return true;
    } catch (err: any) {
      if (epoch !== bootEpoch.current || options.signal?.aborted) return false;
      console.error('Error fetching app state:', err);
      if (options.initial) {
        setBoot(err instanceof RequestTimeoutError
          ? { status: 'unavailable', message: 'Сервер отвечает слишком долго. Проверь соединение и повтори попытку.' }
          : { status: 'offline', message: 'Не удалось подключиться к MegaBot. Проверь интернет и попробуй снова.' });
      }
      return false;
    }
  }, []);

  const runBoot = useCallback(async () => {
    const epoch = ++bootEpoch.current;
    coreScopeRef.current = false;
    bootController.current?.abort();
    const controller = new AbortController();
    bootController.current = controller;
    setBoot({ status: 'loading' });
    setState(null);
    setNotifications([]);
    try {
      await loadTelegramWebApp();
    } catch (error) {
      if (!controller.signal.aborted && epoch === bootEpoch.current) {
        setBoot({ status: 'unavailable', message: error instanceof Error ? error.message : 'Не удалось загрузить Telegram. Повтори попытку.' });
      }
      return;
    }
    if (controller.signal.aborted || epoch !== bootEpoch.current) return;
    const tg = (window as any).Telegram?.WebApp;

    if (tg?.initData) {
      tg.ready();
      tg.expand();
      try {
        if (!tg.isFullscreen && tg.isVersionAtLeast?.('8.0')) tg.requestFullscreen?.();
      } catch {
        // A client can decline fullscreen. Keep the expanded view and continue login.
      }
      try {
        const { response, data } = await requestJson('/api/user/get-or-create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ initData: tg.initData, ...(new URLSearchParams(window.location.search).get('registration') === 'faculty' ? { intent: 'faculty-registration' } : {}) }),
        }, controller.signal);
        if (controller.signal.aborted || epoch !== bootEpoch.current) return;
        if (response.ok && data.scope === 'faculty' && typeof data.user?.id === 'string'
          && ['faculty_helper', 'faculty_responsible'].includes(data.user.role)) {
          if (currentUserIdRef.current && currentUserIdRef.current !== data.user.id) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          currentUserIdRef.current = data.user.id; setCurrentUserId(data.user.id); setBoot({ status: 'faculty' }); return;
        }
        if (data.scope === 'faculty' || data.scope === 'onboarding' || data.externalOnly) {
          if (currentUserIdRef.current) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          currentUserIdRef.current = '';
          setCurrentUserId('');
          setBoot({ status: response.ok && data.scope === 'onboarding' ? 'onboarding' : 'external-only', message: data.error || 'Продолжи работу с факультетскими задачами и регистрацией в чате с ботом.' });
          return;
        }
        if (response.ok && data.success && data.scope === 'core' && data.user
          && ['admin', 'organizer'].includes(data.user.role)) {
          if (currentUserIdRef.current && currentUserIdRef.current !== data.user.id) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          setCurrentUserId(data.user.id);
          currentUserIdRef.current = data.user.id;
          coreScopeRef.current = true;
          await fetchState({ signal: controller.signal, initial: true, hadTelegramInitData: true });
          return;
        }
        if (response.status === 401) {
          setBoot({ status: 'unauthorized', message: data.error || 'Telegram не подтвердил сессию. Закрой Mini App и открой её заново кнопкой в боте.' });
        } else if (response.status === 403) {
          setBoot({ status: 'forbidden', message: data.error || 'Аккаунт не найден в команде. Попроси администратора проверить доступ.' });
        } else {
          setBoot({ status: 'unavailable', message: data.error || 'Сервис временно недоступен. Попробуй ещё раз.' });
        }
      } catch (error) {
        if (controller.signal.aborted || epoch !== bootEpoch.current) return;
        console.error('Error authenticating Telegram user:', error);
        setBoot(error instanceof RequestTimeoutError
          ? { status: 'unavailable', message: 'Telegram-вход занимает слишком много времени. Попробуй ещё раз.' }
          : { status: 'offline', message: 'Не удалось связаться с MegaBot. Проверь интернет и повтори попытку.' });
      }
      return;
    }

    if (!usesJavaBackend && ['localhost', '127.0.0.1'].includes(window.location.hostname)) coreScopeRef.current = true;
    else {
      try {
        const { response, data } = await requestJson('/api/auth/me', { cache: 'no-store' }, controller.signal);
        if (controller.signal.aborted || epoch !== bootEpoch.current) return;
        if (response.ok && data.scope === 'faculty' && typeof data.user?.id === 'string'
          && ['faculty_helper', 'faculty_responsible'].includes(data.user.role)) {
          if (currentUserIdRef.current && currentUserIdRef.current !== data.user.id) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          currentUserIdRef.current = data.user.id; setCurrentUserId(data.user.id); setBoot({ status: 'faculty' }); return;
        }
        if (response.ok && data.scope === 'core' && ['admin', 'organizer'].includes(data.user?.role)) {
          coreScopeRef.current = true;
          currentUserIdRef.current = data.user.id;
          setCurrentUserId(data.user.id);
        } else {
          if (currentUserIdRef.current) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
          currentUserIdRef.current = ''; setCurrentUserId('');
          setBoot({ status: response.ok && data.scope === 'onboarding' ? 'onboarding' : response.ok && data.scope === 'faculty' ? 'external-only' : response.status === 401 ? 'telegram-required' : 'forbidden',
            message: data.error || 'Подтверди доступ через Telegram.' });
          return;
        }
      } catch {
        if (controller.signal.aborted || epoch !== bootEpoch.current) return;
        setBoot({ status: 'offline', message: 'Не удалось подтвердить доступ. Проверь соединение и повтори попытку.' });
        return;
      }
    }
    await fetchState({ signal: controller.signal, initial: true, hadTelegramInitData: false });
  }, [fetchState]);

  useEffect(() => {
    void runBoot();
    return () => { bootEpoch.current++; coreScopeRef.current = false; bootController.current?.abort(); };
  }, [runBoot]);

  useEffect(() => {
    if (boot.status !== 'ready') return;
    let lastRefreshAt = Date.now();
    const refreshAfterReturn = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastRefreshAt < 15_000) return;
      lastRefreshAt = Date.now();
      void fetchState();
    };
    window.addEventListener('focus', refreshAfterReturn);
    document.addEventListener('visibilitychange', refreshAfterReturn);
    return () => {
      window.removeEventListener('focus', refreshAfterReturn);
      document.removeEventListener('visibilitychange', refreshAfterReturn);
    };
  }, [boot.status, fetchState]);

  const renderedCoreEpoch = bootEpoch.current;
  const isCurrentCore = () => coreScopeRef.current && bootEpoch.current === renderedCoreEpoch
    && currentUserIdRef.current === currentUserId;
  const refreshCoreState = () => isCurrentCore() ? fetchState() : Promise.resolve(false);

  const triggerToast = (text: string, type: ToastType = 'info') => {
    if (!isCurrentCore()) return;
    const id = Date.now().toString();
    setNotifications((prev) => [...prev, { id, text, type }]);
    setTimeout(() => {
      setNotifications((prev) => prev.filter((n) => n.id !== id));
    }, 4500);
  };

  const handleSaveAvailability = async (weekStart: string, days: Record<number, number[]>, hardUnavailableDays: number[], out: boolean, expectedVersion: number): Promise<boolean> => {
    if (!isCurrentCore() || !state || !currentUserId) return false;

    try {
      const { response: res, data } = await requestJson(usesJavaBackend
        ? `/api/v1/availability/weeks/${encodeURIComponent(weekStart)}` : '/api/availability', {
        method: usesJavaBackend ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(usesJavaBackend
          ? javaAvailabilityWeek(weekStart, days, hardUnavailableDays, out, expectedVersion, state.settings.availabilityActiveDays ?? [0, 1, 2, 3, 4])
          : { userId: currentUserId, weekStart, days, hardUnavailableDays, out, expectedVersion }),
      });
      if (!isCurrentCore()) return false;
      if (res.ok && (usesJavaBackend || data.success)) {
        await fetchState();
        return isCurrentCore();
      }
      triggerToast(data.error || 'Не удалось сохранить слоты.', 'warning');
      if (res.status === 409) await fetchState();
    } catch (err) {
      console.error(err);
    }
    return false;
  };

  const handleScheduleMeeting = async (meetingData: any): Promise<boolean> => {
    if (!isCurrentCore()) return false;
    try {
      const body = usesJavaBackend ? await resolveJavaMeetingMutation(meetingData) : meetingData;
      if (!isCurrentCore()) return false;
      const path = usesJavaBackend ? '/api/v1/meetings' : '/api/meeting';
      const res = await idempotentPost(path, body, isCurrentCore);
      const data = backendJson(path, res, await res.json());
      if (!isCurrentCore()) return false;
      if (usesJavaBackend ? res.ok : data.success) {
        await fetchState();
        triggerToast(`${meetingKindText(meetingData.kind).label} "${meetingData.title}" ${meetingData.kind === 'setup' || meetingData.kind === 'vibe' ? 'запланирован' : 'запланировано'}`, 'success');
        return isCurrentCore();
      }
      triggerToast(data.error || `Не удалось назначить ${meetingKindText(meetingData.kind).accusative}`, 'warning');
    } catch (err) {
      console.error(err);
      if (usesJavaBackend && isCurrentCore()) triggerToast(err instanceof Error ? err.message : 'Не удалось назначить встречу.', 'warning');
    }
    return false;
  };

  const handleCreateTask = async (taskData: any): Promise<boolean> => {
    if (!isCurrentCore()) return false;
    try {
      const path = '/api/task/create';
      const deadline = usesJavaBackend ? javaLocalDate(taskData.deadline) : null;
      if (usesJavaBackend && !deadline) {
        triggerToast('Выбери дедлайн задачи.', 'warning');
        return false;
      }
      const res = await idempotentPost(path, usesJavaBackend ? { ...taskData, deadline } : taskData, isCurrentCore);
      const data = backendJson(path, res, await res.json());
      if (!isCurrentCore()) return false;
      if (data.success) {
        await fetchState();
        triggerToast('Задача создана', 'success');
        return isCurrentCore();
      }
      triggerToast(data.error || 'Не удалось создать задачу', 'warning');
    } catch (err) {
      console.error(err);
      triggerToast('Не удалось создать задачу', 'warning');
    }
    return false;
  };

  const handleReleaseTask = async (taskId: string) => {
    if (!isCurrentCore() || !currentUserId) return;
    try {
      const res = await fetch('/api/task/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, userId: currentUserId }),
      });
      const data = await res.json();
      if (!isCurrentCore()) return;
      if (data.success) {
        await fetchState();
        triggerToast(data.alreadyReleased
          ? 'Вы уже не назначены на эту задачу'
          : data.becameOpen
            ? 'Вы отказались. Задача снова открыта.'
            : 'Вы отказались. Остальные исполнители сохранены.', 'success');
      } else {
        triggerToast(data.error || 'Не удалось отказаться от задачи', 'warning');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleClaimTask = async (taskId: string): Promise<boolean> => {
    if (!isCurrentCore() || !currentUserId) return false;

    setState((current) => isCurrentCore() && current ? {
      ...current,
      tasks: current.tasks.map((task) => task.id === taskId
        ? { ...task, assignedTo: [currentUserId], status: 'assigned' as const }
        : task),
    } : current);

    try {
      const res = await fetch('/api/task/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, userId: currentUserId }),
      });
      const data = await res.json();
      if (!isCurrentCore()) return false;
      if (data.success) {
        triggerToast('Вы взяли задачу в работу', 'success');
        void fetchState();
        return true;
      } else {
        await fetchState();
        triggerToast(data.error || 'Задача уже занята', 'warning');
      }
    } catch (err) {
      if (!isCurrentCore()) return false;
      console.error(err);
      await fetchState();
      triggerToast('Не удалось взять задачу — проверьте соединение', 'warning');
    }
    return false;
  };

  const handleRenameAvailabilityWeek = async (weekIndex: number, weekStart: string, name: string, description: string): Promise<boolean> => {
    if (!isCurrentCore() || !currentUserId) return false;
    try {
      const { response: res, data } = await requestJson(usesJavaBackend
        ? `/api/v1/availability/weeks/${encodeURIComponent(weekStart)}/metadata` : '/api/availability/week-name', {
        method: usesJavaBackend ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(usesJavaBackend ? { title: name, description }
          : { requesterId: currentUserId, weekIndex, weekStart, name, description }),
      });
      if (!isCurrentCore()) return false;
      if (!res.ok) {
        triggerToast(data.error || 'Не удалось сохранить неделю', 'warning');
        return false;
      }
      await fetchState();
      triggerToast('Название и описание недели сохранены', 'success');
      return isCurrentCore();
    } catch (error) {
      console.error(error);
      triggerToast('Не удалось сохранить неделю — проверьте соединение', 'warning');
      return false;
    }
  };

  const handleCompleteTask = async (taskId: string, timeSpentMinutes?: number, completionComment?: string): Promise<boolean> => {
    if (!isCurrentCore()) return false;
    try {
      const res = await fetch('/api/task/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId,
          version: state?.tasks.find((task) => task.id === taskId)?.version,
          status: 'completed',
          requesterId: currentUserId,
          timeSpentMinutes,
          completionComment,
        }),
      });
      const data = await res.json();
      if (!isCurrentCore()) return false;
      if (data.success) {
        await fetchState();
        triggerToast('Задача выполнена', 'success');
        return isCurrentCore();
      }
      triggerToast(data.error || 'Не удалось завершить задачу', 'warning');
    } catch (err) {
      console.error(err);
      triggerToast('Не удалось завершить задачу', 'warning');
    }
    return false;
  };

  async function logout() {
    const epoch = ++bootEpoch.current;
    coreScopeRef.current = false;
    bootController.current?.abort();
    const controller = new AbortController();
    bootController.current = controller;
    if (currentUserIdRef.current) removeUserFormDrafts(window.sessionStorage, currentUserIdRef.current);
    currentUserIdRef.current = '';
    setCurrentUserId(''); setState(null); setNotifications([]);
    setBoot({ status: 'logging-out' });
    try {
      const { response, data } = await requestJson('/api/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, controller.signal);
      if (epoch !== bootEpoch.current || controller.signal.aborted) return;
      setBoot({ status: response.status === 401 || (response.ok && data.success === true) ? 'logged-out' : 'logout-error' });
    } catch {
      if (epoch === bootEpoch.current && !controller.signal.aborted) setBoot({ status: 'logout-error' });
    }
  }
  if (boot.status === 'faculty') return <FacultyApp actorId={currentUserId} onReauthenticate={() => void runBoot()} onLogout={() => void logout()} />;
  if (boot.status === 'onboarding') return <FacultyRegistrationStatus onReauthenticate={() => void runBoot()} onLogout={() => void logout()} />;
  if (boot.status === 'logging-out' || boot.status === 'logout-error' || boot.status === 'logged-out') return <BootGate
    title={boot.status === 'logged-out' ? 'Вы вышли из аккаунта' : boot.status === 'logout-error' ? 'Не удалось подтвердить выход' : 'Выходим из аккаунта…'}
    message={boot.status === 'logged-out' ? 'Для нового входа открой приложение заново из бота.' : boot.status === 'logout-error' ? 'Данные скрыты. Проверь соединение и повтори выход, чтобы завершить сессию на сервере.' : 'Завершаем сессию. Данные аккаунта уже скрыты.'}
    icon={LockKey} onRetry={boot.status === 'logout-error' ? () => void logout() : undefined} showClose={boot.status === 'logged-out'} />;
  if (boot.status === 'loading') {
    return (
      <main className="mega-gate min-h-[100dvh] flex flex-col justify-center items-center gap-4" aria-live="polite">
        <img src="/brand/megabattle-logo.svg" alt="ITMO MegaBattle" className="mega-gate-logo" />
        <div className="mega-loading-spinner w-11 h-11 border-4 border-blue-500/20 border-t-blue-500 rounded-full animate-spin" role="status" aria-label="Загрузка" />
        <p className="text-sm font-semibold">Проверяем доступ и загружаем данные…</p>
      </main>
    );
  }

  if (boot.status === 'telegram-required') return (
    <BootGate
      title="Открой через Telegram"
      message={boot.message || 'Mini App проверяет аккаунт через Telegram. Открой приложение кнопкой в чате с ботом.'}
      icon={TelegramLogo}
      onRetry={() => void runBoot()}
      showClose
    />
  );

  if (boot.status === 'unauthorized') return (
    <BootGate
      title="Сессия закончилась"
      message={boot.message || 'Закрой Mini App и открой её заново кнопкой в боте.'}
      icon={LockKey}
      onRetry={() => void runBoot()}
      showClose
    />
  );

  if (boot.status === 'forbidden') return (
    <BootGate
      title="Нет доступа"
      message={boot.message || 'Попроси администратора проверить твой Telegram-аккаунт в составе команды.'}
      icon={LockKey}
      onRetry={() => void runBoot()}
      showClose
    />
  );

  if (boot.status === 'external-only') return (
    <BootGate
      title="Работа продолжится в чате"
      message={boot.message || 'Эта роль получает и обновляет назначенные задачи через Telegram-бота.'}
      icon={TelegramLogo}
      showClose
    />
  );

  if (boot.status === 'offline') return (
    <BootGate
      title="Нет соединения"
      message={boot.message || 'Проверь интернет и повтори попытку — введённые данные на этом экране не требуются.'}
      icon={WifiSlash}
      onRetry={() => void runBoot()}
    />
  );

  if (boot.status === 'unavailable' || !state) return (
    <BootGate
      title="Сервис временно недоступен"
      message={boot.message || 'Не удалось загрузить рабочие данные. Попробуй ещё раз через несколько секунд.'}
      icon={PlugsConnected}
      onRetry={() => void runBoot()}
    />
  );

  const currentUser = state.users.find((u) => u.id === currentUserId);

  if (!currentUser) {
    return <BootGate title="Аккаунт не найден" message="Обнови доступ через Telegram или попроси администратора проверить состав команды." icon={LockKey} onRetry={() => void runBoot()} showClose />;
  }

  if (!currentUser.registered) {
    return <BootGate title="Доступ ещё не активирован" message="Попроси администратора проверить Telegram username, затем отправь боту команду /start." icon={LockKey} onRetry={() => void runBoot()} showClose />;
  }

  return (
    <div className="min-h-[100dvh] text-slate-900 flex flex-col">
      <div className="fixed top-4 right-4 z-50 space-y-2 pointer-events-none max-w-sm">
        {notifications.map((n) => (
          <div
            key={n.id}
            role={n.type === 'warning' ? 'alert' : 'status'}
            aria-live={n.type === 'warning' ? 'assertive' : 'polite'}
            className={`px-4 py-3 rounded-xl shadow-2xl border text-xs font-semibold flex items-center gap-2 animate-fade-in pointer-events-auto ${
              n.type === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-600'
                : n.type === 'warning'
                  ? 'bg-amber-500/15 border-amber-500/30 text-amber-600'
                  : 'bg-blue-500/15 border-blue-500/30 text-blue-600'
            }`}
          >
            {n.type === 'success' ? (
              <span className="sr-only">Успешно</span>
            ) : (
              <WarningCircle className="w-4.5 h-4.5 shrink-0" weight="fill" />
            )}
            <span>{n.text}</span>
          </div>
        ))}
      </div>

      <div className="flex min-h-[100dvh] flex-1 flex-col">
        <React.Fragment key={`${renderedCoreEpoch}:${currentUser.id}:${currentUser.role}`}><MiniApp
          isSessionCurrent={isCurrentCore}
          state={state}
          currentUser={currentUser}
          activeTab={activeMiniAppTab}
          setActiveTab={setActiveMiniAppTab}
          onSaveAvailability={handleSaveAvailability}
          onScheduleMeeting={handleScheduleMeeting}
          onCreateTask={handleCreateTask}
          onClaimTask={handleClaimTask}
          onCompleteTask={handleCompleteTask}
          onReleaseTask={handleReleaseTask}
          onRefreshState={refreshCoreState}
          onRenameAvailabilityWeek={handleRenameAvailabilityWeek}
        /></React.Fragment>
      </div>
    </div>
  );
}
