import React from 'react';
// Test-only replacement for MiniApp. App and all its callbacks remain real.
export default function Probe(props: any) {
  (window as any).coreProbe = props;
  return <h1>Core probe {props.currentUser.id}</h1>;
}
