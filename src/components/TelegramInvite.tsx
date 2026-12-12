import React, { useEffect, useRef, useState } from 'react';
import type { User } from '../types';
import { Button, Field, InlineNotice } from './ui';

export default function TelegramInvite({ user, onRefresh, inputClass }: { user: User; onRefresh: () => unknown; inputClass: string }) {
  const [version, setVersion] = useState(user.telegramInviteVersion || 0);
  const [inviteUrl, setInviteUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const request = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; request.current?.abort(); };
  }, []);
  useEffect(() => { setVersion((current) => Math.max(current, user.telegramInviteVersion || 0)); }, [user.telegramInviteVersion]);

  const create = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setInviteUrl('');
    setCopied(false);
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/user/telegram-invite', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ userId: user.id, expectedVersion: version }),
      });
      const body = await response.json().catch(() => ({}));
      if (!alive.current || controller.signal.aborted) return;
      if (!response.ok) {
        if (response.status === 409) await onRefresh();
        throw new Error(body.error || 'Не удалось создать приглашение. Попробуй ещё раз.');
      }
      if (!/^https:\/\/t\.me\/[a-zA-Z0-9_]+\?start=invite_[A-Za-z0-9_-]{43}$/.test(body.inviteUrl)
        || !Number.isSafeInteger(body.version)) throw new Error('Не удалось получить ссылку. Обнови данные и повтори.');
      setInviteUrl(body.inviteUrl);
      setVersion(body.version);
      await onRefresh();
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error && failure.name !== 'AbortError'
        ? failure.message : 'Сервер не ответил. Обнови данные перед повторной попыткой.');
    } finally {
      window.clearTimeout(timeout);
      request.current = null;
      if (alive.current) setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      if (alive.current) { setCopied(true); setError(''); }
    } catch {
      if (alive.current) setError('Не удалось скопировать автоматически. Выдели и скопируй ссылку из поля.');
    }
  };
  return (
    <div className="space-y-3 py-2">
      <p className="text-sm font-semibold text-slate-600">Отправь личную ссылку этому человеку. Она действует 7 дней и используется один раз.</p>
      <Button type="button" variant="secondary" pending={busy} onClick={() => void create()}>
        {busy ? 'Создаём приглашение…' : version ? 'Создать новую ссылку' : 'Создать приглашение'}
      </Button>
      {version > 0 && <p className="text-xs font-semibold text-slate-500">При создании новой ссылки прежняя перестанет работать.</p>}
      {inviteUrl && <>
        <Field label="Личная ссылка для входа">
          <input className={inputClass} value={inviteUrl} readOnly autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
        </Field>
        <Button type="button" onClick={() => void copy()}>{copied ? 'Ссылка скопирована' : 'Скопировать ссылку'}</Button>
        {copied && <p role="status" className="text-sm font-semibold text-slate-600">Отправь её лично участнику.</p>}
      </>}
      {error && <InlineNotice variant="error" focusOnMount>{error}</InlineNotice>}
    </div>
  );
}
