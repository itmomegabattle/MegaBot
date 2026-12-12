import React, { useEffect, useRef, useState } from 'react';
import type { Task } from '../types';
import { readFormDraft, writeFormDraft, removeFormDraft } from '../formDrafts';
import { Button, DialogSheet, Field, InlineNotice } from './ui';
import { useVisibleRefresh } from '../useVisibleRefresh';

type Intent = { key: string; path: string; body: string };
type Form = { text: string; link: string; reason: string; comment: string; deadline: string; intent: Intent | null };
type Workflow = { taskVersion: number; mode: string; phase?: string; status?: string; allowedActions?: string[]; shared?: boolean; authorLabel?: string; criterion?: string; assignedAt?: string; resultRestricted?: boolean; submission?: { version: number; text?: string; link?: string; submittedByLabel: string; submittedAt: string };
  history?: { version: number; action: string; at: string; actorLabel: string; text?: string; link?: string; fromDeadline?: string; toDeadline?: string }[]; nextAfter?: string | null };
type Discussion = { taskVersion: number; messages: { id: string; text: string; at: string; actorLabel: string }[]; nextAfter: string | null };
const empty: Form = { text: '', link: '', reason: '', comment: '', deadline: '', intent: null };
const labels: Record<string, string> = { new: 'Назначена', in_progress: 'В работе', review: 'На проверке', completed: 'Принята', start: 'Начало работы', submit: 'Результат отправлен', accept: 'Результат принят', return: 'Возврат на доработку', deadline: 'Срок изменён' };
const time = (value: string) => new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' });
const safeLink = (value?: string) => { try { const url = new URL(value || ''); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; } };

