import React, { useEffect, useRef, useState } from 'react';
import { Button, Field } from './ui';

type Role = { id: string; label: string; active: boolean };
type Entry = { id: string; version: number; status: string; faculty: { id: string; name: string }; role: Role;
  user: { id: string; realName: string; username: string; facultyId: string; competencies: string[]; primaryCompetency: string; active: boolean } | null;
  currentRoleIds: string[]; decision?: { reason: string; notificationStatus: string } };
type Page = { initialized: boolean; total: number; requests: Entry[]; nextOffset: number | null };
const labels: Record<string, string> = { pending: 'На рассмотрении', approved: 'Одобрены', rejected: 'Отклонены', cancelled: 'Отменены' };
const notifications: Record<string, string> = { planned: 'Уведомление в очереди', sending: 'Уведомление отправляется', retry: 'Уведомление ожидает повтора', sent: 'Уведомление отправлено', failed: 'Не удалось отправить уведомление', unknown: 'Доставка не подтверждена', cancelled: 'Уведомление отменено', expired: 'Срок уведомления истёк' };

export default function FacultyAccessQueue({ actorId, inputClass, onRefresh, faculties }: { actorId: string; inputClass: string; onRefresh: () => unknown; faculties: { id: string; name: string }[] }) {
  const [page, setPage] = useState<Page | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [status, setStatus] = useState('pending');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false);
  const [selected, setSelected] = useState<{ entry: Entry; decision: 'approve' | 'reject' } | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const actor = useRef(actorId); actor.current = actorId;
  const owner = useRef('');
  const epoch = useRef(0);
  const query = useRef({ status: 'pending', offset: 0 });
  const list = useRef<AbortController | null>(null);
  const requests = useRef(new Set<AbortController>());
  const busy = useRef(false);
  const intent = useRef<{ id: string; key: string; body: string } | null>(null);
  const current = (id: string, generation: number) => actor.current === id && epoch.current === generation;
  async function request(url: string, init: RequestInit, controller: AbortController) {
    requests.current.add(controller);
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(url, { ...init, cache: 'no-store', signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      return { response, data };
    } finally { clearTimeout(timer); requests.current.delete(controller); }
  }
  function deny() {
    setDenied(true); setPage(null); setRoles([]); setSelected(null); setChosen([]); setReason(''); setNotice(''); intent.current = null; setUncertain(false);
  }
  async function load(next = query.current) {
    if (busy.current || intent.current) return false;
    const id = actorId, generation = epoch.current;
    list.current?.abort();
    const controller = new AbortController(); list.current = controller;
    const valid = () => current(id, generation) && list.current === controller && !controller.signal.aborted;
    query.current = next; setStatus(next.status); setOffset(next.offset);
    setPage(null); setRoles([]); setSelected(null); setChosen([]); setReason(''); setLoading(true); setError('');
    try {
      const [queue, catalog] = await Promise.all([
        request(`/api/mf/access-changes?${new URLSearchParams({ status: next.status, offset: String(next.offset) })}`, {}, controller),
        request('/api/mf/roles', {}, controller),
      ]);
      if (!valid()) return false;
      if ([queue.response.status, catalog.response.status].some(status => status === 401 || status === 403)) { deny(); setError('Доступ к запросам закрыт. Открой приложение заново.'); return false; }
      if (!queue.response.ok || !catalog.response.ok) throw new Error('load');
      const body = queue.data;
      if (!Array.isArray(body.requests) || body.requests.length > 20 || typeof body.initialized !== 'boolean' || !Number.isSafeInteger(body.total) || body.total < 0
        || !(body.nextOffset === null || (Number.isSafeInteger(body.nextOffset) && body.nextOffset > next.offset))
        || !Array.isArray(catalog.data.roles) || catalog.data.roles.some((role: Role) => !role || typeof role.id !== 'string' || typeof role.label !== 'string' || typeof role.active !== 'boolean')) throw new Error('format');
      for (const item of body.requests) {
        if (!item || typeof item.id !== 'string' || !Number.isSafeInteger(item.version) || item.version < 1 || !Object.hasOwn(labels, item.status)
          || typeof item.faculty?.id !== 'string' || typeof item.faculty?.name !== 'string' || typeof item.role?.id !== 'string' || typeof item.role?.label !== 'string' || typeof item.role?.active !== 'boolean'
          || !Array.isArray(item.currentRoleIds) || item.currentRoleIds.some((id: unknown) => typeof id !== 'string')
          || (item.user !== null && (!item.user || ['id', 'realName', 'username', 'facultyId', 'primaryCompetency'].some(field => typeof item.user[field] !== 'string') || typeof item.user.active !== 'boolean' || !Array.isArray(item.user.competencies) || item.user.competencies.some((role: unknown) => typeof role !== 'string')))
          || (item.decision !== undefined && (typeof item.decision?.reason !== 'string' || typeof item.decision?.notificationStatus !== 'string'))) throw new Error('format');
      }
      setPage(body); setRoles(catalog.data.roles); return true;
    } catch { if (current(id, generation) && list.current === controller) setError('Не удалось загрузить запросы. Проверь соединение и обнови список.'); return false; }
    finally { controller.abort(); if (current(id, generation) && list.current === controller) setLoading(false); }
  }
  useEffect(() => {
    epoch.current++; owner.current = actorId; busy.current = false; intent.current = null;
    setDenied(false); setUncertain(false); setSaving(false); setNotice(''); setPage(null); setSelected(null); setRoles([]); setChosen([]); setReason('');
    void load({ status: 'pending', offset: 0 });
    return () => { epoch.current++; list.current?.abort(); for (const controller of requests.current) controller.abort(); };
  }, [actorId]);
  async function decide() {
    if (busy.current || denied) return;
    if (!intent.current) {
      if (!selected) return;
      if (selected.decision === 'reject' && !reason.trim()) { setError('Укажи причину отказа — участник увидит её в боте.'); return; }
      intent.current = { id: selected.entry.id, key: crypto.randomUUID(), body: JSON.stringify({ expectedVersion: selected.entry.version, decision: selected.decision,
        ...(selected.decision === 'approve' ? { roleIds: [...chosen] } : { reason: reason.trim() }) }) };
    }
    const pending = intent.current, id = actorId, generation = epoch.current;
    const controller = new AbortController(); busy.current = true; setSaving(true); setError(''); setNotice('');
    try {
      const { response, data } = await request(`/api/mf/access-changes/${encodeURIComponent(pending.id)}/decision`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending.key }, body: pending.body,
      }, controller);
      if (!current(id, generation)) return;
      if (controller.signal.aborted) throw new Error('timeout');
      if (response.status === 401 || response.status === 403) { deny(); setError('Доступ к решениям закрыт. Открой приложение заново.'); return; }
      if (response.status === 409) { intent.current = null; setSelected(null); setChosen([]); setReason(''); setPage(null); setUncertain(false); setError('Запрос или доступ изменились. Обнови список перед новым решением.'); return; }
      if (response.status === 400 || response.status === 422) { intent.current = null; setUncertain(false); setError(typeof data.error === 'string' ? data.error : 'Проверь роли и причину решения.'); return; }
      if (!response.ok || data.success !== true || !['approved', 'rejected'].includes(data.status)) throw new Error('unconfirmed');
      intent.current = null; setUncertain(false); setSelected(null); setChosen([]); setReason(''); setNotice('Решение сохранено. Статус уведомления показан в обработанном запросе.');
      busy.current = false;
      if (await load() && current(id, generation)) void Promise.resolve().then(() => { if (current(id, generation)) return onRefresh(); }).catch(() => {});
    } catch { if (current(id, generation)) { setUncertain(Boolean(intent.current)); setError('Ответ не подтверждён. Повтори то же решение — оно не создаст дубль.'); } }
    finally { if (current(id, generation)) { busy.current = false; setSaving(false); } }
  }
  const locked = loading || saving || uncertain || denied;
  const visible = owner.current === actorId;
  return <section aria-labelledby="faculty-access-queue-title" className="space-y-4 rounded-3xl border bg-white p-4">
    <h2 id="faculty-access-queue-title" className="text-lg font-bold" style={{ fontFamily: 'inherit' }}>Запросы изменения доступа</h2>
    <p className="text-sm text-[var(--mega-muted)]">Сравни действующие данные с запросом. Одобрение изменит факультет и роли, завершит прежние сессии участника.</p>
    {visible && <>
      <Field label="Состояние запроса"><select className={inputClass} value={status} disabled={locked} onChange={event => { setNotice(''); void load({ status: event.target.value, offset: 0 }); }}>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Button variant="secondary" disabled={locked} onClick={() => void load()}>Обновить запросы доступа</Button>
      {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      {uncertain && <Button pending={saving} onClick={() => void decide()}>Повторить решение доступа</Button>}
      {loading && <p role="status">Загружаем запросы…</p>}
      {page && !page.initialized && <p>Запросы ещё не включены.</p>}
      {page?.initialized && <p className="text-sm text-[var(--mega-muted)]">Всего: {page.total}. На странице: {page.requests.length}.</p>}
      {page?.initialized && !page.requests.length && <p>В этом списке пока нет запросов.</p>}
      <ul className="divide-y">{page?.requests.map(item => <li key={item.id} className="space-y-3 py-4">
        <h3 className="break-words font-bold" style={{ fontFamily: 'inherit' }}>{item.user?.realName || 'Участник недоступен'}</h3>
        {item.user && <p className="break-words text-sm">Сейчас: {faculties.find(faculty => faculty.id === item.user!.facultyId)?.name || 'Факультет не указан'} · {item.user.primaryCompetency || 'Роль не указана'}{!item.user.active && ' · доступ отключён'}. Дополнительные роли: {item.user.competencies.filter(role => role !== item.user!.primaryCompetency).join(', ') || 'нет'}.</p>}
        <p className="break-words"><span className="font-bold">Запрошено: </span>{item.faculty.name} · {item.role.label}{!item.role.active && ' · роль в архиве'}</p>
        {item.decision && <><p className="whitespace-pre-wrap break-words">{item.decision.reason}</p><p className="text-sm text-[var(--mega-muted)]">{notifications[item.decision.notificationStatus] || 'Статус уведомления недоступен'}</p></>}
        {item.status === 'pending' && selected?.entry.id !== item.id && <div className="flex flex-wrap gap-2">
          <Button fullWidth={false} disabled={locked || !item.user?.active || !item.role.active || !roles.some(role => role.id === item.role.id && role.active)} onClick={() => { setSelected({ entry: item, decision: 'approve' }); setChosen([...new Set([...item.currentRoleIds, item.role.id])]); setReason(''); setError(''); }}>Одобрить изменение</Button>
          <Button fullWidth={false} variant="secondary" disabled={locked || !item.user} onClick={() => { setSelected({ entry: item, decision: 'reject' }); setChosen([]); setReason(''); setError(''); }}>Отказать в изменении</Button>
        </div>}
        {selected?.entry.id === item.id && <div className="space-y-3">
          {selected.decision === 'approve' ? <fieldset disabled={saving || uncertain} className="space-y-2"><legend className="font-bold">Полный набор ролей после одобрения</legend><p className="text-sm">Основная роль: {item.role.label}. Отметь дополнительные роли, которые должны действовать после изменения.</p>
            {roles.filter(role => role.active || item.currentRoleIds.includes(role.id) || role.id === item.role.id).map(role => <label key={role.id} className="flex min-h-11 items-center gap-3 break-words"><input type="checkbox" aria-label={role.label} checked={chosen.includes(role.id)} disabled={role.id === item.role.id} onChange={event => setChosen(previous => event.target.checked ? [...previous, role.id] : previous.filter(id => id !== role.id))} />{role.label}{!role.active && ' · архивная, уже назначена'}</label>)}
          </fieldset> : <Field label="Причина отказа — увидит участник"><textarea autoFocus className={inputClass} rows={3} maxLength={1000} value={reason} disabled={saving || uncertain} onChange={event => setReason(event.target.value)} /></Field>}
          <div className="flex flex-wrap gap-2"><Button fullWidth={false} pending={saving} disabled={uncertain || loading} onClick={() => void decide()}>{selected.decision === 'approve' ? 'Подтвердить изменение доступа' : 'Отправить отказ в изменении'}</Button><Button fullWidth={false} variant="secondary" disabled={saving || uncertain} onClick={() => { setSelected(null); setChosen([]); setReason(''); setError(''); }}>Отмена решения</Button></div>
        </div>}
      </li>)}</ul>
      <div className="flex flex-wrap gap-2">{offset > 0 && <Button fullWidth={false} variant="secondary" disabled={locked} onClick={() => void load({ status, offset: Math.max(0, offset - 20) })}>Предыдущие запросы</Button>}{page?.nextOffset !== null && page?.nextOffset !== undefined && <Button fullWidth={false} variant="secondary" disabled={locked} onClick={() => void load({ status, offset: page.nextOffset! })}>Следующие запросы</Button>}</div>
    </>}
  </section>;
}
