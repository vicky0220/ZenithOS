import React from 'react';
import SecurityGate from './SecurityGate';
import ZenithDashboard from './ZenithDashboard';

export default function App() {
  return (
    <SecurityGate>
      <ZenithDashboard />
    </SecurityGate>
  );
}