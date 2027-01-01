// Phase 12: Settings (/settings), every role. GP1 Table 32 lists Settings in
// the sidebar's bottom group; the design has no screenshot for it.
//
//   Profile          read-only: name, email, role, department. Admins change
//                    these in User Management (FR19), so there is one place
//                    that edits accounts and the audit log sees it.
//   Change password  current + new (POST /api/auth/change-password). Same
//                    rule as the set-password page.
//   Session          how sign-in works on this device: remembered or not,
//                    and the automatic sign-out after inactivity (NFR08).
//   System (Admin)   the values the API runs with (GET /api/system/settings),
//                    read-only: they live in backend/.env.
import { useState } from 'react';
import { changePassword } from '../../api/account';
import { getErrorMessage } from '../../api/client';
import { useAuth } from '../../auth/useAuth';
import { ROLES } from '../../auth/roles';
import { isRemembered } from '../../auth/tokenStorage';
import { IDLE_TIMEOUT_MINUTES } from '../../auth/useIdleLogout';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Input from '../../components/Input';
import useFetch from '../../hooks/useFetch';
import { initials } from '../../utils/format';
import { checkPassword, PASSWORD_RULE } from '../admin/userOptions';
import PageHeader from '../PageHeader';
import './settings.css';

const EMPTY_FORM = { current: '', next: '', confirm: '' };