export default function FacultyTaskCard({ actorId, task, reviewer = false, coreOverview = false, participants = [], onClose, onDenied, isCurrent = () => true }: {
  actorId: string; task: Pick<Task, 'id' | 'title' | 'description' | 'deadline'>; reviewer?: boolean; participants?: { id: string; name: string }[];
  onClose: () => void; onDenied: () => void; isCurrent?: () => boolean; coreOverview?: boolean;
}) {
  const [participant, setParticipant] = useState(participants[0]?.id || '');
  const scope = `${actorId}:${task.id}:${reviewer}:${participant}`;
  const owner = useRef(scope); owner.current = scope;
  const generation = useRef(0); const alive = useRef(false); const busy = useRef(false);
  const readSequence = useRef(0);
  const requests = useRef(new Set<AbortController>());
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [detailTask, setDetailTask] = useState<typeof task | null>(null);
  const [discussion, setDiscussion] = useState<Discussion | null>(null);
  const [form, setForm] = useState<Form>(empty);
  const [deadlineConfirmed, setDeadlineConfirmed] = useState(false);
  useEffect(() => { setDeadlineConfirmed(false); }, [workflow?.taskVersion]);
  const [loading, setLoading] = useState(true); const [pending, setPending] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [conflict, setConflict] = useState(false);
  const editing = useRef(false);
  editing.current = Boolean(form.intent || form.text || form.link || form.reason || form.comment || form.deadline || conflict);
  useVisibleRefresh(() => {
    if (alive.current && isCurrent() && workflow && !editing.current && !busy.current && !loading && !requests.current.size) void load(null, true);
  });
  const prefix = reviewer ? '/api/mf/tasks/' : '/api/faculty/tasks/';
  const base = `${prefix}${encodeURIComponent(task.id)}`;
  const context = `${reviewer}:${participant}`;
  const current = (epoch: number, identity = scope) => alive.current && generation.current === epoch && owner.current === identity && isCurrent();
  function persist(value: Form) { try { writeFormDraft(sessionStorage, { userId: actorId, kind: 'faculty-task-card', entityId: task.id, context, payload: value }); } catch { /* Browser storage can be unavailable. */ } }
  function forget() { try { removeFormDraft(sessionStorage, actorId, 'faculty-task-card', task.id, context); } catch { /* Keep access cleanup independent of storage. */ } }
  function deny() { setWorkflow(null); setDiscussion(null); setForm(empty); forget(); onDenied(); }
  async function json(path: string, init: RequestInit = {}) {
    const controller = new AbortController(); requests.current.add(controller);
    const timer = setTimeout(() => controller.abort(), 12_000);
    try { const response = await fetch(path, { ...init, cache: 'no-store', signal: controller.signal }); return { response, data: await response.json() }; }
    finally { clearTimeout(timer); requests.current.delete(controller); }
  }
  async function load(append: 'history' | 'discussion' | null = null, quiet = false) {
    const epoch = generation.current; const identity = scope;
    const sequence = ++readSequence.current;
    const valid = () => current(epoch, identity) && readSequence.current === sequence;
    if (!quiet) { setLoading(true); setError(''); }
    try {
      if (append === 'discussion' && !discussion?.nextAfter || append === 'history' && !workflow?.nextAfter) return;
      const suffix = reviewer ? `participantId=${encodeURIComponent(participant)}` : '';
      const path = append === 'discussion' ? `${base}/discussion?${suffix}&after=${discussion!.nextAfter}`
        : coreOverview ? (append === 'history' ? `${base}/history?after=${workflow!.nextAfter}` : base)
          : `${base}/workflow${append === 'history' ? `?after=${workflow!.nextAfter}` : ''}`;
      const result = await json(path);
      if (!valid()) return;
      if ([401, 403, 404].includes(result.response.status)) { deny(); return; }
      const restrictResult = coreOverview && result.data.workflow?.resultRestricted === true;
      if (quiet && (editing.current || busy.current) && !restrictResult) return;
      if (!result.response.ok) throw new Error(result.data.error || 'Не удалось открыть задачу.');
      if (coreOverview && !append) {
        if (!result.data.task || result.data.task.id !== task.id || !result.data.workflow) throw new Error('Не удалось проверить карточку задачи.');
        setDetailTask(result.data.task); result.data = result.data.workflow;
        if (!result.data.allowedActions?.includes('comment')) { setForm(empty); forget(); setDiscussion(null); }
      }
      if (append === 'discussion') setDiscussion(old => ({ ...result.data, messages: [...(old?.messages || []), ...result.data.messages] }));
      else {
        if (!Number.isSafeInteger(result.data.taskVersion) || !['legacy', 'review'].includes(result.data.mode) || result.data.mode === 'review' && !Array.isArray(result.data.history)) throw new Error('Не удалось проверить данные задачи.');
        setWorkflow(old => {
          const fresh = result.data;
          // Task CAS does not version access: always apply the current safe DTO.
          const keepHistory = quiet && old?.taskVersion === fresh.taskVersion && old.resultRestricted === fresh.resultRestricted
            && JSON.stringify(old.allowedActions) === JSON.stringify(fresh.allowedActions)
            && JSON.stringify(old.history?.slice(0, fresh.history?.length)) === JSON.stringify(fresh.history);
          return keepHistory ? { ...fresh, history: old.history, nextAfter: old.nextAfter }
            : append === 'history' ? { ...fresh, history: [...(old?.history || []), ...fresh.history] } : fresh;
        });
        if (!append && (!coreOverview || result.data.allowedActions?.includes('comment')) && (!reviewer || participant)) {
          const thread = await json(`${base}/discussion?${suffix}`);
          if (!valid()) return;
          if ([401, 403, 404].includes(thread.response.status)) { deny(); return; }
          if (quiet && (editing.current || busy.current)) return;
          if (!thread.response.ok || !Array.isArray(thread.data.messages)) throw new Error(thread.data.error || 'Не удалось загрузить обсуждение.');
          setDiscussion(old => quiet && old?.taskVersion === thread.data.taskVersion
            && JSON.stringify(old.messages.slice(0, thread.data.messages.length)) === JSON.stringify(thread.data.messages)
            ? { ...thread.data, messages: old.messages, nextAfter: old.nextAfter } : thread.data);
        }
      }
    } catch (failure) { if (valid() && !quiet) setError(failure instanceof Error ? failure.message : 'Проверь соединение и повтори загрузку.'); }
    finally { if (valid() && !quiet) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true; generation.current++; setWorkflow(null); setDetailTask(null); setDiscussion(null); setNotice(''); setConflict(false);
    let saved: Form = empty;
    try {
      const stored = readFormDraft<Form>(sessionStorage, actorId, 'faculty-task-card', task.id, context)?.payload;
      if (stored && ['text', 'link', 'reason', 'comment'].every(key => typeof stored[key as 'text'] === 'string')) {
        const intent = stored.intent;
        saved = { ...stored, deadline: typeof stored.deadline === 'string' ? stored.deadline : '', intent: intent && typeof intent.key === 'string' && typeof intent.body === 'string'
          && [base + '/action', base + '/review', base + '/comment', ...(reviewer ? [base + '/deadline'] : [])].includes(intent.path) ? intent : null };
      }
    } catch { /* Storage is optional. */ }
    setForm(saved); setDeadlineConfirmed(false); void load();
    return () => { alive.current = false; generation.current++; requests.current.forEach(request => request.abort()); requests.current.clear(); };
  }, [scope]);
  function edit(field: keyof Omit<Form, 'intent'>, value: string) { editing.current = true; const updated = { ...form, [field]: value }; setForm(updated); persist(updated); }
  async function mutate(action: 'start' | 'submit' | 'accept' | 'return' | 'comment' | 'deadline') {
    if ((!workflow && !form.intent) || busy.current || !isCurrent()) return;
    const epoch = generation.current; const identity = scope;
    readSequence.current++; setLoading(false);
    const body = form.intent ? null : action === 'comment' ? { expectedVersion: workflow!.taskVersion, text: form.comment, ...(reviewer ? { participantId: participant } : {}) }
      : { action, expectedVersion: workflow!.taskVersion, ...(action === 'deadline' ? { deadline: form.deadline } : {}), ...(action === 'submit' ? { text: form.text, ...(form.link ? { link: form.link } : {}) } : {}),
        ...(['accept', 'return'].includes(action) ? { expectedSubmissionVersion: workflow!.submission?.version } : {}), ...(action === 'return' ? { reason: form.reason } : {}) };
    const intent = form.intent || { key: crypto.randomUUID(), path: `${base}/${action === 'comment' ? 'comment' : action === 'deadline' ? 'deadline' : reviewer ? 'review' : 'action'}`, body: JSON.stringify(body) };
    const locked = { ...form, intent }; setForm(locked); persist(locked);
    busy.current = true; setPending(true); setError(''); setNotice('');
    try {
      const result = await json(intent.path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': intent.key }, body: intent.body });
      if (!current(epoch, identity)) return;
      if ([401, 403, 404].includes(result.response.status)) { deny(); return; }
      if (result.response.status === 409) { setConflict(true); setError('Задача изменилась. Обнови карточку и проверь введённый текст.'); return; }
      if (!result.response.ok) {
        if ([400, 404, 422, 429].includes(result.response.status)) { const unlocked = { ...form, intent: null }; setForm(unlocked); persist(unlocked); }
        throw new Error(result.data.error || 'Не удалось подтвердить сохранение. Повтор безопасен.');
      }
      if (result.data.success !== true) throw new Error('Сохранение не подтверждено. Повтори запрос с тем же ключом.');
      const savedAction = intent.path.endsWith('/comment') ? 'comment' : JSON.parse(intent.body).action;
      if (savedAction === 'deadline' && (result.data.taskId !== task.id || result.data.version !== JSON.parse(intent.body).expectedVersion + 1 || typeof result.data.notificationQueued !== 'boolean')) throw new Error('Срок не подтверждён. Повтори запрос с тем же ключом.');
      const cleared = { ...form, intent: null,
        ...(savedAction === 'comment' ? { comment: '' } : savedAction === 'submit' ? { text: '', link: '' } : savedAction === 'return' ? { reason: '' } : savedAction === 'deadline' ? { deadline: '' } : {}) };
      setForm(cleared); if (cleared.text || cleared.link || cleared.reason || cleared.comment || cleared.deadline) persist(cleared); else forget(); setConflict(false); setDeadlineConfirmed(false);
      setNotice(savedAction === 'deadline' ? 'Новый срок сохранён. Статус доставки уведомлений учитывается отдельно.' : savedAction === 'comment' ? 'Комментарий сохранён.' : savedAction === 'submit' ? 'Результат отправлен на проверку.' : savedAction === 'accept' ? 'Результат принят.' : savedAction === 'return' ? 'Задача возвращена на доработку.' : 'Работа начата.');
      await load();
    } catch (failure) { if (current(epoch, identity)) setError(failure instanceof Error ? failure.message : 'Не удалось подтвердить сохранение. Повтори запрос: ключ сохранён.'); }
    finally { busy.current = false; if (current(epoch, identity)) setPending(false); }
  }
  const locked = pending || Boolean(form.intent);
  const backAction = useRef({ locked, onClose, isCurrent }); backAction.current = { locked, onClose, isCurrent };
  useEffect(() => {
    const webApp = (window as any).Telegram?.WebApp;
    if (typeof webApp?.isVersionAtLeast === 'function' && !webApp.isVersionAtLeast('6.1')) return;
    const back = webApp?.BackButton;
    if (!back?.onClick || !back?.offClick || !back?.show || !back?.hide) return;
    const goBack = () => { const current = backAction.current; if (alive.current && !current.locked && current.isCurrent()) current.onClose(); };
    back.show(); back.onClick(goBack);
    return () => { back.offClick(goBack); back.hide(); };
  }, []);
  const viewTask = detailTask || task;
  return <DialogSheet titleId="faculty-task-title" onClose={onClose} closeDisabled={locked}>
    <div className="space-y-5 p-1 sm:p-2">
      <div className="flex min-w-0 flex-col-reverse items-start justify-between gap-3 sm:flex-row"><h2 id="faculty-task-title" className="min-w-0 break-words text-xl font-black">{viewTask.title}</h2><Button className="shrink-0 self-end sm:self-start" fullWidth={false} variant="secondary" disabled={locked} onClick={onClose}>Закрыть</Button></div>
      <p className="whitespace-pre-wrap break-words">{viewTask.description || 'Описание не добавлено.'}</p>
      <p className="text-sm font-semibold">Срок: {viewTask.deadline || 'Не указан'} · МСК</p>
      {loading && <p role="status">Загружаем карточку…</p>}
      {error && <InlineNotice variant="error">{error}</InlineNotice>}{notice && <InlineNotice variant="success">{notice}</InlineNotice>}
      {conflict ? <Button onClick={() => { const unlocked = { ...form, intent: null }; setForm(unlocked); persist(unlocked); setConflict(false); void load(); }}>Обновить карточку</Button>
        : form.intent && !pending ? <Button onClick={() => void mutate('start')}>Повторить сохранение</Button> : error && <Button variant="secondary" onClick={() => void load()}>Повторить загрузку</Button>}
      {workflow && <>
        {workflow.authorLabel && <p className="text-sm">Автор / проверяющий: {workflow.authorLabel}</p>}
        {workflow.assignedAt && <p className="text-sm">Назначено: {time(workflow.assignedAt)} МСК</p>}
        {workflow.criterion && <p className="whitespace-pre-wrap break-words">Критерий готовности: {workflow.criterion}</p>}
        <p className="text-lg font-bold">{workflow.mode === 'legacy' ? 'Задача прежнего формата' : workflow.status === 'cancelled' ? 'Отменена' : labels[workflow.phase!] || 'Статус уточняется'}</p>
        {workflow.mode === 'legacy' ? <InlineNotice>Старое общее завершение сохранено. Действия доступны в боте; личные комментарии других исполнителей здесь не показываются.</InlineNotice> : <>
          <InlineNotice>Задача общая для назначенных исполнителей этого факультета. Отправленный результат и принятие относятся ко всем.</InlineNotice>
          {workflow.resultRestricted && <InlineNotice>Текст результата и причины возврата доступны автору задачи и администратору. Здесь видна история статусов.</InlineNotice>}
          {reviewer && workflow.allowedActions?.includes('deadline') && <details><summary className="flex min-h-11 cursor-pointer items-center font-bold">Изменить срок</summary><form className="space-y-3 pt-3" onSubmit={event => { event.preventDefault(); if (deadlineConfirmed) void mutate('deadline'); }}><Field label="Новый срок · до конца дня МСК"><input className="min-h-11 w-full rounded-xl border bg-[var(--mega-surface)] p-3 text-base" type="date" required disabled={locked} value={form.deadline} onChange={event => { edit('deadline', event.target.value); setDeadlineConfirmed(false); }} /></Field><label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" required disabled={locked || !form.deadline} checked={deadlineConfirmed} onChange={event => setDeadlineConfirmed(event.target.checked)} />Подтверждаю перенос: {viewTask.deadline || 'Без срока'} → {form.deadline || 'выбери дату'}. Исполнители увидят актуальную дату в карточке.</label><Button type="submit" variant="secondary" disabled={locked || !deadlineConfirmed} pending={pending}>Сохранить новый срок</Button></form></details>}
          {workflow.submission && <section className="space-y-2" aria-label="Последний результат"><h3 className="font-bold">Последний результат</h3><p className="whitespace-pre-wrap break-words">{workflow.submission.text}</p>{safeLink(workflow.submission.link) && <a className="font-bold underline" href={safeLink(workflow.submission.link)} target="_blank" rel="noopener noreferrer">Открыть ссылку результата</a>}<p className="text-sm">{workflow.submission.submittedByLabel} · {time(workflow.submission.submittedAt)} МСК</p></section>}
          {workflow.allowedActions?.includes('start') && <Button pending={pending} disabled={locked} onClick={() => void mutate('start')}>Начать работу</Button>}
          {workflow.allowedActions?.includes('submit') && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void mutate('submit'); }}><Field label="Что сделано"><textarea className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" rows={4} required maxLength={4000} disabled={locked} value={form.text} onChange={event => edit('text', event.target.value)} /></Field><Field label="Ссылка на результат (необязательно)"><input className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" type="url" maxLength={2048} disabled={locked} value={form.link} onChange={event => edit('link', event.target.value)} /></Field><Button type="submit" pending={pending} disabled={locked}>Отправить на проверку</Button></form>}
          {workflow.allowedActions?.includes('accept') && <section className="space-y-3" aria-label="Проверка результата"><Button disabled={locked} pending={pending} onClick={() => void mutate('accept')}>Принять результат</Button><form className="space-y-3" onSubmit={event => { event.preventDefault(); void mutate('return'); }}><Field label="Что нужно доработать"><textarea className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" rows={3} required maxLength={1000} disabled={locked} value={form.reason} onChange={event => edit('reason', event.target.value)} /></Field><Button type="submit" variant="secondary" disabled={locked} pending={pending}>Вернуть на доработку</Button></form></section>}
          <section className="space-y-3" aria-label="История задачи"><h3 className="font-bold">История</h3><ol className="space-y-3">{workflow.history?.map(event => <li key={event.version} className="border-b border-slate-200 pb-3"><p className="font-semibold">{labels[event.action]} · {event.actorLabel}</p><p className="text-sm text-[var(--mega-muted)]">{time(event.at)} МСК</p>{event.action === 'deadline' && <p>Срок: {event.fromDeadline || 'Без срока'} → {event.toDeadline} · МСК</p>}{event.text && <p className="whitespace-pre-wrap break-words">{event.text}</p>}{safeLink(event.link) && <a className="underline" href={safeLink(event.link)} target="_blank" rel="noopener noreferrer">Ссылка этой сдачи</a>}</li>)}</ol>{workflow.nextAfter && <Button variant="secondary" disabled={loading} onClick={() => void load('history')}>Ещё события</Button>}</section>
          {workflow.allowedActions?.includes('comment') && <section className="space-y-3" aria-label="Личное обсуждение"><h3 className="font-bold">Обсуждение с организатором</h3><p className="text-sm text-[var(--mega-muted)]">Переписка видна только исполнителю, автору задачи и администратору.</p>{reviewer && <Field label="Исполнитель"><select className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" value={participant} disabled={locked} onChange={event => setParticipant(event.target.value)}>{participants.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></Field>}
            {discussion?.messages.map(message => <div key={message.id} className="border-b border-slate-200 pb-3"><p className="text-sm font-semibold">{message.actorLabel} · {time(message.at)} МСК</p><p className="whitespace-pre-wrap break-words">{message.text}</p></div>)}{discussion?.messages.length === 0 && <p className="text-sm">Комментариев пока нет.</p>}{discussion?.nextAfter && <Button variant="secondary" disabled={loading} onClick={() => void load('discussion')}>Ещё комментарии</Button>}
            {workflow.allowedActions?.includes('comment') && (!reviewer || participant) && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void mutate('comment'); }}><Field label="Комментарий"><textarea className="w-full rounded-xl border bg-[var(--mega-surface)] p-3" rows={3} required maxLength={2000} disabled={locked} value={form.comment} onChange={event => edit('comment', event.target.value)} /></Field><Button type="submit" disabled={locked} pending={pending}>Отправить комментарий</Button></form>}
          </section>}
        </>}
      </>}
    </div>
  </DialogSheet>;
}
