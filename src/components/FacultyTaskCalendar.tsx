import React from 'react';
import type { coreFacultyTaskCalendarView } from '../facultyTaskQuery';
import { Button, Field } from './ui';

type Calendar = ReturnType<typeof coreFacultyTaskCalendarView>['calendar'];
const phase: Record<string, string> = { new: 'Назначена', in_progress: 'В работе', review: 'На проверке', completed: 'Завершена', cancelled: 'Отменена' };
const dateLabel = (day: string) => new Date(day + 'T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
export default function FacultyTaskCalendar({ calendar, today, onMonth, onDay }: {
  calendar: Calendar; today: string; onMonth: (month: string, day: string) => void; onDay: (day: string) => void;
}) {
  function move(offset: number) {
    const date = new Date(calendar.month + '-01T12:00:00Z'); date.setUTCMonth(date.getUTCMonth() + offset);
    const month = date.toISOString().slice(0, 7); if (month >= '0100-01' && month <= '9999-12') onMonth(month, month + '-01');
  }
  const offset = (new Date(calendar.month + '-01T12:00:00Z').getUTCDay() + 6) % 7;
  return <section aria-label="Календарь сроков" className="space-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button fullWidth={false} variant="secondary" aria-label="Предыдущий месяц" disabled={calendar.month === '0100-01'} onClick={() => move(-1)}>←</Button>
      <h3 className="order-first w-full font-black sm:order-none sm:w-auto sm:flex-1 sm:text-center">{new Date(calendar.month + '-01T12:00:00Z').toLocaleDateString('ru-RU', { timeZone: 'UTC', month: 'long', year: 'numeric' })}</h3>
      <Button fullWidth={false} variant="secondary" aria-label="Следующий месяц" disabled={calendar.month === '9999-12'} onClick={() => move(1)}>→</Button>
      <Button fullWidth={false} variant="secondary" onClick={() => onMonth(today.slice(0, 7), today)}>Сегодня</Button>
    </div>
    <div className="sm:hidden"><Field label="День месяца · МСК"><input type="date" className="min-h-11 w-full rounded-xl border bg-[var(--mega-surface)] p-3 text-base" min={calendar.month + '-01'} max={calendar.days.at(-1)!.day} value={calendar.selectedDay === 'unscheduled' ? '' : calendar.selectedDay} onChange={event => { if (event.target.value) onDay(event.target.value); }} /></Field></div>
    <div className="hidden sm:block">
      <div className="grid grid-cols-7 text-center text-sm font-bold" aria-hidden="true">{['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(label => <span key={label} className="py-2">{label}</span>)}</div>
      <ol className="grid grid-cols-7 gap-px rounded-xl border border-blue-100 bg-blue-100" aria-label="Дни месяца">
        {Array.from({ length: offset }, (_, index) => <li key={'blank' + index} aria-hidden="true" className="bg-[var(--mega-surface)]" />)}
        {calendar.days.map(day => <li key={day.day} className="min-w-0 bg-[var(--mega-surface)]"><button type="button" className={'min-h-32 w-full min-w-0 p-2 text-left align-top outline-offset-[-3px] hover:bg-[var(--mega-surface-soft)] ' + (calendar.selectedDay === day.day ? 'ring-2 ring-inset ring-[var(--mega-blue)]' : '')} aria-pressed={calendar.selectedDay === day.day} aria-current={today === day.day ? 'date' : undefined} aria-label={`${dateLabel(day.day)}${today === day.day ? ', сегодня' : ''}. Задач: ${day.total}. Открыть список дня`} onClick={() => onDay(day.day)}>
          <span className={'inline-flex min-h-7 min-w-7 items-center justify-center rounded-full text-sm font-black ' + (today === day.day ? 'bg-[var(--mega-blue)] text-white' : '')}>{Number(day.day.slice(-2))}</span>
          {day.tasks.map(task => <span key={task.id} className="mt-1 block text-xs leading-snug" title={task.title}><span className="line-clamp-2 break-words font-bold">{task.title}</span><span>{phase[task.phase] || task.phase}</span></span>)}
          {day.total > 3 && <span className="mt-2 block text-xs font-bold underline">Ещё {day.total - 3}</span>}
        </button></li>)}
      </ol>
    </div>
    <div className="flex flex-wrap items-center gap-3"><Button fullWidth={false} variant={calendar.selectedDay === 'unscheduled' ? 'primary' : 'secondary'} onClick={() => onDay('unscheduled')}>Без срока: {calendar.unscheduledTotal}</Button><p className="text-sm">Вне показанного месяца: {calendar.outsideTotal}. Фильтры и общий итог совпадают со списком.</p></div>
    <p className="text-sm">Даты — до конца дня МСК. Неопределённые прежние даты находятся в «Без срока»; отсутствующий год не подставляется.</p>
    <h3 className="font-black">{calendar.selectedDay === 'unscheduled' ? 'Без срока' : dateLabel(calendar.selectedDay)} · задач: {calendar.dayTotal}</h3>
  </section>;
}
