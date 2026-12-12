import React, { useEffect, useRef, useState } from 'react';
import type { FacultyTaskBatchInput } from '../facultyTaskBatches';
import type { WorkEvent } from '../types';
import { readFormDraft, writeFormDraft, removeFormDraft } from '../formDrafts';
import { Button, Field, InlineNotice } from './ui';
import { projectClock } from '../projectTime';

type Preview = { fingerprint: string; totalRecipients: number; emptyFacultyIds: string[];
  rows: { facultyId: string; facultyName: string; members: { id: string; label: string; telegramBound: boolean }[] }[] };
type Result = { batchId: string; persisted: boolean; rows: { facultyId: string; taskId: string | null; recipients: number; phase: string | null;
  notification: { queued: number; sent: number; retry: number; failed: number; unbound: number } }[] };
type Draft = { input: FacultyTaskBatchInput; intent: { key: string; body: string } | null; result: Result | null };
const empty = (): Draft => ({ input: { selector: { faculties: 'all', audience: 'all' }, task: { title: '', description: '', deadline: '', sow: '' } }, intent: null, result: null });
const control = 'w-full min-h-11 rounded-xl border border-blue-100 bg-white px-3 py-2 text-base font-semibold';
const id = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 128 && /^[\p{L}\p{N}_.:-]+$/u.test(value);
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 10000;
function validPreview(value: any): value is Preview {
  return value && typeof value.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.fingerprint)
    && count(value.totalRecipients) && Array.isArray(value.emptyFacultyIds) && value.emptyFacultyIds.every(id)
    && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.length <= 100
    && value.rows.every((row: any) => row && id(row.facultyId) && typeof row.facultyName === 'string' && Array.isArray(row.members)
      && row.members.length <= 10000 && row.members.every((member: any) => member && id(member.id) && typeof member.label === 'string' && typeof member.telegramBound === 'boolean'))
    && value.rows.reduce((total: number, row: Preview['rows'][number]) => total + row.members.length, 0) === value.totalRecipients;
}
function validResult(value: any): value is Result {
  return value?.persisted === true && id(value.batchId) && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.length <= 100
    && value.rows.every((row: any) => row && id(row.facultyId) && (row.taskId === null || id(row.taskId)) && count(row.recipients)
      && (row.phase === null || ['new', 'in_progress', 'review', 'completed'].includes(row.phase))
      && row.notification && ['queued', 'sent', 'retry', 'failed', 'unbound'].every(key => count(row.notification[key])));
}