function Facts({ rows }) {
  return (
    <dl className="settings-facts">
      {rows.filter(([, v]) => v !== undefined && v !== null).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ChangePassword() {
  const [form, setForm] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setSaved(null);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError(null);
    setSaved(null);
    const next = {};
    if (!form.current) next.current = 'Enter your current password.';
    const weak = checkPassword(form.next);
    if (weak) next.next = weak;
    else if (form.next === form.current) next.next = 'Choose a password different from the current one.';
    if (form.confirm !== form.next) next.confirm = 'The two passwords do not match.';
    setErrors(next);
    if (Object.keys(next).length) return;

    setSaving(true);
    try {
      const { message } = await changePassword(form.current, form.next);
      setForm(EMPTY_FORM);
      setSaved(message || 'Your password has been changed.');
    } catch (err) {
      if (err.response?.data?.error?.code === 'WRONG_PASSWORD') {
        setErrors({ current: getErrorMessage(err) });
      } else {
        setFormError(getErrorMessage(err));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card panel" aria-labelledby="settings-password">
      <h2 className="panel__title" id="settings-password">Change password</h2>
      <form className="panel__body settings-form" onSubmit={handleSubmit} noValidate>
        <Input
          label="Current password"
          type="password"
          icon="lock"
          autoComplete="current-password"
          value={form.current}
          onChange={set('current')}
          error={errors.current}
        />
        <Input
          label="New password"
          type="password"
          icon="lock"
          autoComplete="new-password"
          value={form.next}
          onChange={set('next')}
          error={errors.next}
          hint={PASSWORD_RULE}
        />
        <Input
          label="Confirm new password"
          type="password"
          icon="lock"
          autoComplete="new-password"
          value={form.confirm}
          onChange={set('confirm')}
          error={errors.confirm}
        />
        {formError && <p className="inline-error" role="alert">{formError}</p>}
        {saved && <p className="inline-success" role="status">{saved}</p>}
        <div>
          <Button type="submit" loading={saving}>Change password</Button>
        </div>
      </form>
    </section>
  );
}

function SystemSettings() {
  const { data, error, loading, reload } = useFetch('/system/settings');
  const keyBadge = (set) => (set ? <Badge tone="success" dot>Set</Badge> : <Badge tone="warning" dot>Not set</Badge>);

  return (
    <section className="card panel settings-system" aria-labelledby="settings-system">
      <h2 className="panel__title" id="settings-system">System configuration</h2>
      <p className="settings-note">
        Read-only. These values come from <code>backend/.env</code>; changing one means editing that file
        and restarting the API, so every change is deliberate. API keys are never shown.
      </p>
      {loading && !data && <p className="loading-text">Loading settings…</p>}
      {error && (
        <div className="inline-error inline-error--row" role="alert">
          <span>{error}</span>
          <Button variant="secondary" size="sm" onClick={reload}>Try again</Button>
        </div>
      )}
      {data && (
        <div className="settings-system__grid">
          <div>
            <h3 className="settings-sub">Sign-in &amp; sessions</h3>
            <Facts rows={[
              ['Sign-in token lifetime', data.session.tokenLifetime],
              ['Automatic sign-out after', `${IDLE_TIMEOUT_MINUTES} minutes without activity`],
              ['Failed attempts before lock', data.signIn.maxFailedAttempts],
              ['Lock duration', `${data.signIn.lockMinutes} minutes`],
              ['Invite / reset link valid for', `${data.signIn.setupLinkValidHours} hours`],
            ]}
            />
          </div>
          <div>
            <h3 className="settings-sub">Uploads</h3>
            <Facts rows={[
              ['Training material', `up to ${data.uploads.materialMaxMb} MB`],
              ['SOP document', `up to ${data.uploads.sopMaxMb} MB`],
            ]}
            />
          </div>
          <div>
            <h3 className="settings-sub">AI Assistant</h3>
            <Facts rows={[
              ['Mode', data.assistant.mode],
              ['Answer model', `${data.assistant.llmModel} (${data.assistant.llmProvider})`],
              ['Embedding model', data.assistant.embeddingModel],
              ['Passages per answer', data.assistant.passagesPerAnswer],
              ['Minimum similarity', data.assistant.minSimilarity],
              ['Questions per minute (per user)', data.assistant.questionsPerMinute],
              ['OpenAI key', keyBadge(data.assistant.openaiKeySet)],
              ['Anthropic key', keyBadge(data.assistant.anthropicKeySet)],
            ]}
            />
          </div>
        </div>
      )}
    </section>
  );
}

export default function Settings() {
  const { user } = useAuth();
  const remembered = isRemembered();

  return (
    <>
      <PageHeader
        eyebrow="Account"
        title="Settings"
        subtitle="Your profile, password and how your session works on this device."
      />

      <div className="settings-grid">
        <div className="settings-col">
          <section className="card panel" aria-labelledby="settings-profile">
            <h2 className="panel__title" id="settings-profile">Profile</h2>
            <div className="panel__body">
              <div className="settings-profile">
                <span className="avatar avatar--lg" aria-hidden="true">{initials(user.fullName)}</span>
                <div>
                  <strong>{user.fullName}</strong>
                  <span>{user.email}</span>
                </div>
              </div>
              <Facts rows={[
                ['Role', user.role],
                ['Department', user.department || '—'],
              ]}
              />
              <p className="settings-note">
                {user.role === ROLES.ADMIN
                  ? 'Names, roles and departments are changed in User Management.'
                  : 'To change your name, role or department, ask your administrator.'}
              </p>
            </div>
          </section>

          <section className="card panel" aria-labelledby="settings-session">
            <h2 className="panel__title" id="settings-session">Session</h2>
            <div className="panel__body">
              <Facts rows={[
                ['This device', remembered ? 'Remembered (you stay signed in after closing the browser)' : 'Not remembered (closing the browser signs you out)'],
                ['Automatic sign-out', `After ${IDLE_TIMEOUT_MINUTES} minutes without activity`],
              ]}
              />
              <p className="settings-note">
                Two minutes before the automatic sign-out you are asked whether you are still there. Activity in
                any open tab of the app counts. To change &ldquo;Remember this device&rdquo;, sign out and sign in again.
              </p>
            </div>
          </section>
        </div>

        <ChangePassword />

        {user.role === ROLES.ADMIN && <SystemSettings />}
      </div>
    </>
  );
}
