'use client';

import dynamic from 'next/dynamic';

// Only a signed-in owner needs the registration controls on this shared route.
export const RepView = dynamic(() => import('./rep-view').then((module) => module.RepView));