export default function FacultyTaskBatchForm({ actorId, isCurrent, onSaved, events = [] }: { actorId: string; isCurrent: () => boolean; onSaved: () => unknown; events?: WorkEvent[] }) {
  const [draft, setDraft] = useState<Draft>(empty);
  const [catalog, setCatalog] = useState<{ faculties: { id: string; name: string }[]; roles: { id: string; label: string }[] } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [audience, setAudience] = useState<Preview | null>(null);
  const [audienceLoading, setAudienceLoading] = useState(false);
  const [audienceError, setAudienceError] = useState('');
  const [audienceReload, setAudienceReload] = useState(0);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [pending, setPending] = useState(false); const [error, setError] = useState(''); const [denied, setDenied] = useState(false);
  const epoch = useRef(0); const alive = useRef(false); const lock = useRef(false);
  const currentOwner = useRef({ actorId, isCurrent }); currentOwner.current = { actorId, isCurrent };
  const requests = useRef(new Set<AbortController>());
  const valid = (generation: number, owner: string) => alive.current && epoch.current === generation && currentOwner.current.actorId === owner && currentOwner.current.isCurrent();
  function persist(value: Draft) { try { writeFormDraft(sessionStorage, { userId: actorId, kind: 'faculty-task-batch', entityId: 'new', context: '', payload: value }); } catch { /* Keep the live retry intent if browser storage is blocked. */ } setDraft(value); }
  function deny() { setDraft(empty()); setPreview(null); setAudience(null); setCatalog(null); setDenied(true); setError('Доступ изменился. Войди снова.'); try { removeFormDraft(sessionStorage, actorId, 'faculty-task-batch'); } catch { /* Access cleanup must survive a blocked storage getter. */ } }
  async function json(path: string, init: RequestInit = {}) {
    const controller = new AbortController(); requests.current.add(controller); const timer = setTimeout(() => controller.abort(), 12000);
    try { const response = await fetch(path, { ...init, cache: 'no-store', signal: controller.signal }); return { response, data: await response.json() }; }
    finally { clearTimeout(timer); requests.current.delete(controller); }
  }
  async function loadCatalog(initial = false) {
    if (lock.current || denied && !initial) return; const generation = epoch.current; const owner = actorId;
    lock.current = true; setPending(true); setError('');
    try {
      const { response, data } = await json('/api/faculty/catalog'); if (!valid(generation, owner)) return;
      if ([401, 403].includes(response.status)) return deny();
      if (!response.ok) throw new Error(data.error || 'Не удалось загрузить факультеты. Повтори загрузку.');
      setCatalog(data);
    } catch (e) { if (valid(generation, owner)) setError(e instanceof Error ? e.message : 'Не удалось загрузить факультеты.'); }
    finally { if (valid(generation, owner)) { lock.current = false; setPending(false); } }
  }
  useEffect(() => {
    alive.current = true; epoch.current++; lock.current = false; setDenied(false); setPreview(null); setAudience(null); setCatalog(null); setPending(false); setError('');
    let saved: Draft | undefined;
    try { saved = readFormDraft<Draft>(sessionStorage, actorId, 'faculty-task-batch')?.payload; } catch { /* Browser storage may be blocked. */ }
    setDraft(saved?.input?.selector && saved?.input?.task ? saved : empty());
    void loadCatalog(true);
    return () => { alive.current = false; epoch.current++; requests.current.forEach(controller => controller.abort()); requests.current.clear(); };
  }, [actorId]);
  const { userIds: narrowedIds, ...broadSelector } = draft.input.selector;
  const audienceKey = JSON.stringify(broadSelector);
  useEffect(() => {
    if (!catalog || denied || draft.intent || draft.result) return;
    const selector = JSON.parse(audienceKey) as FacultyTaskBatchInput['selector'];
    setAudience(null); setAudienceError(''); setAudienceLoading(false);
    if (Array.isArray(selector.faculties) && !selector.faculties.length || selector.audience === 'roles' && !selector.roleIds?.length) return;
    let cancelled = false; const generation = epoch.current, owner = actorId;
    const timer = setTimeout(async () => {
      setAudienceLoading(true);
      try {
        // Existing read-only preview policy supplies eligible people; this fingerprint is never used to create Tasks.
        const result = await json('/api/mf/task-batches/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selector, task: { title: 'Предпросмотр получателей', deadline: projectClock().dateKey } }) });
        if (cancelled || !valid(generation, owner)) return;
        if ([401, 403].includes(result.response.status)) return deny();
        if (!result.response.ok || !validPreview(result.data)) throw new Error(result.data.error || 'Не удалось загрузить получателей.');
        setAudience(result.data);
      } catch (failure) { if (!cancelled && valid(generation, owner)) setAudienceError(failure instanceof Error ? failure.message : 'Не удалось загрузить получателей.'); }
      finally { if (!cancelled && valid(generation, owner)) setAudienceLoading(false); }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [actorId, catalog, audienceKey, audienceReload, denied, Boolean(draft.intent), Boolean(draft.result)]);
  function edit(input: FacultyTaskBatchInput) { if (lock.current || draft.intent || draft.result || denied || !isCurrent()) return; setPreview(null); setConfirmEmpty(false); setError(''); persist({ input, intent: null, result: null }); }
  function editAudience(selector: FacultyTaskBatchInput['selector']) { const { userIds, ...rest } = selector; edit({ ...draft.input, selector: rest }); }
  async function act(action: 'preview' | 'create' | 'status') {
    if (lock.current || denied || !isCurrent()) return;
    const generation = epoch.current; const owner = actorId;
    lock.current = true; setPending(true); setError('');
    let currentDraft = draft;
    if (action === 'create' && !currentDraft.intent) {
      if (!preview) { lock.current = false; setPending(false); return; }
      currentDraft = { ...draft, intent: { key: `mf-batch:${crypto.randomUUID()}`, body: JSON.stringify({ ...draft.input, expectedFingerprint: preview.fingerprint, ...(confirmEmpty ? { confirmEmpty: true } : {}) }) } };
      persist(currentDraft);
    }
    try {
      const path = action === 'status' ? `/api/mf/task-batches/${encodeURIComponent(currentDraft.result!.batchId)}` : `/api/mf/task-batches${action === 'preview' ? '/preview' : ''}`;
      const { response, data } = await json(path, action === 'status' ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', ...(action === 'create' ? { 'Idempotency-Key': currentDraft.intent!.key } : {}) }, body: action === 'create' ? currentDraft.intent!.body : JSON.stringify(draft.input) });
      if (!valid(generation, owner)) return;
      if ([401, 403].includes(response.status)) return deny();
      if (!response.ok) {
        // A definite refusal releases the intent; ambiguous server/network failures keep the exact key/body.
        if (action === 'create' && response.status < 500) { persist({ ...currentDraft, intent: null }); setPreview(null); setConfirmEmpty(false); }
        throw new Error(data.error || 'Не удалось подтвердить назначение. Повтори тот же запрос.');
      }
      if (action === 'preview') {
        if (!validPreview(data)) throw new Error('Предпросмотр не подтверждён. Повтори проверку исполнителей.');
        setPreview(data);
      } else {
        if (action === 'create' && data?.success !== true || !validResult(data) || action === 'status' && data.batchId !== currentDraft.result!.batchId) throw new Error('Ответ о сохранении не подтверждён. Повтори тот же запрос.');
        persist({ ...currentDraft, intent: null, result: data }); setPreview(null); if (action === 'create') void Promise.resolve(onSaved()).catch(() => {});
      }
    } catch (e) { if (valid(generation, owner)) setError(e instanceof Error ? e.message : 'Ответ не получен. Повтори тот же запрос.'); }
    finally { if (valid(generation, owner)) { lock.current = false; setPending(false); } }
  }
  const input = draft.input; const selector = input.selector;
  const toggle = (values: string[], id: string) => values.includes(id) ? values.filter(value => value !== id) : [...values, id];
  return <section aria-label="Новое поручение факультетам" className="space-y-4 rounded-3xl border border-blue-100 bg-white p-4 shadow-sm">
    <h2 className="text-lg font-black">Поручение факультетам</h2>
    <p className="text-sm">У каждого факультета будет своя общая задача и отдельный результат.</p>
    {error && <InlineNotice variant="error">{error}</InlineNotice>}
    {!catalog && !denied && <Button type="button" variant="secondary" pending={pending} onClick={() => void loadCatalog()}>Загрузить факультеты</Button>}
    {draft.intent && <InlineNotice>Ответ о сохранении не подтверждён. Повтор безопасен: новое поручение не дублируется.</InlineNotice>}
    {!draft.result && !denied && <>
      <fieldset disabled={pending || Boolean(draft.intent)} className="min-w-0 space-y-3">
        <Field label="Факультеты"><select className={control} value={selector.faculties === 'all' ? 'all' : 'selected'} onChange={e => editAudience({ ...selector, faculties: e.target.value === 'all' ? 'all' : [] })}>
          <option value="all">Все факультеты</option><option value="selected">Выбранные факультеты</option>
        </select></Field>
        {Array.isArray(selector.faculties) && <div role="group" aria-label="Выбранные факультеты">{catalog?.faculties.map(faculty => <label key={faculty.id} className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" checked={(selector.faculties as string[]).includes(faculty.id)} onChange={() => editAudience({ ...selector, faculties: toggle(selector.faculties as string[], faculty.id) })} />{faculty.name}</label>)}</div>}
        <Field label="Исполнители"><select className={control} value={selector.audience} onChange={e => edit({ ...input, selector: { faculties: selector.faculties, audience: e.target.value as typeof selector.audience, ...(e.target.value === 'roles' ? { roleIds: [] } : {}) } })}>
          <option value="all">Все одобренные участники</option><option value="roles">Участники выбранных ролей</option><option value="responsible">Ответственные факультетов</option>
        </select></Field>
        {selector.audience === 'roles' && <div role="group" aria-label="Функциональные роли">{catalog?.roles.map(role => <label key={role.id} className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" checked={selector.roleIds?.includes(role.id) || false} onChange={() => editAudience({ ...selector, roleIds: toggle(selector.roleIds || [], role.id) })} />{role.label}</label>)}{!catalog?.roles.length && <p>Активных ролей пока нет.</p>}</div>}
        <Field label="Название"><input className={control} maxLength={160} value={input.task.title} onChange={e => edit({ ...input, task: { ...input.task, title: e.target.value } })} /></Field>
        <Field label="Мероприятие"><select className={control} value={input.task.eventId || ''} onChange={e => { const { eventId, ...task } = input.task; edit({ ...input, task: { ...task, ...(e.target.value ? { eventId: e.target.value } : {}) } }); }}><option value="">Без мероприятия</option>{events.filter(event => event.status === 'active').map(event => <option key={event.id} value={event.id}>{event.name}</option>)}</select></Field>
        <Field label="Описание — необязательно"><textarea className={control} maxLength={4000} rows={3} value={input.task.description || ''} onChange={e => edit({ ...input, task: { ...input.task, description: e.target.value } })} /></Field>
        <Field label="Критерий готовности — необязательно"><textarea className={control} maxLength={8000} rows={2} value={input.task.sow || ''} onChange={e => edit({ ...input, task: { ...input.task, sow: e.target.value } })} /></Field>
        <Field label="Дедлайн · до конца дня, МСК"><input type="date" className={control} value={input.task.deadline} onChange={e => edit({ ...input, task: { ...input.task, deadline: e.target.value } })} /></Field>
        <Field label="Приоритет"><select className={control} value={input.task.priority || 'normal'} onChange={e => edit({ ...input, task: { ...input.task, priority: e.target.value as 'normal' | 'important' | 'critical' } })}><option value="normal">Обычный</option><option value="important">Важный</option><option value="critical">Критичный</option></select></Field>
      </fieldset>
      {audienceLoading && <p role="status">Загружаем получателей…</p>}
      {audienceError && <><InlineNotice variant="error">{audienceError}</InlineNotice><Button type="button" variant="secondary" disabled={pending || Boolean(draft.intent)} onClick={() => setAudienceReload(value => value + 1)}>Обновить получателей</Button></>}
      {audience && <fieldset disabled={pending || Boolean(draft.intent) || Boolean(draft.result)} className="min-w-0 space-y-3">
        <legend className="font-black">Получатели · выбрано {audience.rows.flatMap(row => row.members).filter(member => !narrowedIds || narrowedIds.includes(member.id)).length} из {audience.totalRecipients}</legend>
        {audience.rows.map(row => <div key={row.facultyId} className="space-y-1"><h3 className="font-bold">{row.facultyName}</h3>{row.members.length ? row.members.map(member => <label key={member.id} className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={!narrowedIds || narrowedIds.includes(member.id)} onChange={() => edit({ ...input, selector: { ...selector, userIds: toggle(narrowedIds || audience.rows.flatMap(row => row.members.map(user => user.id)), member.id) } })} /><span className="min-w-0 break-words">{member.label}{!member.telegramBound && ' · Telegram не подключён'}</span></label>) : <p className="text-sm">Нет подходящих участников</p>}</div>)}
        {narrowedIds && <Button type="button" variant="ghost" onClick={() => editAudience(selector)}>Выбрать всех подходящих</Button>}
      </fieldset>}
      {!draft.intent && <Button type="button" variant="secondary" pending={pending} disabled={!catalog || !input.task.title.trim() || !input.task.deadline || Boolean(narrowedIds && !narrowedIds.length)} onClick={() => void act('preview')}>Проверить исполнителей</Button>}
      {preview && <div className="space-y-3" aria-live="polite"><h3 className="font-black">Будут назначены: {preview.totalRecipients}</h3>
        <ul className="divide-y divide-blue-100">{preview.rows.map(row => <li key={row.facultyId} className="py-3 text-sm"><strong>{row.facultyName} · {row.members.length}</strong>{!row.members.length && <p>Нет исполнителей — задача не создаётся</p>}</li>)}</ul>
        {preview.emptyFacultyIds.length > 0 && preview.totalRecipients > 0 && <label className="flex min-h-11 items-start gap-3 text-sm"><input type="checkbox" className="mt-1" disabled={pending || Boolean(draft.intent)} checked={confirmEmpty} onChange={e => setConfirmEmpty(e.target.checked)} />Создать задачи только для факультетов с исполнителями</label>}
        {!preview.totalRecipients && <InlineNotice>Нет одобренных исполнителей. Проверь допуски и выбранные роли.</InlineNotice>}
      </div>}
      {(draft.intent || preview) && <Button type="button" pending={pending} disabled={!draft.intent && (!preview!.totalRecipients || preview!.emptyFacultyIds.length > 0 && !confirmEmpty)} onClick={() => void act('create')}>{draft.intent ? 'Подтвердить тот же запрос' : 'Назначить задачи'}</Button>}
    </>}
    {draft.result && <div aria-live="polite" className="space-y-3"><h3 className="font-black">Поручение сохранено</h3>
      <ul className="divide-y divide-blue-100">{draft.result.rows.map(row => <li key={row.facultyId} className="py-3 text-sm"><strong>{catalog?.faculties.find(faculty => faculty.id === row.facultyId)?.name || row.facultyId}</strong><p>{row.taskId ? `Задача создана · исполнителей: ${row.recipients}` : 'Без исполнителей · задача не создавалась'}</p>{row.taskId && <p>Уведомления: в очереди {row.notification.queued}, отправлено {row.notification.sent}, повтор {row.notification.retry}, не доставлено {row.notification.failed}, без Telegram {row.notification.unbound}</p>}</li>)}</ul>
      <Button type="button" variant="secondary" pending={pending} onClick={() => void act('status')}>Обновить доставку</Button>
      <Button type="button" variant="ghost" disabled={pending} onClick={() => { if (!isCurrent()) return; persist(empty()); setPreview(null); setConfirmEmpty(false); setError(''); }}>Новое поручение</Button>
    </div>}
  </section>;
}
