import React, { useEffect, useRef, useState } from 'react';
import { Button } from './ui';

export default function FacultyProfileName({ realName, onSaved, onDenied }: { realName: string; onSaved: () => void; onDenied: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(realName);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [conflict, setConflict] = useState(false);
  const command = useRef<{ key: string; body: string } | null>(null);
  const busy = useRef(false);
  const alive = useRef(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; request.current?.abort(); }; }, []);
  async function save() {
    if (busy.current) return;
    busy.current = true; setPending(true); setMessage('');
    command.current ||= { key: crypto.randomUUID(), body: JSON.stringify({ expectedRealName: realName, realName: name }) };
    const controller = new AbortController();
    request.current = controller;
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch('/api/faculty/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.current.key }, body: command.current.body, signal: controller.signal });
      if (!alive.current) return;
      if (response.status === 401 || response.status === 403) { onDenied(); return; }
      if (response.status === 409) { setConflict(true); setMessage('Профиль изменился. Обнови данные перед редактированием.'); return; }
      if (response.status === 400 || response.status === 422) {
        command.current = null;
        setMessage('Проверь ФИО: фамилия, имя и отчество, если есть; до 200 символов, без цифр и управляющих символов.'); return;
      }
      if (!response.ok) throw new Error('save');
      const data = await response.json();
      if (!alive.current) return;
      if (data.success !== true) throw new Error('unconfirmed');
      onSaved();
    } catch {
      if (alive.current) setMessage('Не удалось подтвердить сохранение. Повтори запрос: повтор безопасен, данные не отправятся как новое изменение.');
    } finally {
      clearTimeout(timeout);
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  if (!editing) return <Button variant="secondary" onClick={() => setEditing(true)}>Изменить ФИО</Button>;
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }} aria-label="Изменение ФИО">
    <label className="block space-y-2"><span className="font-bold">Фамилия, имя и отчество</span>
      <input autoFocus autoComplete="name" className="w-full rounded-[var(--mega-radius-control)] border p-3" style={{ background: 'var(--mega-surface)', color: 'var(--mega-ink)' }} value={name} onChange={event => setName(event.target.value)} maxLength={200} required disabled={pending || Boolean(command.current)} aria-describedby="faculty-name-hint" />
    </label>
    <p id="faculty-name-hint" className="text-sm text-[var(--mega-muted)]">Отчество — если есть. Факультет и роли этим действием не меняются.</p>
    {message && <p role="alert">{message}</p>}
    {conflict ? <Button type="button" onClick={onSaved}>Обновить профиль</Button> : <Button type="submit" pending={pending}>{pending ? 'Сохраняем…' : command.current ? 'Повторить сохранение' : 'Сохранить ФИО'}</Button>}
    <Button type="button" variant="secondary" disabled={pending || Boolean(command.current)} onClick={() => { setName(realName); setMessage(''); setEditing(false); }}>Отмена</Button>
  </form>;
}
