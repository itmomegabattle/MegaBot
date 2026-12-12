// Disposable actual MiniApp integration; no production entry point imports this file.
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MiniApp from '../../src/components/MiniApp';
import FacultyTaskBatchForm from '../../src/components/FacultyTaskBatchForm';
import type { SimulationState, User } from '../../src/types';
const admins: User[] = ['A', 'B'].map(id => ({ id, username: `@admin_${id}`, realName: `Admin ${id}`, role: 'admin', registered: true, avatarSeed: id }));
const state: SimulationState = { users: [...admins, ...['p', 'q'].map(id => ({ id, username: `@${id}`, realName: `Participant ${id}`, role: 'faculty_helper' as const, registered: true, active: true, facultyId: 'f', avatarSeed: id }))],
  faculties: [{ id: 'f', name: 'Факультет' }], competencies: [], facultyCompetencies: [], meetings: [], messages: {}, availabilities: {}, settings: {},
  tasks: [{ id: 'review_task', title: 'Проверка результата', description: 'Синтетическая задача', deadline: '2026-11-02', assignedTo: ['p', 'q'], creatorId: 'A', facultyId: 'f', priority: 'normal', status: 'in_progress', sow: '', tips: [] }] };
function Fixture() {
  const [actor, setActor] = useState('A'); const [session, setSession] = useState(0); const epoch = useRef(0);
  const [tab, setTab] = useState('faculties'); const [refreshes, setRefreshes] = useState<string[]>([]);
  (window as any).switchTaskSession = (id: string) => { epoch.current++; setSession(epoch.current); setActor(id); };
  const yes = async () => true;
  return <><output aria-label="Refreshes">{JSON.stringify(refreshes)}</output><output aria-label="Actor">{actor}</output>
    <React.Fragment key={`${actor}:${session}`}><MiniApp state={state} currentUser={admins.find(user => user.id === actor)!} activeTab={tab} setActiveTab={setTab} isSessionCurrent={() => epoch.current === session}
      onSaveAvailability={yes} onScheduleMeeting={yes} onCreateTask={yes} onClaimTask={yes} onCompleteTask={yes} onReleaseTask={() => {}} onRenameAvailabilityWeek={yes}
      onRefreshState={() => { setRefreshes(value => [...value, `${actor}:${session}`]); return true; }} /></React.Fragment></>;
}
const root = createRoot(document.getElementById('root')!);
(window as any).mountBatchOnly = () => root.render(<FacultyTaskBatchForm actorId="A" isCurrent={() => true} onSaved={() => {}} />);
root.render(<Fixture />);
