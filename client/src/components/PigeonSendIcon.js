import React from 'react';

export default function PigeonSendIcon({ size = 20, className = '' }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
    xmlns="http://www.w3.org/2000/svg" className={className} aria-hidden="true">
    <path d="M22 2 7 11 2 9l20-7ZM22 2l-7 20-4-10L22 2Z" />
  </svg>;
}
