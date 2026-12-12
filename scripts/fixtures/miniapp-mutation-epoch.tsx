import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MiniApp from '../../src/components/MiniApp';
import type { SimulationState, User } from '../../src/types';
const actor: User = { id: 'A', username: '@synthetic', realName: 'Synthetic Admin', role: 'admin', registered: true, avatarSeed: 'A' };
const state: SimulationState = { users: [actor], faculties: [], competencies: [], facultyCompetencies: [], tasks: [], meetings: [{ id: 'm', title: 'Synthetic meeting', date: '01.12.2030', time: '19:00', duration: 1, kind: 'meeting', type: 'general', hostId: 'A', participants: 'all', status: 'scheduled' }], events: [], messages: {}, availabilities: {}, settings: { availabilityWeekCount: 2 } };
state.users.push({ id: 'disabled', realName: 'Disabled Member', username: '@disabled', role: 'organizer', avatarSeed: 'D', active: false, registered: false, deactivatedAt: '2026-11-03T09:00:00.000Z' });
function Fixture() {
  const [session, setSession] = useState(0);
  const current = useRef(0);
  const [tab, setTab] = useState('admin');
  const [refreshes, setRefreshes] = useState(0);
  const yes = async () => true;
  return <><button onClick={() => { current.current++; setSession(current.current); }}>Next session</button>
    <button onClick={() => setTab('admin')}>View admin</button>
    <output aria-label="Session">{session}</output><output aria-label="Refreshes">{refreshes}</output>
    <React.Fragment key={session}><MiniApp state={state} currentUser={actor} activeTab={tab} setActiveTab={setTab} isSessionCurrent={() => current.current === session}
      onSaveAvailability={yes} onScheduleMeeting={yes} onCreateTask={yes} onClaimTask={yes} onCompleteTask={yes} onReleaseTask={() => {}}
      onRenameAvailabilityWeek={yes} onRefreshState={() => { setRefreshes(value => value + 1); return true; }} /></React.Fragment></>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
