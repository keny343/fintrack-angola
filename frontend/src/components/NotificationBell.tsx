import { Bell, Check } from '@phosphor-icons/react';
import { useCallback, useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type AppNotification } from '../services/api';

export function NotificationBell() {
  const nav = useNavigate();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await api.notifications();
      setItems(data.notifications);
      setUnread(data.unread_count);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const onFocus = () => {
      void load();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  async function openItem(item: AppNotification) {
    try {
      if (!item.read_at) {
        await api.markNotificationRead(item.id);
        setUnread((count) => Math.max(0, count - 1));
        setItems((current) =>
          current.map((notice) =>
            notice.id === item.id ? { ...notice, read_at: new Date().toISOString() } : notice
          )
        );
      }
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setOpen(false);
    nav(item.href);
  }

  async function markAll() {
    try {
      await api.markAllNotificationsRead();
      setUnread(0);
      setItems((current) =>
        current.map((notice) => ({ ...notice, read_at: notice.read_at ?? new Date().toISOString() }))
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="notice-wrap">
      <button
        className="btn btn-icon notice-btn"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={unread > 0 ? `Notificações, ${unread} por ler` : 'Notificações'}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void load();
        }}
      >
        <Bell size={18} aria-hidden="true" />
        {unread > 0 && <span className="badge">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notice-panel" id={panelId} role="region" aria-label="Notificações">
          <div className="notice-panel-head">
            <strong>Notificações</strong>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void markAll()} disabled={unread === 0}>
              <Check size={14} aria-hidden="true" />
              Marcar todas
            </button>
          </div>
          {loading && <p className="muted">A carregar…</p>}
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          {!loading && !error && items.length === 0 && (
            <p className="muted">Sem notificações por agora.</p>
          )}
          <ul className="notice-list">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={item.read_at ? 'notice-item' : 'notice-item unread'}
                  onClick={() => void openItem(item)}
                >
                  <span className={`insight-dot insight-${item.severity}`} aria-hidden="true" />
                  <span>
                    <b>{item.title}</b>
                    <span>{item.message}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
