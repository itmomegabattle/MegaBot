import React, { useEffect, useRef, useState } from 'react';
import { LockKey } from '@phosphor-icons/react';
import type { Task, User } from '../types';
import BootGate from './BootGate';
import FacultyProfileName from './FacultyProfileName';
import FacultyAccessRequests from './FacultyAccessRequests';
import FacultyTaskCard from './FacultyTaskCard';
import { projectClock, projectDateDeadlineInstant } from '../projectTime';
import { Button, InlineNotice, SegmentedControl } from './ui';
import { useVisibleRefresh } from '../useVisibleRefresh';

type OwnTask = Pick<Task, 'id' | 'title' | 'deadline' | 'status'> & { description?: string; workflowPhase?: string; deadlineGroup?: string };
type View = { user: User; faculty: string; tasks: OwnTask[]; total: number; nextAfter: string | null; summary: { action: number; review: number; overdue: number } | null; catalog: { faculties: { id: string; name: string }[]; roles: { id: string; label: string }[] } };
const statusLabels: Record<string, string> = { open: 'Открыта', waiting: 'Ожидает', assigned: 'Назначена', in_progress: 'В работе', completed: 'Выполнена', cancelled: 'Отменена' };

export default function FacultyApp({ actorId, onReauthenticate, onLogout }: { actorId: string; onReauthenticate: () => void; onLogout: () => void }) {
  const [tab, setTab] = useState('tasks');
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [selectedTask, setSelectedTask] = useState<(OwnTask & { ownerId: string }) | null>(null);
  const [search, setSearch] = useState(''); const [status, setStatus] = useState('all'); const [cursors, setCursors] = useState(['']);
  const [listView, setListView] = useState('active');
  const returnPosition = useRef<{ actorId: string; top: number; taskId: string; ready?: boolean } | null>(null);
  const selectedRef = useRef(selectedTask); selectedRef.current = selectedTask;
  const calendarDay = useRef(projectClock().dateKey);
  const page = cursors.length;
  const deepLink = useRef(new URLSearchParams(location.search).get('task'));
  const epoch = useRef(0);
  const actor = useRef(actorId);
  actor.current = actorId;
  const owner = useRef('');
  const reading = useRef(false);
  const quietQuery = useRef('');
  const queryIdentity = JSON.stringify([actorId, search, status, listView, cursors]);
  useVisibleRefresh(() => {
    if (tab === 'tasks' && !selectedRef.current && view && !loading && !reading.current && !denied) {
      quietQuery.current = queryIdentity; setReload(value => value + 1);
    }
  });
  useEffect(() => {
    const generation = ++epoch.current;
    const controller = new AbortController();
    const current = () => epoch.current === generation && actor.current === actorId;
    if (owner.current !== actorId) { setTab('tasks'); setSelectedTask(null); }
    owner.current = actorId;
    const quiet = quietQuery.current === queryIdentity;
    quietQuery.current = ''; reading.current = true;
    if (!quiet) { setView(null); setError(''); setDenied(false); setLoading(true); }
    const timeout = setTimeout(() => controller.abort(), 12_000);
    void (async () => {
      try {
        const query = new URLSearchParams({ limit: '20', q: search, status, view: listView, ...(cursors.at(-1) ? { after: cursors.at(-1)! } : {}) });
        const responses = await Promise.all(['/api/faculty/me', `/api/faculty/my-tasks?${query}`, '/api/faculty/catalog'].map(url => fetch(url, { signal: controller.signal, cache: 'no-store' })));
        if (!current()) return;
        if (responses.some(response => response.status === 401 || response.status === 403)) { setView(null); setDenied(true); return; }
        if (responses[1].status === 400 && cursors.at(-1)) { returnPosition.current = null; setCursors(['']); return; }
        if (responses.some(response => !response.ok)) throw new Error('load');
        const [profile, assigned, catalog] = await Promise.all(responses.map(response => response.json()));
        if (!current()) return;
        if (profile.user?.id !== actorId || !['faculty_helper', 'faculty_responsible'].includes(profile.user?.role)
          || profile.user?.active === false || profile.user?.registered !== true) { setDenied(true); return; }
        if (['realName', 'username', 'facultyId', 'primaryCompetency'].some(field => typeof profile.user[field] !== 'string')
          || !Array.isArray(profile.user.competencies) || profile.user.competencies.some((role: unknown) => typeof role !== 'string')) throw new Error('format');
        if (!Array.isArray(assigned.tasks) || !Array.isArray(catalog.faculties) || !Array.isArray(catalog.roles)
          || catalog.roles.some((item: { id?: unknown; label?: unknown } | null) => !item || typeof item.id !== 'string' || typeof item.label !== 'string')
          || catalog.faculties.some((item: { id?: unknown; name?: unknown } | null) => !item || typeof item.id !== 'string' || typeof item.name !== 'string')) throw new Error('format');
        if (assigned.summary && !['action', 'review', 'overdue'].every(key => Number.isSafeInteger(assigned.summary[key]) && assigned.summary[key] >= 0)) throw new Error('format');
        if (returnPosition.current?.actorId === actorId) returnPosition.current.ready = true;
        setView({ user: profile.user, catalog, total: assigned.total ?? assigned.tasks.length, nextAfter: assigned.nextAfter || null, summary: assigned.summary || null, faculty: catalog.faculties.find((item: { id: string }) => item.id === profile.user.facultyId)?.name || 'Факультет не указан',
          tasks: assigned.tasks.map((task: OwnTask) => {
            if (typeof task.id !== 'string' || typeof task.title !== 'string' || typeof task.deadline !== 'string' || typeof task.status !== 'string') throw new Error('format');
            return { id: task.id, title: task.title, deadline: task.deadline, status: task.status, description: task.description || '', workflowPhase: task.workflowPhase, deadlineGroup: task.deadlineGroup };
          }) });
        if (deepLink.current) {
          const id = deepLink.current; deepLink.current = null;
          const detail = await fetch(`/api/faculty/tasks/${encodeURIComponent(id)}`, { signal: controller.signal, cache: 'no-store' });
          if (!current()) return;
          if ([401, 403].includes(detail.status)) { setView(null); setDenied(true); return; }
          if (detail.ok) { const data = await detail.json(); if (current() && data.task?.id === id) { returnPosition.current = { actorId, top: 0, taskId: id }; setSelectedTask({ ...data.task, ownerId: actorId }); } }
          else setError('Задача недоступна. Открой актуальный список.');
        }
      } catch {
        if (current() && !quiet) setError('Не удалось загрузить данные. Проверь соединение и повтори попытку.');
      } finally {
        clearTimeout(timeout);
        controller.abort();
        if (current()) { reading.current = false; setLoading(false); }
      }
    })();
    return () => { epoch.current++; controller.abort(); clearTimeout(timeout); };
  }, [actorId, reload, search, status, listView, cursors]);
  useEffect(() => {
    const position = returnPosition.current;
    if (loading || selectedTask || !view || !position?.ready || position.actorId !== actorId) return;
    const frame = requestAnimationFrame(() => {
      if (actor.current !== actorId || owner.current !== actorId) return;
      const trigger = [...document.querySelectorAll<HTMLElement>('[data-faculty-task-id]')].find(element => element.dataset.facultyTaskId === position.taskId);
      (trigger || document.getElementById('faculty-page-title'))?.focus({ preventScroll: true });
      window.scrollTo({ top: position.top, behavior: 'instant' });
      returnPosition.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, selectedTask, view, actorId]);
  useEffect(() => {
    if (selectedTask) return; // The nested card owns BackButton while open.
    const back = (window as any).Telegram?.WebApp?.BackButton;
    if (!back?.onClick || !back?.offClick || !back?.show || !back?.hide) return;
    let active = true;
    const goBack = () => { if (active && actor.current === actorId) setTab('tasks'); };
    if (tab === 'profile') { back.show(); back.onClick(goBack); } else back.hide();
    return () => { active = false; back.offClick(goBack); if (tab === 'profile') back.hide(); };
  }, [tab, selectedTask, actorId]);
  useEffect(() => {
    if (selectedTask) return; // Do not interrupt a card or an uncertain save at midnight.
    let timer: ReturnType<typeof setTimeout>;
    const checkDay = () => {
      if (selectedRef.current) return;
      const day = projectClock().dateKey;
      if (calendarDay.current !== day) {
        calendarDay.current = day; returnPosition.current = null;
        setCursors(['']); setReload(value => value + 1);
      }
      clearTimeout(timer);
      timer = setTimeout(checkDay, Math.max(1, projectDateDeadlineInstant(day)!.getTime() + 1 - Date.now()));
    };
    checkDay(); window.addEventListener('focus', checkDay); document.addEventListener('visibilitychange', checkDay);
    return () => { clearTimeout(timer); window.removeEventListener('focus', checkDay); document.removeEventListener('visibilitychange', checkDay); };
  }, [selectedTask]);
  function closeTask() {
    setSelectedTask(null); setReload(value => value + 1);
    const url = new URL(location.href); url.searchParams.delete('task'); history.replaceState(null, '', url);
  }
  const ownView = owner.current === actorId ? view : null;
  const deadlineGroup = (task: OwnTask) => {
    if (task.deadlineGroup) return task.deadlineGroup;
    if (['completed', 'cancelled'].includes(task.status)) return 'Завершённые';
    if (task.workflowPhase === 'review') return 'На проверке';
    const end = projectDateDeadlineInstant(task.deadline);
    return !end ? 'Без срока' : end.getTime() < Date.now() ? 'Просроченные' : projectClock(end).dateKey === projectClock().dateKey ? 'Сегодня' : 'Предстоящие';
  };
  const deadlineText = (value: string) => {
    const end = projectDateDeadlineInstant(value);
    if (!end) return 'Срок не указан';
    const day = projectClock(end).dateKey;
    return day === projectClock().dateKey ? 'Сегодня, до конца дня' : day === projectClock(new Date(Date.now() + 86_400_000)).dateKey ? 'Завтра' : end.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' });
  };
  if (owner.current === actorId && denied) return <BootGate title="Доступ изменился" message="Подтверди вход заново. Если доступ отозван, обратись к организаторам." icon={LockKey} onRetry={onReauthenticate} showClose />;
  return <div className="mega-shell min-h-[100dvh]">
    <main className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 pb-12 sm:px-6">
      <header className="flex items-center gap-3">
        <img src="/brand/megabattle-logo.svg" alt="ITMO MegaBattle" className="h-16 w-24 shrink-0 rounded-xl bg-[#061222] p-2 object-contain" />
        <div className="min-w-0"><p className="break-words text-sm font-bold">Участникам факультетов</p><p className="break-words text-sm text-[var(--mega-muted)]">{ownView?.faculty || 'MegaBattle'}</p></div>
      </header>
      <SegmentedControl value={tab} onChange={setTab} label="Раздел участника" options={[[ 'tasks', 'Задачи' ], [ 'profile', 'Профиль' ]]} />
      <section className="space-y-4" aria-labelledby="faculty-page-title">
        <h1 id="faculty-page-title" tabIndex={-1} className="text-2xl font-black">{tab === 'tasks' ? 'Мои задачи' : 'Мой профиль'}</h1>
        {tab === 'tasks' && <>
          {ownView?.summary && <div role="group" aria-label="Сводка моих задач" className="flex flex-wrap gap-2">{[['action', 'Требуют действия'], ['review', 'На проверке'], ['overdue', 'Просрочено']].map(([key, label]) => <Button key={key} fullWidth={false} variant={status === key ? 'primary' : 'secondary'} aria-pressed={listView === 'active' && status === key} onClick={() => { setListView('active'); setStatus(key); setCursors(['']); }}>{label}: {ownView.summary![key as 'action']}</Button>)}</div>}
          <SegmentedControl value={listView} onChange={value => { setListView(value); setStatus('all'); setCursors(['']); }} label="Состояние задач" options={[[ 'active', 'Активные' ], [ 'completed', 'Завершённые' ]]} />
          <label className="block space-y-2"><span className="text-sm font-bold">Найти задачу</span><input className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" type="search" maxLength={120} value={search} onChange={event => { setSearch(event.target.value); setCursors(['']); }} /></label>
          <label className="block space-y-2"><span className="text-sm font-bold">Статус</span><select className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" value={status} onChange={event => { setStatus(event.target.value); setCursors(['']); }}><option value="all">Все статусы</option>{listView === 'active' ? <><option value="action">Требуют действия</option><option value="overdue">Просрочено</option><option value="new">Назначена</option><option value="in_progress">В работе</option><option value="review">На проверке</option></> : <><option value="completed">Принята / выполнена</option><option value="cancelled">Отменена</option></>}</select></label>
        </>}
        {loading || owner.current !== actorId ? <p role="status">Загружаем данные…</p> : error ? <><InlineNotice variant="error">{error}</InlineNotice><Button onClick={() => setReload(value => value + 1)}>Повторить загрузку</Button></> : ownView && (tab === 'tasks' ? <>
          {ownView.tasks.length === 0 ? <InlineNotice>{search || status !== 'all' ? 'По этим условиям задач нет. Измени поиск или статус.' : 'Пока нет назначенных задач. Когда организаторы добавят задачу, она появится здесь и в чате с ботом.'}</InlineNotice> : <ul className="divide-y divide-slate-200 rounded-[var(--mega-radius-card)] bg-white px-4">
            {ownView.tasks.map((task, index) => <li key={task.id} className="space-y-2 py-4">
              {(index === 0 || deadlineGroup(task) !== deadlineGroup(ownView.tasks[index - 1])) && <p className="text-sm font-bold text-[var(--mega-muted)]">{deadlineGroup(task)}</p>}
              <h2 className="break-words text-base font-bold" style={{ fontFamily: 'inherit' }}>{task.title}</h2>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold"><span>{task.status === 'cancelled' ? 'Отменена' : task.workflowPhase === 'review' ? 'На проверке' : statusLabels[task.status] || 'Статус уточняется'}</span><span>{deadlineText(task.deadline)}</span></p>
              <Button data-faculty-task-id={task.id} variant="secondary" onClick={() => { returnPosition.current = { actorId, top: window.scrollY, taskId: task.id }; setSelectedTask({ ...task, ownerId: actorId }); }}>Открыть задачу</Button>
            </li>)}
          </ul>}
          {(ownView.nextAfter || page > 1) && <div className="flex items-center gap-2"><Button className="min-w-0 flex-1 px-2" fullWidth={false} variant="secondary" disabled={page <= 1} onClick={() => setCursors(value => value.slice(0, -1))}>Предыдущие</Button><span className="shrink-0 text-sm">{page}</span><Button className="min-w-0 flex-1 px-2" fullWidth={false} variant="secondary" disabled={!ownView.nextAfter} onClick={() => setCursors(value => [...value, ownView.nextAfter!])}>Следующие</Button></div>}
        </> : <dl className="space-y-4 rounded-[var(--mega-radius-card)] bg-white p-5">
          {[['ФИО', ownView.user.realName], ['Факультет', ownView.faculty], ['Основная роль', ownView.user.primaryCompetency || 'Не указана'],
            ['Дополнительные роли', (ownView.user.competencies || []).filter(role => role !== ownView.user.primaryCompetency).join(', ') || 'Нет'], ['Telegram', ownView.user.username || 'Аккаунт привязан']].map(([label, value]) => <div key={label}><dt className="text-sm font-semibold text-[var(--mega-muted)]">{label}</dt><dd className="mt-1 break-words font-bold">{value}</dd></div>)}
        </dl>)}
      </section>
      {tab === 'profile' && ownView && !loading && !error && <React.Fragment key={`${actorId}:${epoch.current}`}><FacultyProfileName realName={ownView.user.realName} onSaved={() => setReload(value => value + 1)} onDenied={() => { setView(null); setDenied(true); }} /></React.Fragment>}
      {tab === 'profile' && ownView && !loading && !error && <React.Fragment key={`access:${actorId}:${epoch.current}`}><FacultyAccessRequests catalog={ownView.catalog} facultyId={ownView.user.facultyId || ''} primaryRole={ownView.user.primaryCompetency || ''} onDenied={() => { setView(null); setDenied(true); }} onRefresh={() => setReload(value => value + 1)} /></React.Fragment>}
      {tab === 'profile' && <Button variant="secondary" onClick={onLogout}>Выйти из аккаунта</Button>}
      {selectedTask?.ownerId === actorId && ownView && <React.Fragment key={`${actorId}:${selectedTask.id}`}><FacultyTaskCard actorId={actorId} task={{ ...selectedTask, description: selectedTask.description || '' }} onClose={closeTask} onDenied={() => { returnPosition.current = null; setSelectedTask(null); setView(null); setDenied(true); }} isCurrent={() => actor.current === actorId && owner.current === actorId} /></React.Fragment>}
      <Button variant="secondary" onClick={() => (window as any).Telegram?.WebApp?.close?.()}>Вернуться в Telegram</Button>
    </main>
  </div>;
}
