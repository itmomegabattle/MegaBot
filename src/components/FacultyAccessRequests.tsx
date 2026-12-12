import React, { useEffect, useRef, useState } from 'react';
import { Button } from './ui';

type Catalog = { faculties: { id: string; name: string }[]; roles: { id: string; label: string }[] };
type OwnRequest = { id: string; version: number; status: string; faculty: string; role: string; reason: string };
const statuses: Record<string, string> = { pending: 'На рассмотрении', approved: 'Одобрен', rejected: 'Отклонён', cancelled: 'Отменён' };

export default function FacultyAccessRequests({ catalog, facultyId, primaryRole, onDenied, onRefresh }: { catalog: Catalog; facultyId: string; primaryRole: string; onDenied: () => void; onRefresh: () => void }) {
  const [records, setRecords] = useState<OwnRequest[] | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [editing, setEditing] = useState(false);
  const [faculty, setFaculty] = useState(facultyId);
  const [role, setRole] = useState(catalog.roles.find(item => item.label === primaryRole)?.id || '');
  const [reload, setReload] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState(false);
  const epoch = useRef(0);
  const busy = useRef(false);
  const mutation = useRef<AbortController | null>(null);
  const command = useRef<{ path: string; key: string; body: string } | null>(null);
  useEffect(() => {
    const generation = ++epoch.current;
    const controller = new AbortController();
    const current = () => epoch.current === generation;
    setRecords(null); setLoadError(false);
    const timeout = setTimeout(() => controller.abort(), 12_000);
    void (async () => {
      try {
        const response = await fetch('/api/faculty/access-changes', { cache: 'no-store', signal: controller.signal });
        if (!current()) return;
        if (response.status === 401 || response.status === 403) { onDenied(); return; }
        if (!response.ok) throw new Error('load');
        const data = await response.json();
        if (!current()) return;
        if (typeof data.initialized !== 'boolean' || !Array.isArray(data.requests) || data.requests.length > 20) throw new Error('format');
        const requests = data.requests.map((item: any) => {
          if (!item || typeof item.id !== 'string' || !Number.isSafeInteger(item.version) || item.version < 1 || !Object.hasOwn(statuses, item.status)
            || typeof item.faculty?.name !== 'string' || typeof item.role?.label !== 'string'
            || (item.decision !== undefined && typeof item.decision?.reason !== 'string')) throw new Error('format');
          return { id: item.id, version: item.version, status: item.status, faculty: item.faculty.name, role: item.role.label, reason: item.decision?.reason || '' };
        });
        setInitialized(data.initialized); setRecords(requests);
      } catch { if (current()) setLoadError(true); }
      finally { clearTimeout(timeout); }
    })();
    return () => { epoch.current++; controller.abort(); mutation.current?.abort(); clearTimeout(timeout); };
  }, [reload]);
  function refresh() {
    command.current = null; setConflict(false); setMessage(''); setEditing(false); setRecords(null); setReload(value => value + 1);
  }
  async function submit(path?: string, body?: unknown) {
    if (busy.current) return;
    if (!command.current) {
      if (!path) return;
      command.current = { path, key: crypto.randomUUID(), body: JSON.stringify(body) };
    }
    const generation = epoch.current;
    const current = () => epoch.current === generation;
    const controller = new AbortController();
    mutation.current = controller;
    busy.current = true; setPending(true); setMessage('');
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(command.current.path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.current.key }, body: command.current.body, signal: controller.signal });
      if (!current()) return;
      if (response.status === 401 || response.status === 403) { onDenied(); return; }
      if (response.status === 409) { setConflict(true); setMessage('Данные изменились. Обнови список и проверь состояние запроса.'); return; }
      if (response.status === 400 || response.status === 422) { command.current = null; setMessage('Проверь выбранные факультет и роль, затем повтори действие.'); return; }
      if (!response.ok) throw new Error('save');
      const data = await response.json();
      if (!current()) return;
      if (data.success !== true) throw new Error('unconfirmed');
      refresh();
    } catch { if (current()) setMessage('Не удалось подтвердить действие. Повтори тот же запрос: это безопасно и не создаст дубль.'); }
    finally { clearTimeout(timeout); busy.current = false; if (current()) setPending(false); }
  }
  const waiting = records?.find(item => item.status === 'pending');
  const locked = pending || Boolean(command.current);
  const unchanged = faculty === facultyId && catalog.roles.find(item => item.id === role)?.label === primaryRole;
  return <section className="space-y-3 border-t pt-5" aria-labelledby="faculty-access-title">
    <h2 id="faculty-access-title" className="text-lg font-bold" style={{ fontFamily: 'inherit' }}>Факультет и основная роль</h2>
    <p className="text-sm text-[var(--mega-muted)]">Изменение проверяет администратор. Пока запрос рассматривается, твой действующий доступ сохраняется.</p>
    {loadError ? <><p role="alert">Не удалось загрузить твои запросы.</p><Button onClick={refresh}>Повторить загрузку запросов</Button></> : records === null ? <p role="status">Загружаем запросы…</p> : <>
      {!initialized ? <p>Запросы пока не включены. Обратись к организаторам.</p> : !waiting && !editing && <>
        <Button variant="secondary" disabled={!catalog.roles.length || !catalog.faculties.length} onClick={() => setEditing(true)}>Запросить изменение</Button>
        {(!catalog.roles.length || !catalog.faculties.length) && <p>Пока нет доступных факультетов или ролей. Обратись к организаторам.</p>}
      </>}
      {editing && !waiting && <form className="space-y-3" aria-label="Запрос изменения факультета и роли" onSubmit={event => { event.preventDefault(); void submit('/api/faculty/access-change', { facultyId: faculty, primaryRoleId: role }); }}>
        <label className="block space-y-2"><span className="font-bold">Новый факультет</span><select aria-label="Новый факультет" autoFocus required value={faculty} onChange={event => setFaculty(event.target.value)} disabled={locked} className="w-full rounded-[var(--mega-radius-control)] border p-3" style={{ color: 'var(--mega-ink)', background: 'var(--mega-surface)' }}><option value="">Выбери факультет</option>{catalog.faculties.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="block space-y-2"><span className="font-bold">Новая основная роль</span><select aria-label="Новая основная роль" required value={role} onChange={event => setRole(event.target.value)} disabled={locked} className="w-full rounded-[var(--mega-radius-control)] border p-3" style={{ color: 'var(--mega-ink)', background: 'var(--mega-surface)' }}><option value="">Выбери роль</option>{catalog.roles.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <Button type="submit" disabled={locked || unchanged}>Отправить запрос</Button>
        <Button type="button" variant="secondary" disabled={locked} onClick={() => setEditing(false)}>Закрыть форму</Button>
      </form>}
      {records.length > 0 && <div className="space-y-3"><p className="text-sm font-bold">Последние запросы (до 20)</p><ul className="divide-y rounded-[var(--mega-radius-card)] bg-white px-4">{records.map(item => <li key={item.id} className="space-y-2 py-3">
        <p className="font-bold">{statuses[item.status]}</p><p className="break-words">{item.faculty} · {item.role}</p>{item.reason && <p className="whitespace-pre-wrap break-words">Причина: {item.reason}</p>}
        {item.status === 'pending' && <Button variant="secondary" disabled={locked} onClick={() => void submit('/api/faculty/access-change/cancel', { requestId: item.id, expectedVersion: item.version })}>Отменить запрос</Button>}
      </li>)}</ul></div>}
      {records.length === 0 && <p className="text-sm text-[var(--mega-muted)]">Ты пока не отправлял запросов.</p>}
      <Button variant="secondary" disabled={locked} onClick={onRefresh}>Обновить данные</Button>
    </>}
    {message && <p role="alert">{message}</p>}
    {conflict ? <Button onClick={onRefresh}>Обновить после конфликта</Button> : command.current && !pending && <Button onClick={() => void submit()}>Повторить действие</Button>}
    {pending && <p role="status">Сохраняем запрос…</p>}
  </section>;
}
