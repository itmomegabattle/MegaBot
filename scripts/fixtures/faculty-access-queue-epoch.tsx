import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import FacultyAccessQueue from '../../src/components/FacultyAccessQueue';
function Fixture() {
  const [actor, setActor] = useState('A');
  const [admin, setAdmin] = useState(true);
  const [refreshes, setRefreshes] = useState<string[]>([]);
  return <><button onClick={() => setActor('A')}>Use A</button><button onClick={() => setActor('B')}>Use B</button><button onClick={() => setAdmin(value => !value)}>Toggle admin</button>
    <output aria-label="Refreshes">{JSON.stringify(refreshes)}</output>
    {admin && <FacultyAccessQueue actorId={actor} inputClass="" faculties={[{ id: 'old', name: 'Первый' }]} onRefresh={() => setRefreshes(previous => [...previous, actor])} />}</>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
