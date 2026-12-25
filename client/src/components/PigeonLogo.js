import React from 'react';

// Keep internal component name for compatibility; the artwork is FROGy's sticker.
export default function PigeonLogo({ size = 64, className = '' }) {
  return <img src="/frogy-logo.png" alt="FROGy" width={size} height={size}
    className={className} style={{ display: 'block', objectFit: 'contain' }} draggable={false} />;
}
