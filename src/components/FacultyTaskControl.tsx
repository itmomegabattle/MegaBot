import React, { useEffect, useRef, useState } from 'react';
import type { coreFacultyTaskListView, coreFacultyTaskCalendarView } from '../facultyTaskQuery';
import { readFormDraft, writeFormDraft, removeFormDraft } from '../formDrafts';
import { Button, Field, InlineNotice } from './ui';
import FacultyTaskCard from './FacultyTaskCard';
import FacultyTaskCalendar from './FacultyTaskCalendar';
import { useVisibleRefresh } from '../useVisibleRefresh';

type Page = ReturnType<typeof coreFacultyTaskListView> & { calendar?: ReturnType<typeof coreFacultyTaskCalendarView>['calendar'] };
type Row = Page['tasks'][number];
type Filters = { q: string; facultyId: string; roleId: string; assigneeId: string; authorId: string; from: string; to: string; includeUnscheduled: string; view: string; status: string; overdue: string; unassigned: string; staleDays: string; sort: string; group: string; after: string };
const empty: Filters = { q: '', facultyId: '', roleId: '', assigneeId: '', authorId: '', from: '', to: '', includeUnscheduled: '', view: 'active', status: '', overdue: '', unassigned: '', staleDays: '', sort: 'deadline', group: 'none', after: '' };
const labels: Record<string, string> = { new: 'Назначена', in_progress: 'В работе', review: 'На проверке', completed: 'Принята / завершена', cancelled: 'Отменена' };
const control = 'w-full min-h-11 rounded-xl border border-blue-100 bg-white px-3 py-2 text-base font-semibold';
const moscowDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const changed = (row: Row) => row.lastChangedAt ? new Date(row.lastChangedAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }) : 'Не зафиксировано';
function validPage(data: any): data is Page {
  return data && Array.isArray(data.tasks) && data.tasks.length <= 50 && Number.isSafeInteger(data.total) && data.total >= 0
    && data.summary && ['active', 'review', 'overdue'].every(key => Number.isSafeInteger(data.summary[key]) && data.summary[key] >= 0)
    && data.options && ['faculties', 'roles', 'assignees', 'authors'].every(key => Array.isArray(data.options[key]) && data.options[key].length <= 1000
      && data.options[key].every((option: any) => option && typeof option.id === 'string' && typeof option.label === 'string'))
    && (data.nextAfter === null || typeof data.nextAfter === 'string') && typeof data.serverDay === 'string'
    && data.tasks.every((row: any) => row && typeof row.id === 'string' && typeof row.title === 'string' && typeof row.deadline === 'string'
      && row.faculty && typeof row.faculty.id === 'string' && typeof row.faculty.label === 'string' && typeof row.phase === 'string'
      && typeof row.canReview === 'boolean' && typeof row.legacy === 'boolean' && (row.lastChangedAt === null || typeof row.lastChangedAt === 'string')
      && Array.isArray(row.assignees) && row.assignees.length <= 10000 && row.assignees.every((user: any) => user && typeof user.id === 'string' && typeof user.name === 'string' && typeof user.available === 'boolean')
      && row.author && typeof row.author.id === 'string' && typeof row.author.label === 'string');
}
export default function FacultyTaskControl({ actorId, isCurrent, refreshToken, onCard, onEdit, onCancel, onCreate, onDenied, createLabel = 'Создать задачу' }: {
  actorId: string; isCurrent: () => boolean; refreshToken: unknown; onCard: (id: string | null) => void; onEdit: (id: string) => void; onCancel: (id: string) => void; onCreate: () => void; onDenied?: () => unknown; createLabel?: string;
}) {
  const [filters, setFilters] = useState<Filters>(empty); const [readyOwner, setReadyOwner] = useState('');
  const [display, setDisplay] = useState({ mode: 'list', month: moscowDay().slice(0, 7), day: moscowDay() });
  const displayRef = useRef(display); displayRef.current = display;
  const [data, setData] = useState<{ actorId: string; queryKey: string; page: Page } | null>(null); const [selected, setSelected] = useState<Row | null>(null);
  const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [denied, setDenied] = useState(false); const [reload, setReload] = useState(0);
  const epoch = useRef(0); const alive = useRef(false); const sequence = useRef(0); const latest = useRef({ actorId, isCurrent, onCard }); latest.current = { actorId, isCurrent, onCard };
  const queryRef = useRef(filters); queryRef.current = filters; const selectedRef = useRef(selected); selectedRef.current = selected;
  const returnPosition = useRef<{ id: string; scroll: number } | null>(null); const buttons = useRef(new Map<string, HTMLButtonElement>());
  const heading = useRef<HTMLHeadingElement | null>(null);
  const savedDay = useRef(moscowDay()); const controller = useRef<AbortController | null>(null);
  const valid = (generation: number, owner: string, request: number) => alive.current && epoch.current === generation && latest.current.actorId === owner && latest.current.isCurrent() && sequence.current === request;
  function remember(value: Filters, presentation = displayRef.current) { try { writeFormDraft(sessionStorage, { userId: actorId, kind: 'mf-task-query', entityId: 'list', context: '', payload: { day: savedDay.current, filters: value, display: presentation } }); } catch { /* Browser storage is optional. */ } }
  function edit(patch: Partial<Filters>) { if (!isCurrent() || selectedRef.current) return; const next = { ...queryRef.current, ...patch, ...('after' in patch ? {} : { after: '' }) }; returnPosition.current = null; setFilters(next); remember(next); }
  function present(patch: Partial<typeof display>) { if (!isCurrent() || selectedRef.current) return; const next = { ...displayRef.current, ...patch }; const filters = { ...queryRef.current, after: '' }; returnPosition.current = null; setDisplay(next); setFilters(filters); remember(filters, next); }
  function deny() { setData(null); setSelected(null); setDenied(true); setError('Доступ изменился. Войди снова.'); latest.current.onCard(null); try { removeFormDraft(sessionStorage, actorId, 'mf-task-query', 'list'); } catch { /* Cleanup must survive storage getter failure. */ } if (isCurrent()) void Promise.resolve(onDenied?.()).catch(() => {}); }
  useEffect(() => {
    alive.current = true; epoch.current++; sequence.current++; setData(null); setSelected(null); setDenied(false); setError(''); returnPosition.current = null;
    let restored = empty;
    let presentation = { mode: 'list', month: moscowDay().slice(0, 7), day: moscowDay() };
    try { const draft = readFormDraft<{ day: string; filters: Filters; display?: typeof display }>(sessionStorage, actorId, 'mf-task-query', 'list')?.payload;
      if (draft?.filters && Object.keys(empty).every(key => key === 'includeUnscheduled' || typeof draft.filters[key as keyof Filters] === 'string')) restored = { ...empty, ...draft.filters, after: draft.day === savedDay.current ? draft.filters.after : '' };
      if (draft?.display && ['list', 'calendar'].includes(draft.display.mode) && /^(0[1-9]\d{2}|[1-9]\d{3})-(0[1-9]|1[0-2])$/.test(draft.display.month)
        && (draft.display.day === 'unscheduled' || /^\d{4}-\d{2}-\d{2}$/.test(draft.display.day) && draft.display.day.startsWith(draft.display.month + '-'))) presentation = draft.display;
    } catch { /* Browser storage may be blocked. */ }
    setFilters(restored); setDisplay(presentation); setReadyOwner(actorId);
    return () => { alive.current = false; epoch.current++; sequence.current++; controller.current?.abort(); if (latest.current.actorId === actorId && latest.current.isCurrent()) latest.current.onCard(null); };
  }, [actorId]);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value) as [string, string][]); query.set('limit', '20');
  if (display.mode === 'calendar') { query.set('month', display.month); query.set('day', display.day); }
  const path = display.mode === 'calendar' ? '/api/mf/tasks/calendar' : '/api/mf/tasks'; const queryKey = path + '?' + query.toString();
  const reading = useRef(false); const quietQuery = useRef('');
  useVisibleRefresh(() => {
    if (readyOwner === actorId && isCurrent() && !selectedRef.current && !denied && !loading && !reading.current && data?.queryKey === queryKey) {
      quietQuery.current = `${actorId}:${queryKey}`; setReload(value => value + 1);
    }
  });
  useEffect(() => {
    if (readyOwner !== actorId || denied || selected) return;
    const quiet = quietQuery.current === `${actorId}:${queryKey}`;
    quietQuery.current = ''; reading.current = true;
    const generation = epoch.current, owner = actorId, request = ++sequence.current;
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort;
    let timer: ReturnType<typeof setTimeout>;
    const delay = setTimeout(async () => {
      if (!quiet) { setLoading(true); setError(''); } timer = setTimeout(() => abort.abort(), 12000);
      try {
        const response = await fetch(queryKey, { cache: 'no-store', signal: abort.signal }); const result = await response.json();
        if (!valid(generation, owner, request)) return;
        if ([401, 403].includes(response.status)) return deny();
        if (response.status === 400 && filters.after) { const next = { ...queryRef.current, after: '' }; returnPosition.current = null; setFilters(next); remember(next); return; }
        if (!response.ok || !validPage(result)) throw new Error(result.error || 'Не удалось проверить список. Повтори загрузку.');
        if (display.mode === 'calendar' && (!result.calendar || result.calendar.month !== display.month || result.calendar.selectedDay !== display.day
          || !['dayTotal', 'unscheduledTotal', 'outsideTotal'].every(key => Number.isSafeInteger(result.calendar[key]) && result.calendar[key] >= 0)
          || !Array.isArray(result.calendar.days) || result.calendar.days.length < 28 || result.calendar.days.length > 31
          || !result.calendar.days.every((day: any, index: number) => day.day === `${display.month}-${String(index + 1).padStart(2, '0')}` && Number.isSafeInteger(day.total) && day.total >= 0 && Array.isArray(day.tasks) && day.tasks.length <= 3 && day.tasks.every((row: any) => row && typeof row.id === 'string' && typeof row.title === 'string' && typeof row.phase === 'string')))) throw new Error('Не удалось проверить календарь. Повтори загрузку.');
        savedDay.current = result.serverDay; setData({ actorId: owner, queryKey, page: result });
        const position = returnPosition.current;
        if (position) { returnPosition.current = null; requestAnimationFrame(() => { if (!valid(generation, owner, request) || selectedRef.current) return; window.scrollTo(0, position.scroll); const button = buttons.current.get(position.id); (button?.isConnected ? button : heading.current)?.focus({ preventScroll: true }); }); }
      } catch (failure) { if (valid(generation, owner, request) && !quiet) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить задачи.'); }
      finally { clearTimeout(timer); if (valid(generation, owner, request)) { reading.current = false; setLoading(false); } }
    }, filters.q ? 250 : 0);
    return () => { clearTimeout(delay); clearTimeout(timer); abort.abort(); reading.current = false; if (sequence.current === request) sequence.current++; };
  }, [actorId, readyOwner, queryKey, denied, selected, reload, refreshToken]);
  useEffect(() => {
    const checkDay = () => { if (!alive.current || !latest.current.isCurrent() || selectedRef.current) return; if (savedDay.current !== moscowDay()) { savedDay.current = moscowDay(); const next = { ...queryRef.current, after: '' }; returnPosition.current = null; setFilters(next); remember(next); } };
    const timer = setInterval(() => { if (savedDay.current !== moscowDay()) checkDay(); }, 30000);
    window.addEventListener('focus', checkDay); const visible = () => { if (!document.hidden) checkDay(); }; document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); window.removeEventListener('focus', checkDay); document.removeEventListener('visibilitychange', visible); };
  }, [actorId]);
  const previous = readyOwner === actorId && data?.actorId === actorId && !denied ? data.page : null;
  const page = previous && data?.queryKey === queryKey ? previous : null;
  const activeCount = Object.entries(filters).filter(([key, value]) => value && !['view', 'sort', 'group', 'after'].includes(key)).length;
  const select = (field: keyof Filters, label: string, options: { id: string; label: string }[]) => <Field label={label}><select className={control} value={filters[field]} onChange={event => edit({ [field]: event.target.value })}><option value="">Все</option>{filters[field] && !options.some(option => option.id === filters[field]) && <option value={filters[field]}>Выбор больше недоступен</option>}{options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></Field>;
  function closeCard() { if (!isCurrent()) return; setSelected(null); onCard(null); if (savedDay.current !== moscowDay()) { savedDay.current = moscowDay(); const next = { ...queryRef.current, after: '' }; returnPosition.current = null; setFilters(next); remember(next); } setReload(value => value + 1); }
  return <section aria-label="Контроль задач факультетов" className="space-y-4 rounded-3xl border border-blue-100 bg-white p-4 shadow-sm">
    <h2 ref={heading} tabIndex={-1} className="text-lg font-black">Задачи факультетов</h2>
    {error && <InlineNotice variant="error">{error}</InlineNotice>}
    {!denied && <>
      <Button onClick={onCreate}>{createLabel}</Button>
      <div className="flex flex-wrap gap-2" aria-label="Сводка по основным фильтрам">{page && ([['active', 'Активные'], ['review', 'На проверке'], ['overdue', 'Просроченные']] as const).map(([key, label]) => <Button key={key} size="compact" fullWidth={false} variant="secondary" onClick={() => edit({ view: 'active', status: key === 'review' ? 'review' : '', overdue: key === 'overdue' ? '1' : '' })}>{label}: {page.summary[key]}</Button>)}</div>
      <Field label="Поиск по названию"><input type="search" className={control} maxLength={120} value={filters.q} onChange={event => edit({ q: event.target.value })} /></Field>
      <div className="flex flex-wrap gap-2" aria-label="Представление задач"><Button fullWidth={false} variant={display.mode === 'list' ? 'primary' : 'secondary'} aria-pressed={display.mode === 'list'} onClick={() => present({ mode: 'list' })}>Список</Button><Button fullWidth={false} variant={display.mode === 'calendar' ? 'primary' : 'secondary'} aria-pressed={display.mode === 'calendar'} onClick={() => present({ mode: 'calendar' })}>Календарь</Button></div>
      <div className="flex flex-wrap gap-2" aria-label="Активные и завершённые"><Button fullWidth={false} variant={filters.view === 'active' ? 'primary' : 'secondary'} onClick={() => edit({ view: 'active', status: '', overdue: '' })}>Активные</Button><Button fullWidth={false} variant={filters.view === 'completed' ? 'primary' : 'secondary'} onClick={() => edit({ view: 'completed', status: '', overdue: '' })}>Завершённые</Button></div>
      <details><summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold">Фильтры и порядок: {activeCount}</summary>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {select('facultyId', 'Факультет', previous?.options.faculties || [])}{select('roleId', 'Текущая роль доступного исполнителя', previous?.options.roles || [])}
        {select('assigneeId', 'Исполнитель', previous?.options.assignees || [])}{select('authorId', 'Автор / проверяющий', previous?.options.authors || [])}
        <Field label="Срок с · МСК"><input type="date" className={control} value={filters.from} onChange={event => edit({ from: event.target.value })} /></Field>
        <Field label="Срок по · МСК"><input type="date" className={control} value={filters.to} onChange={event => edit({ to: event.target.value })} /></Field>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={filters.includeUnscheduled === '1'} onChange={event => edit({ includeUnscheduled: event.target.checked ? '1' : '' })} />Включать «Без срока» при выбранном периоде</label>
        {select('status', 'Статус', Object.entries(labels).map(([id, label]) => ({ id, label })))}
        {select('staleDays', 'Без публичных обновлений', [{ id: '7', label: '7 дней и больше' }, { id: '14', label: '14 дней и больше' }, { id: '30', label: '30 дней и больше' }])}
        <Field label="Показывать"><select className={control} value={filters.view} onChange={event => edit({ view: event.target.value, status: '', overdue: '' })}><option value="active">Активные</option><option value="completed">Завершённые и отменённые</option><option value="all">Все задачи</option></select></Field>
        <Field label="Порядок"><select className={control} value={filters.sort} onChange={event => edit({ sort: event.target.value })}><option value="deadline">По сроку</option><option value="updated">По публичному обновлению</option></select></Field>
        <Field label="Группировка"><select className={control} value={filters.group} onChange={event => edit({ group: event.target.value })}><option value="none">Общий список</option><option value="faculty">По факультетам</option></select></Field>
      </div>
      <div className="flex flex-wrap gap-x-5"><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={filters.overdue === '1'} onChange={event => edit({ overdue: event.target.checked ? '1' : '' })} />Просроченные</label><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={filters.unassigned === '1'} onChange={event => edit({ unassigned: event.target.checked ? '1' : '' })} />Без доступного исполнителя</label></div>
      </details>
      <p className="text-sm">Активных фильтров: {activeCount}. Даты и время — МСК. Публичное обновление учитывает назначение, результат и статус; личная переписка и черновики не учитываются.</p>
      {page?.options.peopleLimited && <InlineNotice>В выборе людей показаны первые200 имён. Уточни поиск или факультет.</InlineNotice>}
      <div className="flex flex-wrap gap-2"><Button fullWidth={false} variant="ghost" onClick={() => { if (!isCurrent()) return; returnPosition.current = null; setFilters(empty); remember(empty); }}>Сбросить фильтры</Button><Button fullWidth={false} variant="secondary" pending={loading} onClick={() => setReload(value => value + 1)}>Обновить список</Button></div>
      {loading && <p role="status">Загружаем задачи…</p>}
      {page && <><p role="status" className="font-bold">Найдено: {page.total}</p>{page.calendar && <FacultyTaskCalendar calendar={page.calendar} today={page.serverDay} onMonth={(month, day) => present({ month, day })} onDay={day => present({ day })} />}{page.tasks.length === 0 ? <p>{page.calendar ? 'В этом дне / разделе задач нет. Выбери другую дату или измени фильтры.' : 'Подходящих задач пока нет. Измени фильтры или создай поручение.'}</p> : <ul className="divide-y divide-blue-100">{page.tasks.map((row, index) => <li key={row.id} className="min-w-0 space-y-2 py-4">
        {filters.group === 'faculty' && (index === 0 || page.tasks[index - 1].faculty.id !== row.faculty.id) && <h3 className="font-black">{row.faculty.label}</h3>}
        <h3 className="break-words font-black">{row.title}</h3><div className="grid min-w-0 gap-2 text-sm sm:grid-cols-2"><p>{row.faculty.label} · {labels[row.phase] || row.phase}{row.overdue ? ' · Просрочена' : ''}</p><p>Срок: {row.deadline || 'Без срока'} · МСК</p><p>Исполнители: {row.assignees.map(user => user.name + (user.available ? '' : ' (доступ закрыт)')).join(', ') || 'не назначены'}</p><p>Автор: {row.author.label}</p><p>Последнее публичное изменение: {changed(row)}</p></div>
        <div className="flex flex-wrap gap-2"><Button variant="secondary" fullWidth={false} onClick={event => { buttons.current.set(row.id, event.currentTarget); returnPosition.current = { id: row.id, scroll: window.scrollY }; sequence.current++; controller.current?.abort(); setSelected(row); onCard(row.id); }}>{row.canReview ? 'Результат и обсуждение' : 'Открыть задачу'}</Button>
          {row.legacy && row.canReview && <><Button variant="ghost" fullWidth={false} onClick={() => onEdit(row.id)}>Редактировать</Button><Button variant="danger" fullWidth={false} onClick={() => onCancel(row.id)}>Отменить задачу</Button></>}
        </div>
      </li>)}</ul>}
      <div className="flex flex-wrap gap-2">{filters.after && <Button variant="secondary" disabled={loading} onClick={() => edit({ after: '' })}>Первая страница</Button>}{page.nextAfter && <Button variant="secondary" disabled={loading} onClick={() => edit({ after: page.nextAfter! })}>Следующая страница</Button>}</div></>}
      <a className="flex min-h-11 items-center text-sm font-semibold underline" href="/api/integrations/google-sheets/task-log" target="_blank" rel="noreferrer">Таблица прежнего журнала</a>
    </>}
    {selected && readyOwner === actorId && <FacultyTaskCard actorId={actorId} task={{ id: selected.id, title: selected.title, deadline: selected.deadline, description: '' }} reviewer coreOverview participants={selected.assignees.filter(user => user.available).map(user => ({ id: user.id, name: user.name }))} isCurrent={isCurrent} onClose={closeCard} onDenied={() => { setSelected(null); onCard(null); setReload(value => value + 1); }} />}
  </section>;
}
