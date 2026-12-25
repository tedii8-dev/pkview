'use client';

import dynamic from 'next/dynamic';

const Root = dynamic(() => import('./Root'), {
  ssr: false,
  loading: () => <div className="min-h-screen flex items-center justify-center bg-[#131314] text-white/40 text-sm font-medium tracking-wide">Opening your vault…</div>,
});

export default function Client() {
  return <Root />;
}
