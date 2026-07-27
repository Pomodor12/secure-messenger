import React, { useEffect, useState, useCallback } from 'react';

let toastIdCounter = 0;
let listeners = [];

export function pushToast({ title, body, onClick }) {
  const id = ++toastIdCounter;
  listeners.forEach(fn => fn({ id, title, body, onClick }));
}

export default function ToastNotification({ isDark }) {
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    const handler = (toast) => {
      setToasts(prev => [...prev, toast]);
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== toast.id));
      }, 4000);
    };
    listeners.push(handler);
    return () => { listeners = listeners.filter(fn => fn !== handler); };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-3 right-3 left-3 sm:left-auto sm:w-80 z-50 flex flex-col gap-2 pointer-events-none">
      {toasts.map(toast => (
        <div
          key={toast.id}
          onClick={() => { toast.onClick?.(); setToasts(prev => prev.filter(t => t.id !== toast.id)); }}
          className={`pointer-events-auto cursor-pointer px-4 py-3 rounded-xl shadow-2xl border transform transition-all duration-300 animate-slide-in ${isDark ? 'bg-dark-800 border-dark-700 text-white' : 'bg-white border-gray-200 text-gray-900'}`}
        >
          <p className="font-semibold text-sm">{toast.title}</p>
          <p className={`text-xs mt-0.5 truncate ${isDark ? 'text-dark-300' : 'text-gray-600'}`}>{toast.body}</p>
        </div>
      ))}
    </div>
  );
}
