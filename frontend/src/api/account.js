// Phase 12: calls any signed-in user makes about their own account and the
// top-bar search.
import api from './client';

// Settings → Change password. A wrong current password is a 400
// (WRONG_PASSWORD), so it does not sign the user out.
export const changePassword = (currentPassword, newPassword) => api
  .post('/auth/change-password', { currentPassword, newPassword })
  .then((r) => r.data);

// Top-bar search: { query, results: { courses, plans, documents, people } },
// already limited to what the user's role may see.
export const search = (q, signal) => api
  .get('/search', { params: { q }, signal })
  .then((r) => r.data);
