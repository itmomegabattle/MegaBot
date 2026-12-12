import React, { useEffect, useState } from 'react';
import { LockKey } from '@phosphor-icons/react';
import BootGate from './BootGate';
import { Button } from './ui';

const states: Record<string, [string, string]> = {
  not_started: ['Регистрация участника', 'Заполни ФИО, факультет и роль в чате с ботом. Затем отправь анкету на проверку.'],
  draft: ['Анкета не отправлена', 'Продолжи заполнение в чате с ботом и отправь анкету организаторам.'],
  expired: ['Срок анкеты истёк', 'Начни регистрацию заново в чате с ботом. Незавершённая анкета не даёт доступ к задачам.'],
  pending: ['Анкета на проверке', 'Организаторы проверяют данные. Решение придёт в чат с ботом.'],
  rejected: ['Анкета отклонена', 'Уточни данные и начни регистрацию заново в чате с ботом.'],
  cancelled: ['Регистрация отменена', 'Если хочешь присоединиться, начни регистрацию заново в чате с ботом.'],
  approved: ['Регистрация одобрена', 'Подтверди вход заново, чтобы открыть свои задачи.'],
};

export default function FacultyRegistrationStatus({ onReauthenticate, onLogout }: { onReauthenticate: () => void; onLogout: () => void }) {
  const [reload, setReload] = useState(0);
  const [view, setView] = useState<{ status: string; reason: string } | null>(null);
  const [error, setError] = useState(false);
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setView(null); setError(false); setDenied(false);
    const timeout = setTimeout(() => controller.abort(), 12_000);
    void (async () => {
      try {
        const response = await fetch('/api/faculty/registration', { cache: 'no-store', signal: controller.signal });
        if (!active) return;
        if (response.status === 401 || response.status === 403) { setDenied(true); return; }
        if (!response.ok) throw new Error('load');
        const data = await response.json();
        if (!active) return;
        const application = data.application;
        if (application !== null && (!application || !['draft', 'pending', 'approved', 'rejected', 'cancelled'].includes(application.status)
          || typeof application.expired !== 'boolean' || typeof application.rejectionReason !== 'string')) throw new Error('format');
        setView({ status: application === null ? 'not_started' : application.status === 'draft' && application.expired ? 'expired' : application.status,
          reason: application?.status === 'rejected' ? application.rejectionReason : '' });
      } catch { if (active) setError(true); }
      finally { clearTimeout(timeout); }
    })();
    return () => { active = false; controller.abort(); clearTimeout(timeout); };
  }, [reload]);
  if (denied) return <BootGate title="Подтверди вход заново" message="Сессия закончилась или доступ изменился. Если анкету одобрили, повторный вход откроет твои задачи." icon={LockKey} onRetry={onReauthenticate} showClose />;
  const copy = view ? states[view.status] : null;
  return <div className="mega-shell min-h-[100dvh]"><main className="mx-auto w-full max-w-lg space-y-5 px-5 py-8">
    <img src="/brand/megabattle-logo.svg" alt="ITMO MegaBattle" className="h-16 w-24 rounded-xl bg-[#061222] p-2 object-contain" />
    <h1 className="text-2xl font-black">{copy?.[0] || 'Состояние регистрации'}</h1>
    {error ? <p role="alert">Не удалось загрузить состояние анкеты. Проверь соединение и повтори попытку.</p>
      : copy ? <><p>{copy[1]}</p>{view?.reason && <p className="whitespace-pre-wrap break-words rounded-[var(--mega-radius-control)] border p-3" style={{ background: 'var(--mega-surface)', color: 'var(--mega-ink)' }}><span className="font-bold">Причина отказа: </span><span>{view.reason}</span></p>}</>
        : <p role="status">Проверяем состояние анкеты…</p>}
    <div className="flex flex-col gap-3">
      {(view || error) && <Button onClick={() => { setView(null); setError(false); setReload(value => value + 1); }}>{error ? 'Повторить загрузку' : 'Обновить состояние'}</Button>}
      {view?.status === 'approved' && <Button onClick={onReauthenticate}>Перейти к задачам</Button>}
      <Button variant="secondary" style={{ color: 'var(--mega-ink)', background: 'var(--mega-surface)' }} onClick={() => (window as any).Telegram?.WebApp?.close?.()}>Вернуться в Telegram</Button>
      <Button variant="secondary" style={{ color: 'var(--mega-ink)', background: 'var(--mega-surface)' }} onClick={onLogout}>Выйти из аккаунта</Button>
    </div>
  </main></div>;
}
