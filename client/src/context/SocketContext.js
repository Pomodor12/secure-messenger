import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';
import { useTheme } from './ThemeContext';
import { API_URL } from '../config';
import { showNotification } from '../utils/notifications';
import ToastNotification, { pushToast } from '../components/ToastNotification';

const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { token, user } = useAuth();
  const { themeName } = useTheme();
  const isDark = themeName === 'dark';
  const [socket, setSocket] = useState(null);
  const [onlineUsers, setOnlineUsers] = useState(new Set());
  const [typingUsers, setTypingUsers] = useState({});
  const [emojiChanges, setEmojiChanges] = useState({});
  const [statusFrameChanges, setStatusFrameChanges] = useState({});
  const [activeChatId, setActiveChatId] = useState(null);
  const socketRef = useRef(null);

  const handleSetActiveChatId = useCallback((chatId) => {
    setActiveChatId(chatId);
  }, []);

  useEffect(() => {
    if (token) {
      const newSocket = io(API_URL, {
        auth: { token }
      });

      newSocket.on('connect', () => {
        console.log('Connected to server');
        fetch(`${API_URL}/api/chats`, {
          headers: { Authorization: `Bearer ${token}` }
        })
          .then(res => res.json())
          .then(chats => {
            if (Array.isArray(chats)) {
              chats.forEach(chat => newSocket.emit('join_chat', chat.id));
            }
          })
          .catch(() => {});
      });
      newSocket.on('disconnect', () => console.log('Disconnected from server'));

      newSocket.on('user_online', ({ userId, online }) => {
        setOnlineUsers(prev => {
          const next = new Set(prev);
          if (online) next.add(userId);
          else next.delete(userId);
          return next;
        });
      });

      newSocket.on('user_typing', ({ userId, username, chatId }) => {
        setTypingUsers(prev => ({
          ...prev,
          [chatId]: { userId, username, timestamp: Date.now() }
        }));
      });

      newSocket.on('user_stop_typing', ({ chatId }) => {
        setTypingUsers(prev => {
          const next = { ...prev };
          delete next[chatId];
          return next;
        });
      });

      newSocket.on('emoji_changed', ({ userId, emoji }) => {
        setEmojiChanges(prev => ({ ...prev, [userId]: emoji }));
      });

      newSocket.on('status_frame_changed', ({ userId, statusFrame }) => {
        setStatusFrameChanges(prev => ({ ...prev, [userId]: statusFrame }));
      });

      newSocket.on('new_message', (message) => {
        if (message.user_id === user?.id) return;
        const isTabFocused = document.visibilityState === 'visible';
        const isCurrentChat = message.chat_id?.toString() === activeChatIdRef.current?.toString();
        if (isTabFocused && isCurrentChat) return;

        const body = message.message_type === 'image' ? `${message.username}: фото` : (message.content || 'Новое сообщение');
        const title = message.username || 'Новое сообщение';

        showNotification({
          title: message.chat_name || title,
          body: `${message.username}: ${body}`,
          tag: `chat-${message.chat_id}`,
          onClick: () => { window.focus(); }
        });

        pushToast({
          title,
          body,
          onClick: () => { window.focus(); }
        });
      });

      socketRef.current = newSocket;
      setSocket(newSocket);

      return () => {
        newSocket.close();
        socketRef.current = null;
      };
    }
  }, [token, user?.id]);

  const activeChatIdRef = useRef(activeChatId);
  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  return (
    <SocketContext.Provider value={{ socket, onlineUsers, typingUsers, emojiChanges, statusFrameChanges, activeChatId, setActiveChatId: handleSetActiveChatId }}>
      <ToastNotification isDark={isDark} />
      {children}
    </SocketContext.Provider>
  );
}

export const useSocket = () => useContext(SocketContext);
