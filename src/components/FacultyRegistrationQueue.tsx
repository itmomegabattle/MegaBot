import React, { useEffect, useRef, useState } from 'react';
import type { facultyRegistrationQueue } from '../facultyRegistrationQueue';
import { Button, Field, InlineNotice } from './ui';

type Queue = ReturnType<typeof facultyRegistrationQueue>;
type Application = Queue['applications'][number];
type Intent = { id: string; key: string; body: { expectedVersion: number; decision: 'approve' | 'reject'; reason?: string } };
const notificationLabels: Record<string, string> = {
  planned: 'Уведомление в очереди', sending: 'Уведомление отправляется', retry: 'Уведомление ожидает повторной отправки', sent: 'Уведомление отправлено',
  failed: 'Не удалось отправить уведомление', unknown: 'Доставка не подтверждена — проверь журнал отправок', cancelled: 'Уведомление отменено', expired: 'Срок уведомления истёк', not_recorded: 'Статус уведомления недоступен',
};

export default function FacultyRegistrationQueue({ actorId, inputClass, onRefresh }: { actorId: string; inputClass: string; onRefresh: () => unknown }) {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [status, setStatus] = useState('pending');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [denied, setDenied] = useState(false);
  const [selected, setSelected] = useState<{ application: Application; decision: 'approve' | 'reject' } | null>(null);
  const [reason, setReason] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const intent = useRef<Intent | null>(null);
  const requests = useRef(new Set<AbortController>());
  const alive = useRef(false);
  const actor = useRef(actorId);
  actor.current = actorId;
  const epoch = useRef(0);
  const listRequest = useRef<AbortController | null>(null);
  const decisionBusy = useRef(false);
  const appliedQuery = useRef({ status: 'pending', search: '' });

  async function request(path: string, init: RequestInit, controller: AbortController) {
    requests.current.add(controller);
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(path, { ...init, signal: controller.signal, cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      return { response, body };
    } finally { window.clearTimeout(timeout); requests.current.delete(controller); }
  }
  const current = (id: string, generation: number) => alive.current && actor.current === id && epoch.current === generation;
  function deny() {
    setDenied(true); setQueue(null); setSelected(null); setSearch(''); setReason(''); setNotice('');
    appliedQuery.current = { status: 'pending', search: '' }; intent.current = null; setUncertain(false);
  }
  async function load(query = appliedQuery.current, cursor?: string) {
    if (decisionBusy.current || intent.current) return;
    const id = actorId;
    const generation = epoch.current;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    appliedQuery.current = query;
    setLoading(true); setError(''); setSelected(null);
    if (!cursor) setQueue(null);
    try {
      const params = new URLSearchParams({ status: query.status, search: query.search, limit: '20', ...(cursor ? { cursor } : {}) });
      const { response, body } = await request(`/api/mf/registrations?${params}`, {}, controller);
      if (!current(id, generation) || controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) { deny(); throw new Error('Доступ к заявкам закрыт. Открой приложение заново.'); }
      if (!response.ok) throw new Error(body.error || 'Не удалось загрузить заявки. Попробуй ещё раз.');
      if (!Array.isArray(body.applications) || typeof body.initialized !== 'boolean' || !Number.isInteger(body.total)) throw new Error('Не удалось прочитать список. Обнови заявки.');
      appliedQuery.current = query;
      setQueue(previous => cursor && previous ? { ...body, applications: [...previous.applications, ...body.applications.filter((item: Application) => !previous.applications.some(old => old.id === item.id))] } : body);
    } catch (failure) {
      if (current(id, generation) && listRequest.current === controller) setError(failure instanceof Error && failure.name !== 'AbortError' ? failure.message : 'Сервер не ответил. Повтори загрузку.');
    } finally { if (current(id, generation) && listRequest.current === controller) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true; actor.current = actorId; epoch.current++;
    setQueue(null); setSelected(null); setError(''); setNotice(''); setDenied(false); setUncertain(false); setSaving(false);
    intent.current = null; decisionBusy.current = false; appliedQuery.current = { status: 'pending', search: '' }; setStatus('pending'); setSearch('');
    void load({ status: 'pending', search: '' });
    return () => { alive.current = false; epoch.current++; for (const controller of requests.current) controller.abort(); };
  }, [actorId]);

  async function decide() {
    if (decisionBusy.current || denied) return;
    if (!intent.current) {
      if (!selected) return;
      if (selected.decision === 'reject' && !reason.trim()) { setError('Укажи причину отказа: участник увидит её в боте.'); return; }
      intent.current = { id: selected.application.id, key: crypto.randomUUID(), body: {
        expectedVersion: selected.application.version, decision: selected.decision,
        ...(selected.decision === 'reject' ? { reason: reason.trim() } : {}),
      } };
    }
    const pending = intent.current;
    const id = actorId;
    const generation = epoch.current;
    const controller = new AbortController();
    decisionBusy.current = true; setSaving(true); setError(''); setNotice('');
    try {
      const { response, body } = await request(`/api/mf/registrations/${encodeURIComponent(pending.id)}/decision`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending.key }, body: JSON.stringify(pending.body),
      }, controller);
      if (!current(id, generation)) return;
      if (controller.signal.aborted) throw new DOMException('Request aborted', 'AbortError');
      if (response.status === 401 || response.status === 403) { deny(); throw new Error('Доступ к решениям закрыт. Открой приложение заново.'); }
      if (!response.ok) {
        if (response.status < 500) { intent.current = null; setUncertain(false); setSelected(null); }
        throw new Error(response.status === 409 ? 'Заявка изменилась или уже обработана. Обнови список перед новым решением.' : body.error || 'Не удалось сохранить решение. Повтори попытку.');
      }
      if (body.success !== true || !['approved', 'rejected'].includes(body.status)) throw new Error('Ответ не подтверждён. Повтори решение тем же запросом.');
      intent.current = null; setUncertain(false); setSelected(null); setReason('');
      setNotice('Решение сохранено. Уведомление поставлено в очередь; его статус появится в обработанной заявке.');
      decisionBusy.current = false;
      await load();
      if (current(id, generation)) void Promise.resolve().then(() => { if (current(id, generation)) return onRefresh(); }).catch(() => {});
    } catch (failure) {
      if (current(id, generation)) { setUncertain(Boolean(intent.current)); setError(failure instanceof Error && failure.name !== 'AbortError' ? failure.message : 'Ответ не получен. Повтори решение — оно не создаст дубль.'); }
    } finally { if (current(id, generation)) { decisionBusy.current = false; setSaving(false); } }
  }
  const locked = loading || saving || uncertain || denied;
  return <section aria-labelledby="faculty-registration-heading" className="rounded-3xl border border-blue-100 bg-white p-4 shadow-sm">
    <h2 id="faculty-registration-heading" className="text-lg font-black">Заявки от факультетов</h2>
    <p className="mt-1 text-sm font-semibold text-slate-500">Проверь ФИО, факультет и роль. Одобрение откроет только факультетские задачи.</p>
    <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); setNotice(''); void load({ status, search: search.trim() }); }}>
      <Field label="Состояние заявки"><select className={inputClass} value={status} disabled={locked} onChange={event => setStatus(event.target.value)}>
        <option value="pending">Ожидают проверки</option><option value="approved">Одобрены</option><option value="rejected">Отклонены</option>
      </select></Field>
      <Field label="Имя, Telegram или факультет"><input className={inputClass} value={search} maxLength={160} disabled={locked} onChange={event => setSearch(event.target.value)} /></Field>
      <Button type="submit" variant="secondary" disabled={locked}>Применить фильтры</Button>
      <Button type="button" variant="secondary" disabled={locked} onClick={() => void load()}>Обновить заявки</Button>
    </form>
    <div className="mt-4 space-y-3" aria-busy={loading || saving}>
      {error && <InlineNotice variant="error" focusOnMount>{error}</InlineNotice>}
      {notice && <InlineNotice variant="success">{notice}</InlineNotice>}
      {uncertain && <Button type="button" pending={saving} onClick={() => void decide()}>Повторить решение</Button>}
      {loading && <p role="status" className="text-sm font-semibold text-slate-500">Загружаем заявки…</p>}
      {queue && !queue.initialized && <p className="text-sm font-semibold text-slate-600">Регистрация ещё не включена. Сначала нужно подготовить каталог и перенос данных.</p>}
      {queue?.initialized && <p className="text-sm font-semibold text-slate-500">Найдено: {queue.total}. Показано: {queue.applications.length}.</p>}
      {queue?.initialized && !queue.applications.length && <p className="text-sm font-semibold text-slate-600">Заявок в этом списке пока нет. Попробуй другое состояние или убери поиск.</p>}
      <ul className="divide-y divide-blue-100">
        {queue?.applications.map(application => <li key={application.id} className="space-y-3 py-4 first:pt-1">
          <div className="min-w-0 break-words"><h3 className="font-black">{application.realName}</h3>{application.username && <p className="text-sm font-bold text-[#0069E0]">{application.username}</p>}</div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-slate-500">Факультет</dt><dd className="break-words font-bold">{application.faculty.name}</dd></div>
            <div><dt className="text-slate-500">Роль</dt><dd className="break-words font-bold">{application.role.label}{!application.role.active && ' · в архиве'}</dd></div></dl>
          {application.decision && <><p className="text-sm font-bold">{application.status === 'approved' ? 'Одобрена' : 'Отклонена'}</p>
            {application.decision.reason && <p className="break-words text-sm">Причина: {application.decision.reason}</p>}
            <p className="text-sm font-semibold text-slate-500">{notificationLabels[application.decision.notificationStatus] || notificationLabels.not_recorded}</p></>}
          {application.status === 'pending' && <>
            {selected?.application.id !== application.id && <div className="flex flex-wrap gap-2">
              <Button type="button" fullWidth={false} size="compact" disabled={locked || !application.role.active} onClick={() => { setSelected({ application, decision: 'approve' }); setError(''); setReason(''); }}>Одобрить</Button>
              <Button type="button" fullWidth={false} size="compact" variant="secondary" disabled={locked} onClick={() => { setSelected({ application, decision: 'reject' }); setError(''); setReason(''); }}>Отказать с причиной</Button>
            </div>}
            {selected?.application.id === application.id && <div className="space-y-3">
              {selected.decision === 'reject' ? <Field label="Причина отказа — увидит участник"><textarea className={inputClass} rows={3} maxLength={1000} value={reason} disabled={saving || uncertain} autoFocus onChange={event => setReason(event.target.value)} /></Field>
                : <p className="text-sm font-semibold">Открыть участнику задачи факультета «{application.faculty.name}» с ролью «{application.role.label}»?</p>}
              <div className="flex flex-wrap gap-2"><Button type="button" fullWidth={false} size="compact" variant={selected.decision === 'reject' ? 'danger' : 'primary'} pending={saving} disabled={uncertain || loading} onClick={() => void decide()}>{selected.decision === 'approve' ? 'Подтвердить одобрение' : 'Отправить отказ'}</Button>
                <Button type="button" fullWidth={false} size="compact" variant="secondary" disabled={saving || uncertain} onClick={() => { setSelected(null); setError(''); }}>Отмена</Button></div>
            </div>}
          </>}
        </li>)}
      </ul>
      {queue?.nextCursor && <Button type="button" variant="secondary" disabled={locked} onClick={() => void load(appliedQuery.current, queue.nextCursor!)}>Показать ещё заявки</Button>}
    </div>
  </section>;
}
