// Notification calls (Phase 9). Every role; the server only ever returns
// the signed-in user's own notifications.
//
// After a change, NOTIFICATIONS_CHANGED_EVENT is fired so the bell in the
// top bar and the Notifications page stay in step without sharing state.
import api from './client';

export const NOTIFICATIONS_CHANGED_EVENT = 'rj:notifications-changed';

const changed = (data) => {
  window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT));
  return data;
};

// → { unreadCount, notifications: [{ id, message, link, isRead, createdAt }], pagination }
export const listNotifications = (params) => api.get('/notifications', { params }).then((r) => r.data);

export const setNotificationRead = (id, isRead) =>
  api.patch(`/notifications/${id}`, { isRead }).then((r) => changed(r.data));

export const markAllNotificationsRead = () =>
  api.post('/notifications/read-all').then((r) => changed(r.data));
