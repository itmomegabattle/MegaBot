// Disposable browser fixture; never imported by the application or release entry points.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import FacultyRegistrationQueue from '../../src/components/FacultyRegistrationQueue';
function Fixture() {
  const [actor, setActor] = useState('A');
  const [refreshes, setRefreshes] = useState<string[]>([]);
  return <><button onClick={() => setActor('A')}>Use A</button><button onClick={() => setActor('B')}>Use B</button>
    <output aria-label="Fixture actor">{actor}</output><output aria-label="Fixture refreshes">{JSON.stringify(refreshes)}</output>
    <FacultyRegistrationQueue actorId={actor} inputClass="" onRefresh={() => setRefreshes(previous => [...previous, actor])} /></>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
