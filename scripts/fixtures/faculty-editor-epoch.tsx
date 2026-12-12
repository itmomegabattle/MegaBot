// Disposable actual-MiniApp fixture; never imported by release entry points.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import MiniApp from '../../src/components/MiniApp';
import type { SimulationState, User } from '../../src/types';
const admins: User[] = ['A', 'B'].map(id => ({ id, username: `@admin_${id}`, realName: `Admin ${id}`, role: 'admin', registered: true, avatarSeed: id }));
const state: SimulationState = { users: [...admins, { id: 'f_user', username: '@faculty', realName: 'Faculty Member', avatarSeed: 'f', role: 'faculty_helper', registered: true, facultyId: 'f', competencies: ['Световик'], primaryCompetency: 'Световик' }],
  faculties: [{ id: 'f', name: 'Факультет' }], competencies: [], facultyCompetencies: ['Световик'], tasks: [], meetings: [], events: [], messages: {}, availabilities: {}, settings: { availabilityWeekCount: 2 } };
function Fixture() {
  const [actor, setActor] = useState('A');
  const [role, setRole] = useState<User['role']>('admin');
  const [tab, setTab] = useState('faculties');
  const [refreshes, setRefreshes] = useState<string[]>([]);
  const yes = async () => true;
  return <><button onClick={() => { setActor('A'); setRole('admin'); }}>Use A</button><button onClick={() => { setActor('B'); setRole('admin'); }}>Use B</button>
    <button onClick={() => { setActor('A'); setRole('organizer'); }}>Use A organizer</button>
    <output aria-label="Fixture refreshes">{JSON.stringify(refreshes)}</output>
    <MiniApp state={state} currentUser={{ ...admins.find(user => user.id === actor)!, role }} activeTab={tab} setActiveTab={setTab}
      onSaveAvailability={yes} onScheduleMeeting={yes} onCreateTask={yes} onClaimTask={yes} onCompleteTask={yes} onReleaseTask={() => {}}
      onRenameAvailabilityWeek={yes} onRefreshState={() => { setRefreshes(previous => [...previous, `${actor}:${role}`]); return true; }} /></>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
